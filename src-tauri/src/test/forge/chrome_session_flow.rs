use super::*;
use crate::test_support::{connection, Server};

fn cookie(name: &str, domain: &str, path: &str) -> ImportedCookie {
    ImportedCookie {
        name: name.into(),
        value: Zeroizing::new("synthetic-import-cookie-canary".into()),
        domain: domain.into(),
        host_only: !domain.starts_with('.'),
        path: path.into(),
        secure: true,
        http_only: true,
        same_site: Some("Lax".into()),
        expires_unix: None,
    }
}

#[test]
fn import_verification_is_limited_to_the_configured_https_gitlab_origin() {
    let mut site = connection("site", ForgeKind::Gitlab, "https://gitlab.example.test");
    assert_eq!(
        identity_endpoint(&site).unwrap().as_str(),
        "https://gitlab.example.test/api/v4/user"
    );
    site.connection.api_base_url = "https://unrelated.example.test/api/v4/".into();
    assert!(identity_endpoint(&site).is_err());
    site.connection.api_base_url = "https://name:secret@gitlab.example.test/api/v4/".into();
    assert!(identity_endpoint(&site).is_err());
    site = connection("site", ForgeKind::Gitlab, "http://gitlab.example.test");
    assert!(identity_endpoint(&site).is_err());
    site = connection("site", ForgeKind::Github, "https://github.com");
    assert!(identity_endpoint(&site).is_err());
    site = connection(
        "site",
        ForgeKind::Gitlab,
        "https://gitlab.example.test/gitlab",
    );
    assert!(identity_endpoint(&site).is_err());
}

#[test]
fn imported_connection_reads_current_legacy_identity_and_token_presence_without_replacing_it() {
    use crate::crypto::MemorySecretStore;
    let db = Database::in_memory().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let directory = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db.clone(), secrets.clone(), directory.path()).unwrap();
    let saved = service
        .save_connection(ConnectionInput {
            id: Some("legacy".into()),
            display_name: "Legacy".into(),
            base_url: "https://gitlab.example.test".into(),
            token: Some("synthetic-preserved-pat".into()),
            use_web_session: false,
            enabled: Some(true),
        })
        .unwrap();
    let mut stale = connection("legacy", ForgeKind::Gitlab, "https://gitlab.example.test");
    stale.auth_method = "legacy".into();
    stale.connection = saved;
    stale.connection.has_token = false;
    stale.connection.remote_user_id = Some("1".into());
    db.forge_connection_save(&stale).unwrap();
    db.gitlab_connection_auth_set("legacy", "denied", Some(17), Some("fixture"), None, None)
        .unwrap();
    let imported = service.chrome_import_connection("legacy").unwrap();
    assert!(imported.connection.has_token);
    assert_eq!(imported.connection.auth_state, "denied");
    assert_eq!(imported.connection.remote_user_id.as_deref(), Some("17"));
    assert!(service
        .validate_chrome_import_binding(
            &stale,
            &RemoteUser {
                id: 1,
                username: "old".into()
            }
        )
        .is_err());
    assert_eq!(
        secrets
            .get(&token_account("legacy"))
            .unwrap()
            .as_ref()
            .map(|value| value.as_str()),
        Some("synthetic-preserved-pat")
    );
}

#[test]
fn identity_mismatch_is_rejected_and_an_unbound_connection_can_be_bound() {
    let user = RemoteUser {
        id: 17,
        username: "fixture".into(),
    };
    assert!(validate_import_identity(Some("17"), &user).is_ok());
    assert!(validate_import_identity(None, &user).is_ok());
    let error = validate_import_identity(Some("18"), &user).unwrap_err();
    assert!(matches!(error, AppError::Security(_)));
    assert!(!error.to_string().contains("fixture"));
}

#[test]
fn verification_cookie_header_preserves_path_precedence_and_rejects_other_domains() {
    let target = Url::parse("https://gitlab.example.test/gitlab/api/v4/user").unwrap();
    let cookies = vec![
        cookie("_gitlab_session", "gitlab.example.test", "/"),
        cookie("remember_user_token", ".gitlab.example.test", "/gitlab"),
        cookie("_gitlab_session", ".example.test", "/"),
        cookie(
            "_gitlab_session",
            "gitlab.example.test",
            "/gitlab/api/v4/users",
        ),
        cookie("unrelated", "gitlab.example.test", "/"),
    ];
    let header = imported_cookie_header(&cookies, &target).unwrap();
    assert!(header.is_sensitive());
    assert_eq!(header.to_str().unwrap(), "remember_user_token=synthetic-import-cookie-canary; _gitlab_session=synthetic-import-cookie-canary");
    assert!(!format!("{header:?}").contains("synthetic-import-cookie-canary"));
    assert!(imported_cookie_header(
        &cookies,
        &Url::parse("http://gitlab.example.test/").unwrap()
    )
    .is_err());
}

#[test]
fn invalid_cookie_values_are_rejected_without_echoing_credentials() {
    let mut invalid = cookie("_gitlab_session", "gitlab.example.test", "/");
    invalid.value = Zeroizing::new("synthetic-import-cookie-canary\r\nInjected: value".into());
    let error = imported_cookie_header(
        &[invalid],
        &Url::parse("https://gitlab.example.test/").unwrap(),
    )
    .unwrap_err();
    assert!(!error.to_string().contains("canary"));
    assert!(!error.to_string().contains("Injected"));
}

#[test]
fn ambiguous_duplicate_auth_names_cannot_change_account_when_webkit_recreates_them() {
    let target = Url::parse("https://gitlab.example.test/api/v4/user").unwrap();
    let cookies = vec![
        cookie("_gitlab_session", "gitlab.example.test", "/"),
        cookie("_gitlab_session", ".gitlab.example.test", "/"),
    ];
    let error = imported_cookie_header(&cookies, &target).unwrap_err();
    assert!(!error.to_string().contains("synthetic-import-cookie-canary"));
    assert!(matches!(error, AppError::InvalidInput(_)));
}

#[tokio::test]
async fn fresh_identity_request_uses_browser_cookies_without_api_authorization() {
    let server = Server::new(|_, _| (200, vec![], json!({"id":17,"username":"fixture"})));
    let mut header = HeaderValue::from_static("_gitlab_session=synthetic-import-cookie-canary");
    header.set_sensitive(true);
    let (user, _) = request_import_identity(
        &identity_client().unwrap(),
        Url::parse(&format!("{}/api/v4/user", server.url)).unwrap(),
        header,
    )
    .await
    .unwrap();
    assert_eq!(user.id, 17);
    assert!(validate_import_identity(Some("17"), &user).is_ok());
    let requests = server.requests.lock();
    assert_eq!(requests.len(), 1);
    let request = requests[0].to_ascii_lowercase();
    assert!(request.contains("cookie: _gitlab_session=synthetic-import-cookie-canary"));
    assert!(!request.contains("authorization:"));
    assert!(!request.contains("private-token:"));
}

#[tokio::test]
async fn identity_verification_does_not_follow_redirects_or_leak_response_bodies() {
    let server = Server::new(|base, _| {
        (
            302,
            vec![("Location".into(), format!("{base}/unexpected"))],
            json!({"message":"synthetic-import-cookie-canary"}),
        )
    });
    let result = request_import_identity(
        &identity_client().unwrap(),
        Url::parse(&format!("{}/user", server.url)).unwrap(),
        HeaderValue::from_static("_gitlab_session=synthetic-import-cookie-canary"),
    )
    .await;
    let error = result.err().unwrap().to_string();
    assert!(!error.contains("canary"));
    assert_eq!(server.requests.lock().len(), 1);
}

#[tokio::test]
async fn invalid_or_oversized_identity_cannot_be_treated_as_an_authenticated_session() {
    for body in [
        json!({"message":"synthetic-import-cookie-canary"}),
        json!({"id":0,"username":"fixture"}),
        json!({"id":17,"username":""}),
        json!({"id":17,"username":"fixture","large":"x".repeat(MAX_IDENTITY_BYTES)}),
    ] {
        let server = Server::new(move |_, _| (200, vec![], body.clone()));
        let result = request_import_identity(
            &identity_client().unwrap(),
            Url::parse(&server.url).unwrap(),
            HeaderValue::from_static("_gitlab_session=synthetic-import-cookie-canary"),
        )
        .await;
        let error = result.err().unwrap().to_string();
        assert!(!error.contains("canary"));
    }
}

fn import_metadata_fixture() -> (
    GitLabService,
    tempfile::TempDir,
    Arc<crate::crypto::MemorySecretStore>,
    ForgeConnection,
) {
    let directory = tempfile::tempdir().unwrap();
    let db = crate::db::Database::in_memory().unwrap();
    let secrets = Arc::new(crate::crypto::MemorySecretStore::default());
    let service = GitLabService::new(db.clone(), secrets.clone(), directory.path()).unwrap();
    let mut site = connection("site", ForgeKind::Gitlab, "https://gitlab.example.test");
    site.auth_method = "legacy".into();
    site.connection.has_token = false;
    site.connection.auth_state = "denied".into();
    site.connection.remote_user_id = None;
    site.connection.remote_username = None;
    db.gitlab_connection_upsert(&site.connection).unwrap();
    db.forge_connection_save(&site).unwrap();
    (service, directory, secrets, site)
}

#[test]
fn latest_legacy_identity_binding_is_enforced_even_when_forge_payload_is_unbound() {
    let (service, _directory, _secrets, site) = import_metadata_fixture();
    service
        .db
        .gitlab_connection_auth_set(
            &site.connection.id,
            "ready",
            Some(17),
            Some("fixture"),
            None,
            None,
        )
        .unwrap();
    assert!(site.connection.remote_user_id.is_none());
    assert!(service
        .validate_chrome_import_binding(
            &site,
            &RemoteUser {
                id: 17,
                username: "fixture".into()
            }
        )
        .is_ok());
    let error = service
        .validate_chrome_import_binding(
            &site,
            &RemoteUser {
                id: 18,
                username: "synthetic-unexpected-identity-canary".into(),
            },
        )
        .unwrap_err();
    assert!(matches!(error, AppError::Security(_)));
    assert!(!error
        .to_string()
        .contains("synthetic-unexpected-identity-canary"));
}

#[test]
fn canonical_store_mapping_is_used_without_browser_context_and_partial_context_is_rejected() {
    let (service, _directory, _secrets, site) = import_metadata_fixture();
    service
        .db
        .gitlab_web_session_store_set_physical(&site.connection.id, "retained-physical-store")
        .unwrap();
    assert_eq!(
        service.chrome_import_store(&site, None, None).unwrap(),
        "retained-physical-store"
    );
    assert!(matches!(
        service.chrome_import_store(&site, Some("site"), None),
        Err(AppError::InvalidInput(_))
    ));
    assert!(matches!(
        service.chrome_import_store(&site, None, Some("main")),
        Err(AppError::InvalidInput(_))
    ));
}

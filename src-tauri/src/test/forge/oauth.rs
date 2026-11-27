use super::*;
use crate::{
    crypto::MemorySecretStore,
    test_support::{connection, Server},
};
use serde_json::json;
#[test]
fn token_errors_and_refresh_rotation_preserve_expiry_without_secrets() {
    let tokens=parse_tokens(&json!({"access_token":"one","refresh_token":"old","expires_in":100,"refresh_token_expires_in":200}),None).unwrap();
    let next = parse_tokens(
        &json!({"access_token":"two","refresh_token":"new","expires_in":300}),
        Some(&tokens),
    )
    .unwrap();
    assert_eq!(next.refresh_token.as_deref(), Some("new"));
    assert!(next.expires_at > tokens.expires_at);
    assert_eq!(next.refresh_expires_at, tokens.refresh_expires_at);
    assert!(parse_tokens(&json!({"error":"invalid_grant"}), None)
        .err()
        .unwrap()
        .to_string()
        .contains("sign in again"));
}
#[test]
fn verification_rejects_other_hosts_credentials_and_path_prefix_confusion() {
    let value = connection("a", ForgeKind::Gitlab, "https://example.test/gitlab");
    assert!(validate_verification(
        &value,
        &Url::parse("https://example.test/gitlab/oauth/device").unwrap()
    )
    .is_ok());
    for url in [
        "https://evil.test/gitlab/oauth/device",
        "https://user@example.test/gitlab/oauth/device",
        "https://example.test/gitlab-evil/oauth/device",
    ] {
        assert!(
            validate_verification(&value, &Url::parse(url).unwrap()).is_err(),
            "{url}"
        );
    }
}
#[tokio::test]
async fn device_authorization_verifies_account_and_stores_tokens_natively() {
    let server = Server::new(|base, request| {
        let value = if request.starts_with("POST /oauth/authorize_device ") {
            json!({"device_code":"device-secret","user_code":"CODE","verification_uri_complete":format!("{base}/oauth/device?user_code=CODE"),"expires_in":30,"interval":1})
        } else if request.starts_with("POST /oauth/token ") {
            json!({"access_token":"device-access","refresh_token":"device-refresh","expires_in":7200})
        } else {
            json!({"id":1,"username":"fixture"})
        };
        (200, vec![], value)
    });
    let db = Database::in_memory().unwrap();
    let mut value = connection("device", ForgeKind::Gitlab, &server.url);
    value.auth_method = "legacy".into();
    db.forge_connection_save(&value).unwrap();
    // GitLab's compatibility connection is kept separate from the OAuth metadata.
    db.gitlab_connection_upsert(&value.connection).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = OAuthManager::new(db.clone(), secrets.clone()).unwrap();
    let status = auth.start("device").await.unwrap();
    assert_eq!(status.user_code.as_deref(), Some("CODE"));
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if auth.status(&status.id).unwrap().state == "ready" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(db.forge_connection("device").unwrap().auth_method, "oauth");
    assert_eq!(
        auth.token("device").await.unwrap().as_str(),
        "device-access"
    );
    assert!(!serde_json::to_string(&auth.status(&status.id).unwrap())
        .unwrap()
        .contains("device-access"));
}
#[tokio::test]
async fn unsupported_device_flow_uses_pkce_and_canceled_callbacks_cannot_exchange() {
    let server = Server::new(|_, _| (404, vec![], json!({"error":"not_found"})));
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("pkce", ForgeKind::Gitlab, &server.url))
        .unwrap();
    let auth = OAuthManager::new(db, Arc::new(MemorySecretStore::default())).unwrap();
    let status = auth.start("pkce").await.unwrap();
    let url = Url::parse(status.verification_url.as_deref().unwrap()).unwrap();
    let query: HashMap<_, _> = url.query_pairs().collect();
    assert_eq!(query["code_challenge_method"], "S256");
    assert!(!query.contains_key("client_secret"));
    let callback = format!("{REDIRECT_URI}?code=once&state={}", query["state"]);
    auth.cancel(&status.id);
    assert!(auth.callback(&callback).await.is_err());
    assert_eq!(server.requests.lock().len(), 1);
}
#[tokio::test]
async fn pkce_exchanges_once_with_s256_and_preserves_legacy_credentials() {
    let server = Server::new(|_, request| {
        if request.starts_with("POST /oauth/authorize_device ") {
            return (404, vec![], json!({"error":"not_found"}));
        }
        let value = if request.starts_with("POST /oauth/token ") {
            let body = request.split("\r\n\r\n").nth(1).unwrap();
            let params: HashMap<_, _> = url::form_urlencoded::parse(body.as_bytes()).collect();
            assert_eq!(params["grant_type"], "authorization_code");
            assert_eq!(params["redirect_uri"], REDIRECT_URI);
            assert_eq!(params["code"], "once");
            assert!(!params.contains_key("client_secret"));
            json!({"access_token":"pkce-access","refresh_token":"pkce-refresh","scope":"api read_repository","expires_in":7200})
        } else {
            assert!(request
                .to_lowercase()
                .contains("authorization: bearer pkce-access"));
            json!({"id":1,"username":"fixture"})
        };
        (200, vec![], value)
    });
    let db = Database::in_memory().unwrap();
    let mut value = connection("pkce", ForgeKind::Gitlab, &server.url);
    value.auth_method = "legacy".into();
    db.forge_connection_save(&value).unwrap();
    db.gitlab_connection_upsert(&value.connection).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    secrets
        .set("gitlab:pkce:access-token", "legacy-pat")
        .unwrap();
    let auth = OAuthManager::new(db.clone(), secrets.clone()).unwrap();
    let status = auth.start("pkce").await.unwrap();
    let url = Url::parse(status.verification_url.as_deref().unwrap()).unwrap();
    let params: HashMap<_, _> = url.query_pairs().collect();
    let callback = format!("{REDIRECT_URI}?code=once&state={}", params["state"]);
    assert!(auth
        .callback(&format!("{REDIRECT_URI}?code=once&state=wrong"))
        .await
        .is_err());
    auth.callback(&callback).await.unwrap();
    assert!(auth.callback(&callback).await.is_err());
    assert_eq!(auth.status(&status.id).unwrap().state, "ready");
    let requests = server.requests.lock();
    let exchange = requests
        .iter()
        .find(|v| v.starts_with("POST /oauth/token "))
        .unwrap();
    let body = exchange.split("\r\n\r\n").nth(1).unwrap();
    let exchange_params: HashMap<_, _> = url::form_urlencoded::parse(body.as_bytes()).collect();
    assert_eq!(
        URL_SAFE_NO_PAD.encode(Sha256::digest(exchange_params["code_verifier"].as_bytes())),
        params["code_challenge"]
    );
    assert_eq!(db.forge_connection("pkce").unwrap().auth_method, "oauth");
    assert_eq!(
        secrets
            .get("gitlab:pkce:access-token")
            .unwrap()
            .unwrap()
            .as_str(),
        "legacy-pat"
    );
}
#[tokio::test]
async fn different_oauth_account_cannot_replace_an_existing_legacy_account() {
    let server = Server::new(|_, request| {
        if request.starts_with("POST /oauth/authorize_device ") {
            return (404, vec![], json!({"error":"not_found"}));
        }
        (
            200,
            vec![],
            if request.starts_with("POST /oauth/token ") {
                json!({"access_token":"other-account"})
            } else {
                json!({"id":2,"username":"other"})
            },
        )
    });
    let db = Database::in_memory().unwrap();
    let mut value = connection("existing", ForgeKind::Gitlab, &server.url);
    value.auth_method = "legacy".into();
    db.forge_connection_save(&value).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    secrets
        .set("gitlab:existing:access-token", "legacy-pat")
        .unwrap();
    let auth = OAuthManager::new(db.clone(), secrets.clone()).unwrap();
    let status = auth.start("existing").await.unwrap();
    let url = Url::parse(status.verification_url.as_deref().unwrap()).unwrap();
    let params: HashMap<_, _> = url.query_pairs().collect();
    assert!(auth
        .callback(&format!(
            "{REDIRECT_URI}?code=once&state={}",
            params["state"]
        ))
        .await
        .is_err());
    assert_eq!(auth.status(&status.id).unwrap().state, "error");
    assert_eq!(
        db.forge_connection("existing").unwrap().auth_method,
        "legacy"
    );
    assert!(secrets.get(&token_key("existing")).unwrap().is_none());
    assert_eq!(
        secrets
            .get("gitlab:existing:access-token")
            .unwrap()
            .unwrap()
            .as_str(),
        "legacy-pat"
    );
}
#[tokio::test]
async fn refreshes_are_isolated_between_instances_and_disconnect_removes_rotated_tokens() {
    let one = Server::new(|_, request| {
        assert!(request.contains("refresh_token=refresh-one"));
        (
            200,
            vec![],
            json!({"access_token":"access-one","refresh_token":"rotated-one","expires_in":7200}),
        )
    });
    let two = Server::new(|_, request| {
        assert!(request.contains("refresh_token=refresh-two"));
        (
            200,
            vec![],
            json!({"access_token":"access-two","refresh_token":"rotated-two","expires_in":7200}),
        )
    });
    let db = Database::in_memory().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    for (id, server) in [("one", &one), ("two", &two)] {
        db.forge_connection_save(&connection(id, ForgeKind::Gitlab, &server.url))
            .unwrap();
        secrets.set(&token_key(id), &json!({"access_token":"old","refresh_token":format!("refresh-{id}"),"expires_at":0}).to_string()).unwrap();
    }
    let auth = OAuthManager::new(db, secrets.clone()).unwrap();
    let (a, b) = tokio::join!(auth.token("one"), auth.token("two"));
    assert_eq!(a.unwrap().as_str(), "access-one");
    assert_eq!(b.unwrap().as_str(), "access-two");
    auth.disconnect("one").await.unwrap();
    assert!(secrets.get(&token_key("one")).unwrap().is_none());
    assert_eq!(auth.token("two").await.unwrap().as_str(), "access-two");
    assert_eq!(one.requests.lock().len(), 1);
    assert_eq!(two.requests.lock().len(), 1);
}
#[tokio::test]
async fn invalid_client_is_not_misclassified_as_an_unsupported_flow() {
    let server = Server::new(|_, _| (400, vec![], json!({"error":"invalid_client"})));
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("invalid", ForgeKind::Gitlab, &server.url))
        .unwrap();
    let auth = OAuthManager::new(db, Arc::new(MemorySecretStore::default())).unwrap();
    assert!(auth.start("invalid").await.is_err());
    assert!(auth.flows.lock().is_empty());
}
#[tokio::test]
async fn concurrent_requests_rotate_refresh_token_only_once() {
    let server = Server::new(|_, request| {
        assert!(request.contains("refresh_token=old-refresh"));
        assert!(!request.contains("client_secret"));
        (
            200,
            vec![],
            json!({"access_token":"new-access","refresh_token":"new-refresh","expires_in":7200}),
        )
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("rotate", ForgeKind::Gitlab, &server.url))
        .unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    secrets.set(&token_key("rotate"),&json!({"access_token":"old-access","refresh_token":"old-refresh","expires_at":0,"refresh_expires_at":null}).to_string()).unwrap();
    let auth = OAuthManager::new(db, secrets.clone()).unwrap();
    let (a, b) = tokio::join!(auth.token("rotate"), auth.token("rotate"));
    assert_eq!(a.unwrap().as_str(), "new-access");
    assert_eq!(b.unwrap().as_str(), "new-access");
    assert_eq!(server.requests.lock().len(), 1);
    assert!(secrets
        .get(&token_key("rotate"))
        .unwrap()
        .unwrap()
        .contains("new-refresh"));
}
#[tokio::test]
async fn editing_client_configuration_does_not_break_the_active_accounts_refresh_token() {
    let server = Server::new(|_, request| {
        assert!(request.contains("client_id=old-client"));
        assert!(!request.contains("client_id=new-client"));
        (
            200,
            vec![],
            json!({"access_token":"renewed","refresh_token":"rotated","expires_in":7200}),
        )
    });
    let db = Database::in_memory().unwrap();
    let mut value = connection("edit-client", ForgeKind::Gitlab, &server.url);
    value.oauth_client_id = Some("new-client".into());
    db.forge_connection_save(&value).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    secrets.set(&token_key("edit-client"),&json!({"client_id":"old-client","access_token":"old","refresh_token":"refresh","expires_at":0,"refresh_expires_at":null}).to_string()).unwrap();
    let auth = OAuthManager::new(db, secrets).unwrap();
    assert_eq!(auth.token("edit-client").await.unwrap().as_str(), "renewed");
}

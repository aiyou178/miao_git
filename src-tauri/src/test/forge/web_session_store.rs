use super::*;

fn sample_cookie(domain: &str, name: &str, value: &str) -> PersistedSessionCookie {
    PersistedSessionCookie {
        name: name.into(),
        value: value.into(),
        domain: domain.into(),
        path: "/".into(),
        secure: true,
        http_only: true,
        same_site: Some("Lax".into()),
    }
}

#[test]
fn persists_deduplicates_and_clears_session_cookies_per_host() {
    let dir = tempfile::tempdir().unwrap();
    let store_id = "01a1dd8c-683c-7200-a3ad-b16dc54db1d6";
    let cookies = vec![
        sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "old-session"),
        sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "fresh-session"),
        sample_cookie("gitlab.idatatlas.com", "_gitlab_session", "other-session"),
    ];
    save_persisted_session_cookies(dir.path(), store_id, &cookies).unwrap();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = persisted_session_cookies_path(dir.path(), store_id).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    let loaded = load_persisted_session_cookies(dir.path(), store_id);
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].value, "fresh-session");
    assert_eq!(loaded[1].domain, "gitlab.idatatlas.com");

    clear_persisted_session_cookies_for_host(dir.path(), store_id, "gitlab.aiyou178.com").unwrap();
    let after_sign_out = load_persisted_session_cookies(dir.path(), store_id);
    assert_eq!(after_sign_out.len(), 1);
    assert_eq!(after_sign_out[0].domain, "gitlab.idatatlas.com");

    clear_persisted_session_cookies_for_host(dir.path(), store_id, "gitlab.idatatlas.com").unwrap();
    assert!(load_persisted_session_cookies(dir.path(), store_id).is_empty());
    assert!(!persisted_session_cookies_path(dir.path(), store_id)
        .unwrap()
        .exists());
}

#[test]
fn rejects_invalid_store_ids_for_session_cookie_paths() {
    let dir = tempfile::tempdir().unwrap();
    assert!(persisted_session_cookies_path(dir.path(), "../escape").is_none());
    assert!(persisted_session_cookies_path(dir.path(), "").is_none());
    assert!(persisted_session_cookies_path(dir.path(), "valid-store-123").is_some());
}

#[test]
fn recognizes_restored_session_cookies_without_accepting_anonymous_sessions() {
    let target = Url::parse("https://gitlab.aiyou178.com/api/v4/user").unwrap();
    let live_gitlab_session = vec![WebSessionCookie {
        name: "_gitlab_session".into(),
        value: "rotated-session".into(),
        domain: "gitlab.aiyou178.com".into(),
        path: "/".into(),
        secure: true,
    }];

    assert!(!has_persisted_login_cookie(
        &live_gitlab_session,
        &[],
        &target
    ));

    let restored_other_host = vec![sample_cookie(
        "gitlab.idatatlas.com",
        "_gitlab_session",
        "other",
    )];
    assert!(!has_persisted_login_cookie(
        &live_gitlab_session,
        &restored_other_host,
        &target
    ));

    let restored_same_host = vec![sample_cookie(
        "gitlab.aiyou178.com",
        "_gitlab_session",
        "initial-session",
    )];
    assert!(has_persisted_login_cookie(
        &live_gitlab_session,
        &restored_same_host,
        &target
    ));

    let live_remember = vec![WebSessionCookie {
        name: "remember_user_token".into(),
        value: "token".into(),
        domain: "gitlab.aiyou178.com".into(),
        path: "/".into(),
        secure: true,
    }];
    assert!(has_persisted_login_cookie(&live_remember, &[], &target));
}

#[test]
fn formats_host_only_and_domain_set_cookie_headers_safely() {
    let host_only = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "abc=123");
    let (url, header) = format_set_cookie_header(&host_only).unwrap();
    assert_eq!(url, "https://gitlab.aiyou178.com/");
    assert_eq!(
        header,
        "_gitlab_session=abc=123; Path=/; Secure; HttpOnly; SameSite=Lax"
    );

    let domain_cookie = PersistedSessionCookie {
        domain: ".aiyou178.com".into(),
        path: "/gitlab".into(),
        secure: false,
        http_only: false,
        same_site: Some("Strict".into()),
        ..host_only.clone()
    };
    let (url, header) = format_set_cookie_header(&domain_cookie).unwrap();
    assert_eq!(url, "http://aiyou178.com/gitlab");
    assert_eq!(
        header,
        "_gitlab_session=abc=123; Path=/gitlab; Domain=aiyou178.com; SameSite=Strict"
    );

    let injected = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "abc; Path=/evil");
    assert!(format_set_cookie_header(&injected).is_none());
}

#[cfg(target_os = "macos")]
#[test]
fn round_trips_session_cookies_through_ns_http_cookie() {
    let host_only = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "secret-val");
    let ns_host_only = macos::persisted_cookie_to_ns_http_cookie(&host_only).unwrap();
    assert_eq!(ns_host_only.name().to_string(), "_gitlab_session");
    assert_eq!(ns_host_only.value().to_string(), "secret-val");
    assert_eq!(ns_host_only.domain().to_string(), "gitlab.aiyou178.com");
    assert_eq!(ns_host_only.path().to_string(), "/");
    assert!(ns_host_only.isSecure());
    assert!(ns_host_only.isHTTPOnly());
    assert!(ns_host_only.isSessionOnly());
    assert_eq!(
        ns_host_only
            .sameSitePolicy()
            .map(|value| value.to_string().to_ascii_lowercase()),
        Some("lax".into())
    );

    let subdomain = PersistedSessionCookie {
        domain: ".aiyou178.com".into(),
        path: "/sub".into(),
        http_only: false,
        same_site: None,
        ..host_only
    };
    let ns_subdomain = macos::persisted_cookie_to_ns_http_cookie(&subdomain).unwrap();
    assert_eq!(ns_subdomain.domain().to_string(), ".aiyou178.com");
    assert_eq!(ns_subdomain.path().to_string(), "/sub");
    assert!(ns_subdomain.isSecure());
    assert!(!ns_subdomain.isHTTPOnly());
    assert!(ns_subdomain.isSessionOnly());
}

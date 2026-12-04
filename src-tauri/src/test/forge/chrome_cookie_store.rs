use super::*;

const HOST: &str = "gitlab.aiyou178.com";
const CANARY: &str = "synthetic-secret-not-for-errors";

fn imported() -> ImportedCookie {
    ImportedCookie {
        name: "_gitlab_session".into(),
        value: zeroize::Zeroizing::new(CANARY.into()),
        domain: HOST.into(),
        host_only: true,
        path: "/".into(),
        secure: true,
        http_only: true,
        same_site: Some("Lax".into()),
        expires_unix: None,
    }
}

#[test]
fn replacement_scope_preserves_other_paths_hosts_and_names() {
    assert!(selected_chrome_import_cookie(
        HOST,
        HOST,
        "/",
        "_gitlab_session"
    ));
    assert!(selected_chrome_import_cookie(
        HOST,
        &format!(".{HOST}"),
        "/",
        "remember_user_token"
    ));
    for (domain, path, name) in [
        (HOST, "/other", "_gitlab_session"),
        (HOST, "/other", "remember_user_token"),
        (HOST, "/", "preferences"),
        ("gitlab.idatatlas.com", "/", "_gitlab_session"),
        (".aiyou178.com", "/", "_gitlab_session"),
        ("child.gitlab.aiyou178.com", "/", "_gitlab_session"),
        ("gitlab.aiyou178.com.evil.test", "/", "_gitlab_session"),
        (HOST, "", "_gitlab_session"),
    ] {
        assert!(!selected_chrome_import_cookie(HOST, domain, path, name));
    }
}

#[test]
fn root_only_import_rejects_non_root_cookie_before_writes() {
    let first = imported();
    let mut invalid = imported();
    invalid.name = "remember_user_token".into();
    invalid.path = "/other".into();
    let error = prepare_chrome_import_headers(HOST, &[first, invalid]).unwrap_err();
    assert!(!error.to_string().contains(CANARY));
}

#[test]
fn formats_host_only_and_domain_flags_explicitly() {
    let host_only = imported();
    let headers = prepare_chrome_import_headers(HOST, &[host_only]).unwrap();
    assert!(headers[0].contains("; Path=/; Secure; HttpOnly; SameSite=Lax"));
    assert!(!headers[0].contains("Domain="));
    assert!(!headers[0].contains("Expires="));

    let mut domain = imported();
    domain.host_only = false;
    domain.http_only = false;
    domain.same_site = Some("Strict".into());
    let headers = prepare_chrome_import_headers(HOST, &[domain]).unwrap();
    assert!(headers[0].contains("; Domain=gitlab.aiyou178.com; Secure; SameSite=Strict"));
    assert!(!headers[0].contains("HttpOnly"));
}

#[test]
fn includes_expiry_only_for_persistent_cookies() {
    let mut cookie = imported();
    cookie.expires_unix = Some(chrono::Utc::now().timestamp() as f64 + 3600.5);
    let headers = prepare_chrome_import_headers(HOST, &[cookie]).unwrap();
    assert!(headers[0].contains("; Expires="));
    assert!(headers[0].ends_with(" GMT"));
}

#[test]
fn refuses_unsupported_or_ambiguous_imports_without_exposing_values() {
    for modify in [
        |cookie: &mut ImportedCookie| cookie.secure = false,
        |cookie: &mut ImportedCookie| cookie.path = "/other".into(),
        |cookie: &mut ImportedCookie| cookie.domain = ".aiyou178.com".into(),
        |cookie: &mut ImportedCookie| cookie.domain = format!(".{HOST}"),
        |cookie: &mut ImportedCookie| cookie.same_site = None,
        |cookie: &mut ImportedCookie| cookie.same_site = Some("unspecified".into()),
        |cookie: &mut ImportedCookie| cookie.expires_unix = Some(f64::NAN),
        |cookie: &mut ImportedCookie| cookie.expires_unix = Some(0.0),
        |cookie: &mut ImportedCookie| {
            cookie.value = zeroize::Zeroizing::new(format!("{CANARY}; Path=/other"))
        },
    ] {
        let mut cookie = imported();
        modify(&mut cookie);
        let error = prepare_chrome_import_headers(HOST, &[cookie]).unwrap_err();
        assert!(!error.to_string().contains(CANARY));
    }
    let duplicate = vec![imported(), imported()];
    assert!(prepare_chrome_import_headers(HOST, &duplicate).is_err());
    let mut conflicting_domain = imported();
    conflicting_domain.host_only = false;
    assert!(prepare_chrome_import_headers(HOST, &[imported(), conflicting_domain]).is_err());
}

#[test]
fn rejects_invalid_origin_and_empty_batch() {
    for host in [
        "",
        "user@gitlab.aiyou178.com",
        "gitlab.aiyou178.com/other",
        "gitlab.aiyou178.com?secret",
        "gitlab.aiyou178.com:443",
    ] {
        assert!(prepare_chrome_import_headers(host, &[imported()]).is_err());
    }
    assert!(prepare_chrome_import_headers(HOST, &[]).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn foundation_preflight_preserves_explicit_scope_and_session_attributes() {
    for host_only in [true, false] {
        for same_site in ["Lax", "Strict", "None"] {
            let mut cookie = imported();
            cookie.host_only = host_only;
            cookie.same_site = Some(same_site.into());
            let headers = prepare_chrome_import_headers(HOST, &[cookie.clone()]).unwrap();
            let native = macos::imported_cookie_to_native(HOST, &cookie, &headers[0])
                .unwrap_or_else(|error| {
                    panic!("host_only={host_only}, SameSite={same_site}: {error}")
                });
            assert!(macos::imported_cookie_matches_native(
                HOST, &cookie, &native
            ));
            assert!(native.isSessionOnly());
            assert!(native.expiresDate().is_none());
            assert_eq!(
                native.domain().to_string(),
                canonical_chrome_import_domain(HOST, &cookie)
            );
        }
    }
}

#[cfg(target_os = "macos")]
#[test]
fn foundation_preflight_preserves_persistent_expiry_and_http_only_false() {
    let mut cookie = imported();
    cookie.name = "remember_user_token".into();
    cookie.host_only = false;
    cookie.domain = format!(".{HOST}");
    cookie.http_only = false;
    cookie.expires_unix = Some(chrono::Utc::now().timestamp() as f64 + 3600.75);
    let headers = prepare_chrome_import_headers(HOST, &[cookie.clone()]).unwrap();
    let native = macos::imported_cookie_to_native(HOST, &cookie, &headers[0]).unwrap();
    assert!(!native.isSessionOnly());
    assert!(!native.isHTTPOnly());
    assert!(macos::imported_cookie_matches_native(
        HOST, &cookie, &native
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn readback_verification_detects_changed_secret_flags_and_lifetime() {
    let cookie = imported();
    let headers = prepare_chrome_import_headers(HOST, &[cookie.clone()]).unwrap();
    let native = macos::imported_cookie_to_native(HOST, &cookie, &headers[0]).unwrap();
    for modify in [
        |cookie: &mut ImportedCookie| {
            cookie.value = zeroize::Zeroizing::new("different-synthetic-value".into())
        },
        |cookie: &mut ImportedCookie| cookie.http_only = false,
        |cookie: &mut ImportedCookie| cookie.host_only = false,
        |cookie: &mut ImportedCookie| cookie.same_site = Some("Strict".into()),
        |cookie: &mut ImportedCookie| cookie.same_site = Some("None".into()),
        |cookie: &mut ImportedCookie| cookie.same_site = None,
        |cookie: &mut ImportedCookie| {
            cookie.expires_unix = Some(chrono::Utc::now().timestamp() as f64 + 3600.0)
        },
    ] {
        let mut expected = cookie.clone();
        modify(&mut expected);
        assert!(!macos::imported_cookie_matches_native(
            HOST, &expected, &native
        ));
    }
    assert!(macos::native_cookies_equal(&native, &native));
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn dispatched_mutations_drain_before_rollback_even_past_read_deadline() {
    use std::time::Duration;
    use tokio::sync::oneshot;
    let (sender, receiver) = oneshot::channel();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(30)).await;
        let _ = sender.send(Ok(()));
    });
    macos::wait_import_completion(receiver, true, Duration::from_millis(5))
        .await
        .unwrap();

    let (_sender, receiver) = oneshot::channel();
    assert!(
        macos::wait_import_completion(receiver, false, Duration::from_millis(5))
            .await
            .is_err()
    );
}

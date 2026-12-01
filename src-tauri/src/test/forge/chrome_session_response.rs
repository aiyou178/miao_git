use super::*;

const NOW: f64 = 1_800_000_000.25;
const CANARY: &str = "synthetic-response-cookie-never-log";

fn site() -> Url {
    Url::parse("https://gitlab.example.test").unwrap()
}
fn original(name: &str) -> ImportedCookie {
    ImportedCookie {
        name: name.into(),
        value: Zeroizing::new("synthetic-original-cookie".into()),
        domain: "gitlab.example.test".into(),
        host_only: true,
        path: "/".into(),
        secure: true,
        http_only: true,
        same_site: Some("Strict".into()),
        expires_unix: Some(NOW + 7200.0),
    }
}
fn headers(values: &[&str]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for value in values {
        headers.append(SET_COOKIE, HeaderValue::from_str(value).unwrap());
    }
    headers
}
fn merge(cookies: Vec<ImportedCookie>, values: &[&str]) -> AppResult<Vec<ImportedCookie>> {
    merge_response_cookies(cookies, &headers(values), &site(), NOW)
}

#[test]
fn response_rotation_replaces_the_session_cookie_and_preserves_unmentioned_cookies() {
    let result = merge(
        vec![original("_gitlab_session"), original("remember_user_token")],
        &["_gitlab_session=synthetic-rotated-cookie; Path=/; Secure; HttpOnly; SameSite=Lax"],
    )
    .unwrap();
    assert_eq!(result.len(), 2);
    assert_eq!(result[0].value.as_str(), "synthetic-rotated-cookie");
    assert_eq!(result[0].same_site.as_deref(), Some("Lax"));
    assert!(result[0].http_only);
    assert!(result[0].host_only);
    assert_eq!(result[0].domain, "gitlab.example.test");
    assert_eq!(result[0].expires_unix, None);
    assert_eq!(result[1].name, "remember_user_token");
    assert_eq!(result[1].value.as_str(), "synthetic-original-cookie");
    assert_eq!(result[1].expires_unix, Some(NOW + 7200.0));
}

#[test]
fn new_attributes_replace_the_whole_cookie_without_inheriting_http_only_or_expiration() {
    let result = merge(
        vec![original("_gitlab_session")],
        &["_gitlab_session=synthetic-new-cookie; Path=/; Secure; SameSite=None"],
    )
    .unwrap();
    assert!(!result[0].http_only);
    assert_eq!(result[0].same_site.as_deref(), Some("None"));
    assert_eq!(result[0].expires_unix, None);
}

#[test]
fn explicit_exact_domains_are_normalized_and_do_not_erase_a_host_only_cookie() {
    for domain in [
        "gitlab.example.test",
        ".gitlab.example.test",
        "GITLAB.EXAMPLE.TEST",
    ] {
        let header = format!("_gitlab_session=synthetic-domain-cookie; Domain={domain}; Path=/; Secure; SameSite=Strict");
        let result = merge(vec![original("_gitlab_session")], &[&header]).unwrap();
        assert_eq!(result.len(), 2);
        assert!(result[0].host_only);
        assert!(!result[1].host_only);
        assert_eq!(result[1].domain, ".gitlab.example.test");
    }
}

#[test]
fn max_age_takes_precedence_over_expires_and_uses_response_receipt_time() {
    let result = merge(vec![], &[
        "_gitlab_session=synthetic-cookie; Path=/; Secure; SameSite=Lax; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ]).unwrap();
    assert_eq!(result[0].expires_unix, Some(NOW + 60.0));
    let result = merge(vec![], &[
        "_gitlab_session=synthetic-cookie; Path=/; Secure; SameSite=Lax; Max-Age=60; Expires=invalid-date",
    ]).unwrap();
    assert_eq!(result[0].expires_unix, Some(NOW + 60.0));
}

#[test]
fn valid_expires_without_max_age_remains_a_persistent_cookie() {
    let result = merge(vec![], &[
        "_gitlab_session=synthetic-cookie; Path=/; Secure; SameSite=Lax; Expires=Tue, 01 Jan 2030 00:00:00 GMT",
    ]).unwrap();
    assert_eq!(result[0].expires_unix, Some(1_893_456_000.0));
}

#[test]
fn deletions_may_omit_policy_flags_and_apply_only_to_the_matching_key() {
    let mut domain_cookie = original("_gitlab_session");
    domain_cookie.domain = ".gitlab.example.test".into();
    domain_cookie.host_only = false;
    for deletion in [
        "_gitlab_session=; Path=/; Max-Age=0; Expires=Tue, 01 Jan 2030 00:00:00 GMT",
        "_gitlab_session=; Path=/; Max-Age=-30",
        "_gitlab_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ] {
        let result = merge(
            vec![
                original("_gitlab_session"),
                domain_cookie.clone(),
                original("remember_user_token"),
            ],
            &[deletion],
        )
        .unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].domain, ".gitlab.example.test");
        assert_eq!(result[1].name, "remember_user_token");
    }
    assert!(merge(
        vec![original("_gitlab_session")],
        &["_gitlab_session=; Path=/; Max-Age=0"]
    )
    .unwrap()
    .is_empty());
}

#[test]
fn later_response_headers_win_and_deletion_can_be_followed_by_a_new_session() {
    let result = merge(
        vec![original("_gitlab_session")],
        &[
            "_gitlab_session=synthetic-first; Path=/; Secure; SameSite=Lax",
            "_gitlab_session=; Path=/; Max-Age=0",
            "_gitlab_session=synthetic-final; Path=/; Secure; HttpOnly; SameSite=Strict",
        ],
    )
    .unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].value.as_str(), "synthetic-final");
    assert_eq!(result[0].same_site.as_deref(), Some("Strict"));
}

#[test]
fn malformed_unrelated_cookie_headers_are_ignored_without_parsing_them() {
    let mut response = headers(&[
        "analytics-without-a-value",
        "other=synthetic-unrelated; Domain=evil.test; Path=/other; Partitioned",
    ]);
    response.append(SET_COOKIE, HeaderValue::from_bytes(b"other=\xff").unwrap());
    let result =
        merge_response_cookies(vec![original("_gitlab_session")], &response, &site(), NOW).unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].value.as_str(), "synthetic-original-cookie");
}

#[test]
fn active_auth_cookies_reject_unsupported_scope_policy_and_invalid_attributes_without_echoing_values(
) {
    for attributes in [
        "Path=/; SameSite=Lax",
        "Path=/; Secure",
        "Path=/; Secure; SameSite=invalid",
        "Path=/; Secure; SameSite=Lax; Partitioned",
        "Path=/; Secure; SameSite=Lax; Partitioned=false",
        "Secure; SameSite=Lax",
        "Path=/other; Secure; SameSite=Lax",
        "Path=/; Domain=.example.test; Secure; SameSite=Lax",
        "Path=/; Domain=sub.gitlab.example.test; Secure; SameSite=Lax",
        "Path=/; Domain=gitlab.example.test.evil.test; Secure; SameSite=Lax",
        "Path=/; Domain=..gitlab.example.test; Secure; SameSite=Lax",
        "Path=/; Domain=; Secure; SameSite=Lax",
        "Path=/; Domain; Secure; SameSite=Lax",
        "Path=/; Secure; SameSite=Lax; Max-Age=bad",
        "Path=/; Secure; SameSite=Lax; Max-Age=",
        "Path=/; Secure; SameSite=Lax; Max-Age=999999999999999999999999",
        "Path=/; Secure; SameSite=Lax; Expires=bad",
        "Path=/; Secure; SameSite=Lax; SameSite=invalid",
        "Path=/; Path=/other; Secure; SameSite=Lax",
    ] {
        let raw = format!("_gitlab_session={CANARY}; {attributes}");
        let error = merge(vec![original("_gitlab_session")], &[&raw]).unwrap_err();
        assert!(matches!(error, AppError::Security(_)));
        assert!(!error.to_string().contains(CANARY));
        assert!(!error.to_string().contains(attributes));
    }
}

#[test]
fn malformed_auth_cookie_values_are_rejected_with_static_errors() {
    for raw in [
        "_gitlab_session",
        "_gitlab_session=; Path=/; Secure; SameSite=Lax",
    ] {
        assert!(merge(vec![], &[raw]).is_err());
    }
    let mut response = HeaderMap::new();
    response.append(
        SET_COOKIE,
        HeaderValue::from_bytes(b"_gitlab_session=\xff; Path=/; Secure; SameSite=Lax").unwrap(),
    );
    assert!(merge_response_cookies(vec![], &response, &site(), NOW).is_err());
    for value in ["bad value", "bad,value", "bad\\value", "\"quoted\""] {
        let raw = format!("_gitlab_session={value}; Path=/; Secure; SameSite=Lax");
        assert!(merge(vec![], &[&raw]).is_err());
    }
}

#[test]
fn deletions_still_cannot_target_another_scope_or_a_partition() {
    for raw in [
        "_gitlab_session=; Path=/other; Max-Age=0",
        "_gitlab_session=; Max-Age=0",
        "_gitlab_session=; Path=/; Domain=evil.test; Max-Age=0",
        "_gitlab_session=; Path=/; Max-Age=0; Partitioned",
    ] {
        assert!(merge(vec![original("_gitlab_session")], &[raw]).is_err());
    }
}

#[test]
fn expired_originals_are_removed_if_the_system_prompt_outlived_them() {
    let mut expired = original("_gitlab_session");
    expired.expires_unix = Some(NOW - 1.0);
    let result = merge(vec![expired, original("remember_user_token")], &[]).unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].name, "remember_user_token");
}

#[test]
fn origins_times_and_resource_limits_are_checked_without_secret_diagnostics() {
    for invalid in [
        "http://gitlab.example.test",
        "https://name:secret@gitlab.example.test",
        "https://gitlab.example.test/subpath",
        "https://gitlab.example.test/?q=secret",
    ] {
        assert!(merge_response_cookies(
            vec![],
            &HeaderMap::new(),
            &Url::parse(invalid).unwrap(),
            NOW
        )
        .is_err());
    }
    for invalid in [f64::NAN, f64::INFINITY, -1.0, MAX_EXPIRATION] {
        assert!(merge_response_cookies(vec![], &HeaderMap::new(), &site(), invalid).is_err());
    }
    let too_many =
        vec!["_gitlab_session=synthetic-cookie; Path=/; Secure; SameSite=Lax"; MAX_COOKIES + 1];
    assert!(merge(vec![], &too_many).is_err());
    let large = format!(
        "_gitlab_session={}; Path=/; Secure; SameSite=Lax",
        "x".repeat(MAX_VALUE_BYTES + 1)
    );
    assert!(merge(vec![], &[&large]).is_err());
}

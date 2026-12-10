use super::*;

fn entries(root: &Path) -> Vec<Value> {
    std::fs::read_to_string(root.join("logs/review.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn review_attempts_persist_failure_and_success_without_result_payloads() {
    let dir = tempfile::tempdir().unwrap();
    let input: ReviewOperation = serde_json::from_value(json!({
        "operation": "diff_get", "args": {"connectionId":"site", "projectId":"42", "mergeRequestIid":"195",
        "metadataOnly":true,"selection":{"mode":"version","versionId":"44"}}
    })).unwrap();
    let attempt = Attempt::operation(dir.path(), &input).unwrap();
    assert_eq!(entries(dir.path())[0]["phase"], "started");
    attempt.finish(&Err::<(), _>("network error: connection refused"));
    let before_restart = entries(dir.path());
    assert_eq!(
        before_restart[0]["attemptId"],
        before_restart[1]["attemptId"]
    );
    assert_eq!(before_restart[1]["phase"], "failed");
    assert_eq!(before_restart[1]["context"]["number"], "195");
    assert_eq!(before_restart[1]["context"]["selection"]["versionId"], "44");
    assert_eq!(
        before_restart[1]["error"],
        "network error: connection refused"
    );
    assert!(before_restart[1]["elapsedMs"].is_number());
    // A later startup appends, rather than erasing the previous session's error.
    Attempt::start(dir.path(), "startup", json!({})).finish(&Ok::<_, String>("PRIVATE_RESULT"));
    let after_restart = entries(dir.path());
    assert_eq!(after_restart.len(), 4);
    assert_eq!(&after_restart[..2], &before_restart);
    assert!(!serde_json::to_string(&after_restart)
        .unwrap()
        .contains("PRIVATE_RESULT"));
    assert_eq!(after_restart[3]["phase"], "succeeded");
}

#[test]
fn fallback_context_omits_url_credentials_queries_and_fragments() {
    let dir = tempfile::tempdir().unwrap();
    let input: ReviewOperation = serde_json::from_value(json!({
        "operation":"web_panel_navigate", "args":{"connectionId":"site","pageId":"main",
        "url":"https://private:PRIVATE_PASSWORD@gitlab.example.test/team/repo/-/merge_requests/195/diffs?access_token=PRIVATE_TOKEN&diff_id=44#PRIVATE_FRAGMENT",
        "allowDiffNavigation":true}
    })).unwrap();
    Attempt::operation(dir.path(), &input)
        .unwrap()
        .finish(&Ok::<_, String>(()));
    let log = entries(dir.path());
    assert_eq!(
        log[0]["context"]["route"],
        "https://gitlab.example.test/team/repo/-/merge_requests/195/diffs"
    );
    assert_eq!(log[0]["context"]["bypassNativeDiff"], true);
    assert!(!serde_json::to_string(&log).unwrap().contains("PRIVATE_"));
    let login: ReviewOperation = serde_json::from_value(json!({
        "operation":"connection_save", "args":{"input":{"forge":"gitlab","displayName":"site",
        "baseUrl":"https://gitlab.example.test","token":"PRIVATE_TOKEN"}}
    }))
    .unwrap();
    assert!(Attempt::operation(dir.path(), &login).is_none());
}

#[test]
fn errors_redact_credentials_and_are_bounded() {
    for error in [
        "network error for https://private:PRIVATE_PASSWORD@example.test/a?token=PRIVATE_TOKEN#PRIVATE_FRAGMENT",
        "Authorization: Bearer PRIVATE_TOKEN\nconnection refused",
        "Cookie: _gitlab_session=PRIVATE_SESSION; remember_user_token=PRIVATE_TOKEN",
        "{\"Cookie\":\"PRIVATE_COOKIE\"}",
        "access_token=PRIVATE_TOKEN password='PRIVATE_PASSWORD' secret=PRIVATE_SECRET",
        "{\"refresh_token\":\"PRIVATE_TOKEN\"}",
        "_gitlab_session=PRIVATE_SESSION nonce=PRIVATE_NONCE code=PRIVATE_CODE state=PRIVATE_STATE",
        "Bearer PRIVATE_TOKEN Basic PRIVATE_TOKEN glpat-PRIVATE_TOKEN ghp_PRIVATE_TOKEN",
    ] {
        assert!(!safe_error(error).contains("PRIVATE_"), "{}", safe_error(error));
    }
    assert_eq!(safe_error(&"é".repeat(3000)).chars().count(), 2048);
}

#[tokio::test]
async fn failed_network_request_records_the_underlying_connection_cause() {
    let dir = tempfile::tempdir().unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let error = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap()
        .get(format!("http://{address}/?access_token=PRIVATE_TOKEN"))
        .send()
        .await
        .unwrap_err();
    let mut source = std::error::Error::source(&error).unwrap();
    while let Some(next) = source.source() {
        source = next;
    }
    let cause = source.to_string();
    Attempt::start(dir.path(), "merge_request_resolve", json!({}))
        .finish(&Err::<(), _>(crate::error::AppError::Network(error)));
    let log = entries(dir.path());
    assert!(log[1]["error"].as_str().unwrap().contains(&cause));
    assert!(!serde_json::to_string(&log)
        .unwrap()
        .contains("PRIVATE_TOKEN"));
}

#[test]
fn diagnostics_rotate_keep_previous_file_and_tolerate_unavailable_disk() {
    let dir = tempfile::tempdir().unwrap();
    for number in 0..190 {
        record(
            dir.path(),
            json!({"number":number,"padding":"x".repeat(6000)}),
        );
    }
    for name in ["review.jsonl", "review.1.jsonl"] {
        let path = dir.path().join("logs").join(name);
        assert!(std::fs::metadata(&path).unwrap().len() <= MAX_BYTES);
        for line in std::fs::read_to_string(path).unwrap().lines() {
            serde_json::from_str::<Value>(line).unwrap();
        }
    }
    assert_eq!(entries(dir.path()).last().unwrap()["number"], 189);
    let unavailable = dir.path().join("unavailable");
    std::fs::write(&unavailable, b"not a directory").unwrap();
    let result = Err::<(), _>("original failure");
    Attempt::start(&unavailable, "diff_get", json!({})).finish(&result);
    assert_eq!(result.unwrap_err(), "original failure");
}

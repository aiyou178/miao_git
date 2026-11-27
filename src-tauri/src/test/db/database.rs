use super::*;

fn connection(id: &str) -> Connection {
    Connection {
        id: id.into(),
        display_name: "Test GitLab".into(),
        base_url: "https://gitlab.example.test".into(),
        api_base_url: "https://gitlab.example.test/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "unverified".into(),
        enabled: true,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
        has_token: false,
    }
}

#[test]
fn sqlite_reopen_preserves_browser_identity_and_viewed_state() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("miaogit.sqlite");
    {
        let db = Database::open(&path).unwrap();
        db.gitlab_connection_upsert(&connection("site")).unwrap();
        db.gitlab_web_panel_url_set("site", "tab", "https://gitlab.example.test/group/project")
            .unwrap();
        db.gitlab_viewed_file_set("site", 1, 2, "version", "src/lib.rs", true)
            .unwrap();
    }
    let db = Database::open(&path).unwrap();
    assert_eq!(
        db.gitlab_connection_get("site").unwrap().base_url,
        "https://gitlab.example.test"
    );
    assert_eq!(
        db.gitlab_web_panel_url("site", "tab").unwrap().as_deref(),
        Some("https://gitlab.example.test/group/project")
    );
    assert_eq!(
        db.gitlab_viewed_file_list("site", 1, 2, "version").unwrap(),
        vec!["src/lib.rs"]
    );
    let names: Vec<String> = db
        .connection
        .lock()
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(
        names.iter().all(|n| n == "app_metadata"
            || n.starts_with("gitlab_")
            || n.starts_with("review_")
            || n == "forge_connections"),
        "{names:?}"
    );
}

#[test]
fn interrupted_comment_is_ambiguous_and_never_automatically_resent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("miaogit.sqlite");
    {
        let db = Database::open(&path).unwrap();
        db.gitlab_outbox_prepare(
            "send-1", "site", 42, 7, None, "Review", None, None, "digest",
        )
        .unwrap();
    }
    let db = Database::open(&path).unwrap();
    let outbox = db.gitlab_outbox_list("site", 42, 7).unwrap();
    assert_eq!(outbox.len(), 1);
    assert_eq!(outbox[0].state, "ambiguous");
    assert!(db
        .gitlab_outbox_prepare("send-2", "site", 42, 7, None, "Review", None, None, "digest")
        .is_err());
    db.gitlab_outbox_reconcile_marker("send-1", "discussion", Some(10))
        .unwrap();
    assert_eq!(
        db.gitlab_outbox_list("site", 42, 7).unwrap()[0].state,
        "synced"
    );
    assert!(db
        .gitlab_outbox_prepare("send-3", "site", 42, 7, None, "Review", None, None, "digest")
        .is_err());
}

#[test]
fn deleting_connection_clears_only_its_saved_review_state() {
    let db = Database::in_memory().unwrap();
    for id in ["a", "b"] {
        db.gitlab_connection_upsert(&connection(id)).unwrap();
        db.gitlab_viewed_file_set(id, 1, 2, "version", "file", true)
            .unwrap();
    }
    db.gitlab_connection_delete("a", None).unwrap();
    assert!(db
        .gitlab_viewed_file_list("a", 1, 2, "version")
        .unwrap()
        .is_empty());
    assert_eq!(
        db.gitlab_viewed_file_list("b", 1, 2, "version").unwrap(),
        vec!["file"]
    );
    assert_eq!(db.gitlab_connection_list().unwrap().len(), 1);
}

#[test]
fn sqlite_preserves_remote_timestamp_strings() {
    let db = Database::in_memory().unwrap();
    db.gitlab_poll_cursor_success("cursor", "2026-11-13T01:02:03.456Z")
        .unwrap();
    assert_eq!(
        db.gitlab_poll_cursor("cursor").unwrap().as_deref(),
        Some("2026-11-13T01:02:03.456Z")
    );
}

use super::*;
use crate::test_support::connection;
#[test]
fn migrates_legacy_connections_and_preserves_their_ids_and_credential_mode() {
    let mut raw = rusqlite::Connection::open_in_memory().unwrap();
    raw.execute_batch(include_str!("../fixtures/schema-v1.sql"))
        .unwrap();
    raw.execute("INSERT INTO gitlab_connections(id,display_name,base_url,api_base_url,normalized_origin) VALUES ('original','GitLab','https://example.test','https://example.test/api/v4/','https://example.test')",[]).unwrap();
    raw.pragma_update(None, "user_version", 1).unwrap();
    migrate(&mut raw).unwrap();
    let db = Database::initialize(raw).unwrap();
    let item = db.forge_connection("original").unwrap();
    assert_eq!(item.forge, ForgeKind::Gitlab);
    assert_eq!(item.auth_method, "legacy");
    assert_eq!(item.connection.id, "original");
    assert_eq!(db.gitlab_connection_get("original").unwrap().id, "original");
}
#[test]
fn viewed_files_and_favorites_accept_opaque_repository_ids_and_isolate_accounts() {
    let db = Database::in_memory().unwrap();
    for id in ["one", "two"] {
        db.forge_connection_save(&connection(id, ForgeKind::Github, "https://github.com"))
            .unwrap();
    }
    db.review_viewed_set("one", "owner/repo", "42", "snapshot", "README.md", true)
        .unwrap();
    assert_eq!(
        db.review_viewed("one", "owner/repo", "42", "snapshot")
            .unwrap(),
        vec!["README.md"]
    );
    assert!(db
        .review_viewed("two", "owner/repo", "42", "snapshot")
        .unwrap()
        .is_empty());
    db.review_favorite_set("one", "owner/repo", "Repo", true)
        .unwrap();
    assert_eq!(db.review_favorites("one").unwrap().len(), 1);
    db.forge_connection_delete("one").unwrap();
    assert!(db.review_favorites("one").unwrap().is_empty());
    assert!(db.forge_connection("two").is_ok());
}
#[test]
fn observed_snapshots_keep_one_current_revision_even_when_a_head_is_restored() {
    let db = Database::in_memory().unwrap();
    let version = |id: &str, head: char| ReviewDiffVersionSummary {
        id: id.into(),
        base_commit_sha: "a".repeat(40),
        start_commit_sha: "b".repeat(40),
        head_commit_sha: head.to_string().repeat(40),
        created_at: Some("first-observed".into()),
        state: Some("observed".into()),
        real_size: Some("1".into()),
        patch_id_sha: None,
        commit_count: None,
        current: true,
    };
    db.review_snapshot_put("site", "owner/repo", "7", "one", &version("one", 'c'))
        .unwrap();
    db.review_snapshot_put("site", "owner/repo", "7", "two", &version("two", 'd'))
        .unwrap();
    let mut restored = version("one", 'c');
    restored.created_at = Some("revisited".into());
    db.review_snapshot_put("site", "owner/repo", "7", "one", &restored)
        .unwrap();
    let versions = db.review_snapshots("site", "owner/repo", "7").unwrap();
    assert_eq!(versions.len(), 2);
    let current: Vec<_> = versions.iter().filter(|v| v.current).collect();
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].id, "one");
    assert_eq!(current[0].created_at.as_deref(), Some("first-observed"));
}
#[test]
fn batched_snapshots_persist_all_versions_and_update_current_in_one_transaction() {
    let db = Database::in_memory().unwrap();
    let version =
        |id: &str, head: char, created_at: &str, current: bool| ReviewDiffVersionSummary {
            id: id.into(),
            base_commit_sha: "a".repeat(40),
            start_commit_sha: "b".repeat(40),
            head_commit_sha: head.to_string().repeat(40),
            created_at: Some(created_at.into()),
            state: Some("collected".into()),
            real_size: Some("10".into()),
            patch_id_sha: None,
            commit_count: None,
            current,
        };
    db.review_snapshots_put_batch(
        "site",
        "42",
        "7",
        &[
            version("v2", 'd', "first-v2", true),
            version("v1", 'c', "first-v1", false),
        ],
    )
    .unwrap();
    let initial = db.review_snapshots("site", "42", "7").unwrap();
    assert_eq!(initial.len(), 2);
    assert_eq!(
        initial
            .iter()
            .filter(|v| v.current)
            .map(|v| v.id.as_str())
            .collect::<Vec<_>>(),
        vec!["v2"]
    );

    db.review_snapshots_put_batch(
        "site",
        "42",
        "7",
        &[
            version("v3", 'e', "first-v3", true),
            version("v2", 'd', "overwritten-v2", false),
            version("v1", 'c', "overwritten-v1", false),
        ],
    )
    .unwrap();
    let updated = db.review_snapshots("site", "42", "7").unwrap();
    assert_eq!(updated.len(), 3);
    assert_eq!(
        updated
            .iter()
            .filter(|v| v.current)
            .map(|v| v.id.as_str())
            .collect::<Vec<_>>(),
        vec!["v3"]
    );
    let v2 = updated.iter().find(|v| v.id == "v2").unwrap();
    assert_eq!(v2.created_at.as_deref(), Some("first-v2"));

    db.review_snapshots_put_batch("site", "42", "7", &[])
        .unwrap();
    assert_eq!(db.review_snapshots("site", "42", "7").unwrap().len(), 3);
}
#[test]
fn ambiguous_outbox_is_never_automatically_resubmitted() {
    let db = Database::in_memory().unwrap();
    let item = ReviewOutboxItem {
        id: "one".into(),
        connection_id: "site".into(),
        project_id: "owner/repo".into(),
        merge_request_iid: "1".into(),
        parent_discussion_id: None,
        body: "comment".into(),
        position: None,
        state: "sending".into(),
        attempt_count: 0,
        remote_discussion_id: None,
        remote_note_id: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    db.review_outbox_start(&item, "digest").unwrap();
    assert!(db.review_outbox_start(&item, "digest").is_err());
    let rows = db.review_outbox("site", "owner/repo", "1").unwrap();
    assert_eq!(rows.len(), 1);
}
#[test]
fn disk_upgrade_creates_a_consistent_backup_before_migration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("miaogit.sqlite");
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.execute_batch(include_str!("../fixtures/schema-v1.sql"))
        .unwrap();
    raw.pragma_update(None, "user_version", 1).unwrap();
    drop(raw);
    let db = Database::open(&path).unwrap();
    assert!(db.forge_connections().unwrap().is_empty());
    let backup = path.with_extension("pre-forge-v1.sqlite");
    assert!(backup.exists());
    let saved = rusqlite::Connection::open(backup).unwrap();
    assert_eq!(
        saved
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn migration_copies_ambiguous_sends_and_viewed_state_without_changing_keys() {
    let mut raw = rusqlite::Connection::open_in_memory().unwrap();
    raw.execute_batch(include_str!("../fixtures/schema-v1.sql"))
        .unwrap();
    raw.pragma_update(None, "user_version", 1).unwrap();
    raw.execute_batch("INSERT INTO gitlab_comment_outbox(id,connection_id,target_project_id,merge_request_iid,body_markdown,content_digest,state) VALUES ('send','site',42,7,'body','digest','sending');INSERT INTO gitlab_mr_viewed_files(connection_id,target_project_id,merge_request_iid,version_id,path) VALUES ('site',42,7,'version','README.md');").unwrap();
    raw.execute("INSERT INTO gitlab_mr_versions(connection_id,target_project_id,merge_request_iid,version_id,base_sha,start_sha,head_sha,source_kind,completeness) VALUES ('site',42,7,99,?1,?2,?3,'local_git','complete')",params!["a".repeat(40),"b".repeat(40),"c".repeat(40)]).unwrap();
    migrate(&mut raw).unwrap();
    let db = Database::initialize(raw).unwrap();
    let outbox = db.review_outbox("site", "42", "7").unwrap();
    assert_eq!(outbox[0].id, "send");
    assert_eq!(outbox[0].state, "ambiguous");
    let versions = db.review_snapshots("site", "42", "7").unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].id, "99");
    assert_eq!(versions[0].head_commit_sha, "c".repeat(40));
    assert_eq!(
        db.review_viewed("site", "42", "7", "version").unwrap(),
        vec!["README.md"]
    );
}
#[test]
fn migration_rolls_back_new_tables_and_version_when_old_data_is_corrupt() {
    let mut raw = rusqlite::Connection::open_in_memory().unwrap();
    raw.execute_batch(include_str!("../fixtures/schema-v1.sql"))
        .unwrap();
    raw.pragma_update(None, "user_version", 1).unwrap();
    raw.execute("INSERT INTO gitlab_comment_outbox(id,connection_id,target_project_id,merge_request_iid,body_markdown,position_json,content_digest,state) VALUES ('send','site',42,7,'body','invalid-json','digest','sending')",[]).unwrap();
    assert!(migrate(&mut raw).is_err());
    assert_eq!(
        raw.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    let count: i64 = raw
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='forge_connections'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(
        raw.query_row(
            "SELECT state FROM gitlab_comment_outbox WHERE id='send'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "sending"
    );
}

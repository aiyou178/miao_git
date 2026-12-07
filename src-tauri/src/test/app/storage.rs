use super::*;

#[tokio::test]
async fn shutdown_always_finishes_even_when_cleanup_panics_or_stalls() {
    assert_eq!(
        bounded_shutdown(async {}, Duration::from_secs(1)).await,
        ShutdownOutcome::Completed
    );
    assert_eq!(
        bounded_shutdown(
            async { panic!("synthetic cleanup failure") },
            Duration::from_secs(1)
        )
        .await,
        ShutdownOutcome::Panicked
    );
    assert_eq!(
        bounded_shutdown(std::future::pending(), Duration::from_millis(5)).await,
        ShutdownOutcome::TimedOut
    );
}

fn database(root: &Path, profile: &str) -> (PathBuf, Connection) {
    database_for_origin(root, profile, "a")
}

fn database_for_origin(root: &Path, profile: &str, origin: &str) -> (PathBuf, Connection) {
    let path = root
        .join("WebsiteDataStore")
        .join(profile)
        .join("Origins/a")
        .join(origin)
        .join("LocalStorage/localstorage.sqlite3");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = Connection::open(&path).unwrap();
    connection.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
         CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB);
         INSERT INTO ItemTable VALUES ('draft', 'keep my unsent draft'), ('session', 'synthetic-session'), ('cache', zeroblob(65536));",
    ).unwrap();
    (path, connection)
}

#[test]
fn busy_reader_preserves_data_then_retries_and_reclaims_wal() {
    let root = tempfile::tempdir().unwrap();
    let profile = uuid::Uuid::new_v4().to_string();
    let (path, writer) = database(root.path(), &profile);
    let reader = Connection::open(&path).unwrap();
    reader
        .execute_batch("BEGIN; SELECT * FROM ItemTable")
        .unwrap();
    for _ in 0..320 {
        writer
            .execute(
                "UPDATE ItemTable SET value=randomblob(65536) WHERE key='cache'",
                [],
            )
            .unwrap();
    }
    let before = file_bytes(&sidecar(&path, "-wal"));
    assert!((CHECKPOINT_BYTES + 1..=PROFILE_WAL_BYTES).contains(&before));
    let blocked = scan(root.path(), false);
    assert!(blocked.complete);
    assert_eq!(blocked.files.len(), 1);
    assert_eq!(blocked.files[0].checkpoint, Checkpoint::Busy);
    assert!(rotation_candidates(&blocked, &paused_profiles(&blocked.files)).is_empty());
    assert!(file_bytes(&sidecar(&path, "-wal")) >= before);
    let latest: Vec<u8> = writer
        .query_row("SELECT value FROM ItemTable WHERE key='cache'", [], |row| {
            row.get(0)
        })
        .unwrap();
    drop(reader);
    let retried = scan(root.path(), false);
    assert_eq!(retried.files[0].checkpoint, Checkpoint::Truncated);
    assert_eq!(retried.total_wal_bytes, 0);
    assert!(retried.reclaimed_bytes >= before);
    assert_eq!(
        writer
            .query_row::<String, _, _>("SELECT value FROM ItemTable WHERE key='draft'", [], |row| {
                row.get(0)
            })
            .unwrap(),
        "keep my unsent draft"
    );
    assert_eq!(
        writer
            .query_row::<String, _, _>(
                "SELECT value FROM ItemTable WHERE key='session'",
                [],
                |row| row.get(0)
            )
            .unwrap(),
        "synthetic-session"
    );
    assert_eq!(
        writer
            .query_row::<Vec<u8>, _, _>(
                "SELECT value FROM ItemTable WHERE key='cache'",
                [],
                |row| row.get(0)
            )
            .unwrap(),
        latest
    );
    writer
        .execute(
            "UPDATE ItemTable SET value='after checkpoint' WHERE key='draft'",
            [],
        )
        .unwrap();
    assert_eq!(scan(root.path(), true).total_wal_bytes, 0);
}

#[test]
fn detects_aggregate_profile_pressure_not_only_one_database() {
    let make = |profile: &str, bytes| WalFile {
        profile: profile.into(),
        database_bytes: 4096,
        wal_bytes_before: bytes,
        wal_bytes: bytes,
        checkpoint: Checkpoint::Busy,
    };
    let snapshot = Snapshot {
        files: vec![
            make("one", PROFILE_WAL_BYTES - 4096),
            make("one", 8192),
            make("two", 8192),
        ],
        complete: true,
        ..Default::default()
    };
    let paused = paused_profiles(&snapshot.files);
    assert_eq!(paused, HashSet::from(["one".into()]));
    assert_eq!(rotation_candidates(&snapshot, &paused), paused);
}

#[test]
fn checkpoints_smaller_wals_before_rotating_an_over_budget_profile() {
    let root = tempfile::tempdir().unwrap();
    let profile = uuid::Uuid::new_v4().to_string();
    let mut writers = Vec::new();
    for origin in ["a", "b", "c", "d", "e"] {
        let (path, writer) = database_for_origin(root.path(), &profile, origin);
        writer
            .execute(
                "UPDATE ItemTable SET value=zeroblob(14 * 1024 * 1024) WHERE key='cache'",
                [],
            )
            .unwrap();
        assert!(file_bytes(&sidecar(&path, "-wal")) < CHECKPOINT_BYTES);
        writers.push(writer);
    }

    let snapshot = scan(root.path(), false);
    assert_eq!(snapshot.files.len(), writers.len());
    assert!(snapshot.reclaimed_bytes > PROFILE_WAL_BYTES);
    assert_eq!(snapshot.total_wal_bytes, 0);
    assert!(rotation_candidates(&snapshot, &paused_profiles(&snapshot.files)).is_empty());
}

#[test]
fn rotation_waits_for_requests_and_backs_off_without_losing_other_profiles() {
    let now = Instant::now();
    let mut state = State::default();
    state.rotation_needed = HashSet::from(["busy-profile".into(), "orphan-profile".into()]);
    state
        .webviews
        .insert("page-one".into(), ("busy-profile".into(), None));
    state
        .webviews
        .insert("page-two".into(), ("busy-profile".into(), None));
    state
        .webviews
        .insert("other".into(), ("other-profile".into(), None));
    state.operations.insert("busy-profile".into(), 1);
    assert!(
        state.begin_rotation(now).is_none(),
        "never interrupt an in-flight comment"
    );
    state.operations.clear();
    let (profile, labels) = state.begin_rotation(now).unwrap();
    assert_eq!(profile, "busy-profile");
    assert_eq!(
        labels.into_iter().collect::<HashSet<_>>(),
        HashSet::from(["page-one".into(), "page-two".into()])
    );
    assert!(state
        .begin_rotation(now + ROTATION_PROBE_INTERVAL)
        .is_none());
    state.rotating.clear();
    state.rotation_needed.insert("other-profile".into());
    let (other, _) = state.begin_rotation(now + ROTATION_PROBE_INTERVAL).unwrap();
    assert_eq!(other, "other-profile");
    state.rotating.clear();
    assert!(state
        .begin_rotation(now + ROTATION_COOLDOWN - Duration::from_secs(1))
        .is_none());
    let later = now + ROTATION_COOLDOWN;
    assert_eq!(state.begin_rotation(later).unwrap().0, "busy-profile");
    state.defer_rotation("busy-profile", later);
    state.rotating.clear();
    state.rotation_needed.remove("other-profile");
    assert!(state
        .begin_rotation(later + ROTATION_PROBE_INTERVAL - Duration::from_secs(1))
        .is_none());
    assert_eq!(
        state
            .begin_rotation(later + ROTATION_PROBE_INTERVAL)
            .unwrap()
            .0,
        "busy-profile"
    );
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn navigation_waits_for_document_restore_and_resumes_under_write_pressure() {
    let budget = Arc::new(StorageBudget {
        root: None,
        report: PathBuf::new(),
        state: Mutex::new(State::default()),
        ready: tokio::sync::watch::channel(true).0,
        rotation_finished: tokio::sync::Notify::new(),
        stopping: AtomicBool::new(false),
        exit_ready: AtomicBool::new(false),
        maintenance: Mutex::new(()),
    });
    {
        let mut state = budget.state.lock();
        state.paused.insert("site".into());
        state.rotating.insert("site".into());
        state.cycling_pages.insert("page".into());
    }
    let navigation = budget.wait_operation("site");
    tokio::pin!(navigation);
    assert!(futures_util::poll!(navigation.as_mut()).is_pending());
    assert!(budget.try_operation("other").is_some());
    budget.finish_rotation("site", &["page".into()]);
    let lease = tokio::time::timeout(Duration::from_secs(1), navigation)
        .await
        .unwrap()
        .unwrap();
    {
        let state = budget.state.lock();
        assert!(state.write_paused("site"));
        assert!(!state.cycling_pages.contains("page"));
        assert_eq!(state.operations.get("site"), Some(&1));
    }
    drop(lease);
    assert!(!budget.state.lock().operations.contains_key("site"));
}

#[test]
fn rotation_requires_a_busy_website_wal_and_measured_write_pressure() {
    let make = |profile: &str, size, checkpoint| WalFile {
        profile: profile.into(),
        database_bytes: 4096,
        wal_bytes_before: size,
        wal_bytes: size,
        checkpoint,
    };
    let snapshot = Snapshot {
        complete: true,
        files: vec![
            make("under-budget", CHECKPOINT_BYTES + 1, Checkpoint::Busy),
            make("default", PROFILE_WAL_BYTES + 1, Checkpoint::Busy),
            make("website", PROFILE_WAL_BYTES + 1, Checkpoint::Busy),
            make("unreadable", PROFILE_WAL_BYTES + 1, Checkpoint::Failed),
            make("healthy", 0, Checkpoint::Truncated),
        ],
        total_wal_bytes: 3 * (PROFILE_WAL_BYTES + 1) + CHECKPOINT_BYTES + 1,
        ..Default::default()
    };
    assert_eq!(
        rotation_candidates(&snapshot, &paused_profiles(&snapshot.files)),
        HashSet::from(["website".into()])
    );
    assert!(snapshot.checkpoint_complete(Some("healthy")));
    assert!(!snapshot.checkpoint_complete(None));
    let incomplete = Snapshot {
        files: vec![make("under-budget", CHECKPOINT_BYTES + 1, Checkpoint::Busy)],
        total_wal_bytes: CHECKPOINT_BYTES + 1,
        ..Default::default()
    };
    assert!(!incomplete.complete);
    assert!(rotation_candidates(&incomplete, &paused_profiles(&incomplete.files)).is_empty());

    let share = 55 * 1024 * 1024;
    let total_pressure = Snapshot {
        complete: true,
        files: vec![
            make("default", share, Checkpoint::Busy),
            make("blocked", share, Checkpoint::Busy),
            make("other-one", share, Checkpoint::Failed),
            make("other-two", share, Checkpoint::Failed),
            make("other-three", share, Checkpoint::Failed),
        ],
        total_wal_bytes: 5 * share,
        ..Default::default()
    };
    let paused = paused_profiles(&total_pressure.files);
    assert!(paused.is_empty());
    assert_eq!(
        rotation_candidates(&total_pressure, &paused),
        HashSet::from(["blocked".into()])
    );
}

#[test]
fn only_accepts_owned_localstorage_layouts() {
    let root = Path::new("/owned/webkit");
    let profile = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        local_storage_profile(
            root,
            &root.join(format!(
                "WebsiteDataStore/{profile}/Origins/a/a/LocalStorage/localstorage.sqlite3"
            ))
        ),
        Some(profile)
    );
    assert_eq!(
        local_storage_profile(
            root,
            &root.join("WebsiteData/Default/a/a/LocalStorage/localstorage.sqlite3")
        ),
        Some("default".into())
    );
    for path in [
        "/other/WebsiteData/Default/a/LocalStorage/localstorage.sqlite3",
        "/owned/webkit/WebsiteDataStore/not-a-uuid/Origins/a/LocalStorage/localstorage.sqlite3",
        "/owned/webkit/WebsiteData/Default/a/IndexedDB/localstorage.sqlite3",
        "/owned/webkit/WebsiteData/../LocalStorage/localstorage.sqlite3",
        "/owned/webkit/WebsiteData/Default/a/LocalStorage/cookies.sqlite",
    ] {
        assert!(
            local_storage_profile(root, Path::new(path)).is_none(),
            "{path}"
        );
    }
}

#[cfg(unix)]
#[test]
fn skips_symlink_profiles_and_refuses_sidecar_symlinks() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let profile = uuid::Uuid::new_v4().to_string();
    let (path, writer) = database(outside.path(), &profile);
    std::fs::create_dir(root.path().join("WebsiteDataStore")).unwrap();
    symlink(
        outside.path().join("WebsiteDataStore").join(&profile),
        root.path().join("WebsiteDataStore").join(&profile),
    )
    .unwrap();
    let before = file_bytes(&sidecar(&path, "-wal"));
    assert!(scan(root.path(), true).files.is_empty());
    assert_eq!(file_bytes(&sidecar(&path, "-wal")), before);
    drop(writer);
    let target = outside.path().join("unrelated");
    std::fs::write(&target, "keep").unwrap();
    symlink(&target, sidecar(&path, "-wal")).unwrap();
    assert_eq!(checkpoint(&path), Checkpoint::Failed);
    assert_eq!(std::fs::read_to_string(target).unwrap(), "keep");
}

#[test]
fn scan_and_diagnostic_output_are_bounded_and_ignore_other_databases() {
    let root = tempfile::tempdir().unwrap();
    for _ in 0..=MAX_DATABASES {
        let (_, connection) = database(root.path(), &uuid::Uuid::new_v4().to_string());
        drop(connection);
    }
    let snapshot = scan(root.path(), true);
    assert!(!snapshot.complete);
    assert_eq!(snapshot.files.len(), MAX_DATABASES);
    let json = serde_json::to_string(&snapshot).unwrap();
    assert!(json.len() < 64 * 1024);
    assert!(!json.contains("keep my unsent draft"));
    let report = root.path().join("health.json");
    write_report(&report, &snapshot).unwrap();
    write_report(&report, &snapshot).unwrap();
    assert_eq!(std::fs::read_to_string(report).unwrap(), json);
}

#[test]
fn app_database_checkpoint_preserves_committed_state() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("miaogit.sqlite");
    let db = Database::open(&path).unwrap();
    let inspect = Connection::open(&path).unwrap();
    inspect
        .execute(
            "INSERT INTO app_metadata(key,value,updated_at) VALUES('storage-test','keep','now')",
            [],
        )
        .unwrap();
    db.maintain_wal();
    assert_eq!(file_bytes(&sidecar(&path, "-wal")), 0);
    assert_eq!(
        inspect
            .query_row::<String, _, _>(
                "SELECT value FROM app_metadata WHERE key='storage-test'",
                [],
                |row| row.get(0)
            )
            .unwrap(),
        "keep"
    );
}

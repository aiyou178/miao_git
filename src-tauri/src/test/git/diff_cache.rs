use super::*;
use crate::error::AppError;
use std::sync::atomic::{AtomicUsize, Ordering};

#[tokio::test]
async fn coalesces_concurrent_reads_and_persists_across_instances() {
    let directory = tempfile::tempdir().unwrap();
    let cache = DiffCache::default();
    let calls = AtomicUsize::new(0);
    let compute = || async {
        calls.fetch_add(1, Ordering::SeqCst);
        tokio::task::yield_now().await;
        Ok("actual patch".to_owned())
    };
    let key = serde_json::json!(["patch", "base", "head", "file.rs", 3]);
    let (first, second) = tokio::join!(
        cache.get_or_try_init(directory.path(), key.clone(), compute),
        cache.get_or_try_init(directory.path(), key.clone(), compute),
    );
    assert_eq!(first.unwrap(), "actual patch");
    assert_eq!(second.unwrap(), "actual patch");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let restarted = DiffCache::default();
    assert_eq!(
        restarted
            .get_or_try_init(directory.path(), key, compute)
            .await
            .unwrap(),
        "actual patch"
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn recovers_from_corruption_and_never_caches_errors() {
    let directory = tempfile::tempdir().unwrap();
    let cache = DiffCache::default();
    let key = serde_json::json!(["patch", "base", "head"]);
    let failed: AppResult<String> = cache
        .get_or_try_init(directory.path(), key.clone(), || async {
            Err(AppError::Runtime("transient failure".into()))
        })
        .await;
    assert!(failed.is_err());
    let expected = cache
        .get_or_try_init(directory.path(), key.clone(), || async {
            Ok("recovered".to_owned())
        })
        .await
        .unwrap();
    assert_eq!(expected, "recovered");
    let entry = std::fs::read_dir(directory.path().join("miaogit-diffs-v1"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    std::fs::write(entry, b"incomplete JSON").unwrap();
    let recovered = cache
        .get_or_try_init(directory.path(), key, || async {
            Ok("recomputed".to_owned())
        })
        .await
        .unwrap();
    assert_eq!(recovered, "recomputed");

    let blocked = directory.path().join("not-a-directory");
    std::fs::write(&blocked, "file").unwrap();
    let result = cache
        .get_or_try_init(&blocked, serde_json::json!("key"), || async {
            Ok("works without cache".to_owned())
        })
        .await
        .unwrap();
    assert_eq!(result, "works without cache");
}

#[test]
fn evicts_older_entries_to_keep_the_disk_budget() {
    let directory = tempfile::tempdir().unwrap();
    for (name, age) in [("old.json", 1), ("recent.json", 2)] {
        let path = directory.path().join(name);
        std::fs::write(&path, b"0123456789").unwrap();
        std::fs::File::open(path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(age))
            .unwrap();
    }
    prune(directory.path(), 10).unwrap();
    assert!(!directory.path().join("old.json").exists());
    assert!(directory.path().join("recent.json").exists());
}
#[tokio::test]
async fn separate_adapters_share_repository_locks_and_gc_respects_active_reads() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("repo.git");
    let a = DiffCache::default();
    let b = DiffCache::default();
    let guard = a.lock(&path).await;
    assert!(b.busy(&path));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(20), b.lock(&path))
            .await
            .is_err()
    );
    drop(guard);
    assert!(!b.busy(&path));
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), b.lock(&path))
            .await
            .is_ok()
    );
}

#[test]
fn memory_cache_serves_hits_detects_external_writes_and_invalidates_by_prefix() {
    let directory = tempfile::tempdir().unwrap();
    let repo_a = directory.path().join("repo-a.git");
    let repo_b = directory.path().join("repo-b.git");
    std::fs::create_dir_all(&repo_a).unwrap();
    std::fs::create_dir_all(&repo_b).unwrap();
    let cache = DiffCache::default();
    let key = serde_json::json!(["patch", "base", "head", "a.rs"]);

    cache.put(&repo_a, key.clone(), &"initial-a".to_owned());
    cache.put(&repo_b, key.clone(), &"initial-b".to_owned());
    assert_eq!(
        cache.get::<String>(&repo_a, key.clone()).as_deref(),
        Some("initial-a")
    );

    let path_a = entry_path(&repo_a, &key);
    let path_b = entry_path(&repo_b, &key);
    assert!(MEMORY_CACHE.lock().entries.contains_key(&path_a));
    assert!(MEMORY_CACHE.lock().entries.contains_key(&path_b));

    std::fs::write(&path_a, serde_json::to_vec("externally-updated-a").unwrap()).unwrap();
    assert_eq!(
        cache.get::<String>(&repo_a, key.clone()).as_deref(),
        Some("externally-updated-a")
    );

    cache.invalidate_prefix(&repo_a);
    assert!(!MEMORY_CACHE.lock().entries.contains_key(&path_a));
    assert!(MEMORY_CACHE.lock().entries.contains_key(&path_b));
}

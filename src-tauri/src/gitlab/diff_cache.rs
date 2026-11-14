use std::{
    collections::HashMap,
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
    time::SystemTime,
};

use parking_lot::Mutex;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::error::AppResult;

const MAX_ENTRY_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Default)]
pub(super) struct DiffCache {
    locks: Arc<Mutex<HashMap<PathBuf, Weak<AsyncMutex<()>>>>>,
}

impl DiffCache {
    pub(super) async fn lock(&self, path: &Path) -> OwnedMutexGuard<()> {
        let lock = {
            let mut locks = self.locks.lock();
            locks.retain(|_, value| value.strong_count() > 0);
            let lock = locks.get(path).and_then(Weak::upgrade).unwrap_or_default();
            locks.insert(path.to_owned(), Arc::downgrade(&lock));
            lock
        };
        lock.lock_owned().await
    }

    pub(super) async fn get_or_try_init<T, F, Fut>(
        &self,
        repository: &Path,
        key: Value,
        compute: F,
    ) -> AppResult<T>
    where
        T: Serialize + DeserializeOwned,
        F: FnOnce() -> Fut,
        Fut: Future<Output = AppResult<T>>,
    {
        // Test repositories may have a worktree; app repositories are bare.
        let git_dir = if repository.join(".git").is_dir() {
            repository.join(".git")
        } else {
            repository.to_owned()
        };
        let directory = git_dir.join("miaogit-diffs-v1");
        let digest = Sha256::digest(key.to_string().as_bytes());
        let path = directory.join(format!("{digest:x}.json"));
        let _guard = self.lock(&path).await;
        if let Some(value) = read(&path) {
            return Ok(value);
        }
        let value = compute().await?;
        // The cache is disposable: a full disk or corrupt entry must not
        // prevent a valid diff from being displayed.
        if let Ok(bytes) = serde_json::to_vec(&value) {
            if bytes.len() as u64 <= MAX_ENTRY_BYTES {
                let _ = write(&directory, &path, &bytes);
            }
        }
        Ok(value)
    }
}

fn read<T: DeserializeOwned>(path: &Path) -> Option<T> {
    if std::fs::metadata(path).ok()?.len() > MAX_ENTRY_BYTES {
        return None;
    }
    let value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(value)
}

fn write(directory: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(bytes)?;
    temporary.persist(path)?;
    prune(directory, MAX_CACHE_BYTES)
}

fn prune(directory: &Path, limit: u64) -> std::io::Result<()> {
    let mut entries = Vec::new();
    let mut total = 0_u64;
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        if entry
            .path()
            .extension()
            .is_none_or(|extension| extension != "json")
        {
            continue;
        }
        let metadata = entry.metadata()?;
        total = total.saturating_add(metadata.len());
        entries.push((metadata.modified()?, entry.path(), metadata.len()));
    }
    entries.sort_by_key(|entry| entry.0);
    for (_, path, size) in entries {
        if total <= limit {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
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
}

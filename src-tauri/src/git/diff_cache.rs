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

#[derive(Clone)]
pub(crate) struct DiffCache {
    locks: Arc<Mutex<HashMap<PathBuf, Weak<AsyncMutex<()>>>>>,
}

impl Default for DiffCache {
    fn default() -> Self {
        static LOCKS: std::sync::LazyLock<Arc<Mutex<HashMap<PathBuf, Weak<AsyncMutex<()>>>>>> =
            std::sync::LazyLock::new(Default::default);
        Self {
            locks: LOCKS.clone(),
        }
    }
}
impl DiffCache {
    pub(crate) fn get<T: DeserializeOwned>(&self, repository: &Path, key: Value) -> Option<T> {
        read(&entry_path(repository, &key))
    }
    pub(crate) fn busy(&self, repository: &Path) -> bool {
        self.locks.lock().iter().any(|(path, weak)| {
            path.starts_with(repository)
                && weak.upgrade().is_some_and(|lock| lock.try_lock().is_err())
        })
    }

    pub(crate) async fn lock(&self, path: &Path) -> OwnedMutexGuard<()> {
        let lock = {
            let mut locks = self.locks.lock();
            locks.retain(|_, value| value.strong_count() > 0);
            let lock = locks.get(path).and_then(Weak::upgrade).unwrap_or_default();
            locks.insert(path.to_owned(), Arc::downgrade(&lock));
            lock
        };
        lock.lock_owned().await
    }

    pub(crate) async fn get_or_try_init<T, F, Fut>(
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
        let path = entry_path(repository, &key);
        let directory = path.parent().expect("cache entry has a directory");
        let _guard = self.lock(&path).await;
        if let Some(value) = read(&path) {
            return Ok(value);
        }
        let value = compute().await?;
        // The cache is disposable: a full disk or corrupt entry must not
        // prevent a valid diff from being displayed.
        if let Ok(bytes) = serde_json::to_vec(&value) {
            if bytes.len() as u64 <= MAX_ENTRY_BYTES {
                let _ = write(directory, &path, &bytes);
            }
        }
        Ok(value)
    }
}

fn entry_path(repository: &Path, key: &Value) -> PathBuf {
    // Test repositories may have a worktree; app repositories are bare.
    let git_dir = if repository.join(".git").is_dir() {
        repository.join(".git")
    } else {
        repository.to_owned()
    };
    let digest = Sha256::digest(key.to_string().as_bytes());
    git_dir
        .join("miaogit-diffs-v1")
        .join(format!("{digest:x}.json"))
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
#[path = "../test/git/diff_cache.rs"]
mod tests;

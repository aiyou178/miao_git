use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Weak},
    time::{Duration, SystemTime},
};

use parking_lot::Mutex;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::error::AppResult;

const MAX_ENTRY_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_MEMORY_BYTES: usize = 32 * 1024 * 1024;
const TOUCH_INTERVAL: Duration = Duration::from_secs(10 * 60);
const PRUNE_EVERY_WRITES: usize = 64;
const PRUNE_EVERY_BYTES: u64 = 4 * 1024 * 1024;

struct MemoryEntry {
    len: u64,
    modified: Option<SystemTime>,
    bytes: Arc<[u8]>,
    seq: u64,
}

#[derive(Default)]
struct MemoryCache {
    entries: HashMap<PathBuf, MemoryEntry>,
    order: BTreeMap<u64, PathBuf>,
    bytes: usize,
    seq: u64,
}

impl MemoryCache {
    fn get(&mut self, path: &Path, len: u64, modified: Option<SystemTime>) -> Option<Arc<[u8]>> {
        let matched = self
            .entries
            .get(path)
            .is_some_and(|entry| entry.len == len && entry.modified == modified);
        if !matched {
            self.remove(path);
            return None;
        }
        self.seq = self.seq.wrapping_add(1);
        let next_seq = self.seq;
        let entry = self.entries.get_mut(path)?;
        self.order.remove(&entry.seq);
        entry.seq = next_seq;
        self.order.insert(next_seq, path.to_owned());
        Some(entry.bytes.clone())
    }

    fn insert(&mut self, path: PathBuf, len: u64, modified: Option<SystemTime>, bytes: Arc<[u8]>) {
        if bytes.len() > MAX_MEMORY_BYTES {
            return;
        }
        self.remove(&path);
        while self.bytes.saturating_add(bytes.len()) > MAX_MEMORY_BYTES {
            let Some((&oldest_seq, oldest_path)) = self.order.iter().next() else {
                break;
            };
            let oldest_path = oldest_path.clone();
            self.order.remove(&oldest_seq);
            if let Some(removed) = self.entries.remove(&oldest_path) {
                self.bytes = self.bytes.saturating_sub(removed.bytes.len());
            }
        }
        self.seq = self.seq.wrapping_add(1);
        let seq = self.seq;
        self.bytes = self.bytes.saturating_add(bytes.len());
        self.order.insert(seq, path.clone());
        self.entries.insert(
            path,
            MemoryEntry {
                len,
                modified,
                bytes,
                seq,
            },
        );
    }

    fn remove(&mut self, path: &Path) {
        if let Some(removed) = self.entries.remove(path) {
            self.order.remove(&removed.seq);
            self.bytes = self.bytes.saturating_sub(removed.bytes.len());
        }
    }

    fn remove_prefix(&mut self, prefix: &Path) {
        let keys: Vec<PathBuf> = self
            .entries
            .keys()
            .filter(|path| path.starts_with(prefix))
            .cloned()
            .collect();
        for key in keys {
            self.remove(&key);
        }
    }
}

#[derive(Default)]
struct PruneTracker {
    pending: HashMap<PathBuf, (usize, u64)>,
    in_flight: HashSet<PathBuf>,
}

static MEMORY_CACHE: LazyLock<Mutex<MemoryCache>> = LazyLock::new(Default::default);
static PRUNE_TRACKER: LazyLock<Mutex<PruneTracker>> = LazyLock::new(Default::default);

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
    pub(crate) fn put<T: Serialize>(&self, repository: &Path, key: Value, value: &T) {
        let path = entry_path(repository, &key);
        let Some(directory) = path.parent() else {
            return;
        };
        if let Ok(bytes) = serde_json::to_vec(value) {
            if bytes.len() as u64 <= MAX_ENTRY_BYTES {
                let _ = write(directory, &path, &bytes);
            }
        }
    }
    pub(crate) fn invalidate_prefix(&self, prefix: &Path) {
        MEMORY_CACHE.lock().remove_prefix(prefix);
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
    let metadata = std::fs::metadata(path).ok()?;
    let len = metadata.len();
    if len > MAX_ENTRY_BYTES {
        return None;
    }
    let mut modified = metadata.modified().ok();
    if let Some(cached) = MEMORY_CACHE.lock().get(path, len, modified) {
        if let Ok(value) = serde_json::from_slice(&cached) {
            return Some(value);
        }
        MEMORY_CACHE.lock().remove(path);
    }
    let raw = std::fs::read(path).ok()?;
    let value = serde_json::from_slice(&raw).ok()?;
    let should_touch = modified.is_none_or(|stamp| {
        SystemTime::now().duration_since(stamp).unwrap_or_default() >= TOUCH_INTERVAL
    });
    if should_touch {
        if let Ok(file) = std::fs::File::open(path) {
            if file.set_modified(SystemTime::now()).is_ok() {
                modified = std::fs::metadata(path)
                    .ok()
                    .and_then(|meta| meta.modified().ok());
            }
        }
    }
    MEMORY_CACHE
        .lock()
        .insert(path.to_owned(), len, modified, Arc::from(raw));
    Some(value)
}

fn write(directory: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(bytes)?;
    temporary.persist(path)?;
    if let Ok(metadata) = std::fs::metadata(path) {
        MEMORY_CACHE.lock().insert(
            path.to_owned(),
            metadata.len(),
            metadata.modified().ok(),
            Arc::from(bytes),
        );
    }
    schedule_prune(directory, bytes.len() as u64);
    Ok(())
}

fn schedule_prune(directory: &Path, written: u64) {
    let dir = {
        let mut tracker = PRUNE_TRACKER.lock();
        let busy = tracker.in_flight.contains(directory);
        let should_prune = {
            let entry = tracker
                .pending
                .entry(directory.to_owned())
                .or_insert((0, 0));
            entry.0 = entry.0.saturating_add(1);
            entry.1 = entry.1.saturating_add(written);
            if !busy && (entry.0 >= PRUNE_EVERY_WRITES || entry.1 >= PRUNE_EVERY_BYTES) {
                *entry = (0, 0);
                true
            } else {
                false
            }
        };
        if should_prune {
            tracker.in_flight.insert(directory.to_owned());
            Some(directory.to_owned())
        } else {
            None
        }
    };
    let Some(dir) = dir else {
        return;
    };
    let task = move || {
        let _ = prune(&dir, MAX_CACHE_BYTES);
        PRUNE_TRACKER.lock().in_flight.remove(&dir);
    };
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn_blocking(task);
    } else {
        std::thread::spawn(task);
    }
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
        if std::fs::remove_file(&path).is_ok() {
            MEMORY_CACHE.lock().remove(&path);
            total = total.saturating_sub(size);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../test/git/diff_cache.rs"]
mod tests;

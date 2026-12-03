//! Bounded, content-free diagnostics for distinguishing fetch and compute latency.
use std::{io::Write, path::Path};

const MAX_BYTES: u64 = 128 * 1024;
static WRITE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

pub(crate) fn record(repository: &Path, mut value: serde_json::Value) {
    let _guard = WRITE.lock();
    let directory = repository.join("miaogit-diffs-v1");
    if std::fs::create_dir_all(&directory).is_err() {
        return;
    }
    let path = directory.join("timings.jsonl");
    value["at"] = serde_json::json!(chrono::Utc::now().to_rfc3339());
    let Ok(mut bytes) = serde_json::to_vec(&value) else {
        return;
    };
    bytes.push(b'\n');
    if bytes.len() as u64 > MAX_BYTES {
        return;
    }
    let rotate = std::fs::metadata(&path)
        .is_ok_and(|meta| meta.len().saturating_add(bytes.len() as u64) > MAX_BYTES);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(!rotate)
        .truncate(rotate)
        .open(path)
    {
        let _ = file.write_all(&bytes);
    }
}

#[cfg(test)]
#[path = "../test/git/timing.rs"]
mod tests;

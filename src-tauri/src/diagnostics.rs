//! Native review diagnostics, retained independently of disposable Git caches.
use crate::forge::commands::ReviewOperation;
use regex::Regex;
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Instant,
};

const MAX_BYTES: u64 = 512 * 1024;
static SESSION: LazyLock<String> = LazyLock::new(|| uuid::Uuid::new_v4().to_string());
static WRITE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

pub(crate) struct Attempt {
    root: PathBuf,
    entry: Value,
    started: Instant,
}
impl Attempt {
    pub(crate) fn start(root: &Path, operation: &str, context: Value) -> Self {
        let entry = json!({"sessionId": *SESSION, "attemptId": uuid::Uuid::new_v4().to_string(),
            "operation": operation, "context": context});
        let attempt = Self {
            root: root.to_owned(),
            entry,
            started: Instant::now(),
        };
        let mut entry = attempt.entry.clone();
        entry["phase"] = json!("started");
        record(root, entry);
        attempt
    }
    pub(crate) fn operation(root: &Path, input: &ReviewOperation) -> Option<Self> {
        use ReviewOperation::*;
        // Never serialize a whole command: other operations contain credentials
        // or user content. Only record the small review/navigation contract.
        let (name, context) = match input {
            MergeRequestResolve {
                connection_id,
                reference,
            } => (
                "merge_request_resolve",
                json!({"connectionId": connection_id, "route": route(reference)}),
            ),
            DiffGet {
                connection_id,
                project_id,
                merge_request_iid,
                selection,
                metadata_only,
            } => (
                "diff_get",
                json!({"connectionId": connection_id, "projectId": project_id, "number": merge_request_iid, "selection": selection, "metadataOnly": metadata_only}),
            ),
            CommitDiffGet {
                connection_id,
                url,
                ignore_whitespace,
                metadata_only,
            } => (
                "commit_diff_get",
                json!({"connectionId": connection_id, "route": route(url), "ignoreWhitespace": ignore_whitespace, "metadataOnly": metadata_only}),
            ),
            WebPanelShow {
                connection_id,
                page_id,
                initial_url,
                ..
            } => (
                "web_panel_show",
                json!({"connectionId": connection_id, "pageId": page_id, "route": initial_url.as_deref().and_then(route)}),
            ),
            WebPanelHide {
                connection_id,
                page_id,
            } => (
                "web_panel_hide",
                json!({"connectionId": connection_id, "pageId": page_id}),
            ),
            WebPanelNavigate {
                connection_id,
                page_id,
                url,
                allow_diff_navigation,
                return_from_diff,
            } => (
                "web_panel_navigate",
                json!({"connectionId": connection_id, "pageId": page_id, "route": route(url), "bypassNativeDiff": allow_diff_navigation, "returnFromDiff": return_from_diff}),
            ),
            WebPanelReload {
                connection_id,
                page_id,
            } => (
                "web_panel_reload",
                json!({"connectionId": connection_id, "pageId": page_id}),
            ),
            _ => return None,
        };
        Some(Self::start(root, name, context))
    }
    pub(crate) fn finish<T, E: std::fmt::Display>(mut self, result: &Result<T, E>) {
        self.entry["phase"] = json!(if result.is_ok() {
            "succeeded"
        } else {
            "failed"
        });
        self.entry["elapsedMs"] = json!(self.started.elapsed().as_millis());
        if let Err(error) = result {
            self.entry["error"] = json!(safe_error(&error.to_string()));
        }
        record(&self.root, self.entry);
    }
}

fn route(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    matches!(url.scheme(), "http" | "https")
        .then(|| format!("{}{}", url.origin().ascii_serialization(), url.path()))
}

fn safe_error(value: &str) -> String {
    static URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"https?://[^\s<>"']+"#).unwrap());
    static HEADERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?im)\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=][^\r\n]*"#,
        )
        .unwrap()
    });
    static SECRETS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)(?:\b(?:bearer|basic)\s+[^\s,;"']+|["']?\b(?:[a-z_]*token|_gitlab_session|password|secret|code|state|nonce)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)|\b(?:glpat-|gh[pousr]_)[a-z0-9_-]+)"#).unwrap()
    });
    let value = URL.replace_all(value, "[url]");
    let value = HEADERS.replace_all(&value, "[redacted header]");
    SECRETS
        .replace_all(&value, "[redacted]")
        .chars()
        .take(2048)
        .collect()
}

pub(crate) fn record(root: &Path, mut entry: Value) {
    let _guard = WRITE.lock();
    let directory = root.join("logs");
    let mut write = || -> std::io::Result<()> {
        std::fs::create_dir_all(&directory)?;
        let path = directory.join("review.jsonl");
        entry["at"] = json!(chrono::Utc::now().to_rfc3339());
        let mut bytes = serde_json::to_vec(&entry)?;
        bytes.push(b'\n');
        if bytes.len() as u64 > MAX_BYTES {
            return Ok(());
        }
        if std::fs::metadata(&path).is_ok_and(|m| m.len() + bytes.len() as u64 > MAX_BYTES) {
            std::fs::rename(&path, directory.join("review.1.jsonl"))?;
        }
        let mut options = std::fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(path)?;
        file.write_all(&bytes)?;
        file.sync_data()
    };
    // A diagnostic write failure must not change navigation or mask its error.
    let _ = write();
}

#[cfg(test)]
#[path = "test/diagnostics.rs"]
mod tests;

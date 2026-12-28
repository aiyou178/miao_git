use crate::error::{AppError, AppResult};
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, OnceLock},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};

// Bound local CPU/process work across tabs. Network fetches use repository locks.
static WORKERS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(4));
static GIT_BIN: OnceLock<PathBuf> = OnceLock::new();
static KNOWN_COMMITS: LazyLock<Mutex<HashMap<PathBuf, HashSet<String>>>> =
    LazyLock::new(Default::default);
const MAX_KNOWN_COMMIT_REPOS: usize = 128;
const MAX_KNOWN_COMMITS_PER_REPO: usize = 4096;

pub(crate) fn git_binary() -> AppResult<&'static Path> {
    if let Some(path) = GIT_BIN.get() {
        return Ok(path.as_path());
    }
    let found = which::which("git")
        .map_err(|_| AppError::Runtime("Git executable is unavailable".into()))?;
    let _ = GIT_BIN.set(found);
    Ok(GIT_BIN.get().expect("git binary initialized").as_path())
}

pub(crate) fn invalidate_known_commits(path: &Path) {
    KNOWN_COMMITS
        .lock()
        .retain(|repo, _| !repo.starts_with(path));
}

pub(crate) async fn contains_commits(path: &Path, shas: &[&str]) -> bool {
    if !path.join("HEAD").is_file() && !path.join(".git").join("HEAD").is_file() {
        invalidate_known_commits(path);
        return false;
    }
    let missing: Vec<&str> = {
        let cache = KNOWN_COMMITS.lock();
        let known = cache.get(path);
        let mut seen = HashSet::with_capacity(shas.len());
        shas.iter()
            .copied()
            .filter(|sha| seen.insert(*sha) && !known.is_some_and(|set| set.contains(*sha)))
            .collect()
    };
    if missing.is_empty() {
        return true;
    }
    let Ok(_permit) = WORKERS.acquire().await else {
        return false;
    };
    let Ok(git) = git_binary() else {
        return false;
    };
    let mut command = Command::new(git);
    command
        .args(["cat-file", "--batch-check=%(objecttype)"])
        .current_dir(path)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let run = async {
        let mut child = command.spawn()?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Runtime("Git stdin unavailable".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Runtime("Git output unavailable".into()))?;
        let mut payload = String::with_capacity(missing.len() * 52);
        for sha in &missing {
            payload.push_str(sha);
            payload.push_str("^{commit}\n");
        }
        let write_in = async move {
            stdin.write_all(payload.as_bytes()).await?;
            stdin.shutdown().await?;
            Ok::<_, AppError>(())
        };
        let ((), out, status) = tokio::try_join!(write_in, bounded(stdout, 64 * 1024), async {
            child.wait().await.map_err(AppError::from)
        })?;
        Ok::<_, AppError>((out, status.success()))
    };
    let Ok(Ok((out, success))) = tokio::time::timeout(Duration::from_secs(30), run).await else {
        return false;
    };
    if !success {
        return false;
    }
    let text = String::from_utf8_lossy(&out);
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let mut all_present = lines.len() == missing.len();
    let mut found = Vec::new();
    for (sha, line) in missing.iter().zip(lines.iter()) {
        if *line == "commit" {
            found.push((*sha).to_owned());
        } else {
            all_present = false;
        }
    }
    if !found.is_empty() {
        let mut cache = KNOWN_COMMITS.lock();
        if !cache.contains_key(path) && cache.len() >= MAX_KNOWN_COMMIT_REPOS {
            if let Some(evict) = cache.keys().next().cloned() {
                cache.remove(&evict);
            }
        }
        let set = cache.entry(path.to_owned()).or_default();
        if set.len() + found.len() > MAX_KNOWN_COMMITS_PER_REPO {
            set.clear();
        }
        set.extend(found);
    }
    all_present
}

pub(crate) async fn output(path: &Path, args: &[&str], header: Option<&str>) -> AppResult<Vec<u8>> {
    output_with_limit(path, args, header, 8 * 1024 * 1024).await
}

pub(crate) async fn output_with_limit(
    path: &Path,
    args: &[&str],
    header: Option<&str>,
    limit: usize,
) -> AppResult<Vec<u8>> {
    let _permit = if args.first() == Some(&"fetch") {
        None
    } else {
        Some(
            WORKERS
                .acquire()
                .await
                .map_err(|_| AppError::Runtime("Git worker is unavailable".into()))?,
        )
    };
    let started = std::time::Instant::now();
    let git = git_binary()?;
    let mut command = Command::new(git);
    command
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_CONFIG_COUNT", "2")
        .env("GIT_CONFIG_KEY_0", "credential.helper")
        .env("GIT_CONFIG_VALUE_0", "")
        .env("GIT_CONFIG_KEY_1", "http.followRedirects")
        .env("GIT_CONFIG_VALUE_1", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(header) = header {
        command
            .env("GIT_CONFIG_COUNT", "3")
            .env("GIT_CONFIG_KEY_2", "http.extraHeader")
            .env("GIT_CONFIG_VALUE_2", header);
    }
    if path.exists() {
        command.current_dir(path);
    }
    let run = async {
        let mut child = command.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Runtime("Git output unavailable".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::Runtime("Git error output unavailable".into()))?;
        let (out, err, status) =
            tokio::try_join!(bounded(stdout, limit), bounded(stderr, 16 * 1024), async {
                child.wait().await.map_err(AppError::from)
            })?;
        if !status.success() {
            let detail = if header.is_some() {
                "Git operation failed; check repository access and authorization".to_owned()
            } else {
                String::from_utf8_lossy(&err).chars().take(1000).collect()
            };
            return Err(AppError::Runtime(detail));
        }
        Ok(out)
    };
    let result = tokio::time::timeout(Duration::from_secs(120), run)
        .await
        .map_err(|_| AppError::Runtime("Git operation timed out".into()))?;
    let stage = if args.contains(&"--raw") || args.contains(&"--name-status") {
        "catalog"
    } else if args.contains(&"--numstat") {
        "statistics"
    } else if args.first() == Some(&"diff") {
        "patch"
    } else {
        "objects"
    };
    if args.first() == Some(&"diff") {
        super::timing::record(
            path,
            serde_json::json!({
                "stage": stage, "elapsedMs": started.elapsed().as_millis(),
                "ok": result.is_ok(), "bytes": result.as_ref().map_or(0, Vec::len),
            }),
        );
    }
    result
}

async fn bounded(
    mut stream: impl tokio::io::AsyncRead + Unpin,
    limit: usize,
) -> AppResult<Vec<u8>> {
    let mut data = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(data);
        }
        if data.len() + n > limit {
            return Err(AppError::Runtime(
                "Git output exceeds the safety limit".into(),
            ));
        }
        data.extend_from_slice(&chunk[..n]);
    }
}

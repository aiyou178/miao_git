use crate::error::{AppError, AppResult};
use std::{path::Path, process::Stdio, sync::LazyLock, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore};

// Bound local CPU/process work across tabs. Network fetches use repository locks.
static WORKERS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(4));

pub(crate) async fn output(path: &Path, args: &[&str], header: Option<&str>) -> AppResult<Vec<u8>> {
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
    let git = which::which("git")
        .map_err(|_| AppError::Runtime("Git executable is unavailable".into()))?;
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
        let (out, err, status) = tokio::try_join!(
            bounded(stdout, 8 * 1024 * 1024),
            bounded(stderr, 16 * 1024),
            async { child.wait().await.map_err(AppError::from) }
        )?;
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

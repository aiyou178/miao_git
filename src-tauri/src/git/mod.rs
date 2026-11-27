pub(crate) mod diff_cache;
pub(crate) mod metadata;
use crate::{
    crypto::SecretStore,
    error::{AppError, AppResult},
    forge::{oauth::OAuthManager, types::*},
    models::*,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use diff_cache::DiffCache;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};
use url::Url;

#[derive(Clone)]
pub struct GitEngine {
    root: PathBuf,
    secrets: Arc<dyn SecretStore>,
    oauth: Arc<OAuthManager>,
    cache: DiffCache,
}
#[derive(Clone)]
pub struct FetchSpec {
    pub repository: RepositoryRef,
    pub target_branch: String,
    pub head_ref: String,
    pub refs: DiffRefs,
}
impl GitEngine {
    pub fn new(root: PathBuf, secrets: Arc<dyn SecretStore>, oauth: Arc<OAuthManager>) -> Self {
        Self {
            root,
            secrets,
            oauth,
            cache: DiffCache::default(),
        }
    }
    pub fn path(&self, connection: &ForgeConnection, repo: &str) -> PathBuf {
        let name =
            if connection.forge == ForgeKind::Gitlab && repo.bytes().all(|b| b.is_ascii_digit()) {
                repo.to_owned()
            } else {
                format!("{:x}", Sha256::digest(repo.as_bytes()))
            };
        self.root
            .join(connection.forge.as_str())
            .join(&connection.connection.id)
            .join(format!("{name}.git"))
    }
    pub fn remove_connection(&self, connection: &ForgeConnection) -> AppResult<()> {
        let id = &connection.connection.id;
        if id.is_empty()
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(AppError::Security(
                "Invalid connection cache identifier".into(),
            ));
        }
        let path = self.root.join(connection.forge.as_str()).join(id);
        if path.exists() {
            std::fs::remove_dir_all(path)?;
        }
        Ok(())
    }
    async fn output(&self, path: &Path, args: &[&str], header: Option<&str>) -> AppResult<Vec<u8>> {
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
        tokio::time::timeout(Duration::from_secs(120), run)
            .await
            .map_err(|_| AppError::Runtime("Git operation timed out".into()))?
    }
    pub async fn contains(&self, path: &Path, refs: &DiffRefs) -> bool {
        for sha in [&refs.base_sha, &refs.head_sha] {
            if self
                .output(
                    path,
                    &["cat-file", "-e", &format!("{sha}^{{commit}}")],
                    None,
                )
                .await
                .is_err()
            {
                return false;
            }
        }
        true
    }
    pub async fn ensure(
        &self,
        connection: &ForgeConnection,
        spec: &FetchSpec,
    ) -> AppResult<PathBuf> {
        validate_sha(&spec.refs.base_sha)?;
        validate_sha(&spec.refs.start_sha)?;
        validate_sha(&spec.refs.head_sha)?;
        validate_branch(&spec.target_branch)?;
        let path = self.path(connection, &spec.repository.id);
        let _guard = self.cache.lock(&path).await;
        if path.join("HEAD").exists() && self.contains(&path, &spec.refs).await {
            return Ok(path);
        }
        if !path.join("HEAD").exists() {
            std::fs::create_dir_all(&path)?;
            self.output(&path, &["init", "--bare"], None).await?;
        }
        let base = Url::parse(&connection.connection.base_url)?;
        let remote = Url::parse(&spec.repository.clone_url)?;
        if remote.scheme() != "https"
            || remote.origin() != base.origin()
            || !remote.username().is_empty()
            || remote.password().is_some()
            || remote.query().is_some()
            || !remote.path().starts_with(base.path().trim_end_matches('/'))
        {
            return Err(AppError::Security(
                "Repository clone URL is outside this connection".into(),
            ));
        }
        let token = if connection.auth_method == "oauth" {
            Some(self.oauth.token(&connection.connection.id).await?)
        } else {
            self.secrets
                .get(&format!("gitlab:{}:access-token", connection.connection.id))?
        };
        let header = token.as_ref().map(|t| {
            format!(
                "Authorization: Basic {}",
                STANDARD.encode(format!("oauth2:{}", t.as_str()))
            )
        });
        let target = format!("+refs/heads/{}:refs/miaogit/target", spec.target_branch);
        let head = format!("+{}:refs/miaogit/head", spec.head_ref);
        if !spec.head_ref.starts_with("refs/") || spec.head_ref.contains([' ', ':', '\n', '\\']) {
            return Err(AppError::Security("Invalid review ref".into()));
        }
        for depth in ["256", "4096"] {
            self.output(
                &path,
                &[
                    "fetch",
                    "--force",
                    "--no-tags",
                    "--depth",
                    depth,
                    remote.as_str(),
                    &target,
                    &head,
                ],
                header.as_deref(),
            )
            .await?;
            if self.contains(&path, &spec.refs).await {
                self.prune(&path)?;
                return Ok(path);
            }
        }
        // A force push can remove an old ref. Fetch only the exact pinned objects.
        for sha in [
            &spec.refs.base_sha,
            &spec.refs.start_sha,
            &spec.refs.head_sha,
        ] {
            self.output(
                &path,
                &["fetch", "--no-tags", "--depth=1", remote.as_str(), sha],
                header.as_deref(),
            )
            .await?;
        }
        if !self.contains(&path, &spec.refs).await {
            return Err(AppError::Runtime(
                "The displayed revision is no longer available".into(),
            ));
        }
        self.prune(&path)?;
        Ok(path)
    }
    pub async fn files(
        &self,
        path: &Path,
        refs: &DiffRefs,
        ignore: bool,
    ) -> AppResult<Vec<DiffFile>> {
        self.cache
            .get_or_try_init(
                path,
                json!(["files", refs.base_sha, refs.head_sha, ignore]),
                || async {
                    let mut args = vec![
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--find-renames",
                        "--name-status",
                        "-z",
                    ];
                    if ignore {
                        args.push("--ignore-all-space");
                    }
                    args.extend([refs.base_sha.as_str(), refs.head_sha.as_str(), "--"]);
                    let mut files =
                        metadata::parse_name_status(&self.output(path, &args, None).await?)?;
                    let mut args = vec![
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--find-renames",
                        "--numstat",
                        "-z",
                    ];
                    if ignore {
                        args.push("--ignore-all-space");
                    }
                    args.extend([refs.base_sha.as_str(), refs.head_sha.as_str(), "--"]);
                    metadata::apply_numstat(&mut files, &self.output(path, &args, None).await?)?;
                    Ok(files)
                },
            )
            .await
    }
    pub async fn patch(
        &self,
        path: &Path,
        refs: &DiffRefs,
        old: &str,
        new: &str,
        context: Option<u32>,
        ignore: bool,
    ) -> AppResult<String> {
        validate_path(old)?;
        validate_path(new)?;
        let context = context.unwrap_or(3);
        if context > 10000 {
            return Err(AppError::InvalidInput(
                "Context cannot exceed 10000 lines".into(),
            ));
        }
        self.cache
            .get_or_try_init(
                path,
                json!([
                    "patch",
                    refs.base_sha,
                    refs.head_sha,
                    old,
                    new,
                    context,
                    ignore
                ]),
                || async {
                    let unified = format!("--unified={context}");
                    let old = format!(" :(literal){old}").trim_start().to_owned();
                    let new = format!(" :(literal){new}").trim_start().to_owned();
                    let mut args = vec![
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--find-renames",
                        unified.as_str(),
                    ];
                    if ignore {
                        args.push("--ignore-all-space");
                    }
                    args.extend([
                        refs.base_sha.as_str(),
                        refs.head_sha.as_str(),
                        "--",
                        &old,
                        &new,
                    ]);
                    let bytes = self.output(path, &args, None).await?;
                    if bytes.len() > 2 * 1024 * 1024 {
                        return Err(AppError::InvalidInput(
                            "Patch exceeds the 2 MiB preview limit".into(),
                        ));
                    }
                    String::from_utf8(bytes)
                        .map_err(|_| AppError::InvalidInput("Patch is not UTF-8".into()))
                },
            )
            .await
    }
    async fn blob(
        &self,
        path: &Path,
        sha: &str,
        file: &str,
        limit: usize,
    ) -> AppResult<Option<Vec<u8>>> {
        validate_sha(sha)?;
        validate_path(file)?;
        let literal = format!(":(literal){file}");
        let entry = self
            .output(
                path,
                &["ls-tree", "-z", "--full-tree", sha, "--", &literal],
                None,
            )
            .await?;
        if entry.is_empty() {
            return Ok(None);
        }
        let head = std::str::from_utf8(entry.split(|b| *b == b'\t').next().unwrap_or_default())
            .map_err(|_| AppError::Runtime("Invalid tree entry".into()))?;
        let fields: Vec<_> = head.split_whitespace().collect();
        if fields.len() != 3 || !matches!(fields[0], "100644" | "100755") || fields[1] != "blob" {
            return Err(AppError::InvalidInput(
                "Only regular files can be previewed".into(),
            ));
        }
        let size = self
            .output(path, &["cat-file", "-s", fields[2]], None)
            .await?;
        let size = String::from_utf8_lossy(&size)
            .trim()
            .parse::<usize>()
            .map_err(|_| AppError::Runtime("Invalid blob size".into()))?;
        if size > limit {
            return Err(AppError::InvalidInput(
                "File exceeds the preview limit".into(),
            ));
        }
        Ok(Some(
            self.output(path, &["cat-file", "blob", fields[2]], None)
                .await?,
        ))
    }
    pub async fn markdown(
        &self,
        path: &Path,
        refs: &DiffRefs,
        old: &str,
        new: &str,
    ) -> AppResult<MarkdownDiff> {
        self.cache
            .get_or_try_init(
                path,
                json!(["markdown-v2", refs.base_sha, refs.head_sha, old, new]),
                || async {
                    let (before, after) = tokio::try_join!(
                        self.blob(path, &refs.base_sha, old, 1024 * 1024),
                        self.blob(path, &refs.head_sha, new, 1024 * 1024)
                    )?;
                    if before.is_none() && after.is_none() {
                        return Err(AppError::NotFound("Markdown file".into()));
                    }
                    let before = String::from_utf8(before.unwrap_or_default())
                        .map_err(|_| AppError::InvalidInput("Markdown is not UTF-8".into()))?;
                    let after = String::from_utf8(after.unwrap_or_default())
                        .map_err(|_| AppError::InvalidInput("Markdown is not UTF-8".into()))?;
                    let patch = self.patch(path, refs, old, new, Some(0), false).await?;
                    use crate::review::markdown::WORKERS;
                    let permit =
                        WORKERS.clone().acquire_owned().await.map_err(|_| {
                            AppError::Runtime("Markdown worker is unavailable".into())
                        })?;
                    tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        crate::review::markdown::prepare_markdown(&before, &after, &patch)
                    })
                    .await
                    .map_err(|_| AppError::Runtime("Markdown preparation failed".into()))?
                },
            )
            .await
    }
    pub async fn image(
        &self,
        path: &Path,
        refs: &DiffRefs,
        file: &str,
        side: &str,
    ) -> AppResult<ReviewDiffBlob> {
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Invalid diff side".into()));
        }
        self.cache
            .get_or_try_init(
                path,
                json!(["image", refs.base_sha, refs.head_sha, file, side]),
                || async {
                    let bytes = self
                        .blob(
                            path,
                            if side == "old" {
                                &refs.base_sha
                            } else {
                                &refs.head_sha
                            },
                            file,
                            8 * 1024 * 1024,
                        )
                        .await?
                        .ok_or_else(|| AppError::NotFound("Image".into()))?;
                    let media = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                        "image/png"
                    } else if bytes.starts_with(b"\xff\xd8\xff") {
                        "image/jpeg"
                    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
                        "image/gif"
                    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
                        "image/webp"
                    } else {
                        return Err(AppError::InvalidInput("Unsupported image format".into()));
                    };
                    Ok(ReviewDiffBlob {
                        side: side.into(),
                        path: file.into(),
                        media_type: media.into(),
                        size: bytes.len() as u64,
                        data_url: format!("data:{media};base64,{}", STANDARD.encode(&bytes)),
                    })
                },
            )
            .await
    }
    pub async fn commit_refs(&self, path: &Path, sha: &str) -> AppResult<DiffRefs> {
        validate_sha(sha)?;
        let output = self
            .output(path, &["rev-list", "--parents", "-n", "1", sha], None)
            .await?;
        let text = String::from_utf8_lossy(&output);
        let fields: Vec<_> = text.split_whitespace().collect();
        let head = fields
            .first()
            .ok_or_else(|| AppError::NotFound("Commit".into()))?
            .to_string();
        let base = if let Some(parent) = fields.get(1) {
            parent.to_string()
        } else {
            let bytes = self
                .output(path, &["hash-object", "-t", "tree", "-w", "--stdin"], None)
                .await?;
            String::from_utf8_lossy(&bytes).trim().to_owned()
        };
        Ok(DiffRefs {
            base_sha: base.clone(),
            start_sha: base,
            head_sha: head,
        })
    }
    fn prune(&self, keep: &Path) -> AppResult<()> {
        fn size(p: &Path) -> u64 {
            std::fs::read_dir(p)
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| {
                    let p = e.path();
                    if p.is_dir() {
                        size(&p)
                    } else {
                        e.metadata().map_or(0, |m| m.len())
                    }
                })
                .sum()
        }
        let mut entries = Vec::new();
        for kind in ["gitlab", "github"] {
            let dir = self.root.join(kind);
            if !dir.exists() {
                continue;
            }
            for owner in std::fs::read_dir(dir)?.flatten() {
                if !owner.path().is_dir() {
                    continue;
                }
                for repo in std::fs::read_dir(owner.path())?.flatten() {
                    let p = repo.path();
                    if p.is_dir() {
                        let m = repo.metadata()?;
                        entries.push((m.modified().ok(), p.clone(), size(&p)));
                    }
                }
            }
        }
        let mut total: u64 = entries.iter().map(|e| e.2).sum();
        entries.sort_by_key(|e| e.0);
        for (_, path, bytes) in entries {
            if total <= 5 * 1024 * 1024 * 1024 {
                break;
            }
            if path != keep && !self.cache.busy(&path) && std::fs::remove_dir_all(path).is_ok() {
                total = total.saturating_sub(bytes);
            }
        }
        Ok(())
    }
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
            break;
        }
        if data.len() + n > limit {
            return Err(AppError::Runtime(
                "Git output exceeds its size limit".into(),
            ));
        }
        data.extend_from_slice(&chunk[..n]);
    }
    Ok(data)
}
pub fn validate_sha(sha: &str) -> AppResult<()> {
    if !(40..=64).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::InvalidInput("Invalid commit SHA".into()));
    }
    Ok(())
}
pub fn validate_path(path: &str) -> AppResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains(['\0', '\\'])
        || path.split('/').any(|p| p == "..")
    {
        return Err(AppError::InvalidInput(
            "Invalid repository file path".into(),
        ));
    }
    Ok(())
}
pub fn validate_branch(branch: &str) -> AppResult<()> {
    if branch.is_empty()
        || branch.starts_with('-')
        || branch.contains(['\0', '\n', ' ', ':', '\\'])
        || branch.contains("..")
    {
        return Err(AppError::InvalidInput("Invalid branch".into()));
    }
    Ok(())
}
#[cfg(test)]
#[path = "../test/git/engine.rs"]
mod tests;

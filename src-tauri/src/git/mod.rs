pub(crate) mod catalog;
pub(crate) mod diff_cache;
pub(crate) mod metadata;
pub(crate) mod process;
pub(crate) mod timing;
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
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};
use url::Url;

pub(crate) const MAX_PATCH_BATCH_REQUEST: usize = 128;
pub(crate) const MAX_PATCH_BATCH_FILES: usize = 32;
pub(crate) const MAX_BATCH_DIFF_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_SINGLE_PATCH_BYTES: usize = 2 * 1024 * 1024;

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
        process::invalidate_known_commits(&path);
        self.cache.invalidate_prefix(&path);
        if path.exists() {
            std::fs::remove_dir_all(path)?;
        }
        Ok(())
    }
    async fn output(&self, path: &Path, args: &[&str], header: Option<&str>) -> AppResult<Vec<u8>> {
        process::output(path, args, header).await
    }
    pub async fn file_catalog(
        &self,
        path: &Path,
        refs: &DiffRefs,
        ignore: bool,
    ) -> AppResult<(Vec<DiffFile>, bool)> {
        if let Some(files) = self.cache.get(
            path,
            json!(["files-v2", refs.base_sha, refs.head_sha, ignore]),
        ) {
            return Ok((files, false));
        }
        Ok((catalog::files(&self.cache, path, refs, ignore).await?, true))
    }
    pub async fn contains(&self, path: &Path, refs: &DiffRefs) -> bool {
        process::contains_commits(path, &[refs.base_sha.as_str(), refs.head_sha.as_str()]).await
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
        let base_object = format!(
            "+{}:refs/miaogit/objects/{}",
            spec.refs.base_sha, spec.refs.base_sha
        );
        let head_object = format!(
            "+{}:refs/miaogit/objects/{}",
            spec.refs.head_sha, spec.refs.head_sha
        );
        if self
            .output(
                &path,
                &[
                    "fetch",
                    "--force",
                    "--no-tags",
                    "--depth=1",
                    remote.as_str(),
                    &base_object,
                    &head_object,
                ],
                header.as_deref(),
            )
            .await
            .is_ok()
            && self.contains(&path, &spec.refs).await
        {
            self.prune(&path)?;
            return Ok(path);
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
                json!(["files-v2", refs.base_sha, refs.head_sha, ignore]),
                || async {
                    let mut files = catalog::files(&self.cache, path, refs, ignore).await?;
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
                    if bytes.len() > MAX_SINGLE_PATCH_BYTES {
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
    pub async fn patches(
        &self,
        path: &Path,
        refs: &DiffRefs,
        files: &[DiffFilePatchRequest],
        context: Option<u32>,
        ignore: bool,
    ) -> AppResult<Vec<ReviewFilePatchResult>> {
        if files.len() > MAX_PATCH_BATCH_REQUEST {
            return Err(AppError::InvalidInput(
                "Too many diff files requested".into(),
            ));
        }
        validate_sha(&refs.base_sha)?;
        validate_sha(&refs.head_sha)?;
        let context = context.unwrap_or(3);
        if context > 10000 {
            return Err(AppError::InvalidInput(
                "Context cannot exceed 10000 lines".into(),
            ));
        }
        for file in files {
            validate_path(&file.old_path)?;
            validate_path(&file.new_path)?;
        }
        let mut results: Vec<Option<ReviewFilePatchResult>> = vec![None; files.len()];
        let mut batch_positions: HashMap<String, Vec<usize>> = HashMap::new();
        let mut batch_order: Vec<String> = Vec::new();
        for (index, file) in files.iter().enumerate() {
            let key = json!([
                "patch",
                refs.base_sha,
                refs.head_sha,
                file.old_path,
                file.new_path,
                context,
                ignore
            ]);
            if let Some(cached) = self.cache.get::<String>(path, key) {
                results[index] = Some(ReviewFilePatchResult {
                    old_path: file.old_path.clone(),
                    new_path: file.new_path.clone(),
                    patch: Some(cached),
                    error: None,
                });
            } else if file.old_path == file.new_path {
                let entry = batch_positions
                    .entry(file.new_path.clone())
                    .or_insert_with(|| {
                        batch_order.push(file.new_path.clone());
                        Vec::new()
                    });
                entry.push(index);
            }
        }
        let unified = format!("--unified={context}");
        for chunk in batch_order.chunks(MAX_PATCH_BATCH_FILES) {
            let literals: Vec<String> = chunk
                .iter()
                .map(|file_path| format!(":(literal){file_path}"))
                .collect();
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                unified.as_str(),
            ];
            if ignore {
                args.push("--ignore-all-space");
            }
            args.extend([refs.base_sha.as_str(), refs.head_sha.as_str(), "--"]);
            args.extend(literals.iter().map(String::as_str));
            if let Ok(bytes) =
                process::output_with_limit(path, &args, None, MAX_BATCH_DIFF_BYTES).await
            {
                let sections = split_multi_file_patch(&bytes, MAX_SINGLE_PATCH_BYTES);
                for (file_path, section) in sections {
                    let key = json!([
                        "patch",
                        refs.base_sha,
                        refs.head_sha,
                        file_path,
                        file_path,
                        context,
                        ignore
                    ]);
                    self.cache.put(path, key, &section);
                    if let Some(indices) = batch_positions.get(&file_path) {
                        for &index in indices {
                            results[index] = Some(ReviewFilePatchResult {
                                old_path: file_path.clone(),
                                new_path: file_path.clone(),
                                patch: Some(section.clone()),
                                error: None,
                            });
                        }
                    }
                }
            }
        }
        let mut output = Vec::with_capacity(files.len());
        for (index, file) in files.iter().enumerate() {
            if let Some(result) = results[index].take() {
                output.push(result);
                continue;
            }
            match self
                .patch(
                    path,
                    refs,
                    &file.old_path,
                    &file.new_path,
                    Some(context),
                    ignore,
                )
                .await
            {
                Ok(patch) => output.push(ReviewFilePatchResult {
                    old_path: file.old_path.clone(),
                    new_path: file.new_path.clone(),
                    patch: Some(patch),
                    error: None,
                }),
                Err(error) => output.push(ReviewFilePatchResult {
                    old_path: file.old_path.clone(),
                    new_path: file.new_path.clone(),
                    patch: None,
                    error: Some(error.to_string()),
                }),
            }
        }
        Ok(output)
    }
    pub(crate) async fn context(
        &self,
        repository: &Path,
        refs: &DiffRefs,
        file: &str,
        gap: crate::review::context::Gap,
    ) -> AppResult<crate::review::context::Page> {
        validate_sha(&refs.base_sha)?;
        validate_sha(&refs.head_sha)?;
        validate_path(file)?;
        // Read only the pinned post-image. The rows inside a hidden interval
        // advance both cursors equally, even after renames or insertions.
        let _guard = self.cache.lock(&repository.join("miaogit-context")).await;
        if !repository.join("HEAD").is_file() {
            return Err(AppError::NotFound("Local comparison is unavailable".into()));
        }
        let bytes = self
            .blob(repository, &refs.head_sha, file, 8 * 1024 * 1024)
            .await?
            .ok_or_else(|| AppError::NotFound("File not present at this revision".into()))?;
        gap.read(&bytes)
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
    pub async fn image<F, Fut>(
        &self,
        path: &Path,
        refs: &DiffRefs,
        file: &str,
        side: &str,
        resolve_lfs: F,
    ) -> AppResult<ReviewDiffBlob>
    where
        F: FnOnce(crate::review::image::LfsPointer) -> Fut,
        Fut: std::future::Future<Output = AppResult<Vec<u8>>>,
    {
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Invalid diff side".into()));
        }
        self.cache
            .get_or_try_init(
                path,
                json!(["image", refs.base_sha, refs.head_sha, file, side]),
                || async {
                    let mut bytes = self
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
                    if let Some(pointer) = crate::review::image::LfsPointer::parse(&bytes)? {
                        bytes = resolve_lfs(pointer.clone()).await?;
                        pointer.verify(&bytes)?;
                    }
                    crate::review::image::preview(&bytes, file, side)
                },
            )
            .await
    }
    pub async fn commit_refs(&self, path: &Path, sha: &str) -> AppResult<DiffRefs> {
        validate_sha(sha)?;
        let output = self
            .output(
                path,
                &["cat-file", "-p", &format!("{sha}^{{commit}}")],
                None,
            )
            .await?;
        let text = String::from_utf8_lossy(&output);
        // rev-list hides parents at a shallow boundary. The stored object
        // retains the real parent even after a depth-one snapshot fetch.
        let base = if let Some(parent) = text
            .lines()
            .take_while(|line| !line.is_empty())
            .find_map(|line| line.strip_prefix("parent "))
        {
            validate_sha(parent)?;
            parent.to_owned()
        } else {
            let bytes = self
                .output(path, &["hash-object", "-t", "tree", "-w", "--stdin"], None)
                .await?;
            String::from_utf8_lossy(&bytes).trim().to_owned()
        };
        Ok(DiffRefs {
            base_sha: base.clone(),
            start_sha: base,
            head_sha: sha.to_owned(),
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
            if path != keep && !self.cache.busy(&path) && std::fs::remove_dir_all(&path).is_ok() {
                process::invalidate_known_commits(&path);
                self.cache.invalidate_prefix(&path);
                total = total.saturating_sub(bytes);
            }
        }
        Ok(())
    }
}

pub(crate) fn split_multi_file_patch(
    bytes: &[u8],
    max_section_bytes: usize,
) -> HashMap<String, String> {
    const PREFIX: &[u8] = b"diff --git ";
    let mut starts = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        let line_end = bytes[pos..]
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(bytes.len(), |offset| pos + offset + 1);
        if bytes[pos..].starts_with(PREFIX) {
            starts.push(pos);
        }
        pos = line_end;
    }
    let mut sections = HashMap::with_capacity(starts.len());
    for (index, &start) in starts.iter().enumerate() {
        let end = starts.get(index + 1).copied().unwrap_or(bytes.len());
        let slice = &bytes[start..end];
        if slice.len() > max_section_bytes {
            continue;
        }
        let header_end = slice
            .iter()
            .position(|&byte| byte == b'\n')
            .unwrap_or(slice.len());
        let mut header = &slice[..header_end];
        if header.ends_with(b"\r") {
            header = &header[..header.len() - 1];
        }
        let Some(rest) = header.strip_prefix(PREFIX) else {
            continue;
        };
        let Some((old_raw, new_raw)) = parse_diff_git_paths(rest) else {
            continue;
        };
        let Some(old_path) = old_raw.strip_prefix(b"a/") else {
            continue;
        };
        let Some(new_path) = new_raw.strip_prefix(b"b/") else {
            continue;
        };
        if old_path != new_path {
            continue;
        }
        let Ok(path) = std::str::from_utf8(new_path) else {
            continue;
        };
        if section_has_rename_or_copy_header(&slice[header_end..]) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(slice) else {
            continue;
        };
        sections.insert(path.to_owned(), text.to_owned());
    }
    sections
}

fn parse_diff_git_paths(rest: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    if rest.starts_with(b"\"") {
        let (first, tail) = parse_git_c_quoted(rest)?;
        let tail = tail.strip_prefix(b" ")?;
        let second = if tail.starts_with(b"\"") {
            let (parsed, remaining) = parse_git_c_quoted(tail)?;
            if !remaining.is_empty() {
                return None;
            }
            parsed
        } else {
            tail.to_vec()
        };
        return Some((first, second));
    }
    if rest.len() < 5 || rest.len() % 2 == 0 {
        return None;
    }
    let mid = rest.len() / 2;
    if rest[mid] != b' ' {
        return None;
    }
    Some((rest[..mid].to_vec(), rest[mid + 1..].to_vec()))
}

fn parse_git_c_quoted(bytes: &[u8]) -> Option<(Vec<u8>, &[u8])> {
    if bytes.first() != Some(&b'"') {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 1;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => return Some((out, &bytes[index + 1..])),
            b'\\' => {
                let next = *bytes.get(index + 1)?;
                match next {
                    b'\\' => {
                        out.push(b'\\');
                        index += 2;
                    }
                    b'"' => {
                        out.push(b'"');
                        index += 2;
                    }
                    b'a' => {
                        out.push(0x07);
                        index += 2;
                    }
                    b'b' => {
                        out.push(0x08);
                        index += 2;
                    }
                    b't' => {
                        out.push(b'\t');
                        index += 2;
                    }
                    b'n' => {
                        out.push(b'\n');
                        index += 2;
                    }
                    b'v' => {
                        out.push(0x0b);
                        index += 2;
                    }
                    b'f' => {
                        out.push(0x0c);
                        index += 2;
                    }
                    b'r' => {
                        out.push(b'\r');
                        index += 2;
                    }
                    b'0'..=b'3' => {
                        let d1 = *bytes.get(index + 2)?;
                        let d2 = *bytes.get(index + 3)?;
                        if !(b'0'..=b'7').contains(&d1) || !(b'0'..=b'7').contains(&d2) {
                            return None;
                        }
                        let value = ((next - b'0') << 6) | ((d1 - b'0') << 3) | (d2 - b'0');
                        out.push(value);
                        index += 4;
                    }
                    _ => return None,
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    None
}

fn section_has_rename_or_copy_header(tail: &[u8]) -> bool {
    let mut pos = 0;
    while pos < tail.len() {
        if tail[pos] == b'\n' {
            pos += 1;
            continue;
        }
        let line_end = tail[pos..]
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(tail.len(), |offset| pos + offset);
        let line = &tail[pos..line_end];
        if line.starts_with(b"@@ ")
            || line.starts_with(b"--- ")
            || line.starts_with(b"+++ ")
            || line.starts_with(b"Binary files ")
        {
            return false;
        }
        if line.starts_with(b"rename from ")
            || line.starts_with(b"rename to ")
            || line.starts_with(b"copy from ")
            || line.starts_with(b"copy to ")
        {
            return true;
        }
        pos = line_end;
    }
    false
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

use crate::review::markdown::prepare_markdown;

use super::{validate_diff_path, GitLabService};
use crate::{
    error::{AppError, AppResult},
    models::{Connection, DiffRefs, MarkdownDiff, ReviewDiffSelection},
};

const MAX_SOURCE_BYTES: usize = 1024 * 1024;
use crate::review::markdown::WORKERS;

impl GitLabService {
    pub async fn file_markdown(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        old_path: &str,
        new_path: &str,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<MarkdownDiff> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let connection = self.get_connection(connection_id)?;
        let (refs, _) = self
            .file_snapshot(&connection, project_id, iid, selection, refs)
            .await?;
        let result = self
            .cached_markdown(&connection, project_id, &refs, old_path, new_path)
            .await;
        if result.is_err()
            && self
                .restore_file_objects(&connection, project_id, iid, &refs)
                .await?
        {
            return self
                .cached_markdown(&connection, project_id, &refs, old_path, new_path)
                .await;
        }
        result
    }

    pub async fn commit_file_markdown(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        old_path: &str,
        new_path: &str,
    ) -> AppResult<MarkdownDiff> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let connection = self.get_connection(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_markdown(&connection, project_id, &refs, old_path, new_path)
            .await
    }

    async fn cached_markdown(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        old_path: &str,
        new_path: &str,
    ) -> AppResult<MarkdownDiff> {
        let repository = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &repository,
                serde_json::json!([
                    "markdown-v1",
                    connection.base_url,
                    refs.base_sha,
                    refs.head_sha,
                    old_path,
                    new_path,
                ]),
                || async {
                    let ((old_text, old_object), (new_text, new_object)) = tokio::try_join!(
                        self.markdown_source(connection, project_id, &refs.base_sha, old_path),
                        self.markdown_source(connection, project_id, &refs.head_sha, new_path),
                    )?;
                    if old_object.is_none() && new_object.is_none() {
                        return Err(AppError::NotFound("Markdown file is unavailable".into()));
                    }
                    let empty = if old_object.is_none() || new_object.is_none() {
                        String::from_utf8(
                            self.git_output(
                                &repository,
                                connection,
                                ["hash-object", "-w", "--stdin"],
                            )
                            .await?,
                        )
                        .map_err(|_| AppError::Runtime("Invalid Git object id".into()))?
                    } else {
                        String::new()
                    };
                    let patch = self
                        .git_output(
                            &repository,
                            connection,
                            [
                                "diff",
                                "--no-ext-diff",
                                "--no-textconv",
                                "--unified=0",
                                old_object.as_deref().unwrap_or(empty.trim()),
                                new_object.as_deref().unwrap_or(empty.trim()),
                                "--",
                            ],
                        )
                        .await?;
                    let patch = String::from_utf8(patch)
                        .map_err(|_| AppError::Runtime("Diff is not valid UTF-8".into()))?;
                    let permit =
                        WORKERS.clone().acquire_owned().await.map_err(|_| {
                            AppError::Runtime("Markdown worker is unavailable".into())
                        })?;
                    tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        prepare_markdown(&old_text, &new_text, &patch)
                    })
                    .await
                    .map_err(|error| AppError::Runtime(error.to_string()))?
                },
            )
            .await
    }

    async fn markdown_source(
        &self,
        connection: &Connection,
        project_id: i64,
        sha: &str,
        path: &str,
    ) -> AppResult<(String, Option<String>)> {
        let repository = self.cache_path(&connection.id, project_id);
        let literal_path = format!(":(literal){path}");
        let entry = self
            .git_output(
                &repository,
                connection,
                ["ls-tree", "--full-tree", "-z", sha, "--", &literal_path],
            )
            .await?;
        if entry.is_empty() {
            return Ok((String::new(), None));
        }
        let header = entry
            .split(|byte| *byte == b'\t')
            .next()
            .unwrap_or_default();
        let header = std::str::from_utf8(header)
            .map_err(|_| AppError::Runtime("Invalid Git tree entry".into()))?;
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 3 || !matches!(fields[0], "100644" | "100755") || fields[1] != "blob" {
            return Err(AppError::InvalidInput(
                "Markdown preview requires a regular text file".into(),
            ));
        }
        let object = fields[2];
        let size = self
            .git_output(&repository, connection, ["cat-file", "-s", object])
            .await?;
        let size = std::str::from_utf8(&size)
            .ok()
            .and_then(|value| value.trim().parse::<usize>().ok())
            .ok_or_else(|| AppError::Runtime("Invalid Git blob size".into()))?;
        if size > MAX_SOURCE_BYTES {
            return Err(AppError::InvalidInput(
                "Markdown file exceeds the 1 MiB rendering limit".into(),
            ));
        }
        let bytes = self
            .git_output(&repository, connection, ["cat-file", "blob", object])
            .await?;
        let text = String::from_utf8(bytes)
            .map_err(|_| AppError::InvalidInput("Markdown is not valid UTF-8".into()))?;
        if text.contains('\0') {
            return Err(AppError::InvalidInput(
                "Markdown contains binary data".into(),
            ));
        }
        Ok((text, Some(object.to_owned())))
    }
}

#[cfg(test)]
#[path = "../test/review/markdown.rs"]
mod tests;

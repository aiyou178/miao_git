pub(crate) mod chrome_session_import;
pub mod commands;
mod contracts;
pub mod github;
pub(crate) mod github_website;
pub mod oauth;
pub mod types;
pub(crate) mod website;
use crate::{
    crypto::SecretStore,
    db::Database,
    error::{AppError, AppResult},
    git::{FetchSpec, GitEngine},
    gitlab::GitLabService,
    models::*,
};
use contracts::{GitLabAdapter, RepositoryBackend, ReviewBackend};
use github::GitHub;
use oauth::OAuthManager;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use types::*;
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct ForgeService {
    pub db: Database,
    pub gitlab: GitLabService,
    pub github: GitHub,
    pub oauth: Arc<OAuthManager>,
    pub git: GitEngine,
}
impl ForgeService {
    pub fn new(
        db: Database,
        secrets: Arc<dyn SecretStore>,
        gitlab: GitLabService,
        oauth: Arc<OAuthManager>,
        data: &Path,
    ) -> AppResult<Self> {
        Ok(Self {
            github: GitHub::new(db.clone(), oauth.clone())?,
            git: GitEngine::new(data.join("cache"), secrets, oauth.clone()),
            db,
            gitlab,
            oauth,
        })
    }
    pub fn connections(&self) -> AppResult<Vec<ForgeConnection>> {
        let mut values = self.db.forge_connections()?;
        for value in &mut values {
            if value.forge == ForgeKind::Gitlab && value.auth_method == "legacy" {
                if let Ok(current) = self.gitlab.get_connection(&value.connection.id) {
                    value.connection = current;
                }
            }
        }
        Ok(values)
    }
    pub fn save_connection(&self, input: ForgeConnectionInput) -> AppResult<ForgeConnection> {
        let base = canonical_base(&input.base_url, input.forge)?;
        let name = input.display_name.trim();
        if name.is_empty() || name.len() > 100 {
            return Err(AppError::InvalidInput(
                "Connection name is required and must be under 100 characters".into(),
            ));
        }
        let previous = input
            .id
            .as_deref()
            .map(|id| self.db.forge_connection(id))
            .transpose()?;
        if previous
            .as_ref()
            .is_some_and(|old| old.forge != input.forge || old.connection.base_url != base)
        {
            return Err(AppError::InvalidInput(
                "Create a new connection to change the account's site".into(),
            ));
        }
        let mut value = if let Some(previous) = previous {
            previous
        } else {
            let stamp = chrono::Utc::now().to_rfc3339();
            let id = Uuid::now_v7().to_string();
            let origin = Url::parse(&base)?.origin().ascii_serialization();
            let connection = if input.forge == ForgeKind::Gitlab {
                self.gitlab.save_connection(ConnectionInput {
                    id: Some(id),
                    display_name: name.into(),
                    base_url: base.clone(),
                    token: None,
                    use_web_session: true,
                    enabled: input.enabled,
                })?
            } else {
                Connection {
                    id,
                    display_name: name.into(),
                    base_url: base.clone(),
                    api_base_url: "https://api.github.com/".into(),
                    normalized_origin: origin,
                    remote_user_id: None,
                    remote_username: None,
                    auth_state: "unverified".into(),
                    enabled: input.enabled.unwrap_or(true),
                    has_token: false,
                    last_tested_at: None,
                    last_success_at: None,
                    last_error_code: None,
                    created_at: stamp.clone(),
                    updated_at: stamp,
                }
            };
            ForgeConnection {
                connection,
                forge: input.forge,
                auth_method: "legacy".into(),
                oauth_client_id: None,
                capabilities: if input.forge == ForgeKind::Gitlab {
                    Capabilities::gitlab()
                } else {
                    Capabilities::github(false)
                },
            }
        };
        value.connection.display_name = name.into();
        value.connection.enabled = input.enabled.unwrap_or(value.connection.enabled);
        if value.forge == ForgeKind::Gitlab {
            self.db.gitlab_connection_upsert(&value.connection)?;
        }
        if let Some(client) = input.oauth_client_id {
            value.oauth_client_id = Some(client.trim().to_owned()).filter(|s| !s.is_empty());
        }
        self.db.forge_connection_save(&value)?;
        Ok(value)
    }
    pub async fn delete_connection(&self, id: &str) -> AppResult<()> {
        let value = self.db.forge_connection(id)?;
        self.oauth.disconnect(id).await?;
        if value.forge == ForgeKind::Gitlab {
            self.gitlab.delete_connection(id)?;
        } else {
            self.gitlab.close_web_panel(id);
        }
        self.git.remove_connection(&value)?;
        self.db.forge_connection_delete(id)?;
        Ok(())
    }
    pub async fn test_connection(&self, id: &str) -> AppResult<ReviewTestResult> {
        let value = self.db.forge_connection(id)?;
        if value.forge == ForgeKind::Gitlab {
            return self.gitlab.test_connection(id).await;
        }
        let user = self.github.user(id).await?;
        Ok(ReviewTestResult {
            ok: true,
            username: user["login"].as_str().map(str::to_owned),
            server_version: None,
            detail: "Connected".into(),
        })
    }
    pub async fn repository(&self, id: &str, repo: &str) -> AppResult<RepositoryRef> {
        let connection = self.db.forge_connection(id)?;
        if connection.forge == ForgeKind::Github {
            return self.github.repository(id, repo).await;
        }
        GitLabAdapter(&self.gitlab).repository(id, repo).await
    }
    pub async fn get(&self, id: &str, repo: &str, n: &str) -> AppResult<ReviewRequest> {
        let value = self.db.forge_connection(id)?;
        let request = if value.forge == ForgeKind::Github {
            self.github.get(id, repo, n).await?
        } else {
            GitLabAdapter(&self.gitlab).get(id, repo, n).await?
        };
        self.db.review_cache_put(&request)?;
        self.db.review_mark_request_read(id, repo, n)?;
        Ok(request)
    }
    pub async fn list(
        &self,
        id: &str,
        query: ReviewMergeRequestQuery,
    ) -> AppResult<ReviewMergeRequestPage> {
        let connection = self.db.forge_connection(id)?;
        let value = if connection.forge == ForgeKind::Github {
            self.github.list(id, query).await
        } else {
            self.gitlab.merge_request_page(id, query).await
        };
        match value {
            Ok(value) => {
                for request in &value.items {
                    self.db.review_cache_put(request)?;
                }
                Ok(value)
            }
            Err(error @ AppError::Network(_)) => {
                let items = self.db.review_cached(id)?;
                if items.is_empty() {
                    return Err(error);
                }
                Ok(ReviewMergeRequestPage {
                    items,
                    page_info: ReviewPageInfo {
                        page: 1,
                        per_page: 50,
                        ..Default::default()
                    },
                    freshness: "offline".into(),
                    synced_at: chrono::Utc::now().to_rfc3339(),
                })
            }
            Err(error) => Err(error),
        }
    }
    pub async fn resolve(&self, id: &str, reference: &str) -> AppResult<ReviewRequest> {
        let connection = self.db.forge_connection(id)?;
        if connection.forge == ForgeKind::Github {
            let (repo, n) = github::parse_review_url(reference)?;
            self.get(id, &repo, &n).await
        } else {
            self.gitlab.resolve_merge_request(id, reference).await
        }
    }
    pub async fn threads(&self, id: &str, repo: &str, n: &str) -> AppResult<Vec<ReviewThread>> {
        let connection = self.db.forge_connection(id)?;
        let result = if connection.forge == ForgeKind::Github {
            self.github.threads(id, repo, n).await
        } else {
            GitLabAdapter(&self.gitlab).threads(id, repo, n).await
        };
        match result {
            Ok(value) => {
                self.db
                    .review_data_put("review_threads", id, repo, n, &value)?;
                Ok(value)
            }
            Err(error) => self
                .db
                .review_data("review_threads", id, repo, n)?
                .ok_or(error),
        }
    }
    pub async fn diff(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<DiffSnapshot> {
        self.diff_inner(id, repo, n, selection, false).await
    }
    pub async fn diff_catalog(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<DiffSnapshot> {
        self.diff_inner(id, repo, n, selection, true).await
    }
    async fn diff_inner(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        selection: Option<ReviewDiffSelection>,
        metadata_only: bool,
    ) -> AppResult<DiffSnapshot> {
        let started = std::time::Instant::now();
        let connection = self.db.forge_connection(id)?;
        let selection = selection.unwrap_or(ReviewDiffSelection {
            mode: "target".into(),
            ..Default::default()
        });
        let (request, mut spec, mut commentable) = if connection.forge == ForgeKind::Github {
            let (r, s) = self.github.diff_spec(id, repo, n).await?;
            (r, s, true)
        } else {
            let ((r, refs, commentable), repository) = tokio::try_join!(
                self.gitlab.review_snapshot(
                    id,
                    gitlab_id(repo)?,
                    gitlab_id(n)?,
                    Some(selection.clone())
                ),
                self.repository(id, repo),
            )?;
            let spec = FetchSpec {
                repository,
                target_branch: r.target_branch.clone(),
                head_ref: format!("refs/merge-requests/{n}/head"),
                refs,
            };
            (r, spec, commentable)
        };
        if connection.forge == ForgeKind::Github && selection.mode == "version" {
            let key = selection
                .version_id
                .as_deref()
                .ok_or_else(|| AppError::InvalidInput("Snapshot ID required".into()))?;
            let version = self
                .db
                .review_snapshots(id, repo, n)?
                .into_iter()
                .find(|v| v.id == key)
                .ok_or_else(|| AppError::NotFound("Observed snapshot".into()))?;
            spec.refs = DiffRefs {
                base_sha: version.base_commit_sha,
                start_sha: version.start_commit_sha,
                head_sha: version.head_commit_sha,
            };
            commentable = false;
        }
        let remote_ms = started.elapsed().as_millis();
        let git_started = std::time::Instant::now();
        let mut path = self.git.ensure(&connection, &spec).await?;
        if connection.forge == ForgeKind::Github && selection.mode == "commit" {
            let commit = self
                .github
                .commit(
                    id,
                    repo,
                    selection
                        .commit_sha
                        .as_deref()
                        .ok_or_else(|| AppError::InvalidInput("Commit required".into()))?,
                )
                .await?;
            spec.refs = DiffRefs {
                base_sha: commit
                    .parent_ids
                    .first()
                    .cloned()
                    .unwrap_or_else(|| commit.id.clone()),
                start_sha: commit
                    .parent_ids
                    .first()
                    .cloned()
                    .unwrap_or_else(|| commit.id.clone()),
                head_sha: commit.id.clone(),
            };
            path = self.git.ensure(&connection, &spec).await?;
            spec.refs = self.git.commit_refs(&path, &commit.id).await?;
            commentable = false;
        }
        let git_ms = git_started.elapsed().as_millis();
        let files_started = std::time::Instant::now();
        let (files, stats_pending) = if metadata_only {
            self.git
                .file_catalog(&path, &spec.refs, selection.ignore_whitespace)
                .await?
        } else {
            (
                self.git
                    .files(&path, &spec.refs, selection.ignore_whitespace)
                    .await?,
                false,
            )
        };
        crate::git::timing::record(
            &path,
            json!({
                "stage":"review_ready", "remoteMs":remote_ms, "gitMs":git_ms,
                "filesMs":files_started.elapsed().as_millis(), "totalMs":started.elapsed().as_millis(),
                "files":files.len(), "statsPending":stats_pending,
            }),
        );
        if selection.mode == "target" {
            let key = snapshot_id(&spec.refs);
            self.db.review_snapshot_put(
                id,
                repo,
                n,
                &key,
                &ReviewDiffVersionSummary {
                    id: key.clone(),
                    base_commit_sha: spec.refs.base_sha.clone(),
                    start_commit_sha: spec.refs.start_sha.clone(),
                    head_commit_sha: spec.refs.head_sha.clone(),
                    created_at: Some(chrono::Utc::now().to_rfc3339()),
                    state: Some("observed".into()),
                    real_size: Some(files.len().to_string()),
                    patch_id_sha: None,
                    commit_count: None,
                    current: true,
                },
            )?;
        }
        self.db.review_cache_put(&request)?;
        self.db.review_mark_request_read(id, repo, n)?;
        Ok(DiffSnapshot {
            source: "local_git".into(),
            completeness: "complete".into(),
            refs: spec.refs,
            files,
            selection,
            commentable,
            stats_pending,
        })
    }
    pub async fn pinned(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<(std::path::PathBuf, DiffRefs, bool)> {
        let connection = self.db.forge_connection(id)?;
        if let Some(refs) = refs {
            crate::git::validate_sha(&refs.base_sha)?;
            crate::git::validate_sha(&refs.start_sha)?;
            crate::git::validate_sha(&refs.head_sha)?;
            let mut path = self.git.path(&connection, repo);
            if !self.git.contains(&path, &refs).await {
                let current = self.get(id, repo, n).await?;
                let repository = self.repository(id, repo).await?;
                let spec = FetchSpec {
                    repository,
                    target_branch: current.target_branch,
                    head_ref: if connection.forge == ForgeKind::Github {
                        format!("refs/pull/{n}/head")
                    } else {
                        format!("refs/merge-requests/{n}/head")
                    },
                    refs: refs.clone(),
                };
                path = self.git.ensure(&connection, &spec).await?;
            }
            return Ok((
                path,
                refs,
                selection.as_ref().is_some_and(|s| s.ignore_whitespace),
            ));
        }
        let diff = self.diff(id, repo, n, selection).await?;
        Ok((
            self.git.path(&connection, repo),
            diff.refs,
            diff.selection.ignore_whitespace,
        ))
    }
    pub async fn image(
        &self,
        id: &str,
        repo: &str,
        refs: &DiffRefs,
        file: &str,
        side: &str,
    ) -> AppResult<ReviewDiffBlob> {
        let connection = self.db.forge_connection(id)?;
        let path = self.git.path(&connection, repo);
        let sha = if side == "old" {
            &refs.base_sha
        } else {
            &refs.head_sha
        };
        self.git
            .image(&path, refs, file, side, |pointer| async move {
                if connection.forge == ForgeKind::Github {
                    self.github.lfs_image(id, repo, &pointer).await
                } else {
                    self.gitlab.lfs_image(id, repo, sha, file, &pointer).await
                }
            })
            .await
    }
    pub async fn commit_diff(
        &self,
        id: &str,
        url: &str,
        ignore: bool,
    ) -> AppResult<ReviewCommitDiff> {
        self.commit_diff_inner(id, url, ignore, false).await
    }
    pub async fn commit_diff_catalog(
        &self,
        id: &str,
        url: &str,
        ignore: bool,
    ) -> AppResult<ReviewCommitDiff> {
        self.commit_diff_inner(id, url, ignore, true).await
    }
    async fn commit_diff_inner(
        &self,
        id: &str,
        url: &str,
        ignore: bool,
        metadata_only: bool,
    ) -> AppResult<ReviewCommitDiff> {
        let started = std::time::Instant::now();
        let connection = self.db.forge_connection(id)?;
        if connection.forge == ForgeKind::Gitlab {
            return if metadata_only {
                self.gitlab.commit_diff_catalog(id, url, ignore).await
            } else {
                self.gitlab.commit_diff(id, url, ignore).await
            };
        }
        let (repo, sha) = github::parse_commit_url(url)?;
        let (commit, repository) = tokio::try_join!(
            self.github.commit(id, &repo, &sha),
            self.repository(id, &repo),
        )?;
        let branch = repository.default_branch.clone();
        let spec = FetchSpec {
            repository,
            target_branch: branch.clone(),
            head_ref: format!("refs/heads/{branch}"),
            refs: DiffRefs {
                base_sha: commit
                    .parent_ids
                    .first()
                    .cloned()
                    .unwrap_or_else(|| commit.id.clone()),
                start_sha: commit.id.clone(),
                head_sha: commit.id.clone(),
            },
        };
        let remote_ms = started.elapsed().as_millis();
        let git_started = std::time::Instant::now();
        let path = self.git.ensure(&connection, &spec).await?;
        let refs = self.git.commit_refs(&path, &commit.id).await?;
        let git_ms = git_started.elapsed().as_millis();
        let files_started = std::time::Instant::now();
        let (files, stats_pending) = if metadata_only {
            self.git.file_catalog(&path, &refs, ignore).await?
        } else {
            (self.git.files(&path, &refs, ignore).await?, false)
        };
        crate::git::timing::record(
            &path,
            json!({
                "stage":"commit_ready", "remoteMs":remote_ms, "gitMs":git_ms,
                "filesMs":files_started.elapsed().as_millis(), "totalMs":started.elapsed().as_millis(),
                "files":files.len(), "statsPending":stats_pending,
            }),
        );
        Ok(ReviewCommitDiff {
            project_id: repo.clone(),
            project_path: repo,
            commit,
            diff: DiffSnapshot {
                source: "local_git".into(),
                completeness: "complete".into(),
                refs,
                files,
                selection: ReviewDiffSelection {
                    mode: "commit".into(),
                    ignore_whitespace: ignore,
                    ..Default::default()
                },
                commentable: false,
                stats_pending,
            },
        })
    }
    pub async fn create_comment(&self, mut input: ReviewCommentInput) -> AppResult<ReviewThread> {
        let connection = self.db.forge_connection(&input.connection_id)?;
        if let Some(anchor) = input.anchor.take() {
            let mut position = anchor_position(&anchor)?;
            if connection.forge == ForgeKind::Github && anchor.end.side == "old" {
                // GitLab needs both context coordinates; GitHub chooses the side
                // from the selected coordinate even on unchanged context lines.
                position["new_line"] = Value::Null;
            }
            input.position = Some(position);
        }
        if connection.forge == ForgeKind::Github {
            if let Some(position) = input.position.as_ref() {
                let (_, current) = self
                    .github
                    .diff_spec(
                        &input.connection_id,
                        &input.project_id,
                        &input.merge_request_iid,
                    )
                    .await?;
                let refs: DiffRefs = serde_json::from_value(
                    json!({"baseSha":position["base_sha"],"startSha":position["start_sha"],"headSha":position["head_sha"]}),
                )?;
                if current.refs != refs {
                    return Err(AppError::InvalidInput(
                        "PR snapshot changed; refresh before posting".into(),
                    ));
                }
                let path = self.git.path(&connection, &input.project_id);
                let old = position["old_path"].as_str().unwrap_or_default();
                let new = position["new_path"].as_str().unwrap_or_default();
                let patch = self
                    .git
                    .patch(&path, &refs, old, new, Some(3), false)
                    .await?;
                validate_comment_patch(position, &patch)?;
            }
            self.github.create_comment(input).await
        } else {
            let id = input.connection_id.clone();
            let repo = input.project_id.clone();
            let n = input.merge_request_iid.clone();
            let result = self.gitlab.create_comment(input).await;
            for item in self.gitlab.outbox(&id, gitlab_id(&repo)?, gitlab_id(&n)?)? {
                self.db.review_outbox_import(&item)?;
            }
            result
        }
    }
    pub async fn file_links(&self, id: &str, repo: &str, refs: &DiffRefs) -> AppResult<Value> {
        let connection = self.db.forge_connection(id)?;
        let web_url = if connection.forge == ForgeKind::Github {
            super::forge::github::validate_repo(repo)?;
            format!("https://github.com/{repo}")
        } else if let Some(url) = self.db.review_repository_web_url(id, repo)? {
            url.split("/-/merge_requests/")
                .next()
                .unwrap_or(&url)
                .to_owned()
        } else {
            self.repository(id, repo).await?.web_url
        };
        let separator = if connection.forge == ForgeKind::Github {
            "/blob/"
        } else {
            "/-/blob/"
        };
        Ok(
            json!({"old":format!("{}{separator}{}/",web_url,refs.base_sha),"new":format!("{}{separator}{}/",web_url,refs.head_sha)}),
        )
    }
    pub async fn poll(&self) -> AppResult<crate::gitlab::GitLabPollResult> {
        let mut result =
            self.gitlab
                .poll()
                .await
                .unwrap_or_else(|_| crate::gitlab::GitLabPollResult {
                    events: vec![],
                    updated_merge_requests: vec![],
                });
        for request in &result.updated_merge_requests {
            self.db.review_cache_put(request)?;
        }
        for connection in self.connections()?.into_iter().filter(|v| {
            v.forge == ForgeKind::Github
                && v.connection.enabled
                && v.connection.auth_state == "ready"
        }) {
            let id = &connection.connection.id;
            let baseline = self.db.review_notification_baseline(id)?;
            let values = match self
                .github
                .pages(id, "notifications?all=false&participating=false", None)
                .await
            {
                Ok(v) => v,
                Err(_) => continue,
            };
            for value in values
                .into_iter()
                .filter(|v| v["subject"]["type"] == "PullRequest")
            {
                let repo = value["repository"]["full_name"]
                    .as_str()
                    .unwrap_or_default();
                let Some(number) = value["subject"]["url"]
                    .as_str()
                    .and_then(|url| url.rsplit('/').next())
                else {
                    continue;
                };
                let fingerprint = format!("{}:{}", value["id"], value["updated_at"]);
                if !self.db.review_notification(
                    id,
                    repo,
                    number,
                    &fingerprint,
                    &value,
                    !baseline,
                )? {
                    continue;
                }
                if let Ok(mut request) = self.github.get(id, repo, number).await {
                    request.unread = baseline;
                    self.db.review_cache_put(&request)?;
                    result.updated_merge_requests.push(request.clone());
                    if baseline {
                        result.events.push(ReviewPollEvent {
                            event_kind: "merge_request_updated".into(),
                            merge_request: request,
                        });
                    }
                }
            }
            self.db.review_notification_baseline_set(id)?;
        }
        Ok(result)
    }
    pub async fn capabilities(&self, id: &str, repo: Option<&str>) -> AppResult<Capabilities> {
        let connection = self.db.forge_connection(id)?;
        if connection.forge == ForgeKind::Gitlab {
            return Ok(Capabilities::gitlab());
        }
        if let Some(repo) = repo {
            let repository = self.repository(id, repo).await?;
            let mut capabilities = Capabilities::github(repository.can_push);
            capabilities.merge_methods = repository.merge_methods;
            Ok(capabilities)
        } else {
            Ok(connection.capabilities)
        }
    }
}
pub fn gitlab_id(value: &str) -> AppResult<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|v| *v > 0)
        .ok_or_else(|| AppError::InvalidInput("Invalid GitLab resource ID".into()))
}
fn canonical_base(value: &str, kind: ForgeKind) -> AppResult<String> {
    let url = Url::parse(value.trim())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(AppError::InvalidInput(
            "Enter an HTTPS site URL without credentials, query or fragment".into(),
        ));
    }
    if kind == ForgeKind::Github
        && (url.host_str() != Some("github.com")
            || url.port().is_some()
            || url.path().trim_matches('/') != "")
    {
        return Err(AppError::InvalidInput(
            "Only GitHub.com is supported".into(),
        ));
    }
    Ok(url.as_str().trim_end_matches('/').into())
}
fn snapshot_id(refs: &DiffRefs) -> String {
    format!("{}:{}:{}", refs.base_sha, refs.start_sha, refs.head_sha)
}
fn anchor_position(anchor: &DiffAnchor) -> AppResult<Value> {
    crate::git::validate_sha(&anchor.refs.base_sha)?;
    crate::git::validate_sha(&anchor.refs.start_sha)?;
    crate::git::validate_sha(&anchor.refs.head_sha)?;
    crate::git::validate_path(&anchor.old_path)?;
    crate::git::validate_path(&anchor.new_path)?;
    let point = |p: &DiffLinePoint| -> AppResult<Value> {
        if !matches!(p.side.as_str(), "old" | "new")
            || p.old_line == Some(0)
            || p.new_line == Some(0)
            || (p.side == "old" && p.old_line.is_none())
            || (p.side == "new" && p.new_line.is_none())
        {
            return Err(AppError::InvalidInput("Invalid comment line".into()));
        }
        let mut value = json!({"type":p.side});
        if let Some(line) = p.old_line {
            value["old_line"] = json!(line);
        }
        if let Some(line) = p.new_line {
            value["new_line"] = json!(line);
        }
        Ok(value)
    };
    let start = point(&anchor.start)?;
    let end = point(&anchor.end)?;
    let mut position = json!({"position_type":"text","base_sha":anchor.refs.base_sha,"start_sha":anchor.refs.start_sha,"head_sha":anchor.refs.head_sha,"old_path":anchor.old_path,"new_path":anchor.new_path});
    for coordinate in ["old_line", "new_line"] {
        if let Some(line) = end.get(coordinate) {
            position[coordinate] = line.clone();
        }
    }
    if start != end {
        if anchor.start.side != anchor.end.side {
            return Err(AppError::InvalidInput(
                "A comment range must stay on one side".into(),
            ));
        }
        position["line_range"] = json!({"start":start,"end":end});
    }
    Ok(position)
}
fn validate_comment_patch(position: &Value, patch: &str) -> AppResult<()> {
    let side = if position["new_line"].is_number() {
        "new"
    } else {
        "old"
    };
    let line = position[format!("{side}_line")].as_u64().unwrap_or(0);
    let start = position["line_range"]["start"][format!("{side}_line")]
        .as_u64()
        .unwrap_or(line);
    if start == 0 || start > line {
        return Err(AppError::InvalidInput("Invalid comment range".into()));
    }
    let mut old = 0u64;
    let mut new = 0u64;
    let mut found = std::collections::HashSet::new();
    let regex = regex::Regex::new(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@").unwrap();
    let mut in_hunk = false;
    for raw in patch.lines() {
        if let Some(c) = regex.captures(raw) {
            old = c[1].parse().unwrap_or(0);
            new = c[2].parse().unwrap_or(0);
            in_hunk = true;
            continue;
        }
        if !in_hunk || raw.starts_with('\\') {
            continue;
        }
        let prefix = raw.as_bytes().first().copied();
        if prefix == Some(b' ') {
            found.insert(if side == "new" { new } else { old });
            old += 1;
            new += 1;
        } else if prefix == Some(b'+') {
            if side == "new" {
                found.insert(new);
            }
            new += 1;
        } else if prefix == Some(b'-') {
            if side == "old" {
                found.insert(old);
            }
            old += 1;
        }
    }
    if !(start..=line).all(|v| found.contains(&v)) {
        return Err(AppError::InvalidInput(
            "GitHub comments must target lines in the PR diff".into(),
        ));
    }
    Ok(())
}
#[cfg(test)]
#[path = "../test/forge/service.rs"]
mod tests;

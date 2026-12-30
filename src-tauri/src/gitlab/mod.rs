pub(crate) mod web_patch;

use crate::git::metadata::apply_numstat;
#[cfg(test)]
use crate::git::metadata::parse_name_status;
#[cfg(test)]
#[path = "../test/git/cache.rs"]
mod cache_tests;
use crate::git::diff_cache;
mod chrome_session;
#[cfg(target_os = "macos")]
mod macos_panel_host;
mod markdown;
mod web_session_store;

use diff_cache::DiffCache;
use web_session_store::{
    clear_persisted_session_cookies_for_host, cookie_domain_matches_host,
    delete_persisted_session_cookies_for_store, filter_signed_out_session_cookies,
    has_persisted_login_cookie, load_persisted_session_cookies, read_platform_web_session_cookies,
    release_retained_data_store, restore_platform_web_session_cookies,
    save_persisted_session_cookies, PersistedSessionCookie,
};

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Weak},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, Duration as ChronoDuration, NaiveDateTime, SecondsFormat, Utc};
use futures_util::StreamExt;
use parking_lot::Mutex;
use reqwest::{
    header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE},
    multipart::{Form, Part},
    redirect::Policy,
    Client, Method, StatusCode, Url,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::Sha1;
use sha2::{Digest, Sha256};
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;
use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::{sleep, timeout},
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;
use zeroize::Zeroizing;

use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};

use crate::{
    crypto::SecretStore,
    db::Database,
    error::{AppError, AppResult},
    forge::{
        types::{Capabilities, ForgeConnection, ForgeKind},
        website,
    },
    models::{
        CiRun, Connection, ConnectionInput, DiffFile, DiffFilePatchRequest, DiffRefs, DiffSnapshot,
        ReviewApprovalRuleInput, ReviewApprovalState, ReviewApprovalUser,
        ReviewArtifactDownloadInput, ReviewAssignmentInput, ReviewAttachment,
        ReviewAttachmentUploadInput, ReviewAwardEmoji, ReviewBranch, ReviewBranchPage,
        ReviewCiActionInput, ReviewCommentInput, ReviewCommit, ReviewCommitRevertInput,
        ReviewDeploymentSummary, ReviewDiffBlob, ReviewDiffSelection, ReviewDiffVersionSummary,
        ReviewFilePatchResult, ReviewJob, ReviewJobPage, ReviewLabel, ReviewLocalDiffRequest,
        ReviewMergeRequestCreateInput, ReviewMergeRequestOperationInput, ReviewMergeRequestPage,
        ReviewMergeRequestQuery, ReviewMergeRequestUpdateInput, ReviewMilestone,
        ReviewNoteUpdateInput, ReviewNotificationPreferences, ReviewPageInfo,
        ReviewPipelineCreateInput, ReviewPipelinePage, ReviewPipelineReport, ReviewPollEvent,
        ReviewProject, ReviewProjectPage, ReviewReferenceSuggestion, ReviewRelationshipSummary,
        ReviewRequest, ReviewTestResult, ReviewThread, ReviewTimeStats, ReviewTimeTrackingInput,
        ReviewTodoState, ReviewUser, ReviewWatchRule, ReviewWebPageOpenRequest,
        ReviewWebPageShortcutRequest, ReviewWebPanelBounds,
    },
};

const MAX_MR_PAGES: usize = 3;
const MR_RECONCILIATION_DAYS: i64 = 14;
const MAX_FILE_PATCH_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_CONTEXT_LINES: u32 = 10_000;
const MAX_GIT_METADATA_BYTES: usize = 8 * 1024 * 1024;
const MAX_GITLAB_ERROR_BYTES: usize = 16 * 1024;
const MAX_GITLAB_AVATAR_BYTES: usize = 2 * 1024 * 1024;
const MAX_GITLAB_ARTIFACT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_GITLAB_ATTACHMENT_BYTES: u64 = 100 * 1024 * 1024;
const MAX_GITLAB_CSRF_PAGE_BYTES: usize = 2 * 1024 * 1024;
const GITLAB_WEB_PANEL_LABEL_PREFIX: &str = "gitlab-panel-";
const GITLAB_WEB_PANEL_INTERCEPTION_DURATION: Duration = Duration::from_secs(3);
const WEB_PANEL_INITIAL_NAV_DEDUP_WINDOW: Duration = Duration::from_secs(5);
const GITLAB_DIFF_NAVIGATION_SCRIPT: &str = include_str!("webview/review_navigation.js");
const MAX_WARM_BACKGROUND_WEB_PANELS: usize = 2;
const IDLE_WEB_PANEL_HIBERNATE_AFTER: Duration = Duration::from_secs(600);
const WEB_PANEL_CACHE_EVICT_COOLDOWN: Duration = Duration::from_secs(60);
const RECENT_PROJECT_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_RECENT_PROJECTS: usize = 128;
const RESOLVED_MR_HANDOFF_TTL: Duration = Duration::from_secs(5);
const MAX_RESOLVED_MR_HANDOFFS: usize = 32;
const RECENT_COMMITS_TTL: Duration = Duration::from_secs(30);
const MAX_RECENT_COMMITS: usize = 32;

pub struct GitLabPollResult {
    pub events: Vec<ReviewPollEvent>,
    pub updated_merge_requests: Vec<ReviewRequest>,
}

type VersionRequest = tokio::sync::OnceCell<Vec<ReviewDiffVersionSummary>>;
type CommitRequest = tokio::sync::OnceCell<Vec<ReviewCommit>>;
type CommitCacheKey = (String, String, Option<String>, i64, i64);

#[derive(Clone)]
pub struct GitLabService {
    oauth: Arc<crate::forge::oauth::OAuthManager>,
    db: Database,
    secrets: Arc<dyn SecretStore>,
    client: Client,
    cache_root: PathBuf,
    web_sessions_root: PathBuf,
    diff_cache: DiffCache,
    version_requests: Arc<Mutex<HashMap<String, Weak<VersionRequest>>>>,
    commit_requests: Arc<Mutex<HashMap<CommitCacheKey, Weak<CommitRequest>>>>,
    recent_commits: Arc<Mutex<HashMap<CommitCacheKey, (Instant, Vec<ReviewCommit>)>>>,
    app: Option<AppHandle>,
    web_panel_navigation_bypass: Arc<Mutex<HashMap<String, WebPanelNavigationBypass>>>,
    web_panel_diff_navigation_requests: Arc<Mutex<HashMap<String, WebPanelDiffNavigationRequest>>>,
    web_panel_diff_interceptions: Arc<Mutex<HashMap<String, WebPanelDiffInterception>>>,
    web_panel_locations: Arc<Mutex<HashMap<String, Url>>>,
    web_panel_active_pages: Arc<Mutex<HashMap<String, String>>>,
    // Actual persistent store used when a panel was created. A discovered site
    // may later change its mapping, but existing WKWebViews never move stores.
    web_panel_store_owners: Arc<Mutex<HashMap<String, String>>>,
    web_panel_last_used: Arc<Mutex<HashMap<String, Instant>>>,
    web_panel_last_cache_evict: Arc<Mutex<HashMap<String, Instant>>>,
    web_panel_just_created_url: Arc<Mutex<HashMap<String, (Url, Instant)>>>,
    recent_projects: Arc<Mutex<HashMap<(String, i64), (Instant, RemoteProject)>>>,
    recent_project_summaries:
        Arc<Mutex<HashMap<(String, String), (Instant, RemoteProjectSummary)>>>,
    resolved_mr_handoff: Arc<Mutex<HashMap<(String, i64, i64), (Instant, ReviewRequest)>>>,
    web_session_auth_cache: Arc<Mutex<HashMap<String, Zeroizing<String>>>>,
    web_session_csrf_cache: Arc<Mutex<HashMap<String, Zeroizing<String>>>>,
    web_session_auth_load: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    web_session_file_lock: Arc<Mutex<()>>,
    web_session_restore_locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    restored_web_session_stores: Arc<Mutex<HashMap<String, Vec<PersistedSessionCookie>>>>,
    web_session_signed_out_hosts: Arc<Mutex<HashSet<(String, String)>>>,
}

struct WebPanelNavigationBypass {
    route_key: String,
}

struct WebPanelDiffNavigationRequest {
    url: String,
    expires_at: Instant,
}

struct WebPanelDiffInterception {
    route_key: String,
    expires_at: Instant,
}

#[derive(Debug)]
struct WebSessionCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    secure: bool,
}

enum GitLabAuthentication {
    OAuth(Zeroizing<String>),
    Token(Zeroizing<String>),
    WebSession(Zeroizing<String>),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum GitRepositoryTransport {
    TokenHttps,
    SystemSsh,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum GitHttpsFailure {
    Authentication,
    Certificate,
    Network,
    Other,
}

fn git_https_failure(stderr: &[u8]) -> GitHttpsFailure {
    let detail = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    for (kind, patterns) in [
        (
            GitHttpsFailure::Certificate,
            &[
                "ssl certificate problem",
                "certificate verify failed",
                "server certificate verification failed",
                "certificate has expired",
                "self-signed certificate",
                "no alternative certificate subject name",
            ][..],
        ),
        (
            GitHttpsFailure::Authentication,
            &[
                "authentication failed",
                "http basic: access denied",
                "could not read username",
                "requested url returned error: 401",
                "requested url returned error: 403",
            ][..],
        ),
        (
            GitHttpsFailure::Network,
            &[
                "ssl_error_syscall",
                "ssl_connect",
                "tls connection was non-properly terminated",
                "could not resolve host",
                "could not resolve proxy",
                "failed to connect",
                "connection reset",
                "connection timed out",
                "empty reply from server",
                "recv failure",
                "send failure",
                "http/2 stream",
                "curl 18 ",
                "curl 35 ",
                "curl 52 ",
                "curl 55 ",
                "curl 56 ",
                "curl 92 ",
                "requested url returned error: 429",
                "requested url returned error: 500",
                "requested url returned error: 502",
                "requested url returned error: 503",
                "requested url returned error: 504",
            ][..],
        ),
    ] {
        if patterns.iter().any(|pattern| detail.contains(pattern)) {
            return kind;
        }
    }
    GitHttpsFailure::Other
}

impl GitLabAuthentication {
    fn apply(&self, request: reqwest::RequestBuilder) -> AppResult<reqwest::RequestBuilder> {
        let (name, value) = match self {
            Self::Token(value) => ("private-token", value.as_str()),
            Self::OAuth(value) => return Ok(request.bearer_auth(value.as_str())),
            Self::WebSession(value) => ("cookie", value.as_str()),
        };
        let value = HeaderValue::from_str(value).map_err(|_| {
            AppError::InvalidInput("GitLab authentication contains invalid characters".into())
        })?;
        Ok(request.header(name, value))
    }

    fn redaction_secret(&self) -> &str {
        match self {
            Self::Token(value) | Self::OAuth(value) | Self::WebSession(value) => value.as_str(),
        }
    }

    fn apply_csrf_token(
        &self,
        request: reqwest::RequestBuilder,
        csrf_token: Option<&str>,
    ) -> AppResult<reqwest::RequestBuilder> {
        if !matches!(self, Self::WebSession(_)) {
            return Ok(request);
        }
        let Some(csrf_token) = csrf_token else {
            return Ok(request);
        };
        let value = HeaderValue::from_str(csrf_token).map_err(|_| {
            AppError::InvalidInput("GitLab CSRF token contains invalid characters".into())
        })?;
        Ok(request.header("x-csrf-token", value))
    }

    fn git_repository_transport(&self) -> GitRepositoryTransport {
        match self {
            Self::Token(_) | Self::OAuth(_) => GitRepositoryTransport::TokenHttps,
            Self::WebSession(_) => GitRepositoryTransport::SystemSsh,
        }
    }

    fn git_http_extra_header(&self) -> Option<String> {
        match self {
            Self::Token(token) | Self::OAuth(token) => Some(format!(
                "Authorization: Basic {}",
                STANDARD.encode(format!("oauth2:{}", token.as_str()))
            )),
            Self::WebSession(_) => None,
        }
    }
}

impl GitLabService {
    pub fn new(
        db: Database,
        secrets: Arc<dyn SecretStore>,
        app_data_dir: &Path,
    ) -> AppResult<Self> {
        let cache_root = app_data_dir.join("cache").join("gitlab");
        let web_sessions_root = app_data_dir.join("web-sessions");
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .redirect(Policy::none())
            .user_agent("MiaoGit/0.1 GitLab")
            .build()?;
        Ok(Self {
            oauth: Arc::new(crate::forge::oauth::OAuthManager::new(
                db.clone(),
                secrets.clone(),
            )?),
            db,
            secrets,
            client,
            cache_root,
            web_sessions_root,
            diff_cache: DiffCache::default(),
            version_requests: Arc::default(),
            commit_requests: Arc::default(),
            recent_commits: Arc::new(Mutex::new(HashMap::new())),
            app: None,
            web_panel_navigation_bypass: Arc::new(Mutex::new(HashMap::new())),
            web_panel_diff_navigation_requests: Arc::new(Mutex::new(HashMap::new())),
            web_panel_diff_interceptions: Arc::new(Mutex::new(HashMap::new())),
            web_panel_locations: Arc::new(Mutex::new(HashMap::new())),
            web_panel_active_pages: Arc::new(Mutex::new(HashMap::new())),
            web_panel_store_owners: Arc::new(Mutex::new(HashMap::new())),
            web_panel_last_used: Arc::new(Mutex::new(HashMap::new())),
            web_panel_last_cache_evict: Arc::new(Mutex::new(HashMap::new())),
            web_panel_just_created_url: Arc::new(Mutex::new(HashMap::new())),
            recent_projects: Arc::new(Mutex::new(HashMap::new())),
            recent_project_summaries: Arc::new(Mutex::new(HashMap::new())),
            resolved_mr_handoff: Arc::new(Mutex::new(HashMap::new())),
            web_session_auth_cache: Arc::new(Mutex::new(HashMap::new())),
            web_session_csrf_cache: Arc::new(Mutex::new(HashMap::new())),
            web_session_auth_load: Arc::new(Mutex::new(HashMap::new())),
            web_session_file_lock: Arc::new(Mutex::new(())),
            web_session_restore_locks: Arc::new(Mutex::new(HashMap::new())),
            restored_web_session_stores: Arc::new(Mutex::new(HashMap::new())),
            web_session_signed_out_hosts: Arc::new(Mutex::new(HashSet::new())),
        })
    }

    pub fn with_oauth(mut self, oauth: Arc<crate::forge::oauth::OAuthManager>) -> Self {
        self.oauth = oauth;
        self
    }

    pub fn with_app(mut self, app: AppHandle) -> Self {
        self.app = Some(app);
        self
    }

    pub fn list_connections(&self) -> AppResult<Vec<Connection>> {
        self.db
            .gitlab_connection_list()?
            .into_iter()
            .map(|mut value| {
                value.has_token = self.secrets.get(&token_account(&value.id))?.is_some();
                Ok(value)
            })
            .collect()
    }

    pub fn get_connection(&self, id: &str) -> AppResult<Connection> {
        let mut value = self.db.gitlab_connection_get(id)?;
        value.has_token = self.secrets.get(&token_account(id))?.is_some();
        Ok(value)
    }

    pub fn save_connection(&self, input: ConnectionInput) -> AppResult<Connection> {
        let display_name = input.display_name.trim();
        if display_name.is_empty() || display_name.len() > 100 {
            return Err(AppError::InvalidInput(
                "GitLab connection name is required".into(),
            ));
        }
        let (base_url, api_base_url, normalized_origin) = normalize_instance_url(&input.base_url)?;
        let token = input
            .token
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(str::trim);
        if let Some(token) = token {
            if token.len() > 4096 || token.chars().any(char::is_control) {
                return Err(AppError::InvalidInput(
                    "GitLab access token is invalid".into(),
                ));
            }
        }
        if input.use_web_session && token.is_some() {
            return Err(AppError::InvalidInput(
                "Choose either GitLab web login or an access token".into(),
            ));
        }
        let id = input.id.unwrap_or_else(|| Uuid::now_v7().to_string());
        if id.len() > 80
            || !id
                .chars()
                .all(|value| value.is_ascii_alphanumeric() || value == '-')
        {
            return Err(AppError::InvalidInput(
                "GitLab connection id is invalid".into(),
            ));
        }
        let previous = self.db.gitlab_connection_get(&id).ok();
        let had_token = self.secrets.get(&token_account(&id))?.is_some();
        if !input.use_web_session && token.is_none() && !had_token {
            return Err(AppError::InvalidInput(
                "GitLab access token is required for token login".into(),
            ));
        }
        let replacing_authentication = input.use_web_session || token.is_some();
        let value = Connection {
            id: id.clone(),
            display_name: display_name.into(),
            base_url,
            api_base_url,
            normalized_origin,
            remote_user_id: previous
                .as_ref()
                .and_then(|value| value.remote_user_id.clone()),
            remote_username: previous
                .as_ref()
                .and_then(|value| value.remote_username.clone()),
            auth_state: if replacing_authentication {
                "unverified".into()
            } else {
                previous
                    .as_ref()
                    .map_or_else(|| "unverified".into(), |value| value.auth_state.clone())
            },
            enabled: input
                .enabled
                .unwrap_or_else(|| previous.as_ref().is_none_or(|value| value.enabled)),
            has_token: false,
            last_tested_at: previous
                .as_ref()
                .and_then(|value| value.last_tested_at.clone()),
            last_success_at: previous
                .as_ref()
                .and_then(|value| value.last_success_at.clone()),
            last_error_code: previous
                .as_ref()
                .and_then(|value| value.last_error_code.clone()),
            created_at: String::new(),
            updated_at: String::new(),
        };
        let saved = self.db.gitlab_connection_upsert(&value)?;
        if input.use_web_session {
            self.secrets.delete(&token_account(&id))?;
        } else if let Some(token) = token {
            if let Err(error) = self.secrets.set(&token_account(&id), token) {
                if previous.is_none() {
                    let account = token_account(&id);
                    let _ = self.db.gitlab_connection_delete(&id, Some(&account));
                }
                return Err(error);
            }
        }
        if replacing_authentication {
            self.web_session_auth_cache.lock().remove(&id);
            self.web_session_csrf_cache.lock().remove(&id);
            self.invalidate_connection_caches(&id);
        }
        let mut saved = saved;
        saved.has_token = self.secrets.get(&token_account(&id))?.is_some();
        let origin_changed = previous
            .as_ref()
            .is_some_and(|value| value.base_url != saved.base_url);
        if origin_changed || saved.has_token {
            self.close_web_panel(&id);
        }
        if origin_changed {
            self.invalidate_connection_caches(&id);
            let previous_store_id = self.db.gitlab_web_session_store_id(&id).ok();
            self.db.gitlab_web_session_store_clear(&id)?;
            if let (Some(previous_store_id), Some(previous_url)) = (
                previous_store_id,
                previous
                    .as_ref()
                    .and_then(|value| Url::parse(&value.base_url).ok()),
            ) {
                self.cleanup_persisted_web_session_for_removed_site(
                    &previous_store_id,
                    previous_url.host_str(),
                );
            }
            let cache = self.cache_root.join(&id);
            if cache.exists() {
                std::fs::remove_dir_all(&cache)?;
            }
            crate::git::process::invalidate_known_commits(&cache);
            self.diff_cache.invalidate_prefix(&cache);
        }
        Ok(saved)
    }

    pub fn delete_connection(&self, id: &str) -> AppResult<()> {
        let previous = self.db.gitlab_connection_get(id).ok();
        let previous_store_id = self.db.gitlab_web_session_store_id(id).ok();
        self.close_web_panel(id);
        self.invalidate_connection_caches(id);
        self.web_session_auth_cache.lock().remove(id);
        self.web_session_csrf_cache.lock().remove(id);
        let account = token_account(id);
        self.db.gitlab_connection_delete(id, Some(&account))?;
        if let Some(previous_store_id) = previous_store_id {
            let previous_host = previous
                .as_ref()
                .and_then(|value| Url::parse(&value.base_url).ok())
                .and_then(|url| url.host_str().map(str::to_owned));
            self.cleanup_persisted_web_session_for_removed_site(
                &previous_store_id,
                previous_host.as_deref(),
            );
        }
        let cache = self.cache_root.join(id);
        if cache.exists() {
            std::fs::remove_dir_all(&cache)?;
        }
        crate::git::process::invalidate_known_commits(&cache);
        self.diff_cache.invalidate_prefix(&cache);
        Ok(())
    }

    fn invalidate_connection_caches(&self, connection_id: &str) {
        self.recent_projects
            .lock()
            .retain(|(conn, _), _| conn != connection_id);
        self.recent_project_summaries
            .lock()
            .retain(|(conn, _), _| conn != connection_id);
        self.resolved_mr_handoff
            .lock()
            .retain(|(conn, _, _), _| conn != connection_id);
        self.recent_commits
            .lock()
            .retain(|key, _| key.0 != connection_id);
        self.commit_requests
            .lock()
            .retain(|key, _| key.0 != connection_id);
    }

    fn invalidate_mr_handoff(&self, connection_id: &str, project_id: i64, iid: i64) {
        self.resolved_mr_handoff
            .lock()
            .remove(&(connection_id.to_owned(), project_id, iid));
        self.recent_commits
            .lock()
            .retain(|key, _| !(key.0 == connection_id && key.3 == project_id && key.4 == iid));
        self.commit_requests
            .lock()
            .retain(|key, _| !(key.0 == connection_id && key.3 == project_id && key.4 == iid));
    }

    fn invalidate_mr_commits_if_head_changed(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        head_sha: Option<&str>,
    ) {
        let Some(head_sha) = head_sha.filter(|sha| !sha.is_empty()) else {
            return;
        };
        let mut changed = false;
        self.recent_commits.lock().retain(|key, (_, commits)| {
            let stale = key.0 == connection_id
                && key.3 == project_id
                && key.4 == iid
                && commits.first().map(|commit| commit.id.as_str()) != Some(head_sha);
            if stale {
                changed = true;
            }
            !stale
        });
        if changed {
            self.commit_requests
                .lock()
                .retain(|key, _| !(key.0 == connection_id && key.3 == project_id && key.4 == iid));
        }
    }

    fn spawn_evict_memory_cache(&self, label: &str) {
        let Some(app) = self.app.clone() else {
            return;
        };
        if crate::storage::is_stopping(&app) || crate::storage::is_rotating(&app, label) {
            return;
        }
        let now = Instant::now();
        {
            let mut evicted = self.web_panel_last_cache_evict.lock();
            if evicted.get(label).is_some_and(|last| {
                now.saturating_duration_since(*last) < WEB_PANEL_CACHE_EVICT_COOLDOWN
            }) {
                return;
            }
            evicted.insert(label.to_owned(), now);
        }
        let label = label.to_owned();
        tauri::async_runtime::spawn(async move {
            crate::storage::evict_memory_cache(&app, &label).await;
        });
    }

    pub async fn maintain_web_panels(&self) {
        let now = Instant::now();
        self.recent_projects.lock().retain(|_, (recorded, _)| {
            now.saturating_duration_since(*recorded) < RECENT_PROJECT_TTL
        });
        self.recent_project_summaries
            .lock()
            .retain(|_, (recorded, _)| {
                now.saturating_duration_since(*recorded) < RECENT_PROJECT_TTL
            });
        self.resolved_mr_handoff.lock().retain(|_, (recorded, _)| {
            now.saturating_duration_since(*recorded) < RESOLVED_MR_HANDOFF_TTL
        });
        self.recent_commits.lock().retain(|_, (recorded, _)| {
            now.saturating_duration_since(*recorded) < RECENT_COMMITS_TTL
        });
        self.commit_requests
            .lock()
            .retain(|_, request| request.strong_count() > 0);
        self.version_requests
            .lock()
            .retain(|_, request| request.strong_count() > 0);

        let Some(app) = self.app.as_ref() else {
            return;
        };
        if crate::storage::is_stopping(app) {
            return;
        }

        let webviews = app.webviews();
        let live_labels: HashSet<String> = webviews.keys().cloned().collect();
        self.web_panel_last_used
            .lock()
            .retain(|label, _| live_labels.contains(label));
        self.web_panel_last_cache_evict
            .lock()
            .retain(|label, _| live_labels.contains(label));
        self.web_panel_just_created_url
            .lock()
            .retain(|label, (_, created_at)| {
                live_labels.contains(label)
                    && now.saturating_duration_since(*created_at)
                        <= WEB_PANEL_INITIAL_NAV_DEDUP_WINDOW
            });

        let stores_with_login_host: HashSet<String> = webviews
            .keys()
            .filter_map(|label| label.strip_prefix("gitlab-login-").map(str::to_owned))
            .collect();
        let active_labels: HashSet<String> = self
            .web_panel_active_pages
            .lock()
            .iter()
            .map(|(conn, page)| web_panel_label(conn, page))
            .collect();
        let store_owners = self.web_panel_store_owners.lock().clone();
        let snapshots = {
            let mut last_used = self.web_panel_last_used.lock();
            let mut snapshots = Vec::new();
            for label in webviews.keys() {
                if parse_web_panel_label(label).is_none() {
                    continue;
                }
                let used = *last_used.entry(label.clone()).or_insert(now);
                snapshots.push(WebPanelSnapshot {
                    label: label.clone(),
                    last_used: used,
                    store_owner: store_owners.get(label).cloned(),
                    active: active_labels.contains(label),
                });
            }
            snapshots
        };

        let candidates = select_web_panels_to_hibernate(
            &snapshots,
            &stores_with_login_host,
            now,
            MAX_WARM_BACKGROUND_WEB_PANELS,
            IDLE_WEB_PANEL_HIBERNATE_AFTER,
        );
        for label in candidates {
            let Some((conn_id, page_id)) = parse_web_panel_label(&label) else {
                continue;
            };
            let is_active = || {
                self.web_panel_active_pages
                    .lock()
                    .get(conn_id)
                    .is_some_and(|page| page == page_id)
            };
            if crate::storage::is_stopping(app)
                || is_active()
                || crate::storage::is_rotating(app, &label)
            {
                continue;
            }
            let store_owner = self.web_panel_store_owners.lock().get(&label).cloned();
            let effective_store = store_owner
                .clone()
                .or_else(|| self.web_panel_store_id(conn_id).ok());
            if effective_store
                .as_deref()
                .is_some_and(|store| crate::storage::has_active_operation(app, store))
            {
                continue;
            }
            if !crate::storage::can_hibernate_webview(app, &label).await {
                continue;
            }
            if crate::storage::is_stopping(app)
                || is_active()
                || crate::storage::is_rotating(app, &label)
                || effective_store
                    .as_deref()
                    .is_some_and(|store| crate::storage::has_active_operation(app, store))
            {
                continue;
            }
            if let Some(webview) = app.get_webview(&label) {
                self.persist_web_panel_url_direct(conn_id, page_id, &webview);
            } else {
                continue;
            }
            if let Some(store_id) = store_owner.as_deref() {
                self.persist_web_session_cookies(app, store_id).await;
            }
            if crate::storage::is_stopping(app)
                || is_active()
                || crate::storage::is_rotating(app, &label)
                || effective_store
                    .as_deref()
                    .is_some_and(|store| crate::storage::has_active_operation(app, store))
            {
                continue;
            }
            if let Some(store_id) = store_owner.as_deref() {
                let has_other_host = app.get_webview(&web_login_window_label(store_id)).is_some()
                    || self
                        .web_panel_store_owners
                        .lock()
                        .iter()
                        .any(|(other_label, owner)| {
                            other_label != &label
                                && owner == store_id
                                && app.get_webview(other_label).is_some()
                        });
                if !has_other_host {
                    continue;
                }
            }
            self.web_panel_locations.lock().remove(&label);
            self.web_panel_navigation_bypass.lock().remove(&label);
            self.web_panel_diff_navigation_requests
                .lock()
                .remove(&label);
            self.web_panel_diff_interceptions.lock().remove(&label);
            self.web_panel_store_owners.lock().remove(&label);
            self.web_panel_last_used.lock().remove(&label);
            self.web_panel_last_cache_evict.lock().remove(&label);
            self.web_panel_just_created_url.lock().remove(&label);
            crate::storage::unregister_webview(app, &label);
            if let Some(webview) = app.get_webview(&label) {
                let _ = webview.close();
            }
        }
    }

    pub(crate) fn close_web_panel(&self, id: &str) {
        let prefix = web_panel_connection_prefix(id);
        self.web_panel_active_pages.lock().remove(id);
        let Some(app) = self.app.as_ref() else {
            return;
        };
        for (label, webview) in app.webviews() {
            if label.starts_with(&prefix) {
                self.web_panel_locations.lock().remove(&label);
                self.web_panel_navigation_bypass.lock().remove(&label);
                self.web_panel_diff_navigation_requests
                    .lock()
                    .remove(&label);
                self.web_panel_diff_interceptions.lock().remove(&label);
                self.web_panel_store_owners.lock().remove(&label);
                self.web_panel_last_used.lock().remove(&label);
                self.web_panel_last_cache_evict.lock().remove(&label);
                self.web_panel_just_created_url.lock().remove(&label);
                crate::storage::unregister_webview(app, &label);
                let _ = webview.close();
            }
        }
    }

    pub fn close_web_page(&self, id: &str, page_id: &str) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let label = web_panel_label(id, page_id);
        self.web_panel_locations.lock().remove(&label);
        let store_id = self
            .web_panel_store_owners
            .lock()
            .remove(&label)
            .or_else(|| self.db.gitlab_web_session_store_id(id).ok());
        self.web_panel_navigation_bypass.lock().remove(&label);
        self.web_panel_diff_navigation_requests
            .lock()
            .remove(&label);
        self.web_panel_diff_interceptions.lock().remove(&label);
        self.web_panel_last_used.lock().remove(&label);
        self.web_panel_last_cache_evict.lock().remove(&label);
        self.web_panel_just_created_url.lock().remove(&label);
        if let Some(store_id) = store_id {
            self.spawn_persist_web_session_cookies(&store_id);
        }
        let was_active = self
            .web_panel_active_pages
            .lock()
            .get(id)
            .is_some_and(|active| active == page_id);
        if was_active {
            if let Some(webview) = self.app.as_ref().and_then(|app| app.get_webview(&label)) {
                self.persist_web_panel_url(id, page_id, &webview);
            }
            self.web_panel_active_pages.lock().remove(id);
        }
        if let Some(app) = self.app.as_ref() {
            crate::storage::unregister_webview(app, &label);
        }
        if let Some(webview) = self.app.as_ref().and_then(|app| app.get_webview(&label)) {
            webview
                .close()
                .map_err(|error| AppError::Runtime(error.to_string()))?;
        }
        Ok(())
    }

    pub async fn start_web_login(&self, id: &str) -> AppResult<()> {
        let connection = self.get_connection(id)?;
        if connection.has_token {
            return Err(AppError::InvalidInput(
                "Switch this GitLab connection to web login first".into(),
            ));
        }
        self.web_session_auth_cache.lock().remove(id);
        self.web_session_csrf_cache.lock().remove(id);
        let url = Url::parse(&connection.base_url)?;
        let store_id = self.db.gitlab_web_session_store_id(id)?;
        self.restore_web_session_cookies_if_needed(&store_id).await;
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web login is unavailable in this runtime".into())
        })?;
        crate::storage::wait_ready(app).await;
        let _navigation = crate::storage::website_navigation(app, &store_id).await?;
        let label = web_login_window_label(&store_id);
        if let Some(window) = app.get_webview_window(&label) {
            window
                .navigate(url)
                .map_err(|error| AppError::Runtime(error.to_string()))?;
            window
                .show()
                .map_err(|error| AppError::Runtime(error.to_string()))?;
            window
                .set_focus()
                .map_err(|error| AppError::Runtime(error.to_string()))?;
            return Ok(());
        }
        let page_load_service = self.clone();
        let page_load_store_id = store_id.clone();
        let navigation_app = app.clone();
        let navigation_label = label.clone();
        let document_app = app.clone();
        let document_label = label.clone();
        WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::External(url))
            .data_store_identifier(web_data_store_identifier(&store_id))
            .initialization_script_for_all_frames(crate::storage::guard_script(app, &store_id))
            .general_autofill_enabled(true)
            .title(format!("Sign in to {}", connection.display_name))
            .inner_size(980.0, 760.0)
            .on_navigation(move |url| {
                allow_website_navigation(&navigation_app, &navigation_label, url)
            })
            .on_page_load(move |_window, payload| {
                if crate::storage::is_rotating(&document_app, &document_label) {
                    return;
                }
                if payload.event() == PageLoadEvent::Finished {
                    crate::storage::document_loaded(&document_app, &document_label);
                    page_load_service
                        .record_web_session_page_load(&page_load_store_id, payload.url());
                }
            })
            .build()
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        crate::storage::register_webview(app, &label, &store_id);
        Ok(())
    }

    pub async fn show_web_panel(
        &self,
        id: &str,
        page_id: &str,
        bounds: ReviewWebPanelBounds,
        initial_url: Option<&str>,
    ) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let connection = self.web_panel_connection(id)?;
        let bounds = validate_web_panel_bounds(bounds)?;
        let github = self
            .db
            .forge_connection(id)
            .is_ok_and(|value| value.forge == ForgeKind::Github);
        let store_id = self.web_panel_store_id(id)?;
        if !github {
            self.restore_web_session_cookies_if_needed(&store_id).await;
        }
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web panel is unavailable in this runtime".into())
        })?;
        crate::storage::wait_ready(app).await;
        let label = web_panel_label(id, page_id);
        let _navigation = crate::storage::website_navigation(app, &store_id).await?;
        let (panel_position, panel_size) = web_panel_layout(app, &bounds)?;
        let sibling_prefix = web_panel_connection_prefix(id);
        let previous_active_label = self
            .web_panel_active_pages
            .lock()
            .get(id)
            .map(|page| web_panel_label(id, page));
        let now = Instant::now();
        for (sibling_label, sibling) in app.webviews() {
            if sibling_label.starts_with(&sibling_prefix) && sibling_label != label {
                if let Some(sibling_page_id) = sibling_label.strip_prefix(&sibling_prefix) {
                    self.persist_web_panel_url(id, sibling_page_id, &sibling);
                }
                prepare_panel_host(&sibling, false)?;
                if previous_active_label.as_deref() == Some(sibling_label.as_str()) {
                    self.web_panel_last_used
                        .lock()
                        .insert(sibling_label.clone(), now);
                    self.spawn_evict_memory_cache(&sibling_label);
                }
            }
        }
        self.web_panel_active_pages
            .lock()
            .insert(id.to_owned(), page_id.to_owned());
        self.web_panel_last_used.lock().insert(label.clone(), now);
        let mut initial_diff_url = None;
        let webview = if let Some(webview) = app.get_webview(&label) {
            webview
        } else {
            let restored_url = self.db.gitlab_web_panel_url(id, page_id)?;
            let initial_url =
                validated_web_panel_url(&connection, restored_url.as_deref(), initial_url)?;
            let initial_url = if valid_web_panel_url_for_app(app, &initial_url) {
                initial_url
            } else {
                let fallback = Url::parse(&connection.base_url)?;
                if !valid_web_panel_url_for_app(app, &fallback) {
                    return Err(AppError::Security(
                        "The MiaoGit application origin cannot be opened as a website".into(),
                    ));
                }
                fallback
            };
            let initial_site = self
                .panel_site_for_url(&connection, &initial_url)
                .unwrap_or_else(|| connection.clone());
            if local_diff_route_key(&initial_site, &initial_url).is_some() {
                initial_diff_url = Some(initial_url.clone());
            }
            let navigation_app = app.clone();
            let navigation_connection = connection.clone();
            let navigation_connection_id = id.to_owned();
            let navigation_page_id = page_id.to_owned();
            let navigation_label = label.clone();
            let navigation_db = self.db.clone();
            let navigation_service = self.clone();
            let panel_key = Uuid::new_v4().to_string();
            let navigation_key = panel_key.clone();
            let popup_key = panel_key.clone();
            let popup_owner = connection.clone();
            let navigation_requests = self.web_panel_diff_navigation_requests.clone();
            let new_window_app = app.clone();
            let new_window_connection_id = id.to_owned();
            let new_window_page_id = page_id.to_owned();
            let new_window_label = label.clone();
            let new_window_service = self.clone();
            let page_load_db = self.db.clone();
            let page_load_app = app.clone();
            let page_load_connection = connection.clone();
            let page_load_connection_id = id.to_owned();
            let page_load_page_id = page_id.to_owned();
            let navigation_active_pages = self.web_panel_active_pages.clone();
            let page_load_active_pages = self.web_panel_active_pages.clone();
            let page_load_bypass = self.web_panel_navigation_bypass.clone();
            let page_load_interceptions = self.web_panel_diff_interceptions.clone();
            let page_load_label = label.clone();
            let page_load_auth_cache = self.web_session_auth_cache.clone();
            let page_load_csrf_cache = self.web_session_csrf_cache.clone();
            let page_load_service = self.clone();
            let navigation_store_id = store_id.clone();
            let page_load_store_id = store_id.clone();
            let created_initial_url = initial_url.clone();
            let builder = WebviewBuilder::new(&label, WebviewUrl::External(initial_url))
                .data_store_identifier(web_data_store_identifier(&store_id))
                .initialization_script_for_all_frames(crate::storage::guard_script(app, &store_id))
                .general_autofill_enabled(true)
                .initialization_script(gitlab_diff_navigation_script(&connection, &panel_key))
                .initialization_script(include_str!("webview/find.js"))
                .on_navigation(move |target| {
                    if crate::storage::is_rotating(&navigation_app, &navigation_label) {
                        return allow_website_navigation(
                            &navigation_app,
                            &navigation_label,
                            target,
                        );
                    }
                    if is_gitlab_detection_report(target) {
                        if github {
                            return false;
                        }
                        let current = navigation_app
                            .get_webview(&navigation_label)
                            .and_then(|webview| webview_current_url(&webview).ok())
                            .filter(|current| {
                                valid_web_panel_url_for_app(&navigation_app, current)
                            });
                        if let Some((base, current)) = current.as_ref().and_then(|current| {
                            validated_gitlab_detection(target, current).map(|base| (base, current))
                        }) {
                            let scoped = navigation_service
                                .panel_site_for_url(&navigation_connection, current);
                            let site = if scoped.as_ref().is_some_and(|site| {
                                site.base_url.trim_end_matches('/')
                                    == base.as_str().trim_end_matches('/')
                            }) {
                                scoped
                            } else {
                                navigation_service
                                    .confirm_detected_site(
                                        &base,
                                        &navigation_connection_id,
                                        &navigation_store_id,
                                    )
                                    .ok()
                                    .and_then(|_| {
                                        navigation_service
                                            .panel_site_for_url(&navigation_connection, current)
                                    })
                            };
                            if let Some(site) = site {
                                navigation_service.emit_web_panel_instance(
                                    &navigation_app,
                                    &navigation_connection_id,
                                    &navigation_page_id,
                                    current,
                                    &site,
                                );
                                if let Some(webview) = navigation_app.get_webview(&navigation_label)
                                {
                                    let _ = webview.eval(gitlab_diff_navigation_script(
                                        &site,
                                        &navigation_key,
                                    ));
                                }
                            }
                        }
                        return false;
                    }
                    if is_web_panel_location_report(target) {
                        let current_url = navigation_app
                            .get_webview(&navigation_label)
                            .and_then(|webview| webview_current_url(&webview).ok())
                            .filter(|current| {
                                valid_web_panel_url_for_app(&navigation_app, current)
                            });
                        if let Some(url) = current_url
                            .as_ref()
                            .and_then(|current| web_panel_reported_location(target, current))
                        {
                            navigation_service.observe_panel_location(
                                &navigation_app,
                                &navigation_connection,
                                &navigation_page_id,
                                &url,
                            );
                            emit_web_panel_location(
                                &navigation_app,
                                &navigation_connection,
                                &navigation_connection_id,
                                &navigation_page_id,
                                &url,
                            );
                            if navigation_active_pages
                                .lock()
                                .get(&navigation_connection_id)
                                .is_some_and(|active| active == &navigation_page_id)
                                && restorable_panel_url(&url)
                            {
                                let _ = navigation_db.gitlab_web_panel_url_set(
                                    &navigation_connection_id,
                                    &navigation_page_id,
                                    url.as_str(),
                                );
                            }
                        }
                        return false;
                    }
                    if !allow_website_navigation(&navigation_app, &navigation_label, target) {
                        return false;
                    }
                    !take_web_panel_diff_navigation_request(
                        &navigation_requests,
                        &navigation_label,
                        target,
                    ) || !navigation_service.intercept_panel_diff(
                        &navigation_app,
                        &navigation_connection,
                        &navigation_page_id,
                        target,
                        false,
                    )
                })
                .on_new_window(move |target, _| {
                    if crate::storage::is_rotating(&new_window_app, &new_window_label) {
                        return NewWindowResponse::Deny;
                    }
                    if target
                        .fragment()
                        .is_some_and(|fragment| fragment.starts_with(website::LINK_MARKER))
                    {
                        if let Some(panel) = new_window_app.get_webview(&new_window_label) {
                            if let Some(url) =
                                webview_current_url(&panel).ok().and_then(|current| {
                                    website::clicked_url(&target, &current, &popup_key)
                                })
                            {
                                if valid_web_panel_url_for_app(&new_window_app, &url)
                                    && !new_window_service.intercept_panel_diff(
                                        &new_window_app,
                                        &popup_owner,
                                        &new_window_page_id,
                                        &url,
                                        false,
                                    )
                                {
                                    let _ = panel.navigate(url);
                                }
                            }
                        }
                        return NewWindowResponse::Deny;
                    }
                    if !valid_web_panel_url_for_app(&new_window_app, &target) {
                        return NewWindowResponse::Deny;
                    }
                    let current_url = new_window_app
                        .get_webview(&new_window_label)
                        .and_then(|webview| webview_current_url(&webview).ok());
                    let page_action_allowed = current_url.as_ref().is_some_and(|current| {
                        new_window_service
                            .panel_site_for_url(&popup_owner, current)
                            .is_some_and(|site| {
                                gitlab_web_page_action_allowed(&site, current, &target)
                            })
                    });
                    if let Some(shortcut_number) =
                        gitlab_web_page_shortcut(&target).filter(|_| page_action_allowed)
                    {
                        let _ = new_window_app.emit_to(
                            "main",
                            "gitlab://web-page-shortcut-requested",
                            ReviewWebPageShortcutRequest {
                                connection_id: new_window_connection_id.clone(),
                                source_page_id: new_window_page_id.clone(),
                                shortcut_number,
                            },
                        );
                        return NewWindowResponse::Deny;
                    }
                    if page_action_allowed && target.fragment() == Some("__miaogit_gitlab_refresh")
                    {
                        let _ = new_window_app.emit_to(
                            "main",
                            "gitlab://web-panel-event",
                            json!({
                                "connectionId": new_window_connection_id,
                                "pageId": new_window_page_id,
                                "kind": "refresh",
                            }),
                        );
                        return NewWindowResponse::Deny;
                    }
                    let _ = new_window_app.emit_to(
                        "main",
                        "gitlab://web-page-open-requested",
                        ReviewWebPageOpenRequest {
                            request_id: Uuid::now_v7().to_string(),
                            connection_id: new_window_connection_id.clone(),
                            source_page_id: new_window_page_id.clone(),
                            url: target.to_string(),
                        },
                    );
                    NewWindowResponse::Deny
                })
                .on_page_load(move |_webview, payload| {
                    if crate::storage::is_rotating(&page_load_app, &page_load_label) {
                        return;
                    }
                    if !valid_web_panel_url_for_app(&page_load_app, payload.url()) {
                        return;
                    }
                    if payload.event() == PageLoadEvent::Started {
                        let route_key = page_load_service
                            .panel_site_for_url(&page_load_connection, payload.url())
                            .and_then(|site| local_diff_route_key(&site, payload.url()));
                        reconcile_committed_web_panel_navigation(
                            &page_load_bypass,
                            &page_load_interceptions,
                            &page_load_label,
                            route_key.as_deref(),
                        );
                    }
                    emit_web_panel_location(
                        &page_load_app,
                        &page_load_connection,
                        &page_load_connection_id,
                        &page_load_page_id,
                        payload.url(),
                    );
                    let _ = page_load_app.emit_to(
                        "main",
                        "gitlab://web-panel-event",
                        json!({
                            "connectionId": page_load_connection_id,
                            "pageId": page_load_page_id,
                            "kind": "loading",
                            "loading": payload.event() == PageLoadEvent::Started,
                        }),
                    );
                    if payload.event() == PageLoadEvent::Finished {
                        crate::storage::document_loaded(&page_load_app, &page_load_label);
                        page_load_service.observe_panel_location(
                            &page_load_app,
                            &page_load_connection,
                            &page_load_page_id,
                            payload.url(),
                        );
                        if !github {
                            page_load_service
                                .record_web_session_page_load(&page_load_store_id, payload.url());
                        }
                        if let Some(site) = page_load_service
                            .panel_site_for_url(&page_load_connection, payload.url())
                        {
                            // Only the saved GitLab instance can rotate native
                            // API authentication; ordinary browser pages never
                            // supply or receive GitLab API credentials.
                            page_load_auth_cache.lock().remove(&site.id);
                            page_load_csrf_cache.lock().remove(&site.id);
                            page_load_service.emit_web_panel_instance(
                                &page_load_app,
                                &page_load_connection_id,
                                &page_load_page_id,
                                payload.url(),
                                &site,
                            );
                        }
                        if page_load_active_pages
                            .lock()
                            .get(&page_load_connection_id)
                            .is_some_and(|active| active == &page_load_page_id)
                            && restorable_panel_url(payload.url())
                        {
                            let _ = page_load_db.gitlab_web_panel_url_set(
                                &page_load_connection_id,
                                &page_load_page_id,
                                payload.url().as_str(),
                            );
                        }
                    }
                });
            let builder = if github {
                builder
            } else {
                builder.initialization_script(include_str!("webview/file_tree.js"))
            };
            // WebKit exposes subframe navigation to our denial handler.
            // WebView2 does not, so other platforms use native URL polling
            // from web_panel_history instead of inserting reporting frames.
            #[cfg(target_os = "macos")]
            let builder = builder
                .initialization_script(include_str!("webview/navigation.js"))
                .initialization_script(include_str!("webview/detection.js"));
            let window = app
                .get_window("main")
                .ok_or_else(|| AppError::Runtime("MiaoGit main window is unavailable".into()))?;
            let webview = window
                .add_child(builder, panel_position, panel_size)
                .map_err(|error| AppError::Runtime(error.to_string()))?;
            self.web_panel_just_created_url
                .lock()
                .insert(label.clone(), (created_initial_url, Instant::now()));
            crate::storage::register_webview(app, &label, &store_id);
            if !github {
                self.web_panel_store_owners
                    .lock()
                    .insert(label.clone(), store_id);
            }
            webview
        };
        // Wry computes bounds in its current native superview's coordinates.
        prepare_panel_host(&webview, true)?;
        webview
            .set_bounds(tauri::Rect {
                position: panel_position.into(),
                size: panel_size.into(),
            })
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        webview
            .show()
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        webview
            .set_focus()
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        if let Some(url) = initial_diff_url {
            self.intercept_panel_diff(app, &connection, page_id, &url, true);
        }
        if let Ok(url) = webview_current_url(&webview) {
            emit_web_panel_location(app, &connection, id, page_id, &url);
            if let Some(site) = self.panel_site_for_url(&connection, &url) {
                self.emit_web_panel_instance(app, id, page_id, &url, &site);
            }
        }
        Ok(())
    }

    pub fn hide_web_panel(&self, id: Option<&str>, page_id: Option<&str>) -> AppResult<()> {
        let Some(app) = self.app.as_ref() else {
            return Ok(());
        };
        if let Some(id) = id {
            if let Ok(store_id) = self.db.gitlab_web_session_store_id(id) {
                self.spawn_persist_web_session_cookies(&store_id);
            }
            let previous_active_label = self
                .web_panel_active_pages
                .lock()
                .get(id)
                .map(|page| web_panel_label(id, page));
            let now = Instant::now();
            if let Some(page_id) = page_id {
                validate_web_page_id(page_id)?;
                let label = web_panel_label(id, page_id);
                self.web_panel_just_created_url.lock().remove(&label);
                if let Some(webview) = app.get_webview(&label) {
                    self.persist_web_panel_url(id, page_id, &webview);
                    prepare_panel_host(&webview, false)?;
                    if previous_active_label.as_deref() == Some(label.as_str()) {
                        self.web_panel_last_used.lock().insert(label.clone(), now);
                    }
                    self.spawn_evict_memory_cache(&label);
                }
            } else {
                let prefix = web_panel_connection_prefix(id);
                for (label, webview) in app.webviews() {
                    if label.starts_with(&prefix) {
                        self.web_panel_just_created_url.lock().remove(&label);
                        if let Some(sibling_page_id) = label.strip_prefix(&prefix) {
                            self.persist_web_panel_url(id, sibling_page_id, &webview);
                        }
                        prepare_panel_host(&webview, false)?;
                        if previous_active_label.as_deref() == Some(label.as_str()) {
                            self.web_panel_last_used.lock().insert(label.clone(), now);
                            self.spawn_evict_memory_cache(&label);
                        }
                    }
                }
            }
            // A hidden child must not remain the native keyboard target.
            // Stale cleanup for an inactive tab must not disturb a newer one.
            let return_to_native = {
                let mut active = self.web_panel_active_pages.lock();
                if page_id.is_none()
                    || active
                        .get(id)
                        .is_some_and(|page| Some(page.as_str()) == page_id)
                {
                    active.remove(id).is_some() && active.is_empty()
                } else {
                    false
                }
            };
            if return_to_native {
                focus_shell_after_hide(app)?;
            }
            return Ok(());
        }
        let active_pages = self.web_panel_active_pages.lock().clone();
        let return_to_native = !active_pages.is_empty();
        let now = Instant::now();
        for (connection_id, page_id) in active_pages {
            let label = web_panel_label(&connection_id, &page_id);
            if let Some(webview) = app.get_webview(&label) {
                self.persist_web_panel_url(&connection_id, &page_id, &webview);
            }
            self.web_panel_last_used.lock().insert(label.clone(), now);
            self.spawn_evict_memory_cache(&label);
            if let Ok(store_id) = self.db.gitlab_web_session_store_id(&connection_id) {
                self.spawn_persist_web_session_cookies(&store_id);
            }
        }
        for (label, webview) in app.webviews() {
            if label.starts_with(GITLAB_WEB_PANEL_LABEL_PREFIX) {
                self.web_panel_just_created_url.lock().remove(&label);
                prepare_panel_host(&webview, false)?;
            }
        }
        self.web_panel_active_pages.lock().clear();
        if return_to_native {
            focus_shell_after_hide(app)?;
        }
        Ok(())
    }

    pub(crate) fn active_web_panel(&self) -> Option<tauri::Webview> {
        let app = self.app.as_ref()?;
        self.web_panel_active_pages
            .lock()
            .iter()
            .find_map(|(connection, page)| app.get_webview(&web_panel_label(connection, page)))
    }

    pub fn resize_web_panel(
        &self,
        id: &str,
        page_id: &str,
        bounds: ReviewWebPanelBounds,
    ) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let bounds = validate_web_panel_bounds(bounds)?;
        let Some(app) = self.app.as_ref() else {
            return Ok(());
        };
        if !self
            .web_panel_active_pages
            .lock()
            .get(id)
            .is_some_and(|active| active == page_id)
        {
            return Ok(());
        }
        let (panel_position, panel_size) = web_panel_layout(app, &bounds)?;
        let Some(webview) = app.get_webview(&web_panel_label(id, page_id)) else {
            return Ok(());
        };
        webview
            .set_bounds(tauri::Rect {
                position: panel_position.into(),
                size: panel_size.into(),
            })
            .map_err(|error| AppError::Runtime(error.to_string()))
    }

    pub async fn navigate_web_panel(
        &self,
        id: &str,
        page_id: &str,
        target: &str,
        allow_diff_navigation: bool,
        return_from_diff: bool,
    ) -> AppResult<()> {
        let connection = self.web_panel_connection(id)?;
        let target = Url::parse(target)?;
        if !valid_web_panel_location(&target) {
            return Err(AppError::Security(
                "Web address must be an HTTP or HTTPS URL without embedded credentials".into(),
            ));
        }
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web panel is unavailable in this runtime".into())
        })?;
        if !valid_web_panel_url_for_app(app, &target) {
            return Err(AppError::Security(
                "The MiaoGit application origin cannot be opened as a website".into(),
            ));
        }
        validate_web_page_id(page_id)?;
        let _navigation =
            crate::storage::website_navigation(app, &self.web_panel_store_id(id)?).await?;
        let label = web_panel_label(id, page_id);
        let webview = app.get_webview(&label).ok_or_else(|| {
            AppError::Runtime("Open the GitLab web panel before navigating it".into())
        })?;
        let just_created = self.web_panel_just_created_url.lock().remove(&label);
        if should_skip_redundant_initial_navigation(
            just_created.as_ref(),
            &target,
            allow_diff_navigation,
            return_from_diff,
            Instant::now(),
        ) {
            return Ok(());
        }
        self.web_panel_diff_interceptions.lock().remove(&label);
        self.web_panel_navigation_bypass.lock().remove(&label);
        self.web_panel_diff_navigation_requests
            .lock()
            .remove(&label);
        let target_site = self
            .panel_site_for_url(&connection, &target)
            .unwrap_or(connection);
        if let Some(route_key) = local_diff_route_key(&target_site, &target) {
            if allow_diff_navigation {
                self.web_panel_navigation_bypass
                    .lock()
                    .insert(label.clone(), WebPanelNavigationBypass { route_key });
            } else {
                self.web_panel_diff_navigation_requests.lock().insert(
                    label.clone(),
                    WebPanelDiffNavigationRequest {
                        url: target.to_string(),
                        expires_at: Instant::now() + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
                    },
                );
            }
        }
        #[cfg(target_os = "macos")]
        if return_from_diff
            && web_panel_history_action(&webview, true, Some(target.clone())).await?
        {
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        let _ = return_from_diff;
        webview
            .navigate(target)
            .map_err(|error| AppError::Runtime(error.to_string()))
    }

    pub async fn web_panel_history(
        &self,
        id: &str,
        page_id: &str,
        go_back: bool,
    ) -> AppResult<bool> {
        validate_web_page_id(page_id)?;
        let connection = self.web_panel_connection(id)?;
        let Some(app) = self.app.as_ref() else {
            return Ok(false);
        };
        let label = web_panel_label(id, page_id);
        let _navigation = if go_back {
            Some(crate::storage::website_navigation(app, &self.web_panel_store_id(id)?).await?)
        } else {
            None
        };
        if crate::storage::is_rotating(app, &label) {
            return Ok(false);
        }
        let Some(webview) = app.get_webview(&label) else {
            return Ok(false);
        };
        // The frontend already queries native history once per second. Read
        // the actual URL here too, including SPA changes on every platform.
        if !go_back {
            if let Ok(url) = webview_current_url(&webview) {
                self.observe_panel_location(app, &connection, page_id, &url);
                emit_web_panel_location(app, &connection, id, page_id, &url);
            }
        }
        #[cfg(target_os = "macos")]
        {
            web_panel_history_action(&webview, go_back, None).await
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (webview, go_back);
            Ok(false)
        }
    }

    pub async fn reload_website(&self, id: &str, page_id: &str) -> AppResult<()> {
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web panel is unavailable in this runtime".into())
        })?;
        let _navigation =
            crate::storage::website_navigation(app, &self.web_panel_store_id(id)?).await?;
        self.reload_web_panel(id, page_id)
    }

    pub fn reload_web_panel(&self, id: &str, page_id: &str) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let connection = self.web_panel_connection(id)?;
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web panel is unavailable in this runtime".into())
        })?;
        let label = web_panel_label(id, page_id);
        let webview = app.get_webview(&label).ok_or_else(|| {
            AppError::Runtime("Open the GitLab web panel before refreshing it".into())
        })?;
        let target = webview_current_url(&webview)?;
        // Reload a web fallback in place instead of reopening the local diff.
        let target_site = self
            .panel_site_for_url(&connection, &target)
            .unwrap_or(connection);
        if let Some(route_key) = local_diff_route_key(&target_site, &target) {
            self.web_panel_diff_interceptions.lock().remove(&label);
            self.web_panel_navigation_bypass
                .lock()
                .insert(label, WebPanelNavigationBypass { route_key });
        }
        webview
            .reload()
            .map_err(|error| AppError::Runtime(error.to_string()))
    }

    fn persist_web_panel_url(&self, id: &str, page_id: &str, webview: &tauri::Webview) {
        if !self
            .web_panel_active_pages
            .lock()
            .get(id)
            .is_some_and(|active| active == page_id)
        {
            return;
        }
        self.persist_web_panel_url_direct(id, page_id, webview);
    }

    fn persist_web_panel_url_direct(&self, id: &str, page_id: &str, webview: &tauri::Webview) {
        if self.web_panel_connection(id).is_err() {
            return;
        }
        let Ok(url) = webview_current_url(webview) else {
            return;
        };
        if self
            .app
            .as_ref()
            .is_some_and(|app| valid_web_panel_url_for_app(app, &url))
            && restorable_panel_url(&url)
        {
            let _ = self.db.gitlab_web_panel_url_set(id, page_id, url.as_str());
        }
    }

    fn web_panel_connection(&self, id: &str) -> AppResult<Connection> {
        // The browser has its own isolated cookie store. It can show GitLab's
        // sign-in page even before API authentication succeeds, and API tokens
        // remain in the native secret store rather than entering the webview.
        let mut connection = self.db.browser_connection(id)?;
        // Only a display hint for website tabs. A locked/unavailable keychain must
        // not block loading a website, history or restoration. API requests and
        // login changes still use get_connection(), which requires a real read.
        match self.secrets.get(&token_account(id)) {
            Ok(token) => connection.has_token = token.is_some(),
            Err(AppError::Keyring(_)) => {}
            Err(error) => return Err(error),
        }
        Ok(connection)
    }

    fn web_panel_store_id(&self, id: &str) -> AppResult<String> {
        if self
            .db
            .forge_connection(id)
            .is_ok_and(|connection| connection.forge == ForgeKind::Github)
        {
            Ok(id.to_owned())
        } else {
            self.db.gitlab_web_session_store_id(id)
        }
    }

    fn panel_site_for_url(&self, owner: &Connection, target: &Url) -> Option<Connection> {
        if !valid_web_panel_location(target) {
            return None;
        }
        let Some(best) = self.site_for_url(target) else {
            return same_gitlab_instance(owner, target).then(|| owner.clone());
        };
        if owner.base_url == best.base_url && same_gitlab_instance(owner, target) {
            return Some(owner.clone());
        }
        let store_id = self.db.gitlab_web_session_store_id(&owner.id).ok()?;
        let mut candidates = self
            .db
            .gitlab_connection_list()
            .ok()?
            .into_iter()
            .filter(|site| {
                site.base_url == best.base_url
                    && self.db.gitlab_web_session_store_id(&site.id).ok().as_ref()
                        == Some(&store_id)
            });
        let site = candidates.next()?;
        candidates.next().is_none().then_some(site)
    }

    fn observe_panel_location(&self, app: &AppHandle, owner: &Connection, page: &str, url: &Url) {
        let label = web_panel_label(&owner.id, page);
        let previous = self
            .web_panel_locations
            .lock()
            .insert(label.clone(), url.clone());
        if previous.as_ref() == Some(url) {
            return;
        }
        let site = self.panel_site_for_url(owner, url);
        let key = site
            .as_ref()
            .and_then(|site| local_diff_route_key(site, url));
        reconcile_committed_web_panel_navigation(
            &self.web_panel_navigation_bypass,
            &self.web_panel_diff_interceptions,
            &label,
            key.as_deref(),
        );
        if site.as_ref().is_some_and(|site| {
            native_local_diff_navigation_allowed(site, previous.as_ref(), false)
        }) {
            self.intercept_panel_diff(app, owner, page, url, true);
        }
    }

    fn intercept_panel_diff(
        &self,
        app: &AppHandle,
        owner: &Connection,
        page: &str,
        target: &Url,
        committed: bool,
    ) -> bool {
        if !self
            .web_panel_active_pages
            .lock()
            .get(&owner.id)
            .is_some_and(|active| active == page)
        {
            return false;
        }
        let Some(site) = self.panel_site_for_url(owner, target) else {
            return false;
        };
        let Some(mut request) = local_diff_request(&site.id, page, &site, target) else {
            return false;
        };
        if !website::supported_selection(
            target,
            site.base_url == "https://github.com",
            request.commit,
        ) {
            return false;
        }
        if site.base_url == "https://github.com"
            && !self
                .db
                .forge_connection(&site.id)
                .is_ok_and(|value| value.forge == ForgeKind::Github && value.auth_method == "oauth")
        {
            return false;
        }
        let label = web_panel_label(&owner.id, page);
        if take_web_panel_navigation_bypass(&self.web_panel_navigation_bypass, &label, target) {
            return false;
        }
        if begin_web_panel_diff_interception(&self.web_panel_diff_interceptions, &label, target) {
            request.browser_connection_id = Some(owner.id.clone());
            request.committed_navigation = committed;
            if app
                .emit_to("main", "gitlab://local-diff-requested", request)
                .is_err()
            {
                return false;
            }
        }
        true
    }

    fn site_for_url(&self, target: &Url) -> Option<Connection> {
        let connections = self.db.gitlab_connection_list().ok()?;
        matching_gitlab_site(connections, target)
    }

    fn confirm_detected_site(
        &self,
        base: &Url,
        _browser_owner_id: &str,
        physical_store_id: &str,
    ) -> AppResult<Connection> {
        let (base_url, api_base_url, normalized_origin) = normalize_instance_url(base.as_str())?;
        let connections = self.db.gitlab_connection_list()?;
        let existing = connections.into_iter().find(|connection| {
            normalize_instance_url(&connection.base_url)
                .is_ok_and(|(saved_base, _, _)| saved_base == base_url)
        });
        let is_new = existing.is_none();
        let site = if let Some(existing) = existing {
            existing
        } else {
            let id = discovered_gitlab_site_id(&base_url);
            // Automatic browser detection does not opt the user into broad
            // API polling or mutate an existing token-backed connection.
            self.db.gitlab_connection_upsert(&Connection {
                id,
                display_name: base.host_str().unwrap_or("GitLab").to_owned(),
                base_url,
                api_base_url,
                normalized_origin,
                remote_user_id: None,
                remote_username: None,
                auth_state: "unverified".into(),
                enabled: false,
                has_token: false,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            })?
        };
        // Product identity is not evidence of authentication. Visiting an
        // anonymous/sign-in page in a different profile must never replace an
        // existing site's authenticated cookie source.
        if is_new && self.db.gitlab_web_session_store_id(&site.id)? != physical_store_id {
            self.db
                .gitlab_web_session_store_set_physical(&site.id, physical_store_id)?;
            self.web_session_auth_cache.lock().remove(&site.id);
            self.web_session_csrf_cache.lock().remove(&site.id);
        }
        if matches!(
            self.db.forge_connection(&site.id),
            Err(AppError::NotFound(_))
        ) {
            self.db.forge_connection_save(&ForgeConnection {
                connection: site.clone(),
                forge: ForgeKind::Gitlab,
                auth_method: "legacy".into(),
                oauth_client_id: None,
                capabilities: Capabilities::gitlab(),
            })?;
        }
        Ok(site)
    }

    fn emit_web_panel_instance(
        &self,
        app: &AppHandle,
        browser_owner_id: &str,
        page_id: &str,
        url: &Url,
        connection: &Connection,
    ) {
        emit_web_panel_location(app, connection, browser_owner_id, page_id, url);
        let mut connection = connection.clone();
        let secrets = self.secrets.clone();
        let app = app.clone();
        let browser_owner_id = browser_owner_id.to_owned();
        let page_id = page_id.to_owned();
        let url = url.to_string();
        // Secret-store access can involve the OS keychain. Navigation policy
        // callbacks must return promptly rather than waiting for credentials.
        tauri::async_runtime::spawn_blocking(move || {
            connection.has_token = secrets
                .get(&token_account(&connection.id))
                .ok()
                .flatten()
                .is_some();
            let _ = app.emit_to(
                "main",
                "gitlab://web-panel-event",
                json!({
                    "connectionId": browser_owner_id,
                    "pageId": page_id,
                    "kind": "instance",
                    "connection": connection,
                    "url": url,
                }),
            );
        });
    }

    pub async fn test_connection(&self, id: &str) -> AppResult<ReviewTestResult> {
        let connection = self.get_connection(id)?;
        let response = self.request(&connection, Method::GET, "user", None).await;
        match response {
            Ok(response) => {
                let version = response
                    .headers()
                    .get("x-gitlab-version")
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned);
                let user: RemoteUser = response.json().await.map_err(AppError::Network)?;
                self.db.gitlab_connection_auth_set(
                    id,
                    "ready",
                    Some(user.id),
                    Some(&user.username),
                    version.as_deref(),
                    None,
                )?;
                if !connection.has_token {
                    self.finish_web_login(id);
                }
                Ok(ReviewTestResult {
                    ok: true,
                    username: Some(user.username),
                    server_version: version,
                    detail: "Connected.".into(),
                })
            }
            Err(error) => {
                let code = error_code(&error);
                let _ =
                    self.db
                        .gitlab_connection_auth_set(id, "denied", None, None, None, Some(code));
                Err(error)
            }
        }
    }

    pub async fn list_merge_requests(&self, connection_id: &str) -> AppResult<Vec<ReviewRequest>> {
        let connection = self.get_connection(connection_id)?;
        let watched = self.db.gitlab_watch_rules(Some(connection_id))?;
        let cached = self.db.gitlab_cached_merge_requests(connection_id)?;
        let cursor_id = format!("merge-request-list-v2:{connection_id}");
        let stored_watermark = self.db.gitlab_poll_cursor(&cursor_id)?;
        let updated_after = match stored_watermark {
            Some(value) => Some(normalize_gitlab_timestamp(&value)),
            None if !cached.is_empty() => Some(recent_merge_request_sync_floor(Utc::now())),
            None => None,
        };
        let sync_started_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
        let mut result = Vec::new();
        let mut latest_updated_at = None;
        let mut caught_up = false;
        let mut complete = true;
        for page in 1..=MAX_MR_PAGES {
            let path = merge_request_list_path(page, updated_after.as_deref());
            let response = match self.request(&connection, Method::GET, &path, None).await {
                Ok(value) => value,
                Err(error) if page == 1 => {
                    return if cached.is_empty() {
                        Err(error)
                    } else {
                        Ok(cached)
                    };
                }
                Err(_) => {
                    complete = false;
                    break;
                }
            };
            let next = response
                .headers()
                .get("x-next-page")
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            let page_items: Vec<RemoteMergeRequest> = response.json().await?;
            let page_empty = page_items.is_empty();
            for remote in page_items {
                let mut mr = remote.into_dto(connection_id, &watched);
                latest_updated_at = Some(mr.updated_at.clone());
                self.db.gitlab_merge_request_upsert(&mr)?;
                mr.unread = false;
                result.push(mr);
            }
            if page_empty || next.is_empty() {
                caught_up = true;
                break;
            }
        }
        if complete {
            let watermark = if caught_up {
                Some(sync_started_at.as_str())
            } else {
                latest_updated_at.as_deref()
            };
            if let Some(watermark) = watermark {
                self.db.gitlab_poll_cursor_success(&cursor_id, watermark)?;
            }
        }
        let cached = self.db.gitlab_cached_merge_requests(connection_id)?;
        Ok(if cached.is_empty() { result } else { cached })
    }

    pub async fn merge_request_page(
        &self,
        connection_id: &str,
        query: ReviewMergeRequestQuery,
    ) -> AppResult<ReviewMergeRequestPage> {
        let connection = self.get_connection(connection_id)?;
        let watched = self.db.gitlab_watch_rules(Some(connection_id))?;
        let path = explicit_merge_request_list_path(&query)?;
        let response = match self.request(&connection, Method::GET, &path, None).await {
            Ok(response) => response,
            Err(error @ AppError::Network(_)) => {
                let items = filter_cached_merge_requests(
                    self.db.gitlab_cached_merge_requests(connection_id)?,
                    &query,
                );
                if items.is_empty() {
                    return Err(error);
                }
                let page = query.page.unwrap_or(1).max(1);
                let per_page = query.per_page.unwrap_or(50).clamp(1, 100);
                return Ok(ReviewMergeRequestPage {
                    page_info: ReviewPageInfo {
                        page,
                        per_page,
                        total: Some(items.len() as u64),
                        total_pages: Some(1),
                        next_page: None,
                        previous_page: (page > 1).then_some(page - 1),
                    },
                    items,
                    freshness: "offline".into(),
                    synced_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
                });
            }
            Err(error) => return Err(error),
        };
        let page_info = page_info_from_headers(response.headers(), &query);
        let mut items = response
            .json::<Vec<RemoteMergeRequest>>()
            .await?
            .into_iter()
            .map(|value| value.into_dto(connection_id, &watched))
            .collect::<Vec<_>>();
        for item in &items {
            self.db.gitlab_merge_request_upsert(item)?;
        }
        // Subscription is not a documented GitLab MR-list filter. Keep it as a local
        // post-filter only when callers have loaded a complete page.
        if query
            .search_in
            .as_ref()
            .is_some_and(|values| values.iter().any(|value| value == "subscribed"))
        {
            items.retain(|item| item.subscribed);
        }
        Ok(ReviewMergeRequestPage {
            items,
            page_info,
            freshness: "live".into(),
            synced_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        })
    }

    pub fn cached_merge_requests(&self, connection_id: &str) -> AppResult<Vec<ReviewRequest>> {
        self.get_connection(connection_id)?;
        self.db.gitlab_cached_merge_requests(connection_id)
    }

    pub async fn get_merge_request(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewRequest> {
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!(
                    "projects/{project_id}/merge_requests/{iid}?include_rebase_in_progress=true&include_diverged_commits_count=true"
                ),
                None,
            )
            .await?;
        let watched = self.db.gitlab_watch_rules(Some(connection_id))?;
        let mut mr = response
            .json::<RemoteMergeRequest>()
            .await?
            .into_dto(connection_id, &watched);
        if let Ok(response) = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/participants?per_page=100"),
                None,
            )
            .await
        {
            if let Ok(participants) = response.json::<Vec<RemoteProjectUser>>().await {
                mr.participants = participants.into_iter().map(Into::into).collect();
            }
        }
        if let Ok(response) = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/reviewers"),
                None,
            )
            .await
        {
            if let Ok(reviewers) = response.json::<Vec<RemoteReviewer>>().await {
                mr.reviewers = Value::Array(
                    reviewers
                        .into_iter()
                        .filter_map(RemoteReviewer::into_value)
                        .collect(),
                );
            }
        }
        self.invalidate_mr_commits_if_head_changed(
            connection_id,
            project_id,
            iid,
            mr.diff_refs.as_ref().map(|refs| refs.head_sha.as_str()),
        );
        self.db.gitlab_merge_request_upsert(&mr)?;
        self.db.gitlab_mark_read(connection_id, project_id, iid)?;
        mr.unread = false;
        Ok(mr)
    }

    pub async fn resolve_merge_request(
        &self,
        connection_id: &str,
        reference: &str,
    ) -> AppResult<ReviewRequest> {
        let connection = self.get_connection(connection_id)?;
        let (project_path, iid) = parse_merge_request_reference(&connection, reference)?;
        let encoded_project =
            url::form_urlencoded::byte_serialize(project_path.as_bytes()).collect::<String>();
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{encoded_project}/merge_requests/{iid}"),
                None,
            )
            .await?;
        let watched = self.db.gitlab_watch_rules(Some(connection_id))?;
        let mr = response
            .json::<RemoteMergeRequest>()
            .await?
            .into_dto(connection_id, &watched);
        self.db.gitlab_merge_request_upsert(&mr)?;
        if let (Ok(project_id), Ok(mr_iid)) = (
            parse_id(&mr.project_id, "GitLab project id"),
            parse_id(&mr.iid, "GitLab merge request iid"),
        ) {
            self.invalidate_mr_commits_if_head_changed(
                connection_id,
                project_id,
                mr_iid,
                mr.diff_refs.as_ref().map(|refs| refs.head_sha.as_str()),
            );
            let now = Instant::now();
            {
                let mut handoffs = self.resolved_mr_handoff.lock();
                handoffs.retain(|_, (recorded, _)| {
                    now.saturating_duration_since(*recorded) < RESOLVED_MR_HANDOFF_TTL
                });
                if handoffs.len() >= MAX_RESOLVED_MR_HANDOFFS {
                    if let Some(oldest) = handoffs
                        .iter()
                        .min_by_key(|(_, (recorded, _))| *recorded)
                        .map(|(key, _)| key.clone())
                    {
                        handoffs.remove(&oldest);
                    }
                }
                handoffs.insert(
                    (connection_id.to_owned(), project_id, mr_iid),
                    (now, mr.clone()),
                );
            }
            if self.app.is_some() {
                if let Some(refs) = mr.diff_refs.clone() {
                    if validate_sha(&refs.base_sha).is_ok() && validate_sha(&refs.head_sha).is_ok()
                    {
                        let service = self.clone();
                        let warm_connection = connection.clone();
                        let warm_mr = mr.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = service
                                .prepare_git_cache(&warm_connection, &warm_mr, &refs)
                                .await;
                        });
                    }
                }
            }
        }
        Ok(mr)
    }

    pub async fn list_commits(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewCommit>> {
        let connection = self.get_connection(connection_id)?;
        let key: CommitCacheKey = (
            connection.id.clone(),
            connection.base_url.clone(),
            connection.remote_user_id.clone(),
            project_id,
            iid,
        );
        if let Some(cached) = self
            .recent_commits
            .lock()
            .get(&key)
            .filter(|(recorded, _)| recorded.elapsed() < RECENT_COMMITS_TTL)
            .map(|(_, commits)| commits.clone())
        {
            return Ok(cached);
        }
        let pending = {
            let mut requests = self.commit_requests.lock();
            requests.retain(|_, request| request.strong_count() > 0);
            let pending = requests
                .get(&key)
                .and_then(Weak::upgrade)
                .unwrap_or_default();
            requests.insert(key.clone(), Arc::downgrade(&pending));
            pending
        };
        pending
            .get_or_try_init(|| self.fetch_commits(&connection, key.clone(), project_id, iid))
            .await
            .cloned()
    }

    async fn fetch_commits(
        &self,
        connection: &Connection,
        key: CommitCacheKey,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewCommit>> {
        let mut page = 1_u32;
        let mut commits = Vec::new();
        loop {
            let response = self
                .request(
                    connection,
                    Method::GET,
                    &format!("projects/{project_id}/merge_requests/{iid}/commits?per_page=100&page={page}"),
                    None,
                )
                .await?;
            let next_page = header_page(response.headers(), "x-next-page");
            commits.extend(
                response
                    .json::<Vec<RemoteCommit>>()
                    .await?
                    .into_iter()
                    .map(Into::into),
            );
            let Some(next_page) = next_page else { break };
            if next_page <= page {
                return Err(AppError::Runtime(
                    "GitLab returned an invalid commit page cursor".into(),
                ));
            }
            page = next_page;
        }
        let now = Instant::now();
        {
            let mut cache = self.recent_commits.lock();
            cache.retain(|_, (recorded, _)| {
                now.saturating_duration_since(*recorded) < RECENT_COMMITS_TTL
            });
            if cache.len() >= MAX_RECENT_COMMITS && !cache.contains_key(&key) {
                if let Some(oldest) = cache
                    .iter()
                    .min_by_key(|(_, (recorded, _))| *recorded)
                    .map(|(entry_key, _)| entry_key.clone())
                {
                    cache.remove(&oldest);
                }
            }
            cache.insert(key, (now, commits.clone()));
        }
        Ok(commits)
    }

    pub async fn context_commits(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Option<Vec<ReviewCommit>>> {
        let connection = self.get_connection(connection_id)?;
        let Some(value) = self
            .optional_array_request(
                &connection,
                &format!("projects/{project_id}/merge_requests/{iid}/context_commits"),
            )
            .await?
        else {
            return Ok(None);
        };
        let commits = serde_json::from_value::<Vec<RemoteCommit>>(value)?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(Some(commits))
    }

    pub async fn update_context_commits(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        commits: Vec<String>,
        add: bool,
    ) -> AppResult<Vec<ReviewCommit>> {
        if commits.is_empty() || commits.len() > 100 {
            return Err(AppError::InvalidInput(
                "Provide between 1 and 100 context commit SHAs".into(),
            ));
        }
        for commit in &commits {
            validate_sha(commit)?;
        }
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            if add { Method::POST } else { Method::DELETE },
            &format!("projects/{project_id}/merge_requests/{iid}/context_commits"),
            Some(json!({ "commits": commits })),
        )
        .await?;
        self.context_commits(connection_id, project_id, iid)
            .await?
            .ok_or_else(|| {
                AppError::Runtime("GitLab context commits are unavailable after update".into())
            })
    }

    pub async fn diff_versions(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewDiffVersionSummary>> {
        let connection = self.get_connection(connection_id)?;
        let key = json!([
            connection.id,
            connection.base_url,
            connection.remote_user_id,
            project_id,
            iid
        ])
        .to_string();
        let pending = {
            let mut requests = self.version_requests.lock();
            requests.retain(|_, request| request.strong_count() > 0);
            let pending = requests
                .get(&key)
                .and_then(Weak::upgrade)
                .unwrap_or_default();
            requests.insert(key, Arc::downgrade(&pending));
            pending
        };
        // Share concurrent callers only. Once they finish, an explicit refresh
        // still reads the remote list rather than a time-based cached response.
        pending
            .get_or_try_init(|| self.fetch_diff_versions(&connection, project_id, iid))
            .await
            .cloned()
    }

    async fn fetch_diff_versions(
        &self,
        connection: &Connection,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewDiffVersionSummary>> {
        let connection_id = &connection.id;
        let mut page = 1_u32;
        let mut values = Vec::new();
        loop {
            let response = self
                .request(
                    &connection,
                    Method::GET,
                    &format!("projects/{project_id}/merge_requests/{iid}/versions?per_page=100&page={page}"),
                    None,
                )
                .await?;
            let next_page = header_page(response.headers(), "x-next-page");
            values.extend(response.json::<Vec<RemoteVersionSummary>>().await?);
            let Some(next_page) = next_page else { break };
            if next_page <= page {
                return Err(AppError::Runtime(
                    "GitLab returned an invalid version page cursor".into(),
                ));
            }
            page = next_page;
        }
        let current_id = values.first().map(|value| value.id);
        let versions = values
            .into_iter()
            .map(|value| {
                let current = Some(value.id) == current_id;
                value.into_dto(current)
            })
            .collect::<Vec<_>>();
        self.db.review_snapshots_put_batch(
            connection_id,
            &project_id.to_string(),
            &iid.to_string(),
            &versions,
        )?;
        Ok(versions)
    }

    pub async fn project_page(
        &self,
        connection_id: &str,
        search: Option<&str>,
        page: u32,
        per_page: u32,
    ) -> AppResult<ReviewProjectPage> {
        validate_page_request(page, per_page)?;
        let connection = self.get_connection(connection_id)?;
        let query_string = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            serializer.append_pair("membership", "true");
            serializer.append_pair("simple", "true");
            serializer.append_pair("order_by", "last_activity_at");
            serializer.append_pair("sort", "desc");
            serializer.append_pair("page", &page.to_string());
            serializer.append_pair("per_page", &per_page.to_string());
            append_valid_query(&mut serializer, "search", search, 255)?;
            serializer.finish()
        };
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects?{query_string}"),
                None,
            )
            .await?;
        let query = ReviewMergeRequestQuery {
            page: Some(page),
            per_page: Some(per_page),
            ..Default::default()
        };
        let page_info = page_info_from_headers(response.headers(), &query);
        let items = response
            .json::<Vec<RemoteProjectSummary>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(ReviewProjectPage { items, page_info })
    }

    pub async fn branch_page(
        &self,
        connection_id: &str,
        project_id: i64,
        search: Option<&str>,
        page: u32,
        per_page: u32,
    ) -> AppResult<ReviewBranchPage> {
        validate_page_request(page, per_page)?;
        let connection = self.get_connection(connection_id)?;
        let query_string = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            serializer.append_pair("page", &page.to_string());
            serializer.append_pair("per_page", &per_page.to_string());
            append_valid_query(&mut serializer, "search", search, 255)?;
            serializer.finish()
        };
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/repository/branches?{}", query_string),
                None,
            )
            .await?;
        let query = ReviewMergeRequestQuery {
            page: Some(page),
            per_page: Some(per_page),
            ..Default::default()
        };
        let page_info = page_info_from_headers(response.headers(), &query);
        let items = response
            .json::<Vec<RemoteBranch>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(ReviewBranchPage { items, page_info })
    }

    pub async fn create_pipeline(&self, input: ReviewPipelineCreateInput) -> AppResult<CiRun> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        validate_branch(&input.r#ref)?;
        let mut payload = serde_json::Map::from_iter([("ref".into(), json!(input.r#ref))]);
        if let Some(variables) = input.variables {
            validate_pipeline_variables(&variables)?;
            payload.insert("variables".into(), variables);
        }
        if let Some(inputs) = input.inputs {
            validate_pipeline_inputs(&inputs)?;
            payload.insert("inputs".into(), inputs);
        }
        let connection = self.get_connection(&input.connection_id)?;
        let response = self
            .request(
                &connection,
                Method::POST,
                &format!("projects/{project_id}/pipeline"),
                Some(Value::Object(payload)),
            )
            .await?;
        Ok(response.json::<RemotePipeline>().await?.into())
    }

    pub async fn download_job_artifacts(
        &self,
        input: ReviewArtifactDownloadInput,
    ) -> AppResult<()> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let job_id = parse_id(&input.job_id, "GitLab job id")?;
        let destination = PathBuf::from(input.destination.trim());
        if !destination.is_absolute() || destination.file_name().is_none() {
            return Err(AppError::InvalidInput(
                "GitLab artifact destination must be an absolute file path".into(),
            ));
        }
        let parent = destination.parent().ok_or_else(|| {
            AppError::InvalidInput("GitLab artifact destination is invalid".into())
        })?;
        if !parent.is_dir() {
            return Err(AppError::InvalidInput(
                "GitLab artifact destination directory does not exist".into(),
            ));
        }
        let temp = parent.join(format!(".miaogit-artifact-{}.part", Uuid::now_v7()));
        let connection = self.get_connection(&input.connection_id)?;
        let result = async {
            let response = self
                .artifact_response(
                    &connection,
                    &format!("projects/{project_id}/jobs/{job_id}/artifacts"),
                )
                .await?;
            if response
                .content_length()
                .is_some_and(|length| length > MAX_GITLAB_ARTIFACT_BYTES)
            {
                return Err(AppError::Security(
                    "GitLab artifact exceeds the 2 GiB safety limit".into(),
                ));
            }
            let mut file = File::options()
                .create_new(true)
                .write(true)
                .open(&temp)
                .await?;
            let mut total = 0_u64;
            let mut stream = response.bytes_stream();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk?;
                total = total.saturating_add(chunk.len() as u64);
                if total > MAX_GITLAB_ARTIFACT_BYTES {
                    return Err(AppError::Security(
                        "GitLab artifact exceeds the 2 GiB safety limit".into(),
                    ));
                }
                file.write_all(&chunk).await?;
            }
            file.flush().await?;
            drop(file);
            tokio::fs::rename(&temp, &destination).await?;
            Ok(())
        }
        .await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(&temp).await;
        }
        result
    }

    pub async fn pipeline_page(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        page: u32,
        per_page: u32,
    ) -> AppResult<ReviewPipelinePage> {
        validate_page_request(page, per_page)?;
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/pipelines?page={page}&per_page={per_page}"),
                None,
            )
            .await?;
        let query = ReviewMergeRequestQuery {
            page: Some(page),
            per_page: Some(per_page),
            ..Default::default()
        };
        let page_info = page_info_from_headers(response.headers(), &query);
        let items = response
            .json::<Vec<RemotePipeline>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(ReviewPipelinePage { items, page_info })
    }

    pub async fn pipeline_report(
        &self,
        connection_id: &str,
        project_id: i64,
        pipeline_id: i64,
    ) -> AppResult<ReviewPipelineReport> {
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/pipelines/{pipeline_id}"),
                None,
            )
            .await?;
        let pipeline = response.json::<RemotePipeline>().await?.into();
        let test_report_summary = self
            .optional_array_request(
                &connection,
                &format!("projects/{project_id}/pipelines/{pipeline_id}/test_report_summary"),
            )
            .await?;
        Ok(ReviewPipelineReport {
            pipeline,
            test_report_supported: test_report_summary.is_some(),
            test_report_summary,
        })
    }

    pub async fn job_page(
        &self,
        connection_id: &str,
        project_id: i64,
        pipeline_id: i64,
        page: u32,
        per_page: u32,
    ) -> AppResult<ReviewJobPage> {
        validate_page_request(page, per_page)?;
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/pipelines/{pipeline_id}/jobs?page={page}&per_page={per_page}&include_retried=true"),
                None,
            )
            .await?;
        let query = ReviewMergeRequestQuery {
            page: Some(page),
            per_page: Some(per_page),
            ..Default::default()
        };
        let page_info = page_info_from_headers(response.headers(), &query);
        let items = response
            .json::<Vec<RemoteJob>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(ReviewJobPage { items, page_info })
    }

    pub async fn pipeline_action(&self, input: ReviewCiActionInput) -> AppResult<CiRun> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let pipeline_id = parse_id(&input.target_id, "GitLab pipeline id")?;
        if !matches!(input.action.as_str(), "retry" | "cancel") {
            return Err(AppError::InvalidInput(
                "Unsupported GitLab pipeline action".into(),
            ));
        }
        let connection = self.get_connection(&input.connection_id)?;
        let response = self
            .request(
                &connection,
                Method::POST,
                &format!(
                    "projects/{project_id}/pipelines/{pipeline_id}/{}",
                    input.action
                ),
                Some(json!({})),
            )
            .await?;
        Ok(response.json::<RemotePipeline>().await?.into())
    }

    pub async fn job_action(&self, input: ReviewCiActionInput) -> AppResult<ReviewJob> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let job_id = parse_id(&input.target_id, "GitLab job id")?;
        if !matches!(input.action.as_str(), "retry" | "cancel" | "play") {
            return Err(AppError::InvalidInput(
                "Unsupported GitLab job action".into(),
            ));
        }
        let connection = self.get_connection(&input.connection_id)?;
        let response = self
            .request(
                &connection,
                Method::POST,
                &format!("projects/{project_id}/jobs/{job_id}/{}", input.action),
                Some(json!({})),
            )
            .await?;
        Ok(response.json::<RemoteJob>().await?.into())
    }

    pub async fn commit_diff(
        &self,
        connection_id: &str,
        url: &str,
        ignore_whitespace: bool,
    ) -> AppResult<crate::models::ReviewCommitDiff> {
        self.commit_diff_inner(connection_id, url, ignore_whitespace, false)
            .await
    }

    pub async fn commit_diff_catalog(
        &self,
        connection_id: &str,
        url: &str,
        ignore_whitespace: bool,
    ) -> AppResult<crate::models::ReviewCommitDiff> {
        self.commit_diff_inner(connection_id, url, ignore_whitespace, true)
            .await
    }

    async fn commit_diff_inner(
        &self,
        connection_id: &str,
        url: &str,
        ignore_whitespace: bool,
        metadata_only: bool,
    ) -> AppResult<crate::models::ReviewCommitDiff> {
        let started = Instant::now();
        let connection = self.get_connection(connection_id)?;
        let (project_path, reference) = parse_commit_url(&connection, &Url::parse(url)?)?;
        let project = self
            .diff_project_summary(&connection, &project_path)
            .await?;
        let commit: RemoteCommit = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{}/repository/commits/{reference}", project.id),
                None,
            )
            .await?
            .json()
            .await?;
        validate_sha(&commit.id)?;
        if !commit
            .id
            .to_ascii_lowercase()
            .starts_with(&reference.to_ascii_lowercase())
        {
            return Err(AppError::Security(
                "GitLab returned a different commit".into(),
            ));
        }
        let remote_ms = started.elapsed().as_millis();
        let git_started = Instant::now();
        let refs = self
            .local_commit_refs(&connection, project.id, &commit.id)
            .await?;
        let git_ms = git_started.elapsed().as_millis();
        let files_started = Instant::now();
        let (files, stats_pending) = if metadata_only {
            self.local_diff_catalog(&connection, project.id, &refs, ignore_whitespace)
                .await?
        } else {
            (
                self.local_diff_files(&connection, project.id, &refs, ignore_whitespace)
                    .await?,
                false,
            )
        };
        crate::git::timing::record(
            &self.cache_path(&connection.id, project.id),
            json!({
                "stage":"commit_ready", "remoteMs":remote_ms, "gitMs":git_ms,
                "filesMs":files_started.elapsed().as_millis(), "totalMs":started.elapsed().as_millis(),
                "files":files.len(), "statsPending":stats_pending,
            }),
        );
        let selection = ReviewDiffSelection {
            mode: "commit".into(),
            commit_sha: Some(commit.id.clone()),
            version_id: None,
            ignore_whitespace,
        };
        Ok(crate::models::ReviewCommitDiff {
            project_id: project.id.to_string(),
            project_path: project.path_with_namespace,
            commit: commit.into(),
            diff: DiffSnapshot {
                source: "local_git".into(),
                completeness: "complete".into(),
                refs,
                files,
                selection,
                commentable: false,
                stats_pending,
            },
        })
    }

    pub async fn commit_file_patch(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        old_path: &str,
        new_path: &str,
        context_lines: Option<u32>,
        ignore_whitespace: bool,
    ) -> AppResult<String> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        validate_diff_context_lines(context_lines)?;
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_file_patch(
            &connection,
            project_id,
            &refs,
            old_path,
            new_path,
            context_lines,
            ignore_whitespace,
        )
        .await
    }

    pub async fn commit_file_patches(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        files: &[DiffFilePatchRequest],
        context_lines: Option<u32>,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<ReviewFilePatchResult>> {
        if files.len() > crate::git::MAX_PATCH_BATCH_REQUEST {
            return Err(AppError::InvalidInput(
                "Too many diff files requested".into(),
            ));
        }
        let context_lines = validate_diff_context_lines(context_lines)?;
        for file in files {
            validate_diff_path(&file.old_path)?;
            validate_diff_path(&file.new_path)?;
        }
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_file_patches(
            &connection,
            project_id,
            &refs,
            files,
            Some(context_lines),
            ignore_whitespace,
        )
        .await
    }

    pub async fn commit_file_blob(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        path: &str,
        side: &str,
    ) -> AppResult<ReviewDiffBlob> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_file_blob(&connection, project_id, &refs, path, side)
            .await
    }

    async fn local_commit_refs(
        &self,
        connection: &Connection,
        project_id: i64,
        sha: &str,
    ) -> AppResult<DiffRefs> {
        validate_sha(sha)?;
        let cache = self.cache_path(&connection.id, project_id);
        let object = format!("{sha}^{{commit}}");
        let bytes = match self
            .git_output(&cache, connection, ["cat-file", "-p", &object])
            .await
        {
            Ok(bytes) => bytes,
            Err(_) => {
                self.fetch_commit_objects(connection, project_id, sha)
                    .await?;
                self.git_output(&cache, connection, ["cat-file", "-p", &object])
                    .await?
            }
        };
        // Read the actual object: rev-list can hide a parent at a shallow boundary.
        let parent = first_commit_parent(&bytes)?;
        let base = if let Some(parent) = parent {
            if !crate::git::process::contains_commits(&cache, &[parent.as_str()]).await {
                self.fetch_commit_objects(connection, project_id, &parent)
                    .await?;
            }
            parent
        } else {
            // A root commit is compared with an empty tree, including added images.
            let tree = self
                .git_output(
                    &cache,
                    connection,
                    ["hash-object", "-w", "-t", "tree", "--stdin"],
                )
                .await?;
            let tree = String::from_utf8_lossy(&tree).trim().to_owned();
            validate_sha(&tree)?;
            tree
        };
        Ok(DiffRefs {
            base_sha: base.clone(),
            start_sha: base,
            head_sha: sha.to_owned(),
        })
    }

    async fn fetch_commit_objects(
        &self,
        connection: &Connection,
        project_id: i64,
        sha: &str,
    ) -> AppResult<()> {
        validate_sha(sha)?;
        let cache = self.cache_path(&connection.id, project_id);
        let _guard = self.diff_cache.lock(&cache).await;
        if crate::git::process::contains_commits(&cache, &[sha]).await {
            return Ok(());
        }
        if !cache.join("HEAD").exists() {
            std::fs::create_dir_all(&cache)?;
            self.git_output(
                &cache,
                connection,
                ["init", "--bare", cache.to_string_lossy().as_ref()],
            )
            .await?;
        }
        let project = self.diff_project(connection, project_id).await?;
        let target = Url::parse(&connection.base_url)?;
        let transport = self
            .authentication(connection, &target)
            .await?
            .git_repository_transport();
        let repository = match transport {
            GitRepositoryTransport::TokenHttps => {
                validate_repository_url(connection, &project.http_url_to_repo)?;
                project.http_url_to_repo
            }
            GitRepositoryTransport::SystemSsh => {
                validate_ssh_repository_url(connection, &project.ssh_url_to_repo)?;
                project.ssh_url_to_repo
            }
        };
        let reference = format!("+{sha}:refs/miaogit/commits/{sha}");
        self.git_output(
            &cache,
            connection,
            [
                "fetch",
                "--force",
                "--no-tags",
                "--depth=2",
                &repository,
                &reference,
            ],
        )
        .await?;
        self.prune_git_cache(&cache)?;
        Ok(())
    }

    pub async fn review_snapshot(
        &self,
        id: &str,
        project: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<(ReviewRequest, DiffRefs, bool)> {
        let connection = self.get_connection(id)?;
        let (mr, latest) = tokio::try_join!(
            self.diff_merge_request(&connection, project, iid),
            self.latest_diff_refs(&connection, project, iid),
        )?;
        let (_, refs, commentable) = self
            .resolve_diff_selection(&connection, &mr, latest, project, iid, selection)
            .await?;
        Ok((mr, refs, commentable))
    }
    pub async fn diff(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<DiffSnapshot> {
        self.diff_inner(connection_id, project_id, iid, selection, false)
            .await
    }

    pub async fn diff_catalog(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<DiffSnapshot> {
        self.diff_inner(connection_id, project_id, iid, selection, true)
            .await
    }

    async fn diff_inner(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
        metadata_only: bool,
    ) -> AppResult<DiffSnapshot> {
        let started = Instant::now();
        let connection = self.get_connection(connection_id)?;
        // Resolving a web route already recorded a candidate pair. On a cold
        // comparison overlap repository discovery with both remote checks.
        // A stale hint can only cost a lookup, never select the revision.
        let handoff_mr = {
            let mut handoffs = self.resolved_mr_handoff.lock();
            handoffs
                .remove(&(connection_id.to_owned(), project_id, iid))
                .filter(|(recorded, _)| recorded.elapsed() < RESOLVED_MR_HANDOFF_TTL)
                .map(|(_, mr)| mr)
        };
        let validate = async {
            let (mr, latest) = if let Some(cached_mr) = handoff_mr {
                let latest = self.latest_diff_refs(&connection, project_id, iid).await?;
                if cached_mr.diff_refs.as_ref() == Some(&latest) {
                    (cached_mr, latest)
                } else {
                    let fresh = self
                        .diff_merge_request(&connection, project_id, iid)
                        .await?;
                    (fresh, latest)
                }
            } else {
                tokio::try_join!(
                    self.diff_merge_request(&connection, project_id, iid),
                    self.latest_diff_refs(&connection, project_id, iid),
                )?
            };
            let resolved = self
                .resolve_diff_selection(
                    &connection,
                    &mr,
                    latest,
                    project_id,
                    iid,
                    selection.clone(),
                )
                .await?;
            Ok::<_, AppError>((mr, resolved))
        };
        let discover = async {
            let hint = self
                .db
                .gitlab_diff_hint(connection_id, project_id, iid)
                .ok()
                .flatten()?;
            if !metadata_only
                || selection
                    .as_ref()
                    .is_some_and(|s| s.mode != "target" || s.commit_sha.is_some())
                || validate_sha(&hint.base_sha).is_err()
                || validate_sha(&hint.head_sha).is_err()
                || self
                    .git_cache_contains_refs(
                        &self.cache_path(connection_id, project_id),
                        &connection,
                        &hint,
                    )
                    .await
            {
                return None;
            }
            Some(self.diff_project(&connection, project_id).await)
        };
        // Drop an unfinished speculative request immediately on error or a
        // cache hit. Poll the same future to completion only on a real miss.
        tokio::pin!(validate, discover);
        let (validated, early) = tokio::select! {
            result = &mut validate => (result?, None),
            project = &mut discover => (validate.await?, Some(project)),
        };
        let (mr, (selection, exact_refs, commentable)) = validated;
        self.invalidate_mr_commits_if_head_changed(
            connection_id,
            project_id,
            iid,
            mr.diff_refs
                .as_ref()
                .map(|refs| refs.head_sha.as_str())
                .or_else(|| {
                    (selection.mode == "target" && selection.commit_sha.is_none())
                        .then_some(exact_refs.head_sha.as_str())
                }),
        );
        let remote_ms = started.elapsed().as_millis();
        let git_started = Instant::now();
        self.prepare_git_cache_with_project(&connection, &mr, &exact_refs, async {
            let project = match early {
                Some(value) => value,
                None => discover.await,
            };
            match project {
                Some(value) => value,
                None => self.diff_project(&connection, project_id).await,
            }
        })
        .await?;
        let git_ms = git_started.elapsed().as_millis();
        let files_started = Instant::now();
        let (files, stats_pending) = if metadata_only {
            self.local_diff_catalog(
                &connection,
                project_id,
                &exact_refs,
                selection.ignore_whitespace,
            )
            .await?
        } else {
            (
                self.local_diff_files(
                    &connection,
                    project_id,
                    &exact_refs,
                    selection.ignore_whitespace,
                )
                .await?,
                false,
            )
        };
        crate::git::timing::record(
            &self.cache_path(&connection.id, project_id),
            json!({
                "stage":"review_ready", "remoteMs":remote_ms, "gitMs":git_ms,
                "filesMs":files_started.elapsed().as_millis(), "totalMs":started.elapsed().as_millis(),
                "files":files.len(), "statsPending":stats_pending,
            }),
        );
        self.db.gitlab_mark_read(connection_id, project_id, iid)?;
        Ok(DiffSnapshot {
            source: "local_git".into(),
            completeness: "complete".into(),
            refs: exact_refs,
            files,
            selection,
            commentable,
            stats_pending,
        })
    }

    pub async fn diff_statistics(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
        refs: DiffRefs,
    ) -> AppResult<Vec<DiffFile>> {
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let (refs, ignore) = self
            .file_snapshot(&connection, project_id, iid, selection, Some(refs))
            .await?;
        self.restore_file_objects(&connection, project_id, iid, &refs)
            .await?;
        self.local_diff_files(&connection, project_id, &refs, ignore)
            .await
    }

    pub async fn commit_diff_statistics(
        &self,
        connection_id: &str,
        project_id: i64,
        sha: &str,
        ignore: bool,
    ) -> AppResult<Vec<DiffFile>> {
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let refs = self.local_commit_refs(&connection, project_id, sha).await?;
        self.local_diff_files(&connection, project_id, &refs, ignore)
            .await
    }

    pub async fn file_patch(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        old_path: &str,
        new_path: &str,
        context_lines: Option<u32>,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<String> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let context_lines = validate_diff_context_lines(context_lines)?;
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let (refs, ignore_whitespace) = self
            .file_snapshot(&connection, project_id, iid, selection, refs)
            .await?;
        let result = self
            .cached_file_patch(
                &connection,
                project_id,
                &refs,
                old_path,
                new_path,
                Some(context_lines),
                ignore_whitespace,
            )
            .await;
        if result.is_err()
            && self
                .restore_file_objects(&connection, project_id, iid, &refs)
                .await?
        {
            return self
                .cached_file_patch(
                    &connection,
                    project_id,
                    &refs,
                    old_path,
                    new_path,
                    Some(context_lines),
                    ignore_whitespace,
                )
                .await;
        }
        result
    }

    pub async fn file_patches(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        files: &[DiffFilePatchRequest],
        context_lines: Option<u32>,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<Vec<ReviewFilePatchResult>> {
        if files.len() > crate::git::MAX_PATCH_BATCH_REQUEST {
            return Err(AppError::InvalidInput(
                "Too many diff files requested".into(),
            ));
        }
        let context_lines = validate_diff_context_lines(context_lines)?;
        for file in files {
            validate_diff_path(&file.old_path)?;
            validate_diff_path(&file.new_path)?;
        }
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let (refs, ignore_whitespace) = self
            .file_snapshot(&connection, project_id, iid, selection, refs)
            .await?;
        let mut results = self
            .cached_file_patches(
                &connection,
                project_id,
                &refs,
                files,
                Some(context_lines),
                ignore_whitespace,
            )
            .await?;
        if results.iter().any(|item| item.error.is_some())
            && self
                .restore_file_objects(&connection, project_id, iid, &refs)
                .await?
        {
            let failed_indices: Vec<usize> = results
                .iter()
                .enumerate()
                .filter_map(|(index, item)| item.error.is_some().then_some(index))
                .collect();
            let retry_files: Vec<DiffFilePatchRequest> = failed_indices
                .iter()
                .map(|&index| files[index].clone())
                .collect();
            let retried = self
                .cached_file_patches(
                    &connection,
                    project_id,
                    &refs,
                    &retry_files,
                    Some(context_lines),
                    ignore_whitespace,
                )
                .await?;
            for (index, item) in failed_indices.into_iter().zip(retried) {
                results[index] = item;
            }
        }
        Ok(results)
    }

    async fn cached_file_patches(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        files: &[DiffFilePatchRequest],
        context_lines: Option<u32>,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<ReviewFilePatchResult>> {
        let context_lines = validate_diff_context_lines(context_lines)?;
        let cache = self.cache_path(&connection.id, project_id);
        let mut results: Vec<Option<ReviewFilePatchResult>> = vec![None; files.len()];
        let mut batch_positions: HashMap<String, Vec<usize>> = HashMap::new();
        let mut batch_order: Vec<String> = Vec::new();
        for (index, file) in files.iter().enumerate() {
            let key = json!([
                "patch",
                connection.base_url,
                refs.base_sha,
                refs.head_sha,
                file.old_path,
                file.new_path,
                context_lines,
                ignore_whitespace
            ]);
            if let Some(cached) = self.diff_cache.get::<String>(&cache, key) {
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
        let unified_arg = format!("--unified={context_lines}");
        for chunk in batch_order.chunks(crate::git::MAX_PATCH_BATCH_FILES) {
            let literals: Vec<String> = chunk
                .iter()
                .map(|file_path| format!(":(literal){file_path}"))
                .collect();
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                unified_arg.as_str(),
            ];
            if ignore_whitespace {
                args.push("--ignore-all-space");
            }
            args.extend([refs.base_sha.as_str(), refs.head_sha.as_str(), "--"]);
            args.extend(literals.iter().map(String::as_str));
            if let Ok(bytes) = crate::git::process::output_with_limit(
                &cache,
                &args,
                None,
                crate::git::MAX_BATCH_DIFF_BYTES,
            )
            .await
            {
                let sections = crate::git::split_multi_file_patch(&bytes, MAX_FILE_PATCH_BYTES);
                for (file_path, section) in sections {
                    let key = json!([
                        "patch",
                        connection.base_url,
                        refs.base_sha,
                        refs.head_sha,
                        file_path,
                        file_path,
                        context_lines,
                        ignore_whitespace
                    ]);
                    self.diff_cache.put(&cache, key, &section);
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
                .cached_file_patch(
                    connection,
                    project_id,
                    refs,
                    &file.old_path,
                    &file.new_path,
                    Some(context_lines),
                    ignore_whitespace,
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

    async fn cached_file_patch(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        old_path: &str,
        new_path: &str,
        context_lines: Option<u32>,
        ignore_whitespace: bool,
    ) -> AppResult<String> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let context_lines = validate_diff_context_lines(context_lines)?;
        let cache = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &cache,
                json!([
                    "patch",
                    connection.base_url,
                    refs.base_sha,
                    refs.head_sha,
                    old_path,
                    new_path,
                    context_lines,
                    ignore_whitespace
                ]),
                || {
                    self.compute_file_patch(
                        connection,
                        project_id,
                        refs,
                        old_path,
                        new_path,
                        Some(context_lines),
                        ignore_whitespace,
                    )
                },
            )
            .await
    }

    async fn compute_file_patch(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        old_path: &str,
        new_path: &str,
        context_lines: Option<u32>,
        ignore_whitespace: bool,
    ) -> AppResult<String> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let context_lines = validate_diff_context_lines(context_lines)?;
        let cache = self.cache_path(&connection.id, project_id);
        let unified_arg = format!("--unified={context_lines}");
        let output = match (ignore_whitespace, old_path == new_path) {
            (true, true) => {
                self.git_output(
                    &cache,
                    &connection,
                    [
                        "diff",
                        "--ignore-all-space",
                        "--no-ext-diff",
                        "--no-textconv",
                        unified_arg.as_str(),
                        &refs.base_sha,
                        &refs.head_sha,
                        "--",
                        new_path,
                    ],
                )
                .await?
            }
            (true, false) => {
                self.git_output(
                    &cache,
                    &connection,
                    [
                        "diff",
                        "--ignore-all-space",
                        "--no-ext-diff",
                        "--no-textconv",
                        unified_arg.as_str(),
                        &refs.base_sha,
                        &refs.head_sha,
                        "--",
                        old_path,
                        new_path,
                    ],
                )
                .await?
            }
            (false, true) => {
                self.git_output(
                    &cache,
                    &connection,
                    [
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        unified_arg.as_str(),
                        &refs.base_sha,
                        &refs.head_sha,
                        "--",
                        new_path,
                    ],
                )
                .await?
            }
            (false, false) => {
                self.git_output(
                    &cache,
                    &connection,
                    [
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        unified_arg.as_str(),
                        &refs.base_sha,
                        &refs.head_sha,
                        "--",
                        old_path,
                        new_path,
                    ],
                )
                .await?
            }
        };
        if output.len() > MAX_FILE_PATCH_BYTES {
            return Err(AppError::Runtime(
                "Diff file exceeds the 2 MiB display limit".into(),
            ));
        }
        String::from_utf8(output).map_err(|_| AppError::Runtime("Diff is not valid UTF-8".into()))
    }

    pub async fn file_blob(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        path: &str,
        side: &str,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<ReviewDiffBlob> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let connection = self.db.gitlab_connection_get(connection_id)?;
        let (refs, _) = self
            .file_snapshot(&connection, project_id, iid, selection, refs)
            .await?;
        let result = self
            .cached_file_blob(&connection, project_id, &refs, path, side)
            .await;
        if result.is_err()
            && self
                .restore_file_objects(&connection, project_id, iid, &refs)
                .await?
        {
            return self
                .cached_file_blob(&connection, project_id, &refs, path, side)
                .await;
        }
        result
    }

    async fn cached_file_blob(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        path: &str,
        side: &str,
    ) -> AppResult<ReviewDiffBlob> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let sha = if side == "old" {
            &refs.base_sha
        } else {
            &refs.head_sha
        };
        let cache = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &cache,
                json!(["blob", connection.base_url, sha, path, side]),
                || self.compute_file_blob(connection, project_id, refs, path, side),
            )
            .await
    }

    async fn compute_file_blob(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        path: &str,
        side: &str,
    ) -> AppResult<ReviewDiffBlob> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let cache = self.cache_path(&connection.id, project_id);
        let sha = if side == "old" {
            &refs.base_sha
        } else {
            &refs.head_sha
        };
        let object = format!("{sha}:{path}");
        let mut output = self
            .git_output(&cache, &connection, ["show", object.as_str()])
            .await?;
        if let Some(pointer) = crate::review::image::LfsPointer::parse(&output)? {
            output = self
                .lfs_image(&connection.id, &project_id.to_string(), sha, path, &pointer)
                .await?;
        }
        crate::review::image::preview(&output, path, side)
    }

    pub(crate) async fn lfs_image(
        &self,
        id: &str,
        project: &str,
        sha: &str,
        path: &str,
        pointer: &crate::review::image::LfsPointer,
    ) -> AppResult<Vec<u8>> {
        let project = project
            .parse::<i64>()
            .map_err(|_| AppError::InvalidInput("Invalid GitLab project".into()))?;
        validate_sha(sha)?;
        validate_diff_path(path)?;
        let connection = self.db.gitlab_connection_get(id)?;
        let encoded: String = url::form_urlencoded::byte_serialize(path.as_bytes()).collect();
        let response = self
            .artifact_response(
                &connection,
                &format!("projects/{project}/repository/files/{encoded}/raw?ref={sha}&lfs=true"),
            )
            .await?;
        let bytes = crate::review::image::read_body(response, pointer.size as usize).await?;
        pointer.verify(&bytes)?;
        Ok(bytes)
    }

    async fn diff_merge_request(
        &self,
        connection: &Connection,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewRequest> {
        let mr: RemoteMergeRequest = self
            .request(
                connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}"),
                None,
            )
            .await?
            .json()
            .await?;
        Ok(mr.into_dto(
            &connection.id,
            &self.db.gitlab_watch_rules(Some(&connection.id))?,
        ))
    }

    async fn file_snapshot(
        &self,
        connection: &Connection,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    ) -> AppResult<(DiffRefs, bool)> {
        if let Some(refs) = refs {
            if selection.as_ref().is_some_and(|selection| {
                !matches!(selection.mode.as_str(), "target" | "commit" | "version")
            }) {
                return Err(AppError::InvalidInput(
                    "GitLab diff mode must be target, commit, or version".into(),
                ));
            }
            for sha in [&refs.base_sha, &refs.start_sha, &refs.head_sha] {
                validate_sha(sha)?;
            }
            return Ok((
                refs,
                selection.is_some_and(|selection| selection.ignore_whitespace),
            ));
        }
        let (mr, latest) = tokio::try_join!(
            self.diff_merge_request(connection, project_id, iid),
            self.latest_diff_refs(connection, project_id, iid),
        )?;
        let (selection, refs, _) = self
            .resolve_diff_selection(connection, &mr, latest, project_id, iid, selection)
            .await?;
        self.prepare_git_cache(connection, &mr, &refs).await?;
        Ok((refs, selection.ignore_whitespace))
    }

    async fn restore_file_objects(
        &self,
        connection: &Connection,
        project_id: i64,
        iid: i64,
        refs: &DiffRefs,
    ) -> AppResult<bool> {
        if self
            .git_cache_contains_refs(
                &self.cache_path(&connection.id, project_id),
                connection,
                refs,
            )
            .await
        {
            return Ok(false);
        }
        let mr = self.diff_merge_request(connection, project_id, iid).await?;
        self.prepare_git_cache(connection, &mr, refs).await?;
        Ok(true)
    }

    async fn latest_diff_refs(
        &self,
        connection: &Connection,
        project_id: i64,
        iid: i64,
    ) -> AppResult<DiffRefs> {
        let response = self
            .request(
                connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/versions?per_page=1"),
                None,
            )
            .await?;
        let version = response
            .json::<Vec<RemoteVersionSummary>>()
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| AppError::NotFound("GitLab merge request version".into()))?;
        Ok(DiffRefs {
            base_sha: version.base_commit_sha,
            start_sha: version.start_commit_sha,
            head_sha: version.head_commit_sha,
        })
    }

    async fn resolve_diff_selection(
        &self,
        connection: &Connection,
        mr: &ReviewRequest,
        latest: DiffRefs,
        project_id: i64,
        iid: i64,
        selection: Option<ReviewDiffSelection>,
    ) -> AppResult<(ReviewDiffSelection, DiffRefs, bool)> {
        let current = mr
            .diff_refs
            .clone()
            .ok_or_else(|| AppError::Runtime("GitLab did not return exact diff refs".into()))?;
        if latest != current {
            return Err(AppError::Runtime(
                "Merge request changed while preparing its diff; refresh and retry".into(),
            ));
        }

        let selection = selection.unwrap_or(ReviewDiffSelection {
            mode: "target".into(),
            commit_sha: None,
            version_id: None,
            ignore_whitespace: false,
        });
        if selection.mode != "target" && selection.mode != "commit" && selection.mode != "version" {
            return Err(AppError::InvalidInput(
                "GitLab diff mode must be target, commit, or version".into(),
            ));
        }
        if selection.mode == "version" {
            let version_id = selection.version_id.as_deref().ok_or_else(|| {
                AppError::InvalidInput("Version diff requires a selected version".into())
            })?;
            let version_id = parse_id(version_id, "GitLab diff version id")?;
            let find = |versions: Vec<ReviewDiffVersionSummary>| {
                versions
                    .into_iter()
                    .find(|version| version.id == version_id.to_string())
            };
            let version = match find(self.db.review_snapshots(
                &connection.id,
                &project_id.to_string(),
                &iid.to_string(),
            )?) {
                Some(version) => version,
                None => find(self.diff_versions(&connection.id, project_id, iid).await?)
                    .ok_or_else(|| AppError::NotFound("GitLab merge request version".into()))?,
            };
            let refs = DiffRefs {
                base_sha: version.base_commit_sha,
                start_sha: version.start_commit_sha,
                head_sha: version.head_commit_sha,
            };
            let commentable = refs == latest;
            return Ok((selection, refs, commentable));
        }
        let Some(commit_sha) = selection.commit_sha.as_deref() else {
            if selection.mode != "target" {
                return Err(AppError::InvalidInput(
                    "Commit-only diff requires a selected commit".into(),
                ));
            }
            return Ok((selection, latest, true));
        };
        validate_sha(commit_sha)?;
        let response = self
            .request(
                connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/commits?per_page=100"),
                None,
            )
            .await?;
        let commit = response
            .json::<Vec<RemoteCommit>>()
            .await?
            .into_iter()
            .find(|commit| commit.id == commit_sha)
            .ok_or_else(|| {
                AppError::InvalidInput("Selected commit is not in this merge request".into())
            })?;
        let refs = if selection.mode == "commit" {
            let parent = commit
                .parent_ids
                .as_ref()
                .and_then(|parents| parents.first())
                .cloned()
                .ok_or_else(|| {
                    AppError::InvalidInput("A root commit cannot be shown as a parent diff".into())
                })?;
            DiffRefs {
                base_sha: parent.clone(),
                start_sha: parent,
                head_sha: commit.id,
            }
        } else {
            DiffRefs {
                base_sha: latest.base_sha,
                start_sha: latest.start_sha,
                head_sha: commit.id,
            }
        };
        let commentable = selection.mode == "commit";
        Ok((selection, refs, commentable))
    }

    pub async fn discussions(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewThread>> {
        let connection = self.get_connection(connection_id)?;
        let mut page = 1_u32;
        let mut values = Vec::new();
        loop {
            let response = match self
                .request(
                    &connection,
                    Method::GET,
                    &format!("projects/{project_id}/merge_requests/{iid}/discussions?per_page=100&page={page}"),
                    None,
                )
                .await
            {
                Ok(response) => response,
                Err(error @ AppError::Network(_)) if page == 1 => {
                    let cached = self.db.gitlab_cached_discussions(connection_id, project_id, iid)?;
                    if cached.is_empty() { return Err(error); }
                    return Ok(cached);
                }
                Err(error) => return Err(error),
            };
            let next_page = header_page(response.headers(), "x-next-page");
            values.extend(response.json::<Vec<RemoteDiscussion>>().await?);
            let Some(next_page) = next_page else { break };
            if next_page <= page {
                return Err(AppError::Runtime(
                    "GitLab returned an invalid discussion page cursor".into(),
                ));
            }
            page = next_page;
        }
        let discussions = values
            .into_iter()
            .map(|value| ReviewThread {
                id: value.id,
                individual_note: value.individual_note,
                notes: Value::Array(value.notes),
            })
            .collect::<Vec<_>>();
        for discussion in &discussions {
            for note in discussion.notes.as_array().into_iter().flatten() {
                let Some(body) = note.get("body").and_then(Value::as_str) else {
                    continue;
                };
                let Some(outbox_id) = outbox_marker_id(body) else {
                    continue;
                };
                self.db.gitlab_outbox_reconcile_marker(
                    &outbox_id,
                    &discussion.id,
                    note.get("id").and_then(Value::as_i64),
                )?;
            }
        }
        self.db
            .gitlab_discussions_replace(connection_id, project_id, iid, &discussions)?;
        Ok(discussions)
    }

    pub async fn create_comment(&self, mut input: ReviewCommentInput) -> AppResult<ReviewThread> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let body = normalized_comment_body(&input.body)?;
        let connection = self.get_connection(&input.connection_id)?;
        let mr = self
            .diff_merge_request(&connection, project_id, iid)
            .await?;
        // Explicit commit comments use server-resolved parent/commit refs, not
        // client-supplied SHAs or the latest MR's line coordinates.
        let comment_refs = if let Some(commit_sha) = input.commit_sha.as_ref() {
            let latest = self.latest_diff_refs(&connection, project_id, iid).await?;
            let (_, refs, _) = self
                .resolve_diff_selection(
                    &connection,
                    &mr,
                    latest,
                    project_id,
                    iid,
                    Some(ReviewDiffSelection {
                        mode: "commit".into(),
                        commit_sha: Some(commit_sha.clone()),
                        version_id: None,
                        ignore_whitespace: false,
                    }),
                )
                .await?;
            Some(refs)
        } else {
            mr.diff_refs.clone()
        };
        if let Some(position) = input.position.as_mut() {
            prepare_comment_position(position, comment_refs.as_ref())?;
        }
        if let Some(parent) = input.parent_discussion_id.as_deref() {
            validate_remote_id(parent)?;
        }
        if input.draft.unwrap_or(false) && input.parent_discussion_id.is_some() {
            return Err(AppError::InvalidInput(
                "Draft review replies are not supported by this GitLab API surface".into(),
            ));
        }
        let requested_id = Uuid::now_v7().to_string();
        let digest = comment_content_digest(
            &input.connection_id,
            project_id,
            iid,
            input.parent_discussion_id.as_deref(),
            &body,
            input.position.as_ref(),
            comment_refs.as_ref(),
        )?;
        let id = self.db.gitlab_outbox_prepare(
            &requested_id,
            &input.connection_id,
            project_id,
            iid,
            input.parent_discussion_id.as_deref(),
            &body,
            input.position.as_ref(),
            comment_refs.as_ref(),
            &digest,
        )?;
        let marker = format!("\n\n<!-- miaogit-comment:{id} -->");
        let remote_body = format!("{body}{marker}");

        let (path, payload) = if input.draft.unwrap_or(false) {
            let mut payload = serde_json::Map::from_iter([("note".into(), json!(remote_body))]);
            if let Some(commit_sha) = input.commit_sha.as_ref() {
                payload.insert("commit_id".into(), json!(commit_sha));
            }
            if let Some(position) = input.position {
                payload.insert("position".into(), position);
            }
            (
                format!("projects/{project_id}/merge_requests/{iid}/draft_notes"),
                Value::Object(payload),
            )
        } else if let Some(parent) = input.parent_discussion_id.as_deref() {
            (
                format!("projects/{project_id}/merge_requests/{iid}/discussions/{parent}/notes"),
                json!({"body":remote_body}),
            )
        } else if let Some(position) = input.position {
            let mut payload = json!({"body":remote_body,"position":position});
            if let Some(commit_sha) = input.commit_sha.as_ref() {
                payload["commit_id"] = json!(commit_sha);
            }
            (
                format!("projects/{project_id}/merge_requests/{iid}/discussions"),
                payload,
            )
        } else {
            (
                format!("projects/{project_id}/merge_requests/{iid}/discussions"),
                json!({"body":remote_body}),
            )
        };
        let response = match self
            .request(&connection, Method::POST, &path, Some(payload))
            .await
        {
            Ok(value) => value,
            Err(error) => {
                let state = if matches!(error, AppError::Network(_)) {
                    "ambiguous"
                } else if error.to_string().contains("429")
                    || error.to_string().contains("temporarily unavailable")
                {
                    "failed_retryable"
                } else {
                    "failed_permanent"
                };
                let _ =
                    self.db
                        .gitlab_outbox_finish(&id, state, None, None, Some(error_code(&error)));
                return Err(error);
            }
        };
        let value: Value = response.json().await?;
        let discussion_id = value
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| input.parent_discussion_id.clone())
            .map(|value| {
                if input.draft.unwrap_or(false) {
                    format!("draft:{value}")
                } else {
                    value
                }
            })
            .unwrap_or_else(|| id.clone());
        let note_id = value.get("id").and_then(Value::as_i64).or_else(|| {
            value
                .get("notes")
                .and_then(Value::as_array)
                .and_then(|values| values.last())
                .and_then(|note| note.get("id"))
                .and_then(Value::as_i64)
        });
        self.db.gitlab_outbox_finish(
            &id,
            if input.draft.unwrap_or(false) {
                "draft_remote"
            } else {
                "synced"
            },
            Some(&discussion_id),
            note_id,
            None,
        )?;
        let notes = value.get("notes").cloned().unwrap_or_else(|| {
            let mut note = value;
            if input.draft.unwrap_or(false) {
                if let Some(object) = note.as_object_mut() {
                    if let Some(body) = object.get("note").cloned() {
                        object.insert("body".into(), body);
                    }
                    object.insert("draft".into(), Value::Bool(true));
                }
            }
            Value::Array(vec![note])
        });
        let discussion = ReviewThread {
            id: discussion_id,
            individual_note: false,
            notes,
        };
        self.db
            .gitlab_discussion_upsert(&input.connection_id, project_id, iid, &discussion)?;
        self.invalidate_mr_handoff(&input.connection_id, project_id, iid);
        Ok(discussion)
    }

    pub async fn update_note(&self, input: ReviewNoteUpdateInput) -> AppResult<ReviewThread> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        validate_remote_id(&input.discussion_id)?;
        let note_id = parse_id(&input.note_id, "GitLab note id")?;
        let body = normalized_comment_body(&input.body)?;
        let connection = self.get_connection(&input.connection_id)?;
        let response = self
            .request(
                &connection,
                Method::PUT,
                &format!(
                    "projects/{project_id}/merge_requests/{iid}/discussions/{}/notes/{note_id}",
                    input.discussion_id
                ),
                Some(json!({"body": body})),
            )
            .await?;
        let note: Value = response.json().await?;
        let discussion = ReviewThread {
            id: input.discussion_id,
            individual_note: false,
            notes: Value::Array(vec![note]),
        };
        Ok(discussion)
    }

    pub async fn delete_note(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        discussion_id: &str,
        note_id: i64,
    ) -> AppResult<Vec<ReviewThread>> {
        validate_remote_id(discussion_id)?;
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            Method::DELETE,
            &format!(
                "projects/{project_id}/merge_requests/{iid}/discussions/{discussion_id}/notes/{note_id}"
            ),
            None,
        )
        .await?;
        self.discussions(connection_id, project_id, iid).await
    }

    pub async fn award_emoji(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        note_id: Option<i64>,
    ) -> AppResult<Vec<ReviewAwardEmoji>> {
        let connection = self.get_connection(connection_id)?;
        let path = award_emoji_path(project_id, iid, note_id);
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("{path}?per_page=100"),
                None,
            )
            .await?;
        Ok(response
            .json::<Vec<RemoteAwardEmoji>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    pub async fn add_award_emoji(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        note_id: Option<i64>,
        name: &str,
    ) -> AppResult<ReviewAwardEmoji> {
        validate_emoji_name(name)?;
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::POST,
                &award_emoji_path(project_id, iid, note_id),
                Some(json!({"name": name})),
            )
            .await?;
        Ok(response.json::<RemoteAwardEmoji>().await?.into())
    }

    pub async fn delete_award_emoji(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        note_id: Option<i64>,
        award_id: i64,
    ) -> AppResult<()> {
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            Method::DELETE,
            &format!(
                "{}/{}",
                award_emoji_path(project_id, iid, note_id),
                award_id
            ),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn publish_draft_notes(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<ReviewThread>> {
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            Method::POST,
            &format!("projects/{project_id}/merge_requests/{iid}/draft_notes/bulk_publish"),
            Some(json!({})),
        )
        .await?;
        self.discussions(connection_id, project_id, iid).await
    }

    pub fn outbox(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<crate::models::ReviewOutboxItem>> {
        self.db.gitlab_outbox_list(connection_id, project_id, iid)
    }

    pub async fn apply_suggestion(
        &self,
        connection_id: &str,
        suggestion_id: i64,
        commit_message: Option<&str>,
    ) -> AppResult<Value> {
        let connection = self.get_connection(connection_id)?;
        let payload = commit_message
            .map(|value| json!({"commit_message": value}))
            .unwrap_or_else(|| json!({}));
        let response = self
            .request(
                &connection,
                Method::PUT,
                &format!("suggestions/{suggestion_id}/apply"),
                Some(payload),
            )
            .await?;
        Ok(response.json().await?)
    }

    pub async fn operate_merge_request(
        &self,
        input: ReviewMergeRequestOperationInput,
    ) -> AppResult<ReviewRequest> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let connection = self.get_connection(&input.connection_id)?;
        let current = self
            .get_merge_request(&input.connection_id, project_id, iid)
            .await?;
        let base = format!("projects/{project_id}/merge_requests/{iid}");
        let (method, path, payload) = match input.operation.as_str() {
            "approve" => {
                let head_sha = current.diff_refs.as_ref().ok_or_else(|| {
                    AppError::Runtime("GitLab did not return the current merge request SHA".into())
                })?;
                (
                    Method::POST,
                    format!("{base}/approve"),
                    Some(json!({"sha": head_sha.head_sha.as_str()})),
                )
            }
            "unapprove" => (Method::POST, format!("{base}/unapprove"), None),
            "rebase" => (
                Method::PUT,
                format!("{base}/rebase"),
                Some(json!({"skip_ci": input.skip_ci.unwrap_or(false)})),
            ),
            "merge" | "auto_merge" => {
                let head_sha = current.diff_refs.as_ref().ok_or_else(|| {
                    AppError::Runtime("GitLab did not return the current merge request SHA".into())
                })?;
                let mut payload = json!({
                    "sha": head_sha.head_sha.as_str(),
                    "squash": input.squash.unwrap_or(false),
                    "should_remove_source_branch": input.remove_source_branch.unwrap_or(false),
                    "auto_merge": input.operation == "auto_merge",
                });
                if let Some(message) = input.merge_commit_message.as_deref() {
                    validate_commit_message(message)?;
                    payload["merge_commit_message"] = json!(message);
                }
                if let Some(message) = input.squash_commit_message.as_deref() {
                    validate_commit_message(message)?;
                    payload["squash_commit_message"] = json!(message);
                }
                if let Some(merge_after) = input.merge_after.as_deref() {
                    payload["merge_after"] = json!(normalize_gitlab_timestamp(merge_after));
                }
                (Method::PUT, format!("{base}/merge"), Some(payload))
            }
            "merge_train" => {
                let head_sha = current.diff_refs.as_ref().ok_or_else(|| {
                    AppError::Runtime("GitLab did not return the current merge request SHA".into())
                })?;
                (
                    Method::POST,
                    format!("projects/{project_id}/merge_trains/merge_requests/{iid}"),
                    Some(json!({
                        "sha": head_sha.head_sha.as_str(),
                        "squash": input.squash.unwrap_or(false),
                        "auto_merge": true,
                    })),
                )
            }
            "cancel_auto_merge" => (
                Method::POST,
                format!("{base}/cancel_merge_when_pipeline_succeeds"),
                None,
            ),
            "close" => (
                Method::PUT,
                base.clone(),
                Some(json!({"state_event": "close"})),
            ),
            "reopen" => (
                Method::PUT,
                base.clone(),
                Some(json!({"state_event": "reopen"})),
            ),
            "lock" => (
                Method::PUT,
                base.clone(),
                Some(json!({"discussion_locked": true})),
            ),
            "unlock" => (
                Method::PUT,
                base.clone(),
                Some(json!({"discussion_locked": false})),
            ),
            "subscribe" => (Method::POST, format!("{base}/subscribe"), None),
            "unsubscribe" => (Method::POST, format!("{base}/unsubscribe"), None),
            "todo" => (Method::POST, format!("{base}/todo"), None),
            "draft" | "ready" => (
                Method::POST,
                format!("{base}/notes"),
                Some(json!({"body": if input.operation == "draft" { "/draft" } else { "/ready" }})),
            ),
            _ => {
                return Err(AppError::InvalidInput(
                    "Unsupported GitLab merge request operation".into(),
                ))
            }
        };
        if let Err(error) = self.request(&connection, method, &path, payload).await {
            if matches!(
                input.operation.as_str(),
                "subscribe" | "unsubscribe" | "todo"
            ) && error.to_string().contains("(304)")
            {
                // GitLab reports idempotent subscription/to-do mutations as Not Modified.
                // Refresh below so the UI still uses the authoritative remote state.
            } else if input.operation == "auto_merge" && error.to_string().contains("(400)") {
                let head_sha = current.diff_refs.as_ref().ok_or_else(|| {
                    AppError::Runtime("GitLab did not return the current merge request SHA".into())
                })?;
                self.request(
                    &connection,
                    Method::PUT,
                    &format!("{base}/merge"),
                    Some(json!({
                        "sha": head_sha.head_sha.as_str(),
                        "squash": input.squash.unwrap_or(false),
                        "should_remove_source_branch": input.remove_source_branch.unwrap_or(false),
                        "merge_when_pipeline_succeeds": true,
                    })),
                )
                .await?;
            } else if matches!(input.operation.as_str(), "draft" | "ready")
                && (error.to_string().contains("(400)") || error.to_string().contains("(404)"))
            {
                let title = normalize_draft_title(&current.title);
                let title = if input.operation == "draft" {
                    format!("Draft: {title}")
                } else {
                    title
                };
                self.request(
                    &connection,
                    Method::PUT,
                    &base,
                    Some(json!({"title": title})),
                )
                .await?;
            } else {
                return Err(error);
            }
        }
        self.invalidate_mr_handoff(&input.connection_id, project_id, iid);
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn approval_state(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewApprovalState> {
        let mut connection = self.get_connection(connection_id)?;
        if connection.remote_user_id.is_none() && connection.remote_username.is_none() {
            let response = self.request(&connection, Method::GET, "user", None).await?;
            let user: RemoteUser = response.json().await?;
            connection.remote_user_id = Some(user.id.to_string());
            connection.remote_username = Some(user.username);
        }
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/approvals"),
                None,
            )
            .await?;
        let value: Value = response.json().await?;
        let mut state = approval_state_from_value(&connection, &value);
        if let Ok(response) = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/approval_state"),
                None,
            )
            .await
        {
            let value: Value = response.json().await?;
            state.rules_supported = true;
            state.rules = value
                .get("rules")
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new()));
        }
        Ok(state)
    }

    pub async fn create_approval_rule(
        &self,
        input: &ReviewApprovalRuleInput,
    ) -> AppResult<ReviewApprovalState> {
        let connection = self.get_connection(&input.connection_id)?;
        let project_id = parse_positive_gitlab_id(&input.project_id, "project")?;
        let iid = parse_positive_gitlab_id(&input.merge_request_iid, "merge request")?;
        let payload = approval_rule_payload(input, true)?;
        self.request(
            &connection,
            Method::POST,
            &format!("projects/{project_id}/merge_requests/{iid}/approval_rules"),
            Some(payload),
        )
        .await?;
        self.approval_state(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn update_approval_rule(
        &self,
        input: &ReviewApprovalRuleInput,
    ) -> AppResult<ReviewApprovalState> {
        let connection = self.get_connection(&input.connection_id)?;
        let project_id = parse_positive_gitlab_id(&input.project_id, "project")?;
        let iid = parse_positive_gitlab_id(&input.merge_request_iid, "merge request")?;
        let rule_id = parse_positive_gitlab_id(
            input.rule_id.as_deref().unwrap_or_default(),
            "approval rule",
        )?;
        let payload = approval_rule_payload(input, false)?;
        self.request(
            &connection,
            Method::PUT,
            &format!("projects/{project_id}/merge_requests/{iid}/approval_rules/{rule_id}"),
            Some(payload),
        )
        .await?;
        self.approval_state(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn delete_approval_rule(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        rule_id: i64,
    ) -> AppResult<ReviewApprovalState> {
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            Method::DELETE,
            &format!("projects/{project_id}/merge_requests/{iid}/approval_rules/{rule_id}"),
            None,
        )
        .await?;
        self.approval_state(connection_id, project_id, iid).await
    }

    pub async fn project_users(
        &self,
        connection_id: &str,
        project_id: i64,
        search: Option<&str>,
    ) -> AppResult<Vec<ReviewUser>> {
        let connection = self.get_connection(connection_id)?;
        let search = search.map(str::trim).filter(|value| !value.is_empty());
        if search.is_some_and(|value| value.len() > 200 || value.chars().any(char::is_control)) {
            return Err(AppError::InvalidInput(
                "GitLab user search is invalid".into(),
            ));
        }
        let query = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            serializer.append_pair("per_page", "100");
            if let Some(search) = search {
                serializer.append_pair("query", search);
            }
            serializer.finish()
        };
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/members/all?{query}"),
                None,
            )
            .await?;
        let users = response.json::<Vec<RemoteProjectUser>>().await?;
        Ok(users
            .into_iter()
            .filter(|user| user.state == "active")
            .map(Into::into)
            .collect())
    }

    pub async fn reference_search(
        &self,
        connection_id: &str,
        project_id: i64,
        kind: &str,
        search: &str,
    ) -> AppResult<Vec<ReviewReferenceSuggestion>> {
        if !matches!(kind, "issue" | "merge_request") {
            return Err(AppError::InvalidInput(
                "GitLab reference kind is invalid".into(),
            ));
        }
        let search = search.trim();
        if search.is_empty() || search.len() > 200 || search.chars().any(char::is_control) {
            return Err(AppError::InvalidInput(
                "GitLab reference search is invalid".into(),
            ));
        }
        let connection = self.get_connection(connection_id)?;
        let resource = if kind == "issue" {
            "issues"
        } else {
            "merge_requests"
        };
        let values = if search.chars().all(|value| value.is_ascii_digit()) {
            let iid = parse_id(search, "GitLab reference iid")?;
            let response = self
                .request(
                    &connection,
                    Method::GET,
                    &format!("projects/{project_id}/{resource}/{iid}"),
                    None,
                )
                .await?;
            vec![response.json::<Value>().await?]
        } else {
            let query = {
                let mut serializer = url::form_urlencoded::Serializer::new(String::new());
                serializer.append_pair("scope", "all");
                serializer.append_pair("state", "all");
                serializer.append_pair("search", search);
                serializer.append_pair("in", "title");
                serializer.append_pair("order_by", "updated_at");
                serializer.append_pair("sort", "desc");
                serializer.append_pair("per_page", "10");
                serializer.finish()
            };
            let response = self
                .request(
                    &connection,
                    Method::GET,
                    &format!("projects/{project_id}/{resource}?{query}"),
                    None,
                )
                .await?;
            response.json::<Vec<Value>>().await?
        };
        let marker = if kind == "issue" { '#' } else { '!' };
        values
            .into_iter()
            .map(|value| {
                let iid = value
                    .get("iid")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| AppError::Runtime("GitLab reference has no IID".into()))?
                    .to_string();
                Ok(ReviewReferenceSuggestion {
                    kind: kind.into(),
                    reference: format!("{marker}{iid}"),
                    iid,
                    title: value
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("Untitled")
                        .to_owned(),
                    web_url: value
                        .get("web_url")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                })
            })
            .collect()
    }

    pub async fn todo_state(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewTodoState> {
        let connection = self.get_connection(connection_id)?;
        let mut page = 1_u32;
        loop {
            let response = self
                .request(
                    &connection,
                    Method::GET,
                    &format!(
                        "todos?project_id={project_id}&state=pending&type=MergeRequest&per_page=100&page={page}"
                    ),
                    None,
                )
                .await?;
            let next_page = response
                .headers()
                .get("x-next-page")
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .parse::<u32>()
                .ok();
            let values = response.json::<Vec<Value>>().await?;
            if let Some(todo_id) = values.iter().find_map(|value| {
                let target = value.get("target")?;
                if target.get("iid")?.as_i64()? != iid {
                    return None;
                }
                Some(value.get("id")?.as_i64()?.to_string())
            }) {
                return Ok(ReviewTodoState {
                    pending: true,
                    todo_id: Some(todo_id),
                });
            }
            match next_page {
                Some(next) if next > page => page = next,
                _ => {
                    return Ok(ReviewTodoState {
                        pending: false,
                        todo_id: None,
                    })
                }
            }
        }
    }

    pub async fn todo_action(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        action: &str,
    ) -> AppResult<ReviewTodoState> {
        let connection = self.get_connection(connection_id)?;
        match action {
            "add" => {
                let path = format!("projects/{project_id}/merge_requests/{iid}/todo");
                if let Err(error) = self.request(&connection, Method::POST, &path, None).await {
                    if !error.to_string().contains("(304)") {
                        return Err(error);
                    }
                }
            }
            "done" => {
                if let Some(todo_id) = self
                    .todo_state(connection_id, project_id, iid)
                    .await?
                    .todo_id
                {
                    self.request(
                        &connection,
                        Method::POST,
                        &format!("todos/{todo_id}/mark_as_done"),
                        None,
                    )
                    .await?;
                }
            }
            _ => {
                return Err(AppError::InvalidInput(
                    "GitLab to-do action is invalid".into(),
                ))
            }
        }
        self.todo_state(connection_id, project_id, iid).await
    }

    pub async fn project_labels(
        &self,
        connection_id: &str,
        project_id: i64,
        search: Option<&str>,
    ) -> AppResult<Vec<ReviewLabel>> {
        let connection = self.get_connection(connection_id)?;
        let query = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            serializer.append_pair("per_page", "100");
            append_valid_query(&mut serializer, "search", search, 255)?;
            serializer.finish()
        };
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/labels?{query}"),
                None,
            )
            .await?;
        Ok(response
            .json::<Vec<RemoteLabel>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    pub async fn project_milestones(
        &self,
        connection_id: &str,
        project_id: i64,
        search: Option<&str>,
    ) -> AppResult<Vec<ReviewMilestone>> {
        let connection = self.get_connection(connection_id)?;
        let query = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            serializer.append_pair("per_page", "100");
            serializer.append_pair("state", "active");
            append_valid_query(&mut serializer, "search", search, 255)?;
            serializer.finish()
        };
        let response = self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/milestones?{query}"),
                None,
            )
            .await?;
        Ok(response
            .json::<Vec<RemoteMilestone>>()
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    pub async fn user_avatar(&self, connection_id: &str, avatar_url: &str) -> AppResult<String> {
        let connection = self.get_connection(connection_id)?;
        let (url, authenticated) = validated_avatar_url(&connection, avatar_url)?;
        let mut headers = HeaderMap::new();
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("image/avif,image/webp,image/png,image/jpeg,image/gif"),
        );
        let request = self.client.get(url.clone()).headers(headers);
        let response = if authenticated {
            self.authentication(&connection, &url)
                .await?
                .apply(request)?
        } else {
            request
        }
        .send()
        .await?;
        if !response.status().is_success() {
            return Err(AppError::NotFound(format!(
                "GitLab avatar returned HTTP {}",
                response.status().as_u16()
            )));
        }
        let media_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .map(str::trim)
            .filter(|value| {
                matches!(
                    *value,
                    "image/avif" | "image/gif" | "image/jpeg" | "image/png" | "image/webp"
                )
            })
            .map(str::to_owned)
            .ok_or_else(|| AppError::Security("GitLab avatar is not a supported image".into()))?;
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            if bytes.len().saturating_add(chunk.len()) > MAX_GITLAB_AVATAR_BYTES {
                return Err(AppError::Security("GitLab avatar is too large".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(format!(
            "data:{media_type};base64,{}",
            STANDARD.encode(bytes)
        ))
    }

    pub async fn upload_attachment(
        &self,
        input: ReviewAttachmentUploadInput,
    ) -> AppResult<ReviewAttachment> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let source = PathBuf::from(input.source_path.trim());
        if !source.is_absolute() {
            return Err(AppError::InvalidInput(
                "GitLab attachment must use an absolute file path".into(),
            ));
        }
        let metadata = tokio::fs::symlink_metadata(&source).await?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(AppError::InvalidInput(
                "GitLab attachment must be a regular file".into(),
            ));
        }
        if metadata.len() == 0 || metadata.len() > MAX_GITLAB_ATTACHMENT_BYTES {
            return Err(AppError::Security(
                "GitLab attachment must be between 1 byte and 100 MiB".into(),
            ));
        }
        let file_name = source
            .file_name()
            .and_then(|value| value.to_str())
            .filter(|value| {
                !value.is_empty() && value.len() <= 255 && !value.chars().any(char::is_control)
            })
            .ok_or_else(|| AppError::InvalidInput("GitLab attachment name is invalid".into()))?
            .to_owned();
        let connection = self.get_connection(&input.connection_id)?;
        let url = Url::parse(&connection.api_base_url)?
            .join(&format!("projects/{project_id}/uploads"))?;
        let authentication = self.authentication(&connection, &url).await?;
        let csrf_token = self
            .web_session_csrf_token(&connection, &authentication)
            .await?;
        let file = File::open(source).await?;
        let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
        let part = Part::stream_with_length(body, metadata.len())
            .file_name(file_name)
            .mime_str("application/octet-stream")?;
        let request = authentication.apply(self.client.post(url))?;
        let response = authentication
            .apply_csrf_token(request, csrf_token.as_ref().map(|value| value.as_str()))?
            .multipart(Form::new().part("file", part))
            .timeout(Duration::from_secs(120))
            .send()
            .await?;
        if !response.status().is_success() {
            let status = response.status();
            let detail = gitlab_error_detail(response, authentication.redaction_secret()).await;
            return Err(status_error(status, detail.as_deref()));
        }
        Ok(response.json::<RemoteAttachment>().await?.into())
    }

    pub async fn assign_merge_request(
        &self,
        input: ReviewAssignmentInput,
    ) -> AppResult<ReviewRequest> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let assignee_ids = validated_assignee_ids(&input.assignee_ids)?;
        let reviewer_ids = input
            .reviewer_ids
            .as_deref()
            .map(validated_assignee_ids)
            .transpose()?;
        let connection = self.get_connection(&input.connection_id)?;
        let mut payload = serde_json::Map::new();
        payload.insert("assignee_ids".into(), json!(assignee_ids));
        if let Some(reviewer_ids) = reviewer_ids {
            payload.insert("reviewer_ids".into(), json!(reviewer_ids));
        }
        self.request(
            &connection,
            Method::PUT,
            &format!("projects/{project_id}/merge_requests/{iid}"),
            Some(Value::Object(payload)),
        )
        .await?;
        self.invalidate_mr_handoff(&input.connection_id, project_id, iid);
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn create_merge_request(
        &self,
        input: ReviewMergeRequestCreateInput,
    ) -> AppResult<ReviewRequest> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        validate_branch(&input.source_branch)?;
        validate_branch(&input.target_branch)?;
        let title = input.title.trim();
        if title.is_empty() || title.len() > 255 || title.chars().any(char::is_control) {
            return Err(AppError::InvalidInput(
                "GitLab merge request title is invalid".into(),
            ));
        }
        let title = if input.draft.unwrap_or(false) {
            format!("Draft: {}", normalize_draft_title(title))
        } else {
            title.to_owned()
        };
        if title.len() > 255 {
            return Err(AppError::InvalidInput(
                "GitLab merge request title is invalid".into(),
            ));
        }
        let mut payload = serde_json::Map::from_iter([
            ("source_branch".into(), json!(input.source_branch)),
            ("target_branch".into(), json!(input.target_branch)),
            ("title".into(), json!(title)),
        ]);
        if let Some(description) = input.description {
            if description.len() > 1_000_000 {
                return Err(AppError::InvalidInput(
                    "GitLab merge request description is too large".into(),
                ));
            }
            payload.insert("description".into(), json!(description));
        }
        if let Some(values) = input.assignee_ids.as_deref() {
            payload.insert(
                "assignee_ids".into(),
                json!(validated_assignee_ids(values)?),
            );
        }
        if let Some(values) = input.reviewer_ids.as_deref() {
            payload.insert(
                "reviewer_ids".into(),
                json!(validated_assignee_ids(values)?),
            );
        }
        if let Some(values) = input.labels.as_ref() {
            validate_query_values(values, 100, 255, "GitLab labels")?;
            payload.insert("labels".into(), json!(values.join(",")));
        }
        if let Some(value) = input.milestone_id.as_deref() {
            payload.insert(
                "milestone_id".into(),
                json!(parse_id(value, "GitLab milestone id")?),
            );
        }
        if let Some(value) = input.squash {
            payload.insert("squash".into(), json!(value));
        }
        if let Some(value) = input.remove_source_branch {
            payload.insert("remove_source_branch".into(), json!(value));
        }
        let connection = self.get_connection(&input.connection_id)?;
        let response = self
            .request(
                &connection,
                Method::POST,
                &format!("projects/{project_id}/merge_requests"),
                Some(Value::Object(payload)),
            )
            .await?;
        let value = response.json::<Value>().await?;
        let iid = value.get("iid").and_then(Value::as_i64).ok_or_else(|| {
            AppError::Runtime("GitLab did not return the created merge request".into())
        })?;
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn relationship_summary(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewRelationshipSummary> {
        let connection = self.get_connection(connection_id)?;
        let base = format!("projects/{project_id}/merge_requests/{iid}");
        let blocks = self
            .optional_array_request(&connection, &format!("{base}/blocks?per_page=100"))
            .await?;
        let blockees = self
            .optional_array_request(&connection, &format!("{base}/blockees?per_page=100"))
            .await?;
        let closes_issues = self
            .optional_array_request(&connection, &format!("{base}/closes_issues?per_page=100"))
            .await?;
        let mut unavailable = Vec::new();
        if blocks.is_none() {
            unavailable.push("blocks".into());
        }
        if blockees.is_none() {
            unavailable.push("blockees".into());
        }
        if closes_issues.is_none() {
            unavailable.push("closes_issues".into());
        }
        Ok(ReviewRelationshipSummary {
            blocks: blocks.unwrap_or_else(|| Value::Array(Vec::new())),
            blockees: blockees.unwrap_or_else(|| Value::Array(Vec::new())),
            closes_issues: closes_issues.unwrap_or_else(|| Value::Array(Vec::new())),
            unavailable,
        })
    }

    pub async fn deployment_summary(
        &self,
        connection_id: &str,
        project_id: i64,
        sha: &str,
    ) -> AppResult<ReviewDeploymentSummary> {
        validate_sha(sha)?;
        let connection = self.get_connection(connection_id)?;
        let deployments = self
            .optional_array_request(
                &connection,
                &format!(
                    "projects/{project_id}/deployments?sha={sha}&order_by=updated_at&sort=desc&per_page=20"
                ),
            )
            .await?;
        let environments = self
            .optional_array_request(
                &connection,
                &format!("projects/{project_id}/environments?states=available&per_page=20"),
            )
            .await?;
        let mut unavailable = Vec::new();
        if deployments.is_none() {
            unavailable.push("deployments".into());
        }
        if environments.is_none() {
            unavailable.push("environments".into());
        }
        Ok(ReviewDeploymentSummary {
            deployments: deployments.unwrap_or_else(|| Value::Array(Vec::new())),
            environments: environments.unwrap_or_else(|| Value::Array(Vec::new())),
            unavailable,
        })
    }

    pub async fn time_stats(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<ReviewTimeStats> {
        let connection = self.get_connection(connection_id)?;
        Ok(self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/time_stats"),
                None,
            )
            .await?
            .json::<ReviewTimeStats>()
            .await?)
    }

    pub async fn time_tracking(
        &self,
        input: ReviewTimeTrackingInput,
    ) -> AppResult<ReviewTimeStats> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let endpoint = match input.action.as_str() {
            "estimate" => "time_estimate",
            "reset_estimate" => "reset_time_estimate",
            "spend" => "add_spent_time",
            "reset_spent" => "reset_spent_time",
            _ => {
                return Err(AppError::InvalidInput(
                    "Unsupported GitLab time action".into(),
                ))
            }
        };
        let mut payload = serde_json::Map::new();
        if matches!(input.action.as_str(), "estimate" | "spend") {
            let duration = input
                .duration
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| AppError::InvalidInput("A GitLab duration is required".into()))?;
            if duration.len() > 64 || duration.chars().any(char::is_control) {
                return Err(AppError::InvalidInput("GitLab duration is invalid".into()));
            }
            payload.insert("duration".into(), json!(duration));
        }
        if let Some(summary) = input
            .summary
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if summary.len() > 255 || summary.chars().any(char::is_control) {
                return Err(AppError::InvalidInput(
                    "GitLab time summary is invalid".into(),
                ));
            }
            payload.insert("summary".into(), json!(summary));
        }
        let connection = self.get_connection(&input.connection_id)?;
        Ok(self
            .request(
                &connection,
                Method::POST,
                &format!("projects/{project_id}/merge_requests/{iid}/{endpoint}"),
                Some(Value::Object(payload)),
            )
            .await?
            .json::<ReviewTimeStats>()
            .await?)
    }

    pub async fn revert_commit(&self, input: ReviewCommitRevertInput) -> AppResult<Value> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        validate_sha(&input.commit_sha)?;
        validate_branch(&input.branch)?;
        let connection = self.get_connection(&input.connection_id)?;
        Ok(self
            .request(
                &connection,
                Method::POST,
                &format!(
                    "projects/{project_id}/repository/commits/{}/revert",
                    input.commit_sha
                ),
                Some(json!({ "branch": input.branch, "dry_run": input.dry_run })),
            )
            .await?
            .json::<Value>()
            .await?)
    }

    pub async fn delete_branch(
        &self,
        connection_id: &str,
        project_id: i64,
        branch: &str,
    ) -> AppResult<()> {
        validate_branch(branch)?;
        let connection = self.get_connection(connection_id)?;
        let encoded = url::form_urlencoded::byte_serialize(branch.as_bytes()).collect::<String>();
        self.request(
            &connection,
            Method::DELETE,
            &format!("projects/{project_id}/repository/branches/{encoded}"),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn merge_trains(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Value> {
        let connection = self.get_connection(connection_id)?;
        Ok(self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_trains?scope=all&per_page=100"),
                None,
            )
            .await?
            .json::<Value>()
            .await?
            .as_array()
            .map(|items| {
                Value::Array(
                    items
                        .iter()
                        .filter(|item| {
                            item.get("merge_request")
                                .and_then(|mr| mr.get("iid"))
                                .and_then(Value::as_i64)
                                == Some(iid)
                        })
                        .cloned()
                        .collect(),
                )
            })
            .unwrap_or_else(|| Value::Array(Vec::new())))
    }

    pub async fn update_merge_request(
        &self,
        input: ReviewMergeRequestUpdateInput,
    ) -> AppResult<ReviewRequest> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let mut payload = serde_json::Map::new();
        if let Some(title) = input.title.as_deref() {
            let title = title.trim();
            if title.is_empty() || title.len() > 255 || title.chars().any(char::is_control) {
                return Err(AppError::InvalidInput(
                    "GitLab merge request title is invalid".into(),
                ));
            }
            payload.insert("title".into(), json!(title));
        }
        if let Some(description) = input.description {
            if description.len() > 1_000_000 {
                return Err(AppError::InvalidInput(
                    "GitLab merge request description is too large".into(),
                ));
            }
            payload.insert("description".into(), json!(description));
        }
        if let Some(target_branch) = input.target_branch.as_deref() {
            validate_branch(target_branch)?;
            payload.insert("target_branch".into(), json!(target_branch));
        }
        if let Some(values) = input.assignee_ids.as_deref() {
            payload.insert(
                "assignee_ids".into(),
                json!(validated_assignee_ids(values)?),
            );
        }
        if let Some(values) = input.reviewer_ids.as_deref() {
            payload.insert(
                "reviewer_ids".into(),
                json!(validated_assignee_ids(values)?),
            );
        }
        if let Some(values) = input.add_labels.as_ref() {
            validate_query_values(values, 100, 255, "GitLab labels")?;
            payload.insert("add_labels".into(), json!(values.join(",")));
        }
        if let Some(values) = input.remove_labels.as_ref() {
            validate_query_values(values, 100, 255, "GitLab labels")?;
            payload.insert("remove_labels".into(), json!(values.join(",")));
        }
        if let Some(value) = input.milestone_id.as_deref() {
            let milestone_id = if value == "0" {
                0
            } else {
                parse_id(value, "GitLab milestone id")?
            };
            payload.insert("milestone_id".into(), json!(milestone_id));
        }
        if let Some(value) = input.squash {
            payload.insert("squash".into(), json!(value));
        }
        if let Some(value) = input.remove_source_branch {
            payload.insert("remove_source_branch".into(), json!(value));
        }
        if let Some(value) = input.allow_collaboration {
            payload.insert("allow_collaboration".into(), json!(value));
        }
        if let Some(value) = input.discussion_locked {
            payload.insert("discussion_locked".into(), json!(value));
        }
        if let Some(value) = input.merge_after.as_deref() {
            let value = normalize_gitlab_timestamp(value);
            payload.insert("merge_after".into(), json!(value));
        } else if input.clear_merge_after.unwrap_or(false) {
            payload.insert("merge_after".into(), Value::Null);
        }
        if payload.is_empty() {
            return Err(AppError::InvalidInput(
                "No GitLab merge request changes were provided".into(),
            ));
        }
        let connection = self.get_connection(&input.connection_id)?;
        self.request(
            &connection,
            Method::PUT,
            &format!("projects/{project_id}/merge_requests/{iid}"),
            Some(Value::Object(payload)),
        )
        .await?;
        self.invalidate_mr_handoff(&input.connection_id, project_id, iid);
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn delete_merge_request(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<()> {
        let connection = self.get_connection(connection_id)?;
        self.request(
            &connection,
            Method::DELETE,
            &format!("projects/{project_id}/merge_requests/{iid}"),
            None,
        )
        .await?;
        self.invalidate_mr_handoff(connection_id, project_id, iid);
        self.db
            .gitlab_merge_request_mark_deleted(connection_id, project_id, iid)
    }

    pub async fn resolve_discussion(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        discussion_id: &str,
        resolved: bool,
    ) -> AppResult<ReviewThread> {
        if discussion_id.is_empty()
            || discussion_id.len() > 512
            || discussion_id.chars().any(char::is_control)
        {
            return Err(AppError::InvalidInput(
                "GitLab discussion id is invalid".into(),
            ));
        }
        let connection = self.get_connection(connection_id)?;
        let response = self
            .request(
                &connection,
                Method::PUT,
                &format!("projects/{project_id}/merge_requests/{iid}/discussions/{discussion_id}"),
                Some(json!({"resolved": resolved})),
            )
            .await?;
        let value: RemoteDiscussion = response.json().await?;
        let discussion = ReviewThread {
            id: value.id,
            individual_note: value.individual_note,
            notes: Value::Array(value.notes),
        };
        self.db
            .gitlab_discussion_upsert(connection_id, project_id, iid, &discussion)?;
        Ok(discussion)
    }

    pub fn watch_rules(&self, connection_id: Option<&str>) -> AppResult<Vec<ReviewWatchRule>> {
        self.db.gitlab_watch_rules(connection_id)
    }

    pub fn set_project_watch(
        &self,
        connection_id: &str,
        project_id: i64,
        project_path: &str,
        enabled: bool,
    ) -> AppResult<ReviewWatchRule> {
        self.db
            .gitlab_project_watch_set(connection_id, project_id, project_path, enabled)
    }

    pub fn notification_preferences(&self) -> AppResult<ReviewNotificationPreferences> {
        self.db.gitlab_notification_preferences()
    }

    pub fn set_notification_preferences(
        &self,
        value: ReviewNotificationPreferences,
    ) -> AppResult<ReviewNotificationPreferences> {
        self.db.gitlab_notification_preferences_set(&value)
    }

    pub fn unread_count(&self) -> AppResult<i64> {
        self.db.gitlab_unread_count()
    }

    pub fn mark_notifications_read(&self) -> AppResult<()> {
        self.db.gitlab_notifications_mark_read()
    }

    pub async fn poll(&self) -> AppResult<GitLabPollResult> {
        let mut discovered = Vec::new();
        let mut updated_merge_requests = HashMap::new();
        for rule in self.db.gitlab_watch_rules(None)? {
            if !rule.enabled || !matches!(rule.scope_kind.as_str(), "project" | "all_accessible") {
                continue;
            }
            let connection = match self.get_connection(&rule.connection_id) {
                Ok(value) if value.enabled && value.auth_state == "ready" => value,
                _ => continue,
            };
            let watched = self.db.gitlab_watch_rules(Some(&rule.connection_id))?;
            let metadata_cursor_id = format!("merge-request-metadata-v2:{}", rule.connection_id);
            let stored_watermark = if rule.scope_kind == "all_accessible" {
                self.db.gitlab_poll_cursor(&metadata_cursor_id)?
            } else {
                None
            };
            let updated_after = match stored_watermark.as_deref() {
                Some(value) => Some(normalize_gitlab_timestamp(value)),
                None if rule.scope_kind == "all_accessible" => {
                    Some(recent_merge_request_sync_floor(Utc::now()))
                }
                None => None,
            };
            let bootstrapping_existing_cache = rule.scope_kind == "all_accessible"
                && stored_watermark.is_none()
                && updated_after.is_some();
            let mut observation_rule = rule.clone();
            if bootstrapping_existing_cache {
                self.db.gitlab_watch_baseline_pending(&rule.id)?;
                observation_rule.baseline_state = "pending".into();
            }
            let sync_started_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
            let mut latest_updated_at = None;
            let mut caught_up = false;
            let mut complete = true;
            for page in 1..=MAX_MR_PAGES {
                let path = notification_poll_path(&rule, page, updated_after.as_deref())?;
                let response = match self.request(&connection, Method::GET, &path, None).await {
                    Ok(value) => value,
                    Err(_) => {
                        complete = false;
                        break;
                    }
                };
                let next = response
                    .headers()
                    .get("x-next-page")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_owned();
                let page_items = response.json::<Vec<RemoteMergeRequest>>().await?;
                let page_empty = page_items.is_empty();
                for remote in page_items {
                    let mr = remote.into_dto(&rule.connection_id, &watched);
                    latest_updated_at = Some(mr.updated_at.clone());
                    let event_kind = self
                        .db
                        .gitlab_observe_merge_request(&observation_rule, &mr)?;
                    self.db.gitlab_merge_request_upsert(&mr)?;
                    updated_merge_requests.insert(
                        format!("{}:{}:{}", mr.connection_id, mr.project_id, mr.iid),
                        mr.clone(),
                    );
                    if event_kind.as_deref() == Some("discussion_created") {
                        let iid = parse_id(&mr.iid, "GitLab merge request iid")?;
                        let target_project_id = parse_id(&mr.project_id, "GitLab project id")?;
                        let _ = self
                            .discussions(&rule.connection_id, target_project_id, iid)
                            .await;
                    }
                    if let Some(event_kind) = event_kind {
                        discovered.push(ReviewPollEvent {
                            event_kind,
                            merge_request: mr,
                        });
                    }
                }
                if page_empty || next.is_empty() {
                    caught_up = true;
                    break;
                }
            }
            if complete && rule.scope_kind == "all_accessible" {
                let watermark = if caught_up {
                    Some(sync_started_at.as_str())
                } else {
                    latest_updated_at.as_deref()
                };
                if let Some(watermark) = watermark {
                    self.db
                        .gitlab_poll_cursor_success(&metadata_cursor_id, watermark)?;
                }
            }
            let baseline_can_complete = rule.scope_kind != "all_accessible" || caught_up;
            if complete
                && baseline_can_complete
                && (rule.baseline_state != "active" || bootstrapping_existing_cache)
            {
                self.db.gitlab_watch_baseline_complete(&rule.id)?;
            }
        }
        Ok(GitLabPollResult {
            events: discovered,
            updated_merge_requests: updated_merge_requests.into_values().collect(),
        })
    }

    pub fn validate_external_url(&self, connection_id: &str, target: &str) -> AppResult<String> {
        let connection = self.get_connection(connection_id)?;
        let url = Url::parse(target)?;
        let expected = Url::parse(&connection.base_url)?;
        if url.scheme() != expected.scheme()
            || url.host_str() != expected.host_str()
            || url.port_or_known_default() != expected.port_or_known_default()
        {
            return Err(AppError::Security(
                "GitLab link is outside the saved instance".into(),
            ));
        }
        Ok(url.to_string())
    }

    async fn authentication(
        &self,
        connection: &Connection,
        target: &Url,
    ) -> AppResult<GitLabAuthentication> {
        if self
            .db
            .forge_connection(&connection.id)
            .is_ok_and(|v| v.auth_method == "oauth")
        {
            return Ok(GitLabAuthentication::OAuth(
                self.oauth.token(&connection.id).await?,
            ));
        }
        if let Some(token) = self.secrets.get(&token_account(&connection.id))? {
            return Ok(GitLabAuthentication::Token(token));
        }
        if let Some(header) = self
            .web_session_auth_cache
            .lock()
            .get(&connection.id)
            .cloned()
        {
            return Ok(GitLabAuthentication::WebSession(header));
        }
        let load = self.web_session_load_lock(&connection.id);
        let _load_guard = load.lock().await;
        if let Some(header) = self
            .web_session_auth_cache
            .lock()
            .get(&connection.id)
            .cloned()
        {
            return Ok(GitLabAuthentication::WebSession(header));
        }
        let header = self.web_session_cookie_header(connection, target).await?;
        self.web_session_auth_cache
            .lock()
            .insert(connection.id.clone(), header.clone());
        Ok(GitLabAuthentication::WebSession(header))
    }

    async fn web_session_cookie_header(
        &self,
        connection: &Connection,
        target: &Url,
    ) -> AppResult<Zeroizing<String>> {
        let store_id = self.db.gitlab_web_session_store_id(&connection.id)?;
        self.restore_web_session_cookies_if_needed(&store_id).await;
        let host_created = self.ensure_web_session_host(connection)?;
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::InvalidInput(
                "GitLab web session is unavailable; open GitLab web login first".into(),
            )
        })?;
        let restored_cookies = self
            .restored_web_session_stores
            .lock()
            .get(&store_id)
            .cloned()
            .unwrap_or_default();
        let panel_stores = self.web_panel_store_owners.lock().clone();
        let panel_labels = app
            .webviews()
            .into_keys()
            .filter(|label| panel_stores.get(label) == Some(&store_id))
            .collect::<Vec<_>>();
        let login_label = web_login_window_label(&store_id);
        // The dedicated login window is the canonical source because connection
        // validation only succeeds after it has reached an authenticated page.
        // An unauthenticated embedded panel still has Rails/CSRF cookies, so
        // selecting the first non-empty cookie jar would silently downgrade API
        // calls to an anonymous session.
        for label in
            std::iter::once(login_label.as_str()).chain(panel_labels.iter().map(String::as_str))
        {
            let Some(webview) = app.get_webview(label) else {
                continue;
            };
            if webview_current_url(&webview)
                .ok()
                .is_some_and(|url| web_session_source_signed_out(connection, &url))
            {
                continue;
            }
            let mut cookies = webview_cookies_for_url(&webview, target).await?;
            cookies.sort_by_key(|cookie| std::cmp::Reverse(cookie.path.len()));
            if cookies.is_empty() {
                continue;
            }
            if host_created
                && label == login_label
                && !has_persisted_login_cookie(&cookies, &restored_cookies, target)
            {
                continue;
            }
            let header = cookies
                .iter()
                .map(|cookie| format!("{}={}", cookie.name, cookie.value))
                .collect::<Vec<_>>()
                .join("; ");
            if !header.is_empty() {
                self.spawn_persist_web_session_cookies(&store_id);
                return Ok(Zeroizing::new(header));
            }
        }
        Err(AppError::InvalidInput(
            "GitLab web session is missing; finish signing in, then check the connection".into(),
        ))
    }

    fn web_session_restore_lock(&self, store_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.web_session_restore_locks
            .lock()
            .entry(store_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    async fn restore_web_session_cookies_if_needed(&self, store_id: &str) {
        if let Some(app) = self.app.as_ref() {
            crate::storage::wait_ready(app).await;
        }
        if self
            .restored_web_session_stores
            .lock()
            .contains_key(store_id)
        {
            return;
        }
        let lock = self.web_session_restore_lock(store_id);
        let _guard = lock.lock().await;
        if self
            .restored_web_session_stores
            .lock()
            .contains_key(store_id)
        {
            return;
        }
        let cookies = {
            let _file_guard = self.web_session_file_lock.lock();
            load_persisted_session_cookies(&self.web_sessions_root, store_id)
        };
        let restored = if cookies.is_empty() {
            Vec::new()
        } else if let Some(app) = self.app.as_ref() {
            restore_platform_web_session_cookies(app, store_id, &cookies).await
        } else {
            Vec::new()
        };
        self.restored_web_session_stores
            .lock()
            .insert(store_id.to_owned(), restored);
    }

    fn record_web_session_page_load(&self, store_id: &str, url: &Url) {
        let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
            return;
        };
        if is_gitlab_sign_in_url(url) {
            let _file_guard = self.web_session_file_lock.lock();
            self.web_session_signed_out_hosts
                .lock()
                .insert((store_id.to_owned(), host.clone()));
            if let Some(restored) = self.restored_web_session_stores.lock().get_mut(store_id) {
                restored.retain(|cookie| !cookie_domain_matches_host(&cookie.domain, &host));
            }
            let _ =
                clear_persisted_session_cookies_for_host(&self.web_sessions_root, store_id, &host);
        } else {
            self.web_session_signed_out_hosts
                .lock()
                .remove(&(store_id.to_owned(), host));
            self.spawn_persist_web_session_cookies(store_id);
        }
    }

    fn spawn_persist_web_session_cookies(&self, store_id: &str) {
        let Some(app) = self.app.clone() else {
            return;
        };
        if crate::storage::is_stopping(&app) {
            return;
        }
        let store_id = store_id.to_owned();
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            service.persist_web_session_cookies(&app, &store_id).await;
        });
    }

    async fn persist_web_session_cookies(&self, app: &AppHandle, store_id: &str) {
        let store_lock = self.web_session_restore_lock(store_id);
        let _store_guard = store_lock.lock().await;
        let Ok(cookies) = read_platform_web_session_cookies(app, store_id).await else {
            return;
        };
        let _file_guard = self.web_session_file_lock.lock();
        let signed_out_hosts: HashSet<String> = self
            .web_session_signed_out_hosts
            .lock()
            .iter()
            .filter(|(owner, _)| owner == store_id)
            .map(|(_, host)| host.clone())
            .collect();
        let filtered = filter_signed_out_session_cookies(cookies, &signed_out_hosts);
        let _ = save_persisted_session_cookies(&self.web_sessions_root, store_id, &filtered);
    }

    pub(crate) async fn prepare_storage_shutdown(&self) {
        let Some(app) = self.app.as_ref() else {
            return;
        };
        let mut stores: HashSet<_> = self
            .web_panel_store_owners
            .lock()
            .values()
            .cloned()
            .collect();
        stores.extend(self.restored_web_session_stores.lock().keys().cloned());
        let persist = async {
            for store in stores {
                self.persist_web_session_cookies(app, &store).await;
            }
        };
        let _ = timeout(Duration::from_secs(6), persist).await;
        crate::storage::shutdown_phase(app, "sessions_attempted");
        for (label, view) in app.webviews() {
            if label.starts_with(GITLAB_WEB_PANEL_LABEL_PREFIX)
                || label.starts_with("gitlab-login-")
            {
                let _ = view.close();
            }
        }
        crate::storage::shutdown_phase(app, "views_closed");
        web_session_store::release_all_data_stores(app).await;
        crate::storage::shutdown_phase(app, "stores_released");
    }

    fn cleanup_persisted_web_session_for_removed_site(
        &self,
        store_id: &str,
        removed_host: Option<&str>,
    ) {
        let store_still_referenced =
            self.db
                .gitlab_connection_list()
                .ok()
                .is_some_and(|connections| {
                    connections.iter().any(|connection| {
                        self.db
                            .gitlab_web_session_store_id(&connection.id)
                            .ok()
                            .as_deref()
                            == Some(store_id)
                    })
                });
        if !store_still_referenced {
            self.restored_web_session_stores.lock().remove(store_id);
            self.web_session_signed_out_hosts
                .lock()
                .retain(|(owner, _)| owner != store_id);
            {
                let _file_guard = self.web_session_file_lock.lock();
                delete_persisted_session_cookies_for_store(&self.web_sessions_root, store_id);
            }
            if let Some(app) = self.app.as_ref() {
                release_retained_data_store(app, store_id);
            }
        } else if let Some(host) = removed_host {
            let host = host.to_ascii_lowercase();
            if let Some(restored) = self.restored_web_session_stores.lock().get_mut(store_id) {
                restored.retain(|cookie| !cookie_domain_matches_host(&cookie.domain, &host));
            }
            let _file_guard = self.web_session_file_lock.lock();
            let _ =
                clear_persisted_session_cookies_for_host(&self.web_sessions_root, store_id, &host);
        }
    }

    fn web_session_load_lock(&self, site_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.web_session_auth_load
            .lock()
            .entry(site_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    async fn web_session_csrf_token(
        &self,
        connection: &Connection,
        authentication: &GitLabAuthentication,
    ) -> AppResult<Option<Zeroizing<String>>> {
        let GitLabAuthentication::WebSession(cookie_header) = authentication else {
            return Ok(None);
        };
        if let Some(token) = self
            .web_session_csrf_cache
            .lock()
            .get(&connection.id)
            .cloned()
        {
            return Ok(Some(token));
        }
        let load = self.web_session_load_lock(&connection.id);
        let _load_guard = load.lock().await;
        if let Some(token) = self
            .web_session_csrf_cache
            .lock()
            .get(&connection.id)
            .cloned()
        {
            return Ok(Some(token));
        }

        let page_url = Url::parse(&connection.base_url)?;
        let response = self
            .client
            .get(page_url)
            .header(ACCEPT, "text/html,application/xhtml+xml")
            .header(
                "cookie",
                HeaderValue::from_str(cookie_header.as_str()).map_err(|_| {
                    AppError::InvalidInput(
                        "GitLab web session contains invalid header characters".into(),
                    )
                })?,
            )
            .send()
            .await?;
        let status = response.status();
        if status.is_redirection() || status == StatusCode::UNAUTHORIZED {
            return Err(AppError::InvalidInput(
                "GitLab web session is not available to native actions; open GitLab, sign in if requested, then retry"
                    .into(),
            ));
        }
        if !status.is_success() {
            let detail = gitlab_error_detail(response, cookie_header.as_str()).await;
            return Err(status_error_for_auth(status, detail.as_deref(), true));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_GITLAB_CSRF_PAGE_BYTES as u64)
        {
            return Err(AppError::Security(
                "GitLab page is too large to read its CSRF token".into(),
            ));
        }
        let bytes = response.bytes().await?;
        if bytes.len() > MAX_GITLAB_CSRF_PAGE_BYTES {
            return Err(AppError::Security(
                "GitLab page is too large to read its CSRF token".into(),
            ));
        }
        let html = String::from_utf8_lossy(&bytes);
        let token = gitlab_csrf_token_from_html(&html).ok_or_else(|| {
            AppError::InvalidInput(
                "GitLab did not provide a CSRF token for native actions; reload the GitLab panel and retry"
                    .into(),
            )
        })?;
        let token = Zeroizing::new(token);
        self.web_session_csrf_cache
            .lock()
            .insert(connection.id.clone(), token.clone());
        Ok(Some(token))
    }

    fn ensure_web_session_host(&self, connection: &Connection) -> AppResult<bool> {
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::InvalidInput(
                "GitLab web session is unavailable; open GitLab web login first".into(),
            )
        })?;
        let store_id = self.db.gitlab_web_session_store_id(&connection.id)?;
        let login_label = web_login_window_label(&store_id);
        if app.get_webview(&login_label).is_some()
            || self
                .web_panel_store_owners
                .lock()
                .iter()
                .any(|(label, owner)| owner == &store_id && app.get_webview(label).is_some())
        {
            return Ok(false);
        }
        if crate::storage::is_stopping(app) {
            return Err(AppError::Runtime("MiaoGit is closing".into()));
        }
        let page_load_service = self.clone();
        let page_load_store_id = store_id.clone();
        let navigation_app = app.clone();
        let navigation_label = login_label.clone();
        let document_app = app.clone();
        let document_label = login_label.clone();
        WebviewWindowBuilder::new(
            app,
            login_label.clone(),
            WebviewUrl::External(Url::parse(&connection.base_url)?),
        )
        .data_store_identifier(web_data_store_identifier(&store_id))
        .initialization_script_for_all_frames(crate::storage::guard_script(app, &store_id))
        .general_autofill_enabled(true)
        .title(format!("Sign in to {}", connection.display_name))
        .inner_size(980.0, 760.0)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .on_navigation(move |url| allow_website_navigation(&navigation_app, &navigation_label, url))
        .on_page_load(move |_window, payload| {
            if crate::storage::is_rotating(&document_app, &document_label) {
                return;
            }
            if payload.event() == PageLoadEvent::Finished {
                crate::storage::document_loaded(&document_app, &document_label);
                page_load_service.record_web_session_page_load(&page_load_store_id, payload.url());
            }
        })
        .build()
        .map_err(|error| AppError::Runtime(error.to_string()))?;
        crate::storage::register_webview(app, &login_label, &store_id);
        Ok(true)
    }

    fn finish_web_login(&self, id: &str) {
        let Some(app) = self.app.as_ref() else {
            return;
        };
        let store_id = self
            .db
            .gitlab_web_session_store_id(id)
            .unwrap_or_else(|_| id.to_owned());
        if let Ok(connection) = self.db.gitlab_connection_get(id) {
            if let Some(host) = Url::parse(&connection.base_url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
            {
                self.web_session_signed_out_hosts
                    .lock()
                    .remove(&(store_id.clone(), host));
            }
        }
        self.spawn_persist_web_session_cookies(&store_id);
        if let Some(login) = app.get_webview_window(&web_login_window_label(&store_id)) {
            if login.is_visible().unwrap_or(false) {
                let was_focused = login.is_focused().unwrap_or(false);
                let _ = login.hide();
                if was_focused {
                    if let Some(main) = app.get_window("main") {
                        let _ = main.show();
                        let _ = main.set_focus();
                    }
                }
            }
        }
    }

    pub(crate) async fn request(
        &self,
        connection: &Connection,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> AppResult<reqwest::Response> {
        let base = Url::parse(&connection.api_base_url)?;
        let url = base.join(path.trim_start_matches('/'))?;
        let mut refreshed_web_session = false;
        let mut retried_get_transport = false;
        loop {
            let authentication = self.authentication(connection, &url).await?;
            let csrf_token = if request_method_requires_csrf(&method) {
                self.web_session_csrf_token(connection, &authentication)
                    .await?
            } else {
                None
            };
            let mut headers = HeaderMap::new();
            headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
            let request = authentication.apply(
                self.client
                    .request(method.clone(), url.clone())
                    .headers(headers),
            )?;
            let mut request = authentication
                .apply_csrf_token(request, csrf_token.as_ref().map(|value| value.as_str()))?;
            if let Some(body) = body.as_ref() {
                request = request.json(body);
            }
            let response = match request.send().await {
                Ok(response) => response,
                Err(error)
                    if method == Method::GET && !error.is_timeout() && !retried_get_transport =>
                {
                    retried_get_transport = true;
                    sleep(Duration::from_millis(200)).await;
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            if response.status().is_success() {
                return Ok(response);
            }
            let status = response.status();
            let web_session = matches!(authentication, GitLabAuthentication::WebSession(_));
            let detail = gitlab_error_detail(response, authentication.redaction_secret()).await;
            if web_session && web_session_status_may_need_refresh(status) {
                self.web_session_auth_cache.lock().remove(&connection.id);
                self.web_session_csrf_cache.lock().remove(&connection.id);
                if !refreshed_web_session {
                    refreshed_web_session = true;
                    continue;
                }
                if status == StatusCode::UNAUTHORIZED {
                    return Err(AppError::InvalidInput(
                        "GitLab web session expired; sign in to continue".into(),
                    ));
                }
            }
            return Err(status_error_for_auth(
                status,
                detail.as_deref(),
                web_session,
            ));
        }
    }

    async fn artifact_response(
        &self,
        connection: &Connection,
        path: &str,
    ) -> AppResult<reqwest::Response> {
        let api_origin = Url::parse(&connection.api_base_url)?;
        let mut url = api_origin.join(path.trim_start_matches('/'))?;
        let authentication = self.authentication(connection, &url).await?;
        for _ in 0..=5 {
            let same_origin = url.scheme() == api_origin.scheme()
                && url.host_str() == api_origin.host_str()
                && url.port_or_known_default() == api_origin.port_or_known_default();
            if !same_origin && url.scheme() != "https" {
                return Err(AppError::Security(
                    "GitLab artifact redirect must use HTTPS".into(),
                ));
            }
            if !url.username().is_empty() || url.password().is_some() {
                return Err(AppError::Security(
                    "GitLab artifact redirect contains credentials".into(),
                ));
            }
            let mut request = self
                .client
                .get(url.clone())
                .header(ACCEPT, "application/octet-stream");
            if same_origin {
                request = authentication.apply(request)?;
            }
            let response = request.send().await?;
            if response.status().is_success() {
                return Ok(response);
            }
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or_else(|| {
                        AppError::Runtime("GitLab artifact redirect has no location".into())
                    })?;
                url = url.join(location)?;
                continue;
            }
            let status = response.status();
            let detail = gitlab_error_detail(response, authentication.redaction_secret()).await;
            return Err(status_error(status, detail.as_deref()));
        }
        Err(AppError::Runtime(
            "GitLab artifact returned too many redirects".into(),
        ))
    }

    async fn optional_array_request(
        &self,
        connection: &Connection,
        path: &str,
    ) -> AppResult<Option<Value>> {
        match self.request(connection, Method::GET, path, None).await {
            Ok(response) => Ok(Some(response.json::<Value>().await?)),
            Err(AppError::Runtime(message))
                if message.contains("(403)") || message.contains("(404)") =>
            {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    fn cache_path(&self, connection_id: &str, project_id: i64) -> PathBuf {
        self.cache_root
            .join(connection_id)
            .join(format!("{project_id}.git"))
    }

    async fn local_diff_catalog(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        ignore: bool,
    ) -> AppResult<(Vec<DiffFile>, bool)> {
        let path = self.cache_path(&connection.id, project_id);
        if let Some(files) = self.diff_cache.get(
            &path,
            json!([
                "files-v2",
                connection.base_url,
                refs.base_sha,
                refs.head_sha,
                ignore,
            ]),
        ) {
            return Ok((files, false));
        }
        Ok((
            crate::git::catalog::files(&self.diff_cache, &path, refs, ignore).await?,
            true,
        ))
    }

    async fn local_diff_files(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<DiffFile>> {
        let cache = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &cache,
                json!([
                    "files-v2",
                    connection.base_url,
                    refs.base_sha,
                    refs.head_sha,
                    ignore_whitespace
                ]),
                || self.compute_diff_files(connection, project_id, refs, ignore_whitespace),
            )
            .await
    }

    async fn compute_diff_files(
        &self,
        connection: &Connection,
        project_id: i64,
        refs: &DiffRefs,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<DiffFile>> {
        let cache = self.cache_path(&connection.id, project_id);
        let mut files =
            crate::git::catalog::files(&self.diff_cache, &cache, refs, ignore_whitespace).await?;
        let numstat = if ignore_whitespace {
            self.git_output(
                &cache,
                connection,
                [
                    "diff",
                    "--ignore-all-space",
                    "--numstat",
                    "-z",
                    &refs.base_sha,
                    &refs.head_sha,
                ],
            )
            .await?
        } else {
            self.git_output(
                &cache,
                connection,
                ["diff", "--numstat", "-z", &refs.base_sha, &refs.head_sha],
            )
            .await?
        };
        if numstat.len() > MAX_GIT_METADATA_BYTES {
            return Err(AppError::Runtime(
                "Git diff statistics are too large".into(),
            ));
        }
        apply_numstat(&mut files, &numstat)?;
        Ok(files)
    }

    async fn diff_project(
        &self,
        connection: &Connection,
        project_id: i64,
    ) -> AppResult<RemoteProject> {
        let key = (connection.id.clone(), project_id);
        if let Some(cached) = self
            .recent_projects
            .lock()
            .get(&key)
            .filter(|(recorded, _)| recorded.elapsed() < RECENT_PROJECT_TTL)
            .map(|(_, value)| value.clone())
        {
            return Ok(cached);
        }
        let project: RemoteProject = self
            .request(
                connection,
                Method::GET,
                &format!("projects/{project_id}"),
                None,
            )
            .await?
            .json()
            .await?;
        let now = Instant::now();
        let mut cache = self.recent_projects.lock();
        cache.retain(|_, (recorded, _)| {
            now.saturating_duration_since(*recorded) < RECENT_PROJECT_TTL
        });
        if cache.len() >= MAX_RECENT_PROJECTS {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (recorded, _))| *recorded)
                .map(|(entry_key, _)| entry_key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(key, (now, project.clone()));
        Ok(project)
    }

    async fn diff_project_summary(
        &self,
        connection: &Connection,
        project_path: &str,
    ) -> AppResult<RemoteProjectSummary> {
        let key = (connection.id.clone(), project_path.to_owned());
        if let Some(cached) = self
            .recent_project_summaries
            .lock()
            .get(&key)
            .filter(|(recorded, _)| recorded.elapsed() < RECENT_PROJECT_TTL)
            .map(|(_, value)| value.clone())
        {
            return Ok(cached);
        }
        let project: RemoteProjectSummary = self
            .request(
                connection,
                Method::GET,
                &format!(
                    "projects/{}",
                    url::form_urlencoded::byte_serialize(project_path.as_bytes())
                        .collect::<String>()
                ),
                None,
            )
            .await?
            .json()
            .await?;
        let now = Instant::now();
        let mut cache = self.recent_project_summaries.lock();
        cache.retain(|_, (recorded, _)| {
            now.saturating_duration_since(*recorded) < RECENT_PROJECT_TTL
        });
        if cache.len() >= MAX_RECENT_PROJECTS {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (recorded, _))| *recorded)
                .map(|(entry_key, _)| entry_key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(key, (now, project.clone()));
        Ok(project)
    }

    async fn prepare_git_cache(
        &self,
        connection: &Connection,
        mr: &ReviewRequest,
        refs: &DiffRefs,
    ) -> AppResult<()> {
        let project = parse_id(&mr.project_id, "GitLab project id")?;
        self.prepare_git_cache_with_project(
            connection,
            mr,
            refs,
            self.diff_project(connection, project),
        )
        .await
    }

    async fn prepare_git_cache_with_project(
        &self,
        connection: &Connection,
        mr: &ReviewRequest,
        refs: &DiffRefs,
        project: impl std::future::Future<Output = AppResult<RemoteProject>>,
    ) -> AppResult<()> {
        validate_sha(&refs.base_sha)?;
        validate_sha(&refs.head_sha)?;
        validate_branch(&mr.target_branch)?;
        let project_id = parse_id(&mr.project_id, "GitLab project id")?;
        let cache = self.cache_path(&connection.id, project_id);
        let _guard = self.diff_cache.lock(&cache).await;
        if self.git_cache_contains_refs(&cache, connection, refs).await {
            return Ok(());
        }
        if !cache.join("HEAD").exists() {
            std::fs::create_dir_all(
                cache
                    .parent()
                    .ok_or_else(|| AppError::Runtime("Git cache path has no parent".into()))?,
            )?;
            self.git_output(
                &cache,
                connection,
                ["init", "--bare", cache.to_string_lossy().as_ref()],
            )
            .await?;
        }
        let project = project.await?;
        let authentication_target = Url::parse(&connection.base_url)?;
        let transport = self
            .authentication(connection, &authentication_target)
            .await?
            .git_repository_transport();
        let repository_url = match transport {
            GitRepositoryTransport::TokenHttps => {
                validate_repository_url(connection, &project.http_url_to_repo)?;
                project.http_url_to_repo.as_str()
            }
            GitRepositoryTransport::SystemSsh => {
                validate_ssh_repository_url(connection, &project.ssh_url_to_repo)?;
                project.ssh_url_to_repo.as_str()
            }
        };
        let target_ref = format!("+refs/heads/{}:refs/miaogit/target", mr.target_branch);
        let head_ref = format!("+refs/merge-requests/{}/head:refs/miaogit/head", mr.iid);
        // The API already pinned the comparison. Its two trees suffice;
        // fetching hundreds of history commits is only a compatibility fallback.
        let base_ref = format!("+{}:refs/miaogit/objects/{}", refs.base_sha, refs.base_sha);
        let pinned_head = format!("+{}:refs/miaogit/objects/{}", refs.head_sha, refs.head_sha);
        if self
            .git_output(
                &cache,
                connection,
                [
                    "fetch",
                    "--force",
                    "--no-tags",
                    "--depth=1",
                    repository_url,
                    &base_ref,
                    &pinned_head,
                ],
            )
            .await
            .is_ok()
            && self.git_cache_contains_refs(&cache, connection, refs).await
        {
            self.prune_git_cache(&cache)?;
            return Ok(());
        }
        self.git_output(
            &cache,
            connection,
            [
                "fetch",
                "--force",
                "--no-tags",
                "--depth=256",
                repository_url,
                &target_ref,
                &head_ref,
            ],
        )
        .await?;
        let base_object = format!("{}^{{commit}}", refs.base_sha);
        if self
            .git_output(&cache, connection, ["cat-file", "-e", &base_object])
            .await
            .is_err()
        {
            self.git_output(
                &cache,
                connection,
                [
                    "fetch",
                    "--force",
                    "--no-tags",
                    "--deepen=4096",
                    repository_url,
                    &target_ref,
                    &head_ref,
                ],
            )
            .await?;
        }
        for sha in [&refs.base_sha, &refs.head_sha] {
            self.git_output(
                &cache,
                connection,
                ["cat-file", "-e", &format!("{sha}^{{commit}}")],
            )
            .await?;
        }
        self.prune_git_cache(&cache)?;
        Ok(())
    }

    async fn git_cache_contains_refs(
        &self,
        cache: &Path,
        _connection: &Connection,
        refs: &DiffRefs,
    ) -> bool {
        crate::git::process::contains_commits(
            cache,
            &[refs.base_sha.as_str(), refs.head_sha.as_str()],
        )
        .await
    }

    fn prune_git_cache(&self, keep: &Path) -> AppResult<()> {
        const LIMIT: u64 = 5 * 1024 * 1024 * 1024;
        let mut entries = Vec::new();
        let mut total = 0_u64;
        if !self.cache_root.exists() {
            return Ok(());
        }
        for connection in std::fs::read_dir(&self.cache_root)? {
            let connection = connection?;
            if !connection.path().is_dir() {
                continue;
            }
            for repository in std::fs::read_dir(connection.path())? {
                let repository = repository?;
                if !repository.path().is_dir() {
                    continue;
                }
                let size = directory_size(&repository.path())?;
                let modified = repository
                    .metadata()?
                    .modified()
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                total = total.saturating_add(size);
                entries.push((modified, repository.path(), size));
            }
        }
        entries.sort_by_key(|entry| entry.0);
        for (_, path, size) in entries {
            if total <= LIMIT {
                break;
            }
            if path == keep || self.diff_cache.busy(&path) {
                continue;
            }
            std::fs::remove_dir_all(&path)?;
            crate::git::process::invalidate_known_commits(&path);
            self.diff_cache.invalidate_prefix(&path);
            total = total.saturating_sub(size);
        }
        Ok(())
    }

    async fn git_output<const N: usize>(
        &self,
        cache: &Path,
        connection: &Connection,
        args: [&str; N],
    ) -> AppResult<Vec<u8>> {
        // A local diff/object read must not wait for Keychain, OAuth refresh,
        // cookies or a live website. Only fetching needs remote authorization.
        if args.first() != Some(&"fetch") {
            return crate::git::process::output(cache, &args, None).await;
        }
        let git = crate::git::process::git_binary()?;
        let repository_url = Url::parse(&connection.base_url)?;
        let authentication = self.authentication(connection, &repository_url).await?;
        let transport = authentication.git_repository_transport();
        let mut command = Command::new(git);
        command
            .args(args)
            .current_dir(if cache.exists() {
                cache
            } else {
                self.cache_root.as_path()
            })
            .env_clear()
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        match transport {
            GitRepositoryTransport::TokenHttps => {
                command
                    .env("GIT_CONFIG_COUNT", "1")
                    .env("GIT_CONFIG_KEY_0", "http.extraHeader")
                    .env(
                        "GIT_CONFIG_VALUE_0",
                        authentication
                            .git_http_extra_header()
                            .expect("token authentication has an HTTP header"),
                    );
            }
            GitRepositoryTransport::SystemSsh => {
                command.env(
                    "GIT_CONFIG_GLOBAL",
                    if cfg!(windows) { "NUL" } else { "/dev/null" },
                );
                for name in ["HOME", "PATH", "SSH_AUTH_SOCK", "USER", "LOGNAME", "TMPDIR"] {
                    if let Some(value) = std::env::var_os(name) {
                        command.env(name, value);
                    }
                }
            }
        }
        let started = Instant::now();
        let result = timeout(Duration::from_secs(120), async {
            let mut retries = 0;
            loop {
                let mut child = command.spawn()?;
                let stdout = child
                    .stdout
                    .take()
                    .ok_or_else(|| AppError::Runtime("Git stdout is unavailable".into()))?;
                let stderr = child
                    .stderr
                    .take()
                    .ok_or_else(|| AppError::Runtime("Git stderr is unavailable".into()))?;
                let wait = async { child.wait().await.map_err(AppError::from) };
                let (output, error_output, status) = tokio::try_join!(
                    read_git_stream(stdout, MAX_GIT_METADATA_BYTES, "output"),
                    read_git_stream(stderr, MAX_GITLAB_ERROR_BYTES, "error output"),
                    wait,
                )?;
                if status.success() {
                    return Ok(output);
                }
                // Fetch only reads the remote. Reuse the same exact refspecs
                // after transient failures, within the original total deadline.
                if transport == GitRepositoryTransport::TokenHttps
                    && args.first() == Some(&"fetch")
                    && git_https_failure(&error_output) == GitHttpsFailure::Network
                    && retries < 2
                {
                    retries += 1;
                    sleep(Duration::from_millis(200 * retries)).await;
                    continue;
                }
                return Err(git_operation_error(
                    connection,
                    transport,
                    &args,
                    status.code().unwrap_or(-1),
                    &error_output,
                    authentication.redaction_secret(),
                ));
            }
        })
        .await
        .map_err(|_| AppError::Runtime("Git operation timed out".into()))?;
        crate::git::timing::record(
            cache,
            json!({
                "stage":"fetch", "elapsedMs":started.elapsed().as_millis(), "ok":result.is_ok(),
            }),
        );
        result
    }
}

async fn read_git_stream(
    mut stream: impl AsyncRead + Unpin,
    limit: usize,
    label: &str,
) -> AppResult<Vec<u8>> {
    let mut output = Vec::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let read = stream.read(&mut buffer).await?;
        if read == 0 {
            return Ok(output);
        }
        if output.len().saturating_add(read) > limit {
            return Err(AppError::Runtime(format!(
                "Git {label} exceeds the {} KiB safety limit",
                limit / 1024
            )));
        }
        output.extend_from_slice(&buffer[..read]);
    }
}

fn git_operation_error<const N: usize>(
    connection: &Connection,
    transport: GitRepositoryTransport,
    args: &[&str; N],
    status: i32,
    stderr: &[u8],
    secret: &str,
) -> AppError {
    let detail = redact_gitlab_error_detail(&String::from_utf8_lossy(stderr), secret);
    let detail = (!detail.is_empty())
        .then(|| format!(" Git reported: {detail}"))
        .unwrap_or_default();
    let is_fetch = args.first().is_some_and(|argument| *argument == "fetch");
    let host = Url::parse(&connection.base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "the GitLab host".into());
    let message = match (transport, is_fetch) {
        (GitRepositoryTransport::SystemSsh, true) => format!(
            "System SSH could not fetch this GitLab repository. Configure an SSH key for git@{host} in ~/.ssh/config and ensure the key is unlocked or available through ssh-agent, then retry. Alternatively, add or select a token-authenticated GitLab connection with read_repository access. Git exited with status {status}."
        ),
        (GitRepositoryTransport::TokenHttps, true) => match git_https_failure(stderr) {
            GitHttpsFailure::Authentication => format!(
            "The selected GitLab token could not fetch this repository over HTTPS. Verify that the token can access the project and has read_repository access, then retry. Alternatively, configure system SSH and use a web-authenticated GitLab connection. Git exited with status {status}."
            ),
            GitHttpsFailure::Certificate => format!(
                "Git could not verify the HTTPS certificate for {host}. Check the server certificate and local trust configuration, then retry. Git exited with status {status}."
            ),
            GitHttpsFailure::Network => format!(
                "Git could not fetch this repository because the HTTPS connection to {host} failed. Check the network or proxy, then retry. Git exited with status {status}."
            ),
            GitHttpsFailure::Other => format!(
                "Git could not fetch this repository over HTTPS. Git exited with status {status}."
            ),
        },
        _ => format!("The local Git operation failed with status {status}."),
    };
    AppError::Runtime(format!("{message}{detail}"))
}

fn comment_content_digest(
    connection_id: &str,
    project_id: i64,
    iid: i64,
    parent_discussion_id: Option<&str>,
    body: &str,
    position: Option<&Value>,
    refs: Option<&DiffRefs>,
) -> AppResult<String> {
    let canonical = json!({
        "body": body,
        "connection_id": connection_id,
        "merge_request_iid": iid,
        "parent_discussion_id": parent_discussion_id,
        "position": position.map(canonicalize_json),
        "project_id": project_id,
        "refs": refs.map(|value| json!({
            "base_sha": value.base_sha,
            "head_sha": value.head_sha,
            "start_sha": value.start_sha,
        })),
    });
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&canonical)?)
    ))
}

fn canonicalize_json(value: &Value) -> Value {
    match value {
        Value::Array(values) => Value::Array(values.iter().map(canonicalize_json).collect()),
        Value::Object(values) => {
            let mut entries = values.iter().collect::<Vec<_>>();
            entries.sort_by(|left, right| left.0.cmp(right.0));
            Value::Object(
                entries
                    .into_iter()
                    .map(|(key, value)| (key.clone(), canonicalize_json(value)))
                    .collect(),
            )
        }
        _ => value.clone(),
    }
}

#[derive(Deserialize)]
struct RemoteUser {
    id: i64,
    username: String,
}

#[derive(Deserialize)]
struct RemoteProjectUser {
    id: i64,
    name: String,
    username: String,
    state: String,
    avatar_url: Option<String>,
    web_url: Option<String>,
}

#[derive(Deserialize)]
struct RemoteReviewer {
    user: RemoteProjectUser,
    state: String,
    created_at: Option<String>,
}

impl RemoteReviewer {
    fn into_value(self) -> Option<Value> {
        let mut value = serde_json::to_value(ReviewUser::from(self.user)).ok()?;
        let object = value.as_object_mut()?;
        object.insert("reviewState".into(), Value::String(self.state));
        if let Some(created_at) = self.created_at {
            object.insert("reviewRequestedAt".into(), Value::String(created_at));
        }
        Some(value)
    }
}

impl From<RemoteProjectUser> for ReviewUser {
    fn from(value: RemoteProjectUser) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            username: value.username,
            state: value.state,
            avatar_url: value.avatar_url,
            web_url: value.web_url,
        }
    }
}

#[derive(Deserialize)]
struct RemoteLabel {
    id: i64,
    name: String,
    color: String,
    text_color: Option<String>,
    description: Option<String>,
}

impl From<RemoteLabel> for ReviewLabel {
    fn from(value: RemoteLabel) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            color: value.color,
            text_color: value.text_color,
            description: value.description,
        }
    }
}

#[derive(Deserialize)]
struct RemoteMilestone {
    id: i64,
    iid: Option<i64>,
    title: String,
    description: Option<String>,
    state: String,
    due_date: Option<String>,
    web_url: Option<String>,
}

#[derive(Deserialize)]
struct RemoteAttachment {
    alt: String,
    url: String,
    full_path: Option<String>,
    markdown: String,
}

impl From<RemoteAttachment> for ReviewAttachment {
    fn from(value: RemoteAttachment) -> Self {
        Self {
            alt: value.alt,
            url: value.url,
            full_path: value.full_path,
            markdown: value.markdown,
        }
    }
}

impl From<RemoteMilestone> for ReviewMilestone {
    fn from(value: RemoteMilestone) -> Self {
        Self {
            id: value.id.to_string(),
            iid: value.iid.map(|value| value.to_string()),
            title: value.title,
            description: value.description,
            state: value.state,
            due_date: value.due_date,
            web_url: value.web_url,
        }
    }
}

#[derive(Deserialize)]
struct RemoteMergeRequest {
    id: i64,
    iid: i64,
    target_project_id: i64,
    source_project_id: Option<i64>,
    title: String,
    description: Option<String>,
    state: String,
    #[serde(default)]
    draft: bool,
    source_branch: String,
    target_branch: String,
    author: Value,
    #[serde(default)]
    assignees: Vec<RemoteProjectUser>,
    #[serde(default)]
    reviewers: Value,
    #[serde(default)]
    labels: Value,
    head_pipeline: Option<Value>,
    detailed_merge_status: Option<String>,
    #[serde(default)]
    has_conflicts: bool,
    #[serde(default)]
    blocking_discussions_resolved: bool,
    #[serde(default)]
    discussion_locked: Option<bool>,
    #[serde(default)]
    subscribed: Option<bool>,
    #[serde(default)]
    squash: bool,
    #[serde(default)]
    should_remove_source_branch: Option<bool>,
    #[serde(default)]
    force_remove_source_branch: Option<bool>,
    milestone: Option<Value>,
    merge_user: Option<Value>,
    closed_by: Option<Value>,
    merged_at: Option<String>,
    closed_at: Option<String>,
    prepared_at: Option<String>,
    merge_after: Option<String>,
    merge_time: Option<String>,
    changes_count: Option<String>,
    task_completion_status: Option<Value>,
    time_stats: Option<Value>,
    #[serde(default)]
    upvotes: i64,
    #[serde(default)]
    downvotes: i64,
    #[serde(default)]
    squash_on_merge: bool,
    #[serde(default)]
    allow_collaboration: bool,
    #[serde(default)]
    rebase_in_progress: bool,
    diverged_commits_count: Option<i64>,
    merge_error: Option<String>,
    sha: Option<String>,
    merge_commit_sha: Option<String>,
    squash_commit_sha: Option<String>,
    #[serde(default)]
    merge_when_pipeline_succeeds: bool,
    #[serde(default)]
    user_notes_count: i64,
    web_url: String,
    diff_refs: Option<RemoteDiffRefs>,
    created_at: String,
    updated_at: String,
    references: Option<RemoteReferences>,
}

impl RemoteMergeRequest {
    fn into_dto(self, connection_id: &str, watched: &[ReviewWatchRule]) -> ReviewRequest {
        let project_path = self
            .references
            .as_ref()
            .and_then(|value| value.full.rsplit_once('!').map(|value| value.0.to_owned()))
            .unwrap_or_else(|| project_path_from_web_url(&self.web_url));
        ReviewRequest {
            connection_id: connection_id.into(),
            project_id: self.target_project_id.to_string(),
            project_path,
            iid: self.iid.to_string(),
            remote_id: self.id.to_string(),
            title: self.title,
            description: self.description,
            state: self.state,
            draft: self.draft,
            source_branch: self.source_branch,
            target_branch: self.target_branch,
            author: self.author,
            assignees: self.assignees.into_iter().map(Into::into).collect(),
            participants: Vec::new(),
            reviewers: self.reviewers,
            labels: self.labels,
            pipeline: self.head_pipeline,
            detailed_merge_status: self.detailed_merge_status,
            has_conflicts: self.has_conflicts,
            blocking_discussions_resolved: self.blocking_discussions_resolved,
            discussion_locked: self.discussion_locked.unwrap_or(false),
            subscribed: self.subscribed.unwrap_or(false),
            squash: self.squash,
            remove_source_branch: self
                .should_remove_source_branch
                .or(self.force_remove_source_branch)
                .unwrap_or(false),
            source_project_id: self.source_project_id.map(|value| value.to_string()),
            target_project_id: Some(self.target_project_id.to_string()),
            milestone: self.milestone,
            merge_user: self.merge_user,
            closed_by: self.closed_by,
            merged_at: self.merged_at,
            closed_at: self.closed_at,
            prepared_at: self.prepared_at,
            merge_after: self.merge_after,
            merge_time: self.merge_time,
            changes_count: self.changes_count,
            task_completion_status: self.task_completion_status,
            time_stats: self.time_stats,
            upvotes: self.upvotes,
            downvotes: self.downvotes,
            squash_on_merge: self.squash_on_merge,
            allow_collaboration: self.allow_collaboration,
            rebase_in_progress: self.rebase_in_progress,
            diverged_commits_count: self.diverged_commits_count,
            merge_error: self.merge_error,
            sha: self.sha,
            merge_commit_sha: self.merge_commit_sha,
            squash_commit_sha: self.squash_commit_sha,
            auto_merge_enabled: self.merge_when_pipeline_succeeds,
            user_notes_count: self.user_notes_count,
            web_url: self.web_url,
            diff_refs: self.diff_refs.map(Into::into),
            created_at: self.created_at,
            updated_at: self.updated_at,
            unread: false,
            watched: watched.iter().any(|rule| {
                rule.enabled
                    && rule.scope_kind == "project"
                    && rule.remote_scope_id.as_deref() == Some(&self.target_project_id.to_string())
            }),
        }
    }
}

#[derive(Deserialize)]
struct RemoteReferences {
    full: String,
}
#[derive(Deserialize)]
struct RemoteDiffRefs {
    base_sha: String,
    start_sha: String,
    head_sha: String,
}
impl From<RemoteDiffRefs> for DiffRefs {
    fn from(value: RemoteDiffRefs) -> Self {
        Self {
            base_sha: value.base_sha,
            start_sha: value.start_sha,
            head_sha: value.head_sha,
        }
    }
}

#[derive(Deserialize)]
struct RemoteVersionSummary {
    id: i64,
    base_commit_sha: String,
    start_commit_sha: String,
    head_commit_sha: String,
    created_at: Option<String>,
    state: Option<String>,
    real_size: Option<String>,
    patch_id_sha: Option<String>,
    #[serde(default)]
    commits: Vec<Value>,
}

impl RemoteVersionSummary {
    fn into_dto(self, current: bool) -> ReviewDiffVersionSummary {
        ReviewDiffVersionSummary {
            id: self.id.to_string(),
            base_commit_sha: self.base_commit_sha,
            start_commit_sha: self.start_commit_sha,
            head_commit_sha: self.head_commit_sha,
            created_at: self.created_at,
            state: self.state,
            real_size: self.real_size,
            patch_id_sha: self.patch_id_sha,
            commit_count: (!self.commits.is_empty()).then_some(self.commits.len() as u64),
            current,
        }
    }
}

#[derive(Deserialize)]
struct RemoteCommit {
    id: String,
    short_id: String,
    parent_ids: Option<Vec<String>>,
    title: String,
    #[serde(default)]
    message: String,
    author_name: String,
    author_email: String,
    authored_date: String,
    committer_name: String,
    committer_email: String,
    committed_date: String,
    #[serde(default)]
    web_url: String,
}

impl From<RemoteCommit> for ReviewCommit {
    fn from(value: RemoteCommit) -> Self {
        Self {
            id: value.id,
            short_id: value.short_id,
            parent_ids: value.parent_ids.unwrap_or_default(),
            title: value.title,
            message: value.message,
            author_name: value.author_name,
            author_email: value.author_email,
            authored_date: value.authored_date,
            committer_name: value.committer_name,
            committer_email: value.committer_email,
            committed_date: value.committed_date,
            web_url: value.web_url,
        }
    }
}
#[derive(Deserialize)]
struct RemotePipeline {
    id: i64,
    iid: Option<i64>,
    project_id: Option<i64>,
    #[serde(default)]
    sha: String,
    #[serde(default)]
    r#ref: String,
    #[serde(default)]
    status: String,
    source: Option<String>,
    #[serde(default)]
    web_url: String,
    created_at: Option<String>,
    updated_at: Option<String>,
    duration: Option<f64>,
    queued_duration: Option<f64>,
    coverage: Option<Value>,
    user: Option<Value>,
}

impl From<RemotePipeline> for CiRun {
    fn from(value: RemotePipeline) -> Self {
        Self {
            id: value.id.to_string(),
            iid: value.iid.map(|value| value.to_string()),
            project_id: value.project_id.map(|value| value.to_string()),
            sha: value.sha,
            r#ref: value.r#ref,
            status: value.status,
            source: value.source,
            web_url: value.web_url,
            created_at: value.created_at,
            updated_at: value.updated_at,
            duration: value.duration,
            queued_duration: value.queued_duration,
            coverage: value.coverage.and_then(|coverage| match coverage {
                Value::String(value) => Some(value),
                Value::Number(value) => Some(value.to_string()),
                _ => None,
            }),
            user: value.user,
        }
    }
}

#[derive(Deserialize)]
struct RemoteJob {
    id: i64,
    name: String,
    stage: String,
    status: String,
    web_url: String,
    created_at: Option<String>,
    started_at: Option<String>,
    finished_at: Option<String>,
    duration: Option<f64>,
    queued_duration: Option<f64>,
    #[serde(default)]
    allow_failure: bool,
    #[serde(default)]
    artifacts: Value,
    user: Option<Value>,
}

impl From<RemoteJob> for ReviewJob {
    fn from(value: RemoteJob) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            stage: value.stage,
            status: value.status,
            web_url: value.web_url,
            created_at: value.created_at,
            started_at: value.started_at,
            finished_at: value.finished_at,
            duration: value.duration,
            queued_duration: value.queued_duration,
            allow_failure: value.allow_failure,
            artifacts: value.artifacts,
            user: value.user,
        }
    }
}
#[derive(Deserialize)]
struct RemoteDiscussion {
    id: String,
    #[serde(default)]
    individual_note: bool,
    #[serde(default)]
    notes: Vec<Value>,
}

#[derive(Deserialize)]
struct RemoteAwardEmoji {
    id: i64,
    name: String,
    user: Value,
}

impl From<RemoteAwardEmoji> for ReviewAwardEmoji {
    fn from(value: RemoteAwardEmoji) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            user: value.user,
        }
    }
}
#[derive(Clone, Deserialize)]
struct RemoteProject {
    http_url_to_repo: String,
    ssh_url_to_repo: String,
}

#[derive(Clone, Deserialize)]
struct RemoteProjectSummary {
    id: i64,
    name: String,
    path_with_namespace: String,
    default_branch: Option<String>,
    web_url: String,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    empty_repo: bool,
    #[serde(default)]
    can_create_merge_request_in: bool,
}

impl From<RemoteProjectSummary> for ReviewProject {
    fn from(value: RemoteProjectSummary) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            path_with_namespace: value.path_with_namespace,
            default_branch: value.default_branch,
            web_url: value.web_url,
            archived: value.archived,
            empty_repo: value.empty_repo,
            can_create_merge_request_in: value.can_create_merge_request_in,
        }
    }
}

#[derive(Deserialize)]
struct RemoteBranch {
    name: String,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    protected: bool,
    #[serde(default)]
    default: bool,
    #[serde(default)]
    can_push: bool,
    web_url: String,
    commit: RemoteBranchCommit,
}

#[derive(Deserialize)]
struct RemoteBranchCommit {
    id: String,
}

impl From<RemoteBranch> for ReviewBranch {
    fn from(value: RemoteBranch) -> Self {
        Self {
            name: value.name,
            merged: value.merged,
            protected: value.protected,
            default: value.default,
            can_push: value.can_push,
            web_url: value.web_url,
            commit_sha: value.commit.id,
        }
    }
}

fn approval_state_from_value(connection: &Connection, value: &Value) -> ReviewApprovalState {
    let approved_by = value
        .get("approved_by")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let user = entry.get("user")?;
            Some(ReviewApprovalUser {
                id: value_string(user.get("id")),
                name: user
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                username: user
                    .get("username")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                avatar_url: user
                    .get("avatar_url")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                approved_at: entry
                    .get("approved_at")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        })
        .collect::<Vec<_>>();
    let user_has_approved = approved_by.iter().any(|user| {
        connection
            .remote_user_id
            .as_deref()
            .is_some_and(|id| id == user.id)
            || connection
                .remote_username
                .as_deref()
                .is_some_and(|username| username == user.username)
    });
    ReviewApprovalState {
        approved: value
            .get("approved")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        user_has_approved,
        approvals_required: value
            .get("approvals_required")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        approvals_left: value
            .get("approvals_left")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        approved_by,
        rules_supported: false,
        rules: Value::Array(Vec::new()),
    }
}

fn parse_positive_gitlab_id(value: &str, label: &str) -> AppResult<i64> {
    let parsed = value
        .parse::<i64>()
        .map_err(|_| AppError::InvalidInput(format!("GitLab {label} ID is invalid")))?;
    if parsed <= 0 {
        return Err(AppError::InvalidInput(format!(
            "GitLab {label} ID must be positive"
        )));
    }
    Ok(parsed)
}

fn approval_rule_payload(input: &ReviewApprovalRuleInput, creating: bool) -> AppResult<Value> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > 1024 || name.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "GitLab approval rule name is invalid".into(),
        ));
    }
    if !(0..=100).contains(&input.approvals_required) {
        return Err(AppError::InvalidInput(
            "GitLab approvals required must be between 0 and 100".into(),
        ));
    }
    let parse_ids = |values: &[String], label: &str| -> AppResult<Vec<i64>> {
        values
            .iter()
            .map(|value| parse_positive_gitlab_id(value, label))
            .collect()
    };
    let mut payload = json!({
        "name": name,
        "approvals_required": input.approvals_required,
        "user_ids": parse_ids(&input.user_ids, "user")?,
        "group_ids": parse_ids(&input.group_ids, "group")?,
    });
    if !creating {
        payload["remove_hidden_groups"] = Value::Bool(input.remove_hidden_groups.unwrap_or(false));
    }
    Ok(payload)
}

fn value_string(value: Option<&Value>) -> String {
    value
        .and_then(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .or_else(|| value.as_i64().map(|value| value.to_string()))
        })
        .unwrap_or_default()
}

fn explicit_merge_request_list_path(query: &ReviewMergeRequestQuery) -> AppResult<String> {
    let page = query.page.unwrap_or(1).max(1);
    let per_page = query.per_page.unwrap_or(50);
    if per_page == 0 || per_page > 100 {
        return Err(AppError::InvalidInput(
            "GitLab page size must be between 1 and 100".into(),
        ));
    }
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer.append_pair("page", &page.to_string());
    serializer.append_pair("per_page", &per_page.to_string());
    serializer.append_pair("with_labels_details", "true");
    if let Some(state) = query.state.as_deref() {
        if !matches!(state, "opened" | "closed" | "merged" | "locked" | "all") {
            return Err(AppError::InvalidInput("GitLab MR state is invalid".into()));
        }
        serializer.append_pair("state", state);
    }
    if let Some(draft) = query.draft {
        serializer.append_pair("draft", if draft { "true" } else { "false" });
    }
    if let Some(scope) = query.scope.as_deref() {
        if !matches!(
            scope,
            "all" | "created_by_me" | "assigned_to_me" | "reviews_for_me"
        ) {
            return Err(AppError::InvalidInput("GitLab MR scope is invalid".into()));
        }
        serializer.append_pair("scope", scope);
    }
    append_valid_query(&mut serializer, "search", query.search.as_deref(), 512)?;
    if let Some(search_in) = query.search_in.as_ref().filter(|values| !values.is_empty()) {
        if search_in
            .iter()
            .any(|value| !matches!(value.as_str(), "title" | "description"))
        {
            return Err(AppError::InvalidInput(
                "GitLab search field is invalid".into(),
            ));
        }
        serializer.append_pair("in", &search_in.join(","));
    }
    append_valid_query(
        &mut serializer,
        "author_username",
        query.author_username.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "assignee_username",
        query.assignee_username.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "reviewer_username",
        query.reviewer_username.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "milestone",
        query.milestone.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "source_branch",
        query.source_branch.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "target_branch",
        query.target_branch.as_deref(),
        255,
    )?;
    append_valid_query(
        &mut serializer,
        "updated_after",
        query.updated_after.as_deref(),
        80,
    )?;
    append_valid_query(
        &mut serializer,
        "updated_before",
        query.updated_before.as_deref(),
        80,
    )?;
    if let Some(labels) = query.labels.as_ref().filter(|values| !values.is_empty()) {
        validate_query_values(labels, 100, 255, "GitLab labels")?;
        serializer.append_pair("labels", &labels.join(","));
    }
    if let Some(ids) = query
        .approved_by_ids
        .as_ref()
        .filter(|values| !values.is_empty())
    {
        let ids = validated_assignee_ids(ids)?;
        serializer.append_pair(
            "approved_by_ids",
            &ids.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    let order_by = query.order_by.as_deref().unwrap_or("updated_at");
    if !matches!(
        order_by,
        "created_at"
            | "updated_at"
            | "merged_at"
            | "label_priority"
            | "priority"
            | "milestone_due"
            | "popularity"
            | "title"
    ) {
        return Err(AppError::InvalidInput("GitLab MR order is invalid".into()));
    }
    serializer.append_pair("order_by", order_by);
    let sort = query.sort.as_deref().unwrap_or("desc");
    if !matches!(sort, "asc" | "desc") {
        return Err(AppError::InvalidInput(
            "GitLab MR sort direction is invalid".into(),
        ));
    }
    serializer.append_pair("sort", sort);
    Ok(format!("merge_requests?{}", serializer.finish()))
}

fn append_valid_query(
    serializer: &mut url::form_urlencoded::Serializer<'_, String>,
    key: &str,
    value: Option<&str>,
    max_len: usize,
) -> AppResult<()> {
    if let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) {
        if value.len() > max_len || value.chars().any(char::is_control) {
            return Err(AppError::InvalidInput(format!(
                "GitLab {key} filter is invalid"
            )));
        }
        serializer.append_pair(key, value);
    }
    Ok(())
}

fn validate_query_values(
    values: &[String],
    max_items: usize,
    max_len: usize,
    label: &str,
) -> AppResult<()> {
    if values.len() > max_items
        || values.iter().any(|value| {
            value.is_empty() || value.len() > max_len || value.chars().any(char::is_control)
        })
    {
        return Err(AppError::InvalidInput(format!("{label} filter is invalid")));
    }
    Ok(())
}

fn validate_pipeline_variables(value: &Value) -> AppResult<()> {
    let values = value.as_array().ok_or_else(|| {
        AppError::InvalidInput("GitLab pipeline variables must be an array".into())
    })?;
    if values.len() > 100 || serde_json::to_vec(value)?.len() > 256 * 1024 {
        return Err(AppError::InvalidInput(
            "GitLab pipeline variables exceed the safety limit".into(),
        ));
    }
    for entry in values {
        let entry = entry
            .as_object()
            .ok_or_else(|| AppError::InvalidInput("GitLab pipeline variable is invalid".into()))?;
        let key = entry.get("key").and_then(Value::as_str).unwrap_or_default();
        let variable = entry
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let variable_type = entry
            .get("variable_type")
            .and_then(Value::as_str)
            .unwrap_or("env_var");
        if key.is_empty()
            || key.len() > 255
            || key.chars().any(char::is_control)
            || variable.len() > 64 * 1024
            || variable.chars().any(|character| character == '\0')
            || !matches!(variable_type, "env_var" | "file")
        {
            return Err(AppError::InvalidInput(
                "GitLab pipeline variable is invalid".into(),
            ));
        }
    }
    Ok(())
}

fn validate_pipeline_inputs(value: &Value) -> AppResult<()> {
    let values = value
        .as_object()
        .ok_or_else(|| AppError::InvalidInput("GitLab pipeline inputs must be an object".into()))?;
    if values.len() > 100 || serde_json::to_vec(value)?.len() > 256 * 1024 {
        return Err(AppError::InvalidInput(
            "GitLab pipeline inputs exceed the safety limit".into(),
        ));
    }
    if values
        .keys()
        .any(|key| key.is_empty() || key.len() > 255 || key.chars().any(char::is_control))
    {
        return Err(AppError::InvalidInput(
            "GitLab pipeline input name is invalid".into(),
        ));
    }
    Ok(())
}

fn page_info_from_headers(headers: &HeaderMap, query: &ReviewMergeRequestQuery) -> ReviewPageInfo {
    let parse_u32 = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u32>().ok())
    };
    ReviewPageInfo {
        page: parse_u32("x-page").unwrap_or_else(|| query.page.unwrap_or(1).max(1)),
        per_page: parse_u32("x-per-page")
            .unwrap_or_else(|| query.per_page.unwrap_or(50).clamp(1, 100)),
        total: headers
            .get("x-total")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok()),
        total_pages: parse_u32("x-total-pages"),
        next_page: parse_u32("x-next-page"),
        previous_page: parse_u32("x-prev-page"),
    }
}

fn header_page(headers: &HeaderMap, name: &str) -> Option<u32> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<u32>().ok())
}

fn validate_page_request(page: u32, per_page: u32) -> AppResult<()> {
    if page == 0 || per_page == 0 || per_page > 100 {
        Err(AppError::InvalidInput(
            "GitLab pagination must use page >= 1 and 1-100 items per page".into(),
        ))
    } else {
        Ok(())
    }
}

fn filter_cached_merge_requests(
    mut items: Vec<ReviewRequest>,
    query: &ReviewMergeRequestQuery,
) -> Vec<ReviewRequest> {
    items.retain(|item| {
        query
            .state
            .as_deref()
            .is_none_or(|state| state == "all" || item.state == state)
            && query.draft.is_none_or(|draft| item.draft == draft)
            && query.search.as_deref().is_none_or(|search| {
                let search = search.to_lowercase();
                item.title.to_lowercase().contains(&search)
                    || item
                        .description
                        .as_deref()
                        .unwrap_or_default()
                        .to_lowercase()
                        .contains(&search)
                    || item.project_path.to_lowercase().contains(&search)
                    || item.iid == search
            })
    });
    items
}

fn token_account(id: &str) -> String {
    format!("gitlab:{id}:access-token")
}

fn prepare_panel_host(webview: &tauri::Webview, visible: bool) -> AppResult<()> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSView;
        use objc2_web_kit::WKWebView;

        // Keep Tauri's logical owner for tab navigation, IPC and closing. Only
        // the native superview changes. A hidden sibling in the main NSWindow
        // can still become its first responder after a delayed website focus.
        let owner = webview.window();
        let (done, completion) = std::sync::mpsc::sync_channel(1);
        webview
            .with_webview(move |platform| {
                // SAFETY: this callback runs on AppKit's thread. Tauri owns both views.
                let panel = unsafe { &*platform.inner().cast::<WKWebView>() };
                let result = if visible {
                    owner
                        .ns_view()
                        .map_err(|error| error.to_string())
                        .map(|host| {
                            macos_panel_host::attach(panel, unsafe { &*host.cast::<NSView>() });
                        })
                } else {
                    macos_panel_host::park(panel).map_err(str::to_owned)
                };
                let _ = done.send(result);
            })
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        completion
            .recv_timeout(Duration::from_secs(10))
            .map_err(|error| AppError::Runtime(format!("Website window handoff failed: {error}")))?
            .map_err(AppError::Runtime)
    }
    #[cfg(not(target_os = "macos"))]
    {
        if !visible {
            webview
                .hide()
                .map_err(|error| AppError::Runtime(error.to_string()))?;
        }
        Ok(())
    }
}

fn focus_shell_after_hide(app: &AppHandle) -> AppResult<()> {
    let Some(main) = app.get_webview("main") else {
        return Ok(());
    };
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSView;
        use objc2_web_kit::WKWebView;

        let (done, completion) = std::sync::mpsc::sync_channel(1);
        main.with_webview(move |platform| {
            // SAFETY: Tauri lends its WKWebView on the AppKit thread.
            let shell = unsafe { &*platform.inner().cast::<WKWebView>() };
            if let Some(window) = shell.window() {
                let shell_view: &NSView = shell;
                let already_editing = window.firstResponder().is_some_and(|responder| {
                    responder.downcast_ref::<NSView>().is_some_and(|view| {
                        std::ptr::eq(view, shell_view) || view.isDescendantOf(shell_view)
                    })
                });
                // Resetting the first responder to the outer WKWebView while
                // its content view is editing can interrupt an active caret.
                if !already_editing && shell.acceptsFirstResponder() {
                    window.makeFirstResponder(Some(shell));
                }
            }
            let _ = done.send(());
        })
        .map_err(|error| AppError::Runtime(error.to_string()))?;
        completion
            .recv_timeout(Duration::from_secs(10))
            .map_err(|error| AppError::Runtime(format!("Webview focus handoff failed: {error}")))
    }
    #[cfg(not(target_os = "macos"))]
    main.set_focus()
        .map_err(|error| AppError::Runtime(error.to_string()))
}

#[cfg(target_os = "macos")]
async fn web_panel_history_action(
    webview: &tauri::Webview,
    go_back: bool,
    from_diff: Option<Url>,
) -> AppResult<bool> {
    let app = webview.app_handle().clone();
    let (sender, receiver) = oneshot::channel();
    webview
        .with_webview(move |platform| unsafe {
            let native = &*platform.inner().cast::<objc2_web_kit::WKWebView>();
            let history = native.backForwardList();
            let website = |url: &objc2_foundation::NSURL| {
                parse_webview_native_url(Some(url))
                    .ok()
                    .filter(|url| valid_web_panel_url_for_app(&app, url))
            };
            let current = history.currentItem().and_then(|item| website(&item.URL()));
            let back = history
                .backItem()
                .filter(|item| website(&item.URL()).is_some());
            let handled = match (from_diff, current) {
                // History is already elsewhere. A stale return must not pop
                // an entry from that page or restart the old diff.
                (Some(expected), Some(current)) if expected != current => true,
                (Some(_), None) => false, // No document to reveal; open the URL.
                (Some(_), Some(_)) if back.is_none() => true,
                _ if go_back => {
                    back.is_some_and(|item| native.goToBackForwardListItem(&item).is_some())
                }
                _ => back.is_some(),
            };
            let _ = sender.send(handled);
        })
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    timeout(Duration::from_secs(5), receiver)
        .await
        .map_err(|_| AppError::Runtime("Website history lookup timed out".into()))?
        .map_err(|_| AppError::Runtime("Website history lookup was cancelled".into()))
}

#[cfg(target_os = "macos")]
fn webview_current_url(webview: &tauri::Webview) -> AppResult<Url> {
    use objc2_web_kit::WKWebView;

    // WKWebView.URL is nil before the first navigation commits (and after
    // some load failures). Wry's URL getter unwraps it, aborting the app from
    // the native event loop. Read it on the UI thread and handle nil instead.
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    webview
        .with_webview(move |platform| unsafe {
            let native = &*platform.inner().cast::<WKWebView>();
            let _ = sender.send(parse_webview_native_url(native.URL().as_deref()));
        })
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|error| AppError::Runtime(format!("Webview URL lookup failed: {error}")))?
}

#[cfg(target_os = "macos")]
fn parse_webview_native_url(native: Option<&objc2_foundation::NSURL>) -> AppResult<Url> {
    let absolute = native
        .and_then(|url| url.absoluteString())
        .ok_or_else(|| AppError::Runtime("Webview has no current URL yet".into()))?;
    Ok(Url::parse(&absolute.to_string())?)
}

#[cfg(not(target_os = "macos"))]
fn webview_current_url(webview: &tauri::Webview) -> AppResult<Url> {
    webview
        .url()
        .map_err(|error| AppError::Runtime(error.to_string()))
}

#[cfg(target_os = "macos")]
async fn webview_cookies_for_url(
    webview: &tauri::Webview,
    target: &Url,
) -> AppResult<Vec<WebSessionCookie>> {
    use block2::RcBlock;
    use objc2_foundation::{NSArray, NSHTTPCookie};
    use objc2_web_kit::WKWebView;

    let (sender, receiver) = oneshot::channel::<Vec<WebSessionCookie>>();
    let sender = Arc::new(Mutex::new(Some(sender)));
    webview
        .with_webview(move |platform| unsafe {
            let webview = &*platform.inner().cast::<WKWebView>();
            let cookie_store = webview.configuration().websiteDataStore().httpCookieStore();
            let callback_sender = Arc::clone(&sender);
            cookie_store.getAllCookies(&RcBlock::new(
                move |cookies: std::ptr::NonNull<NSArray<NSHTTPCookie>>| {
                    let cookies = cookies
                        .as_ref()
                        .iter()
                        .map(|cookie| WebSessionCookie {
                            name: cookie.name().to_string(),
                            value: cookie.value().to_string(),
                            domain: cookie.domain().to_string(),
                            path: cookie.path().to_string(),
                            secure: cookie.isSecure(),
                        })
                        .collect();
                    if let Some(sender) = callback_sender.lock().take() {
                        let _ = sender.send(cookies);
                    }
                },
            ));
        })
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    let cookies = timeout(Duration::from_secs(10), receiver)
        .await
        .map_err(|_| AppError::Runtime("GitLab web session cookie lookup timed out".into()))?
        .map_err(|_| AppError::Runtime("GitLab web session cookie lookup was cancelled".into()))?;
    Ok(cookies
        .into_iter()
        .filter(|cookie| web_session_cookie_matches(cookie, target))
        .collect())
}

#[cfg(not(target_os = "macos"))]
async fn webview_cookies_for_url(
    webview: &tauri::Webview,
    target: &Url,
) -> AppResult<Vec<WebSessionCookie>> {
    webview
        .cookies_for_url(target.clone())
        .map_err(|error| AppError::Runtime(error.to_string()))
        .map(|cookies| {
            cookies
                .into_iter()
                .map(|cookie| WebSessionCookie {
                    name: cookie.name().to_owned(),
                    value: cookie.value().to_owned(),
                    domain: cookie
                        .domain()
                        .or_else(|| target.host_str())
                        .unwrap_or_default()
                        .to_owned(),
                    path: cookie.path().unwrap_or("/").to_owned(),
                    secure: cookie.secure().unwrap_or_default(),
                })
                .filter(|cookie| web_session_cookie_matches(cookie, target))
                .collect()
        })
}

fn web_session_cookie_matches(cookie: &WebSessionCookie, target: &Url) -> bool {
    let Some(host) = target.host_str() else {
        return false;
    };
    let domain = cookie.domain.trim_start_matches('.').to_ascii_lowercase();
    if domain.is_empty() {
        return false;
    }
    let domain_matches = host.eq_ignore_ascii_case(&domain)
        || (cookie.domain.starts_with('.')
            && host
                .strip_suffix(&domain)
                .is_some_and(|prefix| prefix.ends_with('.')));
    let request_path = target.path();
    let cookie_path = if cookie.path.is_empty() {
        "/"
    } else {
        cookie.path.as_str()
    };
    let path_matches = request_path == cookie_path
        || (request_path.starts_with(cookie_path)
            && (cookie_path.ends_with('/')
                || request_path.as_bytes().get(cookie_path.len()) == Some(&b'/')));
    domain_matches && path_matches && (!cookie.secure || target.scheme() == "https")
}

fn web_login_window_label(id: &str) -> String {
    format!("gitlab-login-{id}")
}

fn web_panel_connection_prefix(id: &str) -> String {
    format!("{GITLAB_WEB_PANEL_LABEL_PREFIX}{id}--")
}

fn web_panel_label(id: &str, page_id: &str) -> String {
    format!("{}{page_id}", web_panel_connection_prefix(id))
}

fn parse_web_panel_label(label: &str) -> Option<(&str, &str)> {
    let rest = label.strip_prefix(GITLAB_WEB_PANEL_LABEL_PREFIX)?;
    let (connection_id, page_id) = rest.split_once("--")?;
    if connection_id.is_empty() || page_id.is_empty() {
        return None;
    }
    Some((connection_id, page_id))
}

#[derive(Clone, Debug)]
struct WebPanelSnapshot {
    label: String,
    last_used: Instant,
    store_owner: Option<String>,
    active: bool,
}

fn select_web_panels_to_hibernate(
    panels: &[WebPanelSnapshot],
    stores_with_login_host: &HashSet<String>,
    now: Instant,
    max_warm_background: usize,
    idle_after: Duration,
) -> Vec<String> {
    let active_stores: HashSet<&str> = panels
        .iter()
        .filter(|panel| panel.active)
        .filter_map(|panel| panel.store_owner.as_deref())
        .collect();

    let mut inactive: Vec<&WebPanelSnapshot> =
        panels.iter().filter(|panel| !panel.active).collect();
    inactive.sort_by(|left, right| {
        right
            .last_used
            .cmp(&left.last_used)
            .then_with(|| right.label.cmp(&left.label))
    });

    let mut pinned_stores: HashSet<&str> = HashSet::new();
    let mut pinned_labels: HashSet<&str> = HashSet::new();
    for panel in &inactive {
        let Some(store) = panel.store_owner.as_deref() else {
            continue;
        };
        if stores_with_login_host.contains(store) || active_stores.contains(store) {
            continue;
        }
        if pinned_stores.insert(store) {
            pinned_labels.insert(panel.label.as_str());
        }
    }

    let mut kept_warm = 0_usize;
    let mut candidates: Vec<&WebPanelSnapshot> = Vec::new();
    for panel in inactive {
        let fresh = now.saturating_duration_since(panel.last_used) < idle_after;
        if pinned_labels.contains(panel.label.as_str()) {
            if fresh {
                kept_warm += 1;
            }
            continue;
        }
        if fresh && kept_warm < max_warm_background {
            kept_warm += 1;
        } else {
            candidates.push(panel);
        }
    }
    candidates.sort_by(|left, right| {
        left.last_used
            .cmp(&right.last_used)
            .then_with(|| left.label.cmp(&right.label))
    });
    candidates
        .into_iter()
        .map(|panel| panel.label.clone())
        .collect()
}

fn validate_web_page_id(page_id: &str) -> AppResult<()> {
    if page_id.is_empty()
        || page_id.len() > 96
        || !page_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(AppError::InvalidInput(
            "Invalid GitLab web page identifier".into(),
        ));
    }
    Ok(())
}

pub(crate) fn web_data_store_identifier(id: &str) -> [u8; 16] {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("app.aiyou178.miaogit:gitlab-web:{id}").as_bytes(),
    )
    .into_bytes()
}

fn allow_website_navigation(app: &AppHandle, label: &str, url: &Url) -> bool {
    let allowed = !crate::storage::is_stopping(app) && valid_web_panel_url_for_app(app, url);
    crate::storage::sync_website_pause(app, label, false);
    if crate::storage::is_rotating(app, label) {
        crate::storage::rotation_navigation(label, url, allowed)
    } else {
        allowed
    }
}

fn is_gitlab_sign_in_url(url: &Url) -> bool {
    let path = url.path().trim_end_matches('/');
    path.ends_with("/users/sign_in") || path.ends_with("/users/auth")
}

fn web_session_source_signed_out(connection: &Connection, url: &Url) -> bool {
    same_gitlab_instance(connection, url) && is_gitlab_sign_in_url(url)
}

fn is_gitlab_remember_cookie(name: &str) -> bool {
    name == "remember_user_token" || name.starts_with("remember_user_token_")
}

#[cfg(target_os = "macos")]
fn web_panel_layout(
    _app: &AppHandle,
    bounds: &ReviewWebPanelBounds,
) -> AppResult<(LogicalPosition<f64>, LogicalSize<f64>)> {
    Ok((
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width, bounds.height),
    ))
}

#[cfg(not(target_os = "macos"))]
fn web_panel_layout(
    app: &AppHandle,
    bounds: &ReviewWebPanelBounds,
) -> AppResult<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let window = app
        .get_window("main")
        .ok_or_else(|| AppError::Runtime("MiaoGit main window is unavailable".into()))?;
    let scale = window
        .scale_factor()
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    let outer = window
        .outer_position()
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    let inner = window
        .inner_position()
        .map_err(|error| AppError::Runtime(error.to_string()))?;
    let content_offset_x = f64::from(inner.x - outer.x) / scale;
    let content_offset_y = f64::from(inner.y - outer.y) / scale;
    Ok((
        translated_web_panel_position(bounds, content_offset_x, content_offset_y),
        LogicalSize::new(bounds.width, bounds.height),
    ))
}

#[cfg(any(not(target_os = "macos"), test))]
fn translated_web_panel_position(
    bounds: &ReviewWebPanelBounds,
    content_offset_x: f64,
    content_offset_y: f64,
) -> LogicalPosition<f64> {
    LogicalPosition::new(
        bounds.x + content_offset_x.max(0.0),
        bounds.y + content_offset_y.max(0.0),
    )
}

fn validate_web_panel_bounds(bounds: ReviewWebPanelBounds) -> AppResult<ReviewWebPanelBounds> {
    if !bounds.x.is_finite()
        || !bounds.y.is_finite()
        || !bounds.width.is_finite()
        || !bounds.height.is_finite()
        || bounds.x < 0.0
        || bounds.y < 0.0
        || bounds.width < 1.0
        || bounds.height < 1.0
    {
        return Err(AppError::InvalidInput(
            "GitLab web panel bounds are invalid".into(),
        ));
    }
    Ok(bounds)
}

fn same_gitlab_instance(connection: &Connection, target: &Url) -> bool {
    let Ok(expected) = Url::parse(&connection.base_url) else {
        return false;
    };
    if target.scheme() != expected.scheme()
        || target.host_str() != expected.host_str()
        || target.port_or_known_default() != expected.port_or_known_default()
    {
        return false;
    }
    let base_path = expected.path().trim_end_matches('/');
    base_path.is_empty()
        || target.path() == base_path
        || target
            .path()
            .strip_prefix(base_path)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

fn is_web_panel_location_report(target: &Url) -> bool {
    target
        .fragment()
        .is_some_and(|fragment| fragment.starts_with("__miaogit_gitlab_location="))
}

fn is_gitlab_detection_report(target: &Url) -> bool {
    target
        .fragment()
        .is_some_and(|fragment| fragment.starts_with("__miaogit_gitlab_detected="))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GitLabSiteDetection {
    url: String,
    base_url: String,
}

fn validated_gitlab_detection(target: &Url, current: &Url) -> Option<Url> {
    if !safe_web_panel_url(target) || !valid_web_panel_location(current) {
        return None;
    }
    let fragment = target.fragment()?;
    if fragment.len() > 32 * 1024 {
        return None;
    }
    let mut values = url::form_urlencoded::parse(fragment.as_bytes());
    let (key, value) = values.next()?;
    if key != "__miaogit_gitlab_detected" || values.next().is_some() {
        return None;
    }
    let report: GitLabSiteDetection = serde_json::from_str(&value).ok()?;
    let reported = Url::parse(&report.url).ok()?;
    if &reported != current {
        return None;
    }
    let mut carrier = target.clone();
    carrier.set_fragment(None);
    let mut reported_page = reported.clone();
    reported_page.set_fragment(None);
    if carrier != reported_page {
        return None;
    }
    let base = Url::parse(&report.base_url).ok()?;
    if !valid_web_panel_location(&base)
        || base.scheme() != "https"
        || base.origin() != current.origin()
        || base.query().is_some()
        || base.fragment().is_some()
        || !gitlab_base_contains(&base, current)
    {
        return None;
    }
    Some(base)
}

fn gitlab_base_contains(base: &Url, target: &Url) -> bool {
    let path = base.path().trim_end_matches('/');
    path.is_empty()
        || target.path() == path
        || target
            .path()
            .strip_prefix(path)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

fn discovered_gitlab_site_id(base_url: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("app.aiyou178.miaogit:gitlab-site:{base_url}").as_bytes(),
    )
    .to_string()
}

fn matching_gitlab_site(
    connections: impl IntoIterator<Item = Connection>,
    target: &Url,
) -> Option<Connection> {
    if !valid_web_panel_location(target) {
        return None;
    }
    connections
        .into_iter()
        .filter(|connection| same_gitlab_instance(connection, target))
        .max_by(|left, right| {
            left.base_url
                .len()
                .cmp(&right.base_url.len())
                .then_with(|| right.id.cmp(&left.id))
        })
}

fn gitlab_diff_navigation_script(connection: &Connection, _key: &str) -> String {
    GITLAB_DIFF_NAVIGATION_SCRIPT.replace(
        "__MIAOGIT_GITLAB_BASE_URL__",
        &json!(connection.base_url).to_string(),
    )
}

fn safe_web_panel_url(target: &Url) -> bool {
    matches!(target.scheme(), "http" | "https")
        && target.host_str().is_some_and(|host| {
            // Tauri's reserved app/protocol origins are not remote websites:
            // navigating to one must not turn a browser page into a local IPC
            // caller. Ordinary localhost HTTP(S) websites remain supported.
            !["tauri.localhost", "ipc.localhost", "asset.localhost"]
                .iter()
                .any(|reserved| host.trim_end_matches('.').eq_ignore_ascii_case(reserved))
        })
        && target.username().is_empty()
        && target.password().is_none()
}

fn web_panel_reported_location(target: &Url, current: &Url) -> Option<Url> {
    if !safe_web_panel_url(target) || !valid_web_panel_location(current) {
        return None;
    }
    let fragment = target.fragment()?;
    let mut values = url::form_urlencoded::parse(fragment.as_bytes());
    let (key, value) = values.next()?;
    if key != "__miaogit_gitlab_location" || values.next().is_some() {
        return None;
    }
    let reported = Url::parse(&value).ok()?;
    if !valid_web_panel_location(&reported) || &reported != current {
        return None;
    }
    // Reporting frames carry the actual top-level URL in both the request
    // target and the marker payload. Neither another frame nor an external
    // page may claim a GitLab location (or a fabricated SPA route).
    let mut carrier = target.clone();
    carrier.set_fragment(None);
    let mut reported_page = reported.clone();
    reported_page.set_fragment(None);
    (carrier == reported_page).then_some(reported)
}

fn valid_web_panel_location(target: &Url) -> bool {
    safe_web_panel_url(target)
        && !is_web_panel_location_report(target)
        && !is_gitlab_detection_report(target)
        && !target
            .fragment()
            .is_some_and(|fragment| fragment.starts_with(website::LINK_MARKER))
}

fn should_skip_redundant_initial_navigation(
    just_created: Option<&(Url, Instant)>,
    target: &Url,
    allow_diff_navigation: bool,
    return_from_diff: bool,
    now: Instant,
) -> bool {
    if allow_diff_navigation || return_from_diff {
        return false;
    }
    just_created.is_some_and(|(created_url, created_at)| {
        created_url == target
            && now.saturating_duration_since(*created_at) <= WEB_PANEL_INITIAL_NAV_DEDUP_WINDOW
    })
}

fn restorable_panel_url(target: &Url) -> bool {
    valid_web_panel_location(target)
        && !is_gitlab_sign_in_url(target)
        && !matches!(
            target.path().trim_end_matches('/'),
            "/login" | "/session" | "/login/oauth/authorize" | "/oauth/authorize"
        )
        && !target.query_pairs().any(|(key, _)| {
            matches!(
                key.as_ref(),
                "code"
                    | "access_token"
                    | "refresh_token"
                    | "id_token"
                    | "SAMLResponse"
                    | "SAMLRequest"
                    | "state"
            )
        })
}

fn valid_web_panel_url_for_app(app: &AppHandle, target: &Url) -> bool {
    valid_web_panel_location(target)
        && !(cfg!(debug_assertions)
            && app
                .config()
                .build
                .dev_url
                .as_ref()
                .is_some_and(|dev_url| target.origin() == dev_url.origin()))
}

fn emit_web_panel_location(
    app: &AppHandle,
    _connection: &Connection,
    connection_id: &str,
    page_id: &str,
    target: &Url,
) {
    if valid_web_panel_url_for_app(app, target) {
        let _ = app.emit_to(
            "main",
            "gitlab://web-panel-event",
            json!({
                "connectionId": connection_id,
                "pageId": page_id,
                "kind": "location",
                "url": target.as_str(),
            }),
        );
    }
}

fn gitlab_web_page_action_allowed(connection: &Connection, current: &Url, target: &Url) -> bool {
    if !valid_web_panel_location(current)
        || !valid_web_panel_location(target)
        || !same_gitlab_instance(connection, current)
        || !same_gitlab_instance(connection, target)
    {
        return false;
    }
    let mut current_page = current.clone();
    current_page.set_fragment(None);
    let mut target_page = target.clone();
    target_page.set_fragment(None);
    current_page == target_page
}

fn gitlab_web_page_shortcut(target: &Url) -> Option<u8> {
    let shortcut_number = target
        .fragment()?
        .strip_prefix("__miaogit_gitlab_page_shortcut=")?
        .parse::<u8>()
        .ok()?;
    (1..=9)
        .contains(&shortcut_number)
        .then_some(shortcut_number)
}

fn validated_web_panel_url(
    connection: &Connection,
    saved_url: Option<&str>,
    requested_url: Option<&str>,
) -> AppResult<Url> {
    let fallback = Url::parse(&connection.base_url)?;
    let Some(saved_url) = requested_url.or(saved_url) else {
        return Ok(fallback);
    };
    let Ok(saved_url) = Url::parse(saved_url) else {
        return Ok(fallback);
    };
    Ok(if restorable_panel_url(&saved_url) {
        saved_url
    } else {
        fallback
    })
}

fn valid_commit_reference(value: &str) -> bool {
    (7..=40).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_commit_url(connection: &Connection, target: &Url) -> AppResult<(String, String)> {
    if !valid_web_panel_location(target) || !same_gitlab_instance(connection, target) {
        return Err(AppError::Security(
            "Commit URL is outside the selected GitLab instance".into(),
        ));
    }
    let base = Url::parse(&connection.base_url)?;
    let relative = target
        .path()
        .strip_prefix(base.path().trim_end_matches('/'))
        .unwrap_or_default()
        .trim_start_matches('/');
    let (project, reference) = relative
        .rsplit_once("/-/commit/")
        .ok_or_else(|| AppError::InvalidInput("Enter a GitLab commit URL".into()))?;
    let reference = reference.trim_end_matches('/');
    if project.is_empty()
        || project.len() > 1024
        || project.contains("..")
        || project.split('/').any(|part| part.is_empty())
        || !valid_commit_reference(reference)
    {
        return Err(AppError::InvalidInput(
            "GitLab commit URL is invalid".into(),
        ));
    }
    Ok((project.to_owned(), reference.to_owned()))
}

fn first_commit_parent(bytes: &[u8]) -> AppResult<Option<String>> {
    // Commit messages may contain arbitrary text; only inspect the header.
    for line in bytes
        .split(|byte| *byte == b'\n')
        .take_while(|line| !line.is_empty())
    {
        if let Some(parent) = line.strip_prefix(b"parent ") {
            let parent = std::str::from_utf8(parent)
                .map_err(|_| AppError::Runtime("Commit parent is not UTF-8".into()))?;
            validate_sha(parent)?;
            return Ok(Some(parent.to_owned()));
        }
    }
    Ok(None)
}

fn local_diff_request(
    connection_id: &str,
    page_id: &str,
    connection: &Connection,
    target: &Url,
) -> Option<ReviewLocalDiffRequest> {
    if !valid_web_panel_location(target) || !same_gitlab_instance(connection, target) {
        return None;
    }
    let expected = Url::parse(&connection.base_url).ok()?;
    let base_path = expected.path().trim_end_matches('/');
    let relative = target
        .path()
        .strip_prefix(base_path)
        .unwrap_or(target.path())
        .trim_start_matches('/');
    let commit = if connection.base_url.trim_end_matches('/') == "https://github.com" {
        website::github_diff(target)?
    } else if parse_commit_url(connection, target).is_ok() {
        true
    } else {
        let (project, tail) = relative.split_once("/-/merge_requests/")?;
        if project.split('/').any(str::is_empty) {
            return None;
        }
        let tail = tail.trim_end_matches('/');
        let mut parts = tail.split('/');
        let iid = parts.next()?;
        if iid.parse::<i64>().ok().filter(|value| *value > 0).is_none() {
            return None;
        }
        if !matches!(parts.next(), Some("diffs" | "changes")) || parts.next().is_some() {
            return None;
        }
        false
    };
    Some(ReviewLocalDiffRequest {
        request_id: Uuid::now_v7().to_string(),
        connection_id: connection_id.to_owned(),
        browser_connection_id: None,
        page_id: page_id.to_owned(),
        url: target.to_string(),
        commit,
        committed_navigation: false,
        version_id: target.query_pairs().find_map(|(key, value)| {
            (key == "diff_id" && !value.is_empty()).then(|| value.into_owned())
        }),
    })
}

fn native_local_diff_navigation_allowed(
    connection: &Connection,
    current: Option<&Url>,
    explicitly_requested: bool,
) -> bool {
    explicitly_requested
        || current.is_some_and(|current| {
            valid_web_panel_location(current) && same_gitlab_instance(connection, current)
        })
}

fn local_diff_route_key(connection: &Connection, target: &Url) -> Option<String> {
    local_diff_request("route-key", "route-key", connection, target)?;
    web_panel_diff_route_key(target)
}

fn web_panel_diff_route_key(target: &Url) -> Option<String> {
    let path = target.path();
    if let Some(commit) = website::github_diff(target) {
        let path = path.trim_end_matches('/');
        return Some(format!(
            "{}{}",
            target.origin().ascii_serialization(),
            if commit {
                path
            } else {
                path.rsplit_once('/')?.0
            }
        ));
    }
    if let Some((_, sha)) = path.rsplit_once("/-/commit/") {
        if valid_commit_reference(sha.trim_end_matches('/')) {
            return Some(format!(
                "{}{}",
                target.origin().ascii_serialization(),
                path.trim_end_matches('/')
            ));
        }
    }
    let marker = "/-/merge_requests/";
    let marker_index = path.find(marker)?;
    let iid_start = marker_index + marker.len();
    let iid_end = path[iid_start..]
        .find('/')
        .map(|offset| iid_start + offset)
        .unwrap_or(path.len());
    Some(format!(
        "{}{}",
        target.origin().ascii_serialization(),
        &path[..iid_end]
    ))
}

fn same_web_panel_diff_route(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    match (left.rsplit_once("/commit/"), right.rsplit_once("/commit/")) {
        (Some((left_project, left_sha)), Some((right_project, right_sha)))
            if left_project == right_project
                && valid_commit_reference(left_sha)
                && valid_commit_reference(right_sha) =>
        {
            let left_sha = left_sha.to_ascii_lowercase();
            let right_sha = right_sha.to_ascii_lowercase();
            left_sha.starts_with(&right_sha) || right_sha.starts_with(&left_sha)
        }
        _ => false,
    }
}

fn take_web_panel_navigation_bypass(
    bypass: &Mutex<HashMap<String, WebPanelNavigationBypass>>,
    label: &str,
    target: &Url,
) -> bool {
    let mut bypass = bypass.lock();
    let Some(value) = bypass.get(label) else {
        return false;
    };
    let Some(route_key) = web_panel_diff_route_key(target) else {
        return false;
    };
    if same_web_panel_diff_route(&value.route_key, &route_key) {
        return true;
    }
    bypass.remove(label);
    false
}

fn take_web_panel_diff_navigation_request(
    requests: &Mutex<HashMap<String, WebPanelDiffNavigationRequest>>,
    label: &str,
    target: &Url,
) -> bool {
    let mut requests = requests.lock();
    let Some(request) = requests.get(label) else {
        return false;
    };
    if request.expires_at <= Instant::now() {
        requests.remove(label);
        return false;
    }
    if request.url != target.as_str() {
        return false;
    }
    requests.remove(label);
    true
}

fn reconcile_committed_web_panel_navigation(
    bypass: &Mutex<HashMap<String, WebPanelNavigationBypass>>,
    interceptions: &Mutex<HashMap<String, WebPanelDiffInterception>>,
    label: &str,
    route_key: Option<&str>,
) {
    let mut bypass = bypass.lock();
    if !route_key
        .zip(bypass.get(label))
        .is_some_and(|(route, value)| same_web_panel_diff_route(route, &value.route_key))
    {
        bypass.remove(label);
    }
    interceptions.lock().remove(label);
}

fn begin_web_panel_diff_interception(
    interceptions: &Mutex<HashMap<String, WebPanelDiffInterception>>,
    label: &str,
    target: &Url,
) -> bool {
    let Some(route_key) = web_panel_diff_route_key(target) else {
        return true;
    };
    let now = Instant::now();
    let mut interceptions = interceptions.lock();
    if interceptions.get(label).is_some_and(|value| {
        same_web_panel_diff_route(&value.route_key, &route_key) && value.expires_at > now
    }) {
        return false;
    }
    interceptions.insert(
        label.to_owned(),
        WebPanelDiffInterception {
            route_key,
            expires_at: now + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
        },
    );
    true
}

fn normalize_instance_url(input: &str) -> AppResult<(String, String, String)> {
    let mut url = Url::parse(input.trim())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(AppError::Security(
            "GitLab address must be an HTTPS instance URL without credentials, query, or fragment"
                .into(),
        ));
    }
    let path = format!("{}/", url.path().trim_end_matches('/'));
    url.set_path(if path == "//" { "/" } else { &path });
    let base_url = url.to_string().trim_end_matches('/').to_owned();
    let api_base_url = url.join("api/v4/")?.to_string();
    let normalized_origin = format!(
        "{}://{}{}",
        url.scheme(),
        url.host_str().unwrap_or_default(),
        url.port()
            .map(|value| format!(":{value}"))
            .unwrap_or_default()
    );
    Ok((base_url, api_base_url, normalized_origin))
}

fn validate_repository_url(connection: &Connection, value: &str) -> AppResult<()> {
    let target = Url::parse(value)?;
    let expected = Url::parse(&connection.base_url)?;
    if target.scheme() != "https"
        || target.host_str() != expected.host_str()
        || target.port_or_known_default() != expected.port_or_known_default()
        || !target.username().is_empty()
        || target.password().is_some()
    {
        return Err(AppError::Security(
            "Git repository URL is outside the saved GitLab instance".into(),
        ));
    }
    Ok(())
}

fn validate_ssh_repository_url(connection: &Connection, value: &str) -> AppResult<()> {
    if value.is_empty()
        || value.len() > 4096
        || value
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return Err(AppError::Security(
            "Git SSH repository URL is invalid".into(),
        ));
    }
    let expected = Url::parse(&connection.base_url)?;
    let expected_host = expected.host_str().unwrap_or_default();
    let valid = if value.starts_with("ssh://") {
        let target = Url::parse(value)?;
        target.scheme() == "ssh"
            && target
                .host_str()
                .is_some_and(|host| host.eq_ignore_ascii_case(expected_host))
            && !target.username().is_empty()
            && target.password().is_none()
            && target.query().is_none()
            && target.fragment().is_none()
            && target.path().len() > 1
    } else if let Some((authority, path)) = value.split_once(':') {
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host);
        !authority.starts_with('-') && !path.is_empty() && host.eq_ignore_ascii_case(expected_host)
    } else {
        false
    };
    if valid {
        Ok(())
    } else {
        Err(AppError::Security(
            "Git SSH repository URL is outside the saved GitLab instance".into(),
        ))
    }
}

fn parse_id(value: &str, label: &str) -> AppResult<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or_else(|| AppError::InvalidInput(format!("{label} is invalid")))
}

fn validated_assignee_ids(values: &[String]) -> AppResult<Vec<i64>> {
    if values.len() > 100 {
        return Err(AppError::InvalidInput(
            "GitLab assignment has too many users".into(),
        ));
    }
    let mut parsed = Vec::with_capacity(values.len());
    for value in values {
        let id = parse_id(value, "GitLab assignee id")?;
        if !parsed.contains(&id) {
            parsed.push(id);
        }
    }
    Ok(parsed)
}

fn validated_avatar_url(connection: &Connection, value: &str) -> AppResult<(Url, bool)> {
    if value.len() > 4096 || value.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "GitLab avatar URL is invalid".into(),
        ));
    }
    let target = Url::parse(value)?;
    if target.scheme() != "https" || !target.username().is_empty() || target.password().is_some() {
        return Err(AppError::Security(
            "GitLab avatar URL is not allowed".into(),
        ));
    }
    let expected = Url::parse(&connection.base_url)?;
    let same_instance = target.host_str() == expected.host_str()
        && target.port_or_known_default() == expected.port_or_known_default();
    let trusted_gravatar = target.port_or_known_default() == Some(443)
        && matches!(
            target.host_str(),
            Some("secure.gravatar.com" | "www.gravatar.com")
        );
    if !same_instance && !trusted_gravatar {
        return Err(AppError::Security(
            "GitLab avatar is outside the saved instance and trusted avatar hosts".into(),
        ));
    }
    Ok((target, same_instance))
}

fn validate_sha(value: &str) -> AppResult<()> {
    if value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(AppError::Security(
            "GitLab returned an invalid commit SHA".into(),
        ))
    }
}

fn validate_branch(value: &str) -> AppResult<()> {
    if value.is_empty()
        || value.len() > 255
        || value.starts_with('-')
        || value.contains("..")
        || value.ends_with('.')
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || "~^:?*[\\".contains(ch))
    {
        Err(AppError::Security(
            "GitLab returned an unsafe branch name".into(),
        ))
    } else {
        Ok(())
    }
}

fn validate_commit_message(value: &str) -> AppResult<()> {
    if value.trim().is_empty() || value.len() > 1_000_000 || value.contains('\0') {
        Err(AppError::InvalidInput(
            "GitLab commit message is invalid".into(),
        ))
    } else {
        Ok(())
    }
}

fn normalize_draft_title(value: &str) -> String {
    let trimmed = value.trim();
    for prefix in ["Draft:", "WIP:", "[Draft]", "(Draft)"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.trim().to_owned();
        }
    }
    trimmed.to_owned()
}

fn validate_diff_path(value: &str) -> AppResult<()> {
    if value.is_empty()
        || value.len() > 4096
        || value.contains('\0')
        || Path::new(value).is_absolute()
    {
        Err(AppError::InvalidInput("Diff path is invalid".into()))
    } else {
        Ok(())
    }
}

fn validate_diff_context_lines(value: Option<u32>) -> AppResult<u32> {
    let value = value.unwrap_or(3);
    if value > MAX_DIFF_CONTEXT_LINES {
        Err(AppError::InvalidInput(format!(
            "GitLab diff context cannot exceed {MAX_DIFF_CONTEXT_LINES} lines"
        )))
    } else {
        Ok(value)
    }
}

fn validate_remote_id(value: &str) -> AppResult<()> {
    if value.is_empty()
        || value.len() > 256
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        Err(AppError::InvalidInput(
            "GitLab discussion id is invalid".into(),
        ))
    } else {
        Ok(())
    }
}

fn normalized_comment_body(value: &str) -> AppResult<String> {
    let body = value.trim().replace("\r\n", "\n").replace('\r', "\n");
    if body.is_empty() || body.len() > 1_000_000 {
        Err(AppError::InvalidInput(
            "GitLab comment body is empty or too large".into(),
        ))
    } else {
        Ok(body)
    }
}

fn award_emoji_path(project_id: i64, iid: i64, note_id: Option<i64>) -> String {
    match note_id {
        Some(note_id) => {
            format!("projects/{project_id}/merge_requests/{iid}/notes/{note_id}/award_emoji")
        }
        None => format!("projects/{project_id}/merge_requests/{iid}/award_emoji"),
    }
}

fn validate_emoji_name(value: &str) -> AppResult<()> {
    if value.is_empty()
        || value.len() > 64
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '+'))
    {
        Err(AppError::InvalidInput(
            "GitLab award emoji name is invalid".into(),
        ))
    } else {
        Ok(())
    }
}

fn outbox_marker_id(body: &str) -> Option<String> {
    let marker = "<!-- miaogit-comment:";
    let start = body.rfind(marker)? + marker.len();
    let end = body[start..].find(" -->")? + start;
    let id = &body[start..end];
    Uuid::parse_str(id).ok().map(|value| value.to_string())
}

fn prepare_comment_position(position: &mut Value, current: Option<&DiffRefs>) -> AppResult<()> {
    let current =
        current.ok_or_else(|| AppError::Runtime("GitLab did not return exact diff refs".into()))?;
    let string = |name: &str| {
        position.get(name).and_then(Value::as_str).ok_or_else(|| {
            AppError::InvalidInput(format!("GitLab comment position is missing {name}"))
        })
    };
    if string("position_type")? != "text" {
        return Err(AppError::InvalidInput(
            "GitLab inline comments require a text position".into(),
        ));
    }
    let base_sha = string("base_sha")?;
    let start_sha = string("start_sha")?;
    let head_sha = string("head_sha")?;
    if base_sha != current.base_sha
        || start_sha != current.start_sha
        || head_sha != current.head_sha
    {
        return Err(AppError::Runtime(
            "The merge request changed; refresh before publishing this inline comment".into(),
        ));
    }
    for path in [string("old_path")?, string("new_path")?] {
        validate_diff_path(path)?;
    }
    // Older anchor payloads encoded the absent side as null. GitLab expects
    // that coordinate to be omitted for additions/deletions, including ranges.
    omit_null_position_lines(position.as_object_mut().expect("validated text position"));
    let old_line = positive_position_line(position, "old_line")?;
    let new_line = positive_position_line(position, "new_line")?;
    if old_line.is_none() && new_line.is_none() {
        return Err(AppError::InvalidInput(
            "GitLab inline comment requires a positive old_line or new_line".into(),
        ));
    }

    let old_path = position
        .get("old_path")
        .and_then(Value::as_str)
        .expect("validated old_path")
        .to_owned();
    let new_path = position
        .get("new_path")
        .and_then(Value::as_str)
        .expect("validated new_path")
        .to_owned();
    if let Some(range) = position.get_mut("line_range") {
        let range = range.as_object_mut().ok_or_else(|| {
            AppError::InvalidInput("GitLab comment line_range must be an object".into())
        })?;
        for boundary in ["start", "end"] {
            let value = range
                .get_mut(boundary)
                .and_then(Value::as_object_mut)
                .ok_or_else(|| {
                    AppError::InvalidInput(format!(
                        "GitLab comment line_range is missing {boundary}"
                    ))
                })?;
            omit_null_position_lines(value);
            let side = value.get("type").and_then(Value::as_str).ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "GitLab comment line_range {boundary} is missing type"
                ))
            })?;
            if !matches!(side, "old" | "new") {
                return Err(AppError::InvalidInput(format!(
                    "GitLab comment line_range {boundary} type must be old or new"
                )));
            }
            let boundary_old = positive_position_line_object(value, "old_line")?;
            let boundary_new = positive_position_line_object(value, "new_line")?;
            if (side == "old" && boundary_old.is_none())
                || (side == "new" && boundary_new.is_none())
            {
                return Err(AppError::InvalidInput(format!(
                    "GitLab comment line_range {boundary} is missing its {side}_line"
                )));
            }
            let path = if side == "old" { &old_path } else { &new_path };
            value.insert(
                "line_code".into(),
                Value::String(diff_line_code(path, boundary_old, boundary_new)),
            );
        }
    }
    Ok(())
}

fn omit_null_position_lines(position: &mut serde_json::Map<String, Value>) {
    for name in ["old_line", "new_line"] {
        if position.get(name).is_some_and(Value::is_null) {
            position.remove(name);
        }
    }
}

fn positive_position_line(position: &Value, name: &str) -> AppResult<Option<i64>> {
    let Some(value) = position.get(name) else {
        return Ok(None);
    };
    let value = value.as_i64().ok_or_else(|| {
        AppError::InvalidInput(format!("GitLab inline comment {name} must be an integer"))
    })?;
    if value <= 0 {
        return Err(AppError::InvalidInput(format!(
            "GitLab inline comment requires a positive {name}"
        )));
    }
    Ok(Some(value))
}

fn positive_position_line_object(
    position: &serde_json::Map<String, Value>,
    name: &str,
) -> AppResult<Option<i64>> {
    let Some(value) = position.get(name) else {
        return Ok(None);
    };
    let value = value.as_i64().ok_or_else(|| {
        AppError::InvalidInput(format!(
            "GitLab comment line_range {name} must be an integer"
        ))
    })?;
    if value <= 0 {
        return Err(AppError::InvalidInput(format!(
            "GitLab comment line_range {name} must be positive"
        )));
    }
    Ok(Some(value))
}

fn diff_line_code(path: &str, old_line: Option<i64>, new_line: Option<i64>) -> String {
    format!(
        "{:x}_{}_{}",
        Sha1::digest(path.as_bytes()),
        old_line.unwrap_or_default(),
        new_line.unwrap_or_default()
    )
}

async fn gitlab_error_detail(response: reqwest::Response, token: &str) -> Option<String> {
    let mut body = Vec::new();
    let mut truncated = false;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else {
            break;
        };
        let remaining = MAX_GITLAB_ERROR_BYTES.saturating_sub(body.len());
        if chunk.len() > remaining {
            body.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        body.extend_from_slice(&chunk);
        if body.len() == MAX_GITLAB_ERROR_BYTES {
            truncated = true;
            break;
        }
    }
    let raw = String::from_utf8_lossy(&body);
    let mut detail = redact_gitlab_error_detail(&raw, token);
    if truncated {
        detail.push_str("\n[GitLab response truncated at 16 KiB]");
    }
    (!detail.is_empty()).then_some(detail)
}

fn redact_gitlab_error_detail(body: &str, token: &str) -> String {
    let redacted = if token.is_empty() {
        body.to_owned()
    } else {
        body.replace(token, "[REDACTED]")
    };
    redacted
        .chars()
        .filter(|character| !character.is_control() || matches!(character, '\n' | '\r' | '\t'))
        .collect::<String>()
        .trim()
        .to_owned()
}

fn status_error(status: StatusCode, detail: Option<&str>) -> AppError {
    let message = match status {
        StatusCode::UNAUTHORIZED => "GitLab rejected the access token",
        StatusCode::FORBIDDEN => "GitLab token lacks the required permission",
        StatusCode::NOT_FOUND => "GitLab resource was not found or is not visible",
        StatusCode::TOO_MANY_REQUESTS => "GitLab rate limit reached; retry later",
        _ if status.is_server_error() => "GitLab is temporarily unavailable",
        _ => "GitLab request failed",
    };
    let detail = detail
        .filter(|value| !value.is_empty())
        .map(|value| format!(": {value}"))
        .unwrap_or_default();
    AppError::Runtime(format!("{message} ({}){detail}", status.as_u16()))
}

fn web_session_status_may_need_refresh(status: StatusCode) -> bool {
    matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
}

fn request_method_requires_csrf(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
}

fn gitlab_csrf_token_from_html(html: &str) -> Option<String> {
    static META_TAG: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?is)<meta\b[^>]*>").expect("GitLab CSRF meta regex is valid")
    });
    static ATTRIBUTE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(?i)([a-z][a-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')"#)
            .expect("GitLab CSRF attribute regex is valid")
    });

    for tag in META_TAG.find_iter(html) {
        let mut name = None;
        let mut content = None;
        for captures in ATTRIBUTE.captures_iter(tag.as_str()) {
            let Some(attribute_name) = captures.get(1).map(|value| value.as_str()) else {
                continue;
            };
            let value = captures
                .get(2)
                .or_else(|| captures.get(3))
                .map(|value| value.as_str())
                .unwrap_or_default();
            if attribute_name.eq_ignore_ascii_case("name") {
                name = Some(value);
            } else if attribute_name.eq_ignore_ascii_case("content") {
                content = Some(value);
            }
        }
        if name.is_some_and(|value| value.eq_ignore_ascii_case("csrf-token")) {
            return content.filter(|value| !value.is_empty()).map(str::to_owned);
        }
    }
    None
}

fn status_error_for_auth(status: StatusCode, detail: Option<&str>, web_session: bool) -> AppError {
    if !web_session || status != StatusCode::FORBIDDEN {
        return status_error(status, detail);
    }
    let detail = detail
        .filter(|value| !value.is_empty())
        .map(|value| format!(": {value}"))
        .unwrap_or_default();
    AppError::Runtime(format!(
        "GitLab web session lacks permission for this action (403){detail}"
    ))
}

fn error_code(error: &AppError) -> &'static str {
    match error {
        AppError::Network(_) => "network_error",
        AppError::Security(_) => "security_rejected",
        AppError::InvalidInput(_) => "invalid_input",
        AppError::NotFound(_) => "not_found",
        _ => "gitlab_error",
    }
}

fn project_path_from_web_url(value: &str) -> String {
    Url::parse(value)
        .ok()
        .map(|url| {
            url.path()
                .trim_start_matches('/')
                .split("/-/merge_requests/")
                .next()
                .unwrap_or_default()
                .to_owned()
        })
        .unwrap_or_default()
}

fn merge_request_list_path(page: usize, updated_after: Option<&str>) -> String {
    if let Some(updated_after) = updated_after {
        let updated_after =
            url::form_urlencoded::byte_serialize(updated_after.as_bytes()).collect::<String>();
        format!(
            "merge_requests?scope=all&state=all&updated_after={updated_after}&order_by=updated_at&sort=asc&per_page=100&page={page}"
        )
    } else {
        format!(
            "merge_requests?scope=all&state=opened&order_by=updated_at&sort=desc&per_page=100&page={page}"
        )
    }
}

fn recent_merge_request_sync_floor(now: DateTime<Utc>) -> String {
    (now - ChronoDuration::days(MR_RECONCILIATION_DAYS)).to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn notification_poll_path(
    rule: &ReviewWatchRule,
    page: usize,
    updated_after: Option<&str>,
) -> AppResult<String> {
    if rule.scope_kind == "all_accessible" {
        return Ok(merge_request_list_path(page, updated_after));
    }
    match rule.scope_kind.as_str() {
        "project" => {
            let project_id = rule
                .remote_scope_id
                .as_deref()
                .ok_or_else(|| {
                    AppError::InvalidInput("GitLab project watch is missing its project id".into())
                })
                .and_then(|value| parse_id(value, "GitLab project id"))?;
            Ok(format!(
                "projects/{project_id}/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=100&page={page}"
            ))
        }
        _ => Err(AppError::InvalidInput(format!(
            "unsupported GitLab watch scope {}",
            rule.scope_kind
        ))),
    }
}

fn normalize_gitlab_timestamp(value: &str) -> String {
    let value = value.trim();
    if let Ok(value) = DateTime::parse_from_rfc3339(value) {
        return (value - ChronoDuration::seconds(2)).to_rfc3339_opts(SecondsFormat::Secs, true);
    }
    if let Ok(value) = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S") {
        return (value.and_utc() - ChronoDuration::seconds(2))
            .to_rfc3339_opts(SecondsFormat::Secs, true);
    }
    value.to_owned()
}

fn parse_merge_request_reference(connection: &Connection, input: &str) -> AppResult<(String, i64)> {
    let input = input.trim();
    let (project, iid) = if input.starts_with("https://") {
        let target = Url::parse(input)?;
        let expected = Url::parse(&connection.base_url)?;
        if target.host_str() != expected.host_str()
            || target.port_or_known_default() != expected.port_or_known_default()
        {
            return Err(AppError::Security(
                "Merge request URL is outside the selected GitLab instance".into(),
            ));
        }
        let relative = target
            .path()
            .strip_prefix(expected.path().trim_end_matches('/'))
            .unwrap_or(target.path())
            .trim_start_matches('/');
        let (project, iid) = relative
            .split_once("/-/merge_requests/")
            .ok_or_else(|| AppError::InvalidInput("Enter a GitLab merge request URL".into()))?;
        let iid = iid
            .trim_start_matches('/')
            .split('/')
            .next()
            .unwrap_or_default();
        (project.to_owned(), iid.to_owned())
    } else {
        let (project, iid) = input.rsplit_once('!').ok_or_else(|| {
            AppError::InvalidInput("Use namespace/project!iid or a merge request URL".into())
        })?;
        (project.to_owned(), iid.to_owned())
    };
    if project.is_empty() || project.len() > 1024 || project.contains("..") {
        return Err(AppError::InvalidInput(
            "GitLab project path is invalid".into(),
        ));
    }
    Ok((
        project,
        parse_id(iid.trim_matches('/'), "GitLab merge request iid")?,
    ))
}

fn directory_size(root: &Path) -> AppResult<u64> {
    let mut total = 0_u64;
    let mut pending = vec![root.to_path_buf()];
    while let Some(path) = pending.pop() {
        for entry in std::fs::read_dir(path)? {
            let entry = entry?;
            let metadata = entry.metadata()?;
            if metadata.is_dir() {
                pending.push(entry.path());
            } else if metadata.is_file() {
                total = total.saturating_add(metadata.len());
            }
        }
    }
    Ok(total)
}

#[cfg(test)]
#[path = "../test/forge/gitlab.rs"]
mod tests;

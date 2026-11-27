#[cfg(test)]
mod cache_tests;
mod diff_cache;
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
    sync::{Arc, LazyLock},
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
    models::{
        GitLabApprovalRuleInputDto, GitLabApprovalStateDto, GitLabApprovalUserDto,
        GitLabArtifactDownloadInput, GitLabAssignmentInput, GitLabAttachmentDto,
        GitLabAttachmentUploadInput, GitLabAwardEmojiDto, GitLabBranchDto, GitLabBranchPageDto,
        GitLabCiActionInput, GitLabCommentInput, GitLabCommitDto, GitLabCommitRevertInput,
        GitLabConnectionDto, GitLabConnectionInput, GitLabDeploymentSummaryDto, GitLabDiffBlobDto,
        GitLabDiffDto, GitLabDiffFileDto, GitLabDiffRefsDto, GitLabDiffSelectionDto,
        GitLabDiffVersionSummaryDto, GitLabDiscussionDto, GitLabJobDto, GitLabJobPageDto,
        GitLabLabelDto, GitLabLocalDiffRequestDto, GitLabMergeRequestCreateInput,
        GitLabMergeRequestDto, GitLabMergeRequestOperationInput, GitLabMergeRequestPageDto,
        GitLabMergeRequestQueryDto, GitLabMergeRequestUpdateInput, GitLabMilestoneDto,
        GitLabNoteUpdateInput, GitLabNotificationPreferencesDto, GitLabPageInfoDto,
        GitLabPipelineCreateInput, GitLabPipelineDto, GitLabPipelinePageDto,
        GitLabPipelineReportDto, GitLabPollEventDto, GitLabProjectDto, GitLabProjectPageDto,
        GitLabReferenceSuggestionDto, GitLabRelationshipSummaryDto, GitLabTestResultDto,
        GitLabTimeStatsDto, GitLabTimeTrackingInput, GitLabTodoStateDto, GitLabUserDto,
        GitLabWatchRuleDto, GitLabWebPageOpenRequestDto, GitLabWebPageShortcutRequestDto,
        GitLabWebPanelBoundsDto,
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
const GITLAB_DIFF_NAVIGATION_SCRIPT: &str = r#"
(() => {
  if (window !== window.top || window.__miaogitGitLabDiffNavigationInstalled) return;
  const base = new URL(__MIAOGIT_GITLAB_BASE_URL__);
  const current = new URL(window.location.href);
  if (current.username || current.password) return;
  const basePath = base.pathname.replace(/\/$/, '');
  if (current.origin !== base.origin || (basePath && current.pathname !== basePath && !current.pathname.startsWith(`${basePath}/`))) return;
  window.__miaogitGitLabDiffNavigationInstalled = true;
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target;
    const anchor = target instanceof Element ? target.closest('a[href]') : null;
    if (!anchor) return;
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    // GitLab's MR menu opens Web IDE through a new-window link. Navigate the
    // existing authenticated view directly rather than depending on a popup.
    if (anchor.target.toLowerCase() === '_blank'
      && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
      && !url.username && !url.password
      && url.pathname.startsWith(`${basePath}/-/ide/`)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.location.assign(url.href);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.open(url.href, '_blank');
      return;
    }
    // GitLab's MR commit list may link directly to the project's commit page.
    // Keep the MR context, but request the selected commit's parent diff.
    const current = new URL(window.location.href);
    const mr = current.pathname.match(/^(.*)\/-\/merge_requests\/(\d+)(?:\/|$)/);
    const commit = url.pathname.match(/^(.*)\/-\/commit\/([a-f0-9]{7,64})\/?$/i);
    if (mr && commit && mr[1] === commit[1]) {
      url.pathname = `${mr[1]}/-/merge_requests/${mr[2]}/diffs`;
      url.search = '';
      url.searchParams.set('commit_id', commit[2]);
      url.hash = '';
    }
    if (!commit && !/\/-\/merge_requests\/\d+\/(?:diffs|changes)(?:\/|$)/.test(url.pathname)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.location.assign(url.href);
  }, true);
  document.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const refresh = event.key.toLowerCase() === 'r';
    if (!refresh && !/^[1-9]$/.test(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const url = new URL(window.location.href);
    url.hash = refresh ? '__miaogit_gitlab_refresh' : `__miaogit_gitlab_page_shortcut=${event.key}`;
    window.open(url.href, '_blank');
  }, true);
})();
"#;

pub struct GitLabPollResult {
    pub events: Vec<GitLabPollEventDto>,
    pub updated_merge_requests: Vec<GitLabMergeRequestDto>,
}

#[derive(Clone)]
pub struct GitLabService {
    db: Database,
    secrets: Arc<dyn SecretStore>,
    client: Client,
    cache_root: PathBuf,
    web_sessions_root: PathBuf,
    diff_cache: DiffCache,
    app: Option<AppHandle>,
    web_panel_navigation_bypass: Arc<Mutex<HashMap<String, WebPanelNavigationBypass>>>,
    web_panel_diff_navigation_requests: Arc<Mutex<HashMap<String, WebPanelDiffNavigationRequest>>>,
    web_panel_diff_interceptions: Arc<Mutex<HashMap<String, WebPanelDiffInterception>>>,
    web_panel_active_pages: Arc<Mutex<HashMap<String, String>>>,
    // Actual persistent store used when a panel was created. A discovered site
    // may later change its mapping, but existing WKWebViews never move stores.
    web_panel_store_owners: Arc<Mutex<HashMap<String, String>>>,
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
            Self::WebSession(value) => ("cookie", value.as_str()),
        };
        let value = HeaderValue::from_str(value).map_err(|_| {
            AppError::InvalidInput("GitLab authentication contains invalid characters".into())
        })?;
        Ok(request.header(name, value))
    }

    fn redaction_secret(&self) -> &str {
        match self {
            Self::Token(value) | Self::WebSession(value) => value.as_str(),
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
            Self::Token(_) => GitRepositoryTransport::TokenHttps,
            Self::WebSession(_) => GitRepositoryTransport::SystemSsh,
        }
    }

    fn git_http_extra_header(&self) -> Option<String> {
        match self {
            Self::Token(token) => Some(format!(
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
            db,
            secrets,
            client,
            cache_root,
            web_sessions_root,
            diff_cache: DiffCache::default(),
            app: None,
            web_panel_navigation_bypass: Arc::new(Mutex::new(HashMap::new())),
            web_panel_diff_navigation_requests: Arc::new(Mutex::new(HashMap::new())),
            web_panel_diff_interceptions: Arc::new(Mutex::new(HashMap::new())),
            web_panel_active_pages: Arc::new(Mutex::new(HashMap::new())),
            web_panel_store_owners: Arc::new(Mutex::new(HashMap::new())),
            web_session_auth_cache: Arc::new(Mutex::new(HashMap::new())),
            web_session_csrf_cache: Arc::new(Mutex::new(HashMap::new())),
            web_session_auth_load: Arc::new(Mutex::new(HashMap::new())),
            web_session_file_lock: Arc::new(Mutex::new(())),
            web_session_restore_locks: Arc::new(Mutex::new(HashMap::new())),
            restored_web_session_stores: Arc::new(Mutex::new(HashMap::new())),
            web_session_signed_out_hosts: Arc::new(Mutex::new(HashSet::new())),
        })
    }

    pub fn with_app(mut self, app: AppHandle) -> Self {
        self.app = Some(app);
        self
    }

    pub fn list_connections(&self) -> AppResult<Vec<GitLabConnectionDto>> {
        self.db
            .gitlab_connection_list()?
            .into_iter()
            .map(|mut value| {
                value.has_token = self.secrets.get(&token_account(&value.id))?.is_some();
                Ok(value)
            })
            .collect()
    }

    pub fn get_connection(&self, id: &str) -> AppResult<GitLabConnectionDto> {
        let mut value = self.db.gitlab_connection_get(id)?;
        value.has_token = self.secrets.get(&token_account(id))?.is_some();
        Ok(value)
    }

    pub fn save_connection(&self, input: GitLabConnectionInput) -> AppResult<GitLabConnectionDto> {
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
        let value = GitLabConnectionDto {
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
                std::fs::remove_dir_all(cache)?;
            }
        }
        Ok(saved)
    }

    pub fn delete_connection(&self, id: &str) -> AppResult<()> {
        let previous = self.db.gitlab_connection_get(id).ok();
        let previous_store_id = self.db.gitlab_web_session_store_id(id).ok();
        self.close_web_panel(id);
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
            std::fs::remove_dir_all(cache)?;
        }
        Ok(())
    }

    fn close_web_panel(&self, id: &str) {
        let prefix = web_panel_connection_prefix(id);
        self.web_panel_active_pages.lock().remove(id);
        let Some(app) = self.app.as_ref() else {
            return;
        };
        for (label, webview) in app.webviews() {
            if label.starts_with(&prefix) {
                self.web_panel_navigation_bypass.lock().remove(&label);
                self.web_panel_diff_navigation_requests
                    .lock()
                    .remove(&label);
                self.web_panel_diff_interceptions.lock().remove(&label);
                self.web_panel_store_owners.lock().remove(&label);
                let _ = webview.close();
            }
        }
    }

    pub fn close_web_page(&self, id: &str, page_id: &str) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let label = web_panel_label(id, page_id);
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
        WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
            .data_store_identifier(web_data_store_identifier(&store_id))
            .general_autofill_enabled(true)
            .title(format!("Sign in to {}", connection.display_name))
            .inner_size(980.0, 760.0)
            .on_page_load(move |_window, payload| {
                if payload.event() == PageLoadEvent::Finished {
                    page_load_service
                        .record_web_session_page_load(&page_load_store_id, payload.url());
                }
            })
            .build()
            .map_err(|error| AppError::Runtime(error.to_string()))?;
        Ok(())
    }

    pub async fn show_web_panel(
        &self,
        id: &str,
        page_id: &str,
        bounds: GitLabWebPanelBoundsDto,
        initial_url: Option<&str>,
    ) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let connection = self.web_panel_connection(id)?;
        let bounds = validate_web_panel_bounds(bounds)?;
        let store_id = self.db.gitlab_web_session_store_id(id)?;
        self.restore_web_session_cookies_if_needed(&store_id).await;
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("GitLab web panel is unavailable in this runtime".into())
        })?;
        let (panel_position, panel_size) = web_panel_layout(app, &bounds)?;
        let label = web_panel_label(id, page_id);
        let sibling_prefix = web_panel_connection_prefix(id);
        for (sibling_label, sibling) in app.webviews() {
            if sibling_label.starts_with(&sibling_prefix) && sibling_label != label {
                if let Some(sibling_page_id) = sibling_label.strip_prefix(&sibling_prefix) {
                    self.persist_web_panel_url(id, sibling_page_id, &sibling);
                }
                sibling
                    .hide()
                    .map_err(|error| AppError::Runtime(error.to_string()))?;
            }
        }
        self.web_panel_active_pages
            .lock()
            .insert(id.to_owned(), page_id.to_owned());
        let (webview, created) = if let Some(webview) = app.get_webview(&label) {
            (webview, false)
        } else {
            let restored_url = self.db.gitlab_web_panel_url(id, page_id)?;
            let initial_url =
                validated_web_panel_url(&connection, restored_url.as_deref().or(initial_url))?;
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
                .site_for_url(&initial_url)
                .unwrap_or_else(|| connection.clone());
            if let Some(route_key) = local_diff_route_key(&initial_site, &initial_url) {
                self.web_panel_navigation_bypass
                    .lock()
                    .insert(label.clone(), WebPanelNavigationBypass { route_key });
            }
            let navigation_app = app.clone();
            let navigation_connection = connection.clone();
            let navigation_connection_id = id.to_owned();
            let navigation_page_id = page_id.to_owned();
            let navigation_label = label.clone();
            let navigation_db = self.db.clone();
            let navigation_service = self.clone();
            let navigation_bypass = self.web_panel_navigation_bypass.clone();
            let navigation_requests = self.web_panel_diff_navigation_requests.clone();
            let navigation_interceptions = self.web_panel_diff_interceptions.clone();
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
            let builder = WebviewBuilder::new(&label, WebviewUrl::External(initial_url))
                .data_store_identifier(web_data_store_identifier(&store_id))
                .general_autofill_enabled(true)
                .initialization_script(gitlab_diff_navigation_script(&connection))
                .initialization_script(include_str!("webview/find.js"))
                .on_navigation(move |target| {
                    if is_gitlab_detection_report(target) {
                        let current = navigation_app
                            .get_webview(&navigation_label)
                            .and_then(|webview| webview_current_url(&webview).ok())
                            .filter(|current| {
                                valid_web_panel_url_for_app(&navigation_app, current)
                            });
                        if let Some((base, current)) = current.as_ref().and_then(|current| {
                            validated_gitlab_detection(target, current).map(|base| (base, current))
                        }) {
                            if let Ok(site) = navigation_service.confirm_detected_site(
                                &base,
                                &navigation_connection_id,
                                &navigation_store_id,
                            ) {
                                navigation_service.emit_web_panel_instance(
                                    &navigation_app,
                                    &navigation_connection_id,
                                    &navigation_page_id,
                                    current,
                                    &site,
                                );
                                if let Some(webview) = navigation_app.get_webview(&navigation_label)
                                {
                                    let _ = webview.eval(gitlab_diff_navigation_script(&site));
                                }
                                if let Some(mut request) = local_diff_request(
                                    &site.id,
                                    &navigation_page_id,
                                    &site,
                                    current,
                                ) {
                                    if !take_web_panel_navigation_bypass(
                                        &navigation_bypass,
                                        &navigation_label,
                                        current,
                                    ) && begin_web_panel_diff_interception(
                                        &navigation_interceptions,
                                        &navigation_label,
                                        current,
                                    ) {
                                        if let Some(webview) =
                                            navigation_app.get_webview(&navigation_label)
                                        {
                                            let _ = webview.hide();
                                        }
                                        request.browser_connection_id =
                                            Some(navigation_connection_id.clone());
                                        let _ = navigation_app.emit_to(
                                            "main",
                                            "gitlab://local-diff-requested",
                                            request,
                                        );
                                    }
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
                                && !is_gitlab_sign_in_url(&url)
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
                    if !valid_web_panel_url_for_app(&navigation_app, target) {
                        return false;
                    }
                    let site = navigation_service.site_for_url(target);
                    if let Some((site, mut request)) = site.as_ref().and_then(|site| {
                        local_diff_request(&site.id, &navigation_page_id, site, target)
                            .map(|request| (site, request))
                    }) {
                        request.browser_connection_id = Some(navigation_connection_id.clone());
                        let explicitly_requested = take_web_panel_diff_navigation_request(
                            &navigation_requests,
                            &navigation_label,
                            target,
                        );
                        let current_url = navigation_app
                            .get_webview(&navigation_label)
                            .and_then(|webview| webview_current_url(&webview).ok());
                        if !native_local_diff_navigation_allowed(
                            site,
                            current_url.as_ref(),
                            explicitly_requested,
                        ) {
                            // An arbitrary website (including its subframes)
                            // cannot activate native GitLab fetching. Ordinary
                            // cross-site links still navigate as web pages.
                            return true;
                        }
                        if take_web_panel_navigation_bypass(
                            &navigation_bypass,
                            &navigation_label,
                            target,
                        ) {
                            return true;
                        }
                        if !begin_web_panel_diff_interception(
                            &navigation_interceptions,
                            &navigation_label,
                            target,
                        ) {
                            return false;
                        }
                        if let Some(webview) = navigation_app.get_webview(&navigation_label) {
                            let _ = webview.hide();
                        }
                        let _ = navigation_app.emit_to(
                            "main",
                            "gitlab://local-diff-requested",
                            request,
                        );
                        return false;
                    }
                    // A navigation policy callback also sees subframes. Only
                    // committed main-page loads, native history and validated
                    // top-level SPA reports may update the address or restore
                    // state; an embedded site's iframes must not overwrite it.
                    true
                })
                .on_new_window(move |target, _| {
                    if !valid_web_panel_url_for_app(&new_window_app, &target) {
                        return NewWindowResponse::Deny;
                    }
                    let current_url = new_window_app
                        .get_webview(&new_window_label)
                        .and_then(|webview| webview_current_url(&webview).ok());
                    let page_action_allowed = current_url.as_ref().is_some_and(|current| {
                        new_window_service
                            .site_for_url(current)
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
                            GitLabWebPageShortcutRequestDto {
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
                        GitLabWebPageOpenRequestDto {
                            request_id: Uuid::now_v7().to_string(),
                            connection_id: new_window_connection_id.clone(),
                            source_page_id: new_window_page_id.clone(),
                            url: target.to_string(),
                        },
                    );
                    NewWindowResponse::Deny
                })
                .on_page_load(move |_webview, payload| {
                    if !valid_web_panel_url_for_app(&page_load_app, payload.url()) {
                        return;
                    }
                    if payload.event() == PageLoadEvent::Started {
                        let route_key = page_load_service
                            .site_for_url(payload.url())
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
                        page_load_service
                            .record_web_session_page_load(&page_load_store_id, payload.url());
                        if let Some(site) = page_load_service.site_for_url(payload.url()) {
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
                            && !is_gitlab_sign_in_url(payload.url())
                        {
                            let _ = page_load_db.gitlab_web_panel_url_set(
                                &page_load_connection_id,
                                &page_load_page_id,
                                payload.url().as_str(),
                            );
                        }
                    }
                });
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
            self.web_panel_store_owners
                .lock()
                .insert(label.clone(), store_id);
            (webview, true)
        };
        let showing_sign_in = webview_current_url(&webview).ok().is_some_and(|url| {
            same_gitlab_instance(&connection, &url) && is_gitlab_sign_in_url(&url)
        });
        // The login and panel webviews use the same persistent WebKit data
        // store, so the panel already sees the authenticated session. Avoid
        // synchronously copying cookies here: WebKit's cookie getter spins a
        // nested run loop and can deadlock AppKit while this child is drawn.
        if !created && showing_sign_in {
            webview
                .navigate(Url::parse(&connection.base_url)?)
                .map_err(|error| AppError::Runtime(error.to_string()))?;
        }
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
        if let Ok(url) = webview_current_url(&webview) {
            emit_web_panel_location(app, &connection, id, page_id, &url);
            if let Some(site) = self.site_for_url(&url) {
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
            if let Some(page_id) = page_id {
                validate_web_page_id(page_id)?;
                if let Some(webview) = app.get_webview(&web_panel_label(id, page_id)) {
                    self.persist_web_panel_url(id, page_id, &webview);
                    webview
                        .hide()
                        .map_err(|error| AppError::Runtime(error.to_string()))?;
                }
            } else {
                let prefix = web_panel_connection_prefix(id);
                for (label, webview) in app.webviews() {
                    if label.starts_with(&prefix) {
                        if let Some(sibling_page_id) = label.strip_prefix(&prefix) {
                            self.persist_web_panel_url(id, sibling_page_id, &webview);
                        }
                        webview
                            .hide()
                            .map_err(|error| AppError::Runtime(error.to_string()))?;
                    }
                }
            }
            self.web_panel_active_pages.lock().remove(id);
            return Ok(());
        }
        let active_pages = self.web_panel_active_pages.lock().clone();
        for (connection_id, page_id) in active_pages {
            if let Some(webview) = app.get_webview(&web_panel_label(&connection_id, &page_id)) {
                self.persist_web_panel_url(&connection_id, &page_id, &webview);
            }
            if let Ok(store_id) = self.db.gitlab_web_session_store_id(&connection_id) {
                self.spawn_persist_web_session_cookies(&store_id);
            }
        }
        for (label, webview) in app.webviews() {
            if label.starts_with(GITLAB_WEB_PANEL_LABEL_PREFIX) {
                webview
                    .hide()
                    .map_err(|error| AppError::Runtime(error.to_string()))?;
            }
        }
        self.web_panel_active_pages.lock().clear();
        Ok(())
    }

    pub fn resize_web_panel(
        &self,
        id: &str,
        page_id: &str,
        bounds: GitLabWebPanelBoundsDto,
    ) -> AppResult<()> {
        validate_web_page_id(page_id)?;
        let bounds = validate_web_panel_bounds(bounds)?;
        let Some(app) = self.app.as_ref() else {
            return Ok(());
        };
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

    pub fn navigate_web_panel(
        &self,
        id: &str,
        page_id: &str,
        target: &str,
        allow_diff_navigation: bool,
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
        let label = web_panel_label(id, page_id);
        let webview = app.get_webview(&label).ok_or_else(|| {
            AppError::Runtime("Open the GitLab web panel before navigating it".into())
        })?;
        self.web_panel_diff_interceptions.lock().remove(&label);
        self.web_panel_navigation_bypass.lock().remove(&label);
        self.web_panel_diff_navigation_requests
            .lock()
            .remove(&label);
        let target_site = self.site_for_url(&target).unwrap_or(connection);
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
        let Some(webview) = app.get_webview(&web_panel_label(id, page_id)) else {
            return Ok(false);
        };
        // The frontend already queries native history once per second. Read
        // the actual URL here too, including SPA changes on every platform.
        if let Ok(url) = webview_current_url(&webview) {
            emit_web_panel_location(app, &connection, id, page_id, &url);
        }
        #[cfg(target_os = "macos")]
        {
            let (sender, receiver) = oneshot::channel();
            webview
                .with_webview(move |platform| unsafe {
                    let native = &*platform.inner().cast::<objc2_web_kit::WKWebView>();
                    let can_go_back = native.canGoBack();
                    if go_back && can_go_back {
                        let _: *mut std::ffi::c_void = objc2::msg_send![native, goBack];
                    }
                    let _ = sender.send(can_go_back);
                })
                .map_err(|error| AppError::Runtime(error.to_string()))?;
            timeout(Duration::from_secs(5), receiver)
                .await
                .map_err(|_| AppError::Runtime("GitLab history lookup timed out".into()))?
                .map_err(|_| AppError::Runtime("GitLab history lookup was cancelled".into()))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (webview, go_back);
            Ok(false)
        }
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
        let target_site = self.site_for_url(&target).unwrap_or(connection);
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
        if self.get_connection(id).is_err() {
            return;
        }
        let Ok(url) = webview_current_url(webview) else {
            return;
        };
        if self
            .app
            .as_ref()
            .is_some_and(|app| valid_web_panel_url_for_app(app, &url))
            && !is_gitlab_sign_in_url(&url)
        {
            let _ = self.db.gitlab_web_panel_url_set(id, page_id, url.as_str());
        }
    }

    fn web_panel_connection(&self, id: &str) -> AppResult<GitLabConnectionDto> {
        // The browser has its own isolated cookie store. It can show GitLab's
        // sign-in page even before API authentication succeeds, and API tokens
        // remain in the native secret store rather than entering the webview.
        self.get_connection(id)
    }

    fn site_for_url(&self, target: &Url) -> Option<GitLabConnectionDto> {
        let connections = self.db.gitlab_connection_list().ok()?;
        matching_gitlab_site(connections, target)
    }

    fn confirm_detected_site(
        &self,
        base: &Url,
        _browser_owner_id: &str,
        physical_store_id: &str,
    ) -> AppResult<GitLabConnectionDto> {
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
            self.db.gitlab_connection_upsert(&GitLabConnectionDto {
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
        Ok(site)
    }

    fn emit_web_panel_instance(
        &self,
        app: &AppHandle,
        browser_owner_id: &str,
        page_id: &str,
        url: &Url,
        connection: &GitLabConnectionDto,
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

    pub async fn test_connection(&self, id: &str) -> AppResult<GitLabTestResultDto> {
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
                Ok(GitLabTestResultDto {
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

    pub async fn list_merge_requests(
        &self,
        connection_id: &str,
    ) -> AppResult<Vec<GitLabMergeRequestDto>> {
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
        query: GitLabMergeRequestQueryDto,
    ) -> AppResult<GitLabMergeRequestPageDto> {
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
                return Ok(GitLabMergeRequestPageDto {
                    page_info: GitLabPageInfoDto {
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
        Ok(GitLabMergeRequestPageDto {
            items,
            page_info,
            freshness: "live".into(),
            synced_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        })
    }

    pub fn cached_merge_requests(
        &self,
        connection_id: &str,
    ) -> AppResult<Vec<GitLabMergeRequestDto>> {
        self.get_connection(connection_id)?;
        self.db.gitlab_cached_merge_requests(connection_id)
    }

    pub async fn get_merge_request(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<GitLabMergeRequestDto> {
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
        self.db.gitlab_merge_request_upsert(&mr)?;
        self.db.gitlab_mark_read(connection_id, project_id, iid)?;
        mr.unread = false;
        Ok(mr)
    }

    pub async fn resolve_merge_request(
        &self,
        connection_id: &str,
        reference: &str,
    ) -> AppResult<GitLabMergeRequestDto> {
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
        Ok(mr)
    }

    pub async fn list_commits(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<GitLabCommitDto>> {
        let connection = self.get_connection(connection_id)?;
        let mut page = 1_u32;
        let mut commits = Vec::new();
        loop {
            let response = self
                .request(
                    &connection,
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
        Ok(commits)
    }

    pub async fn context_commits(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Option<Vec<GitLabCommitDto>>> {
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
    ) -> AppResult<Vec<GitLabCommitDto>> {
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
    ) -> AppResult<Vec<GitLabDiffVersionSummaryDto>> {
        let connection = self.get_connection(connection_id)?;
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
        let current_head = self
            .get_merge_request(connection_id, project_id, iid)
            .await?
            .diff_refs
            .map(|refs| refs.head_sha);
        Ok(values
            .into_iter()
            .map(|value| {
                let current = current_head.as_deref() == Some(value.head_commit_sha.as_str());
                value.into_dto(current)
            })
            .collect())
    }

    pub async fn project_page(
        &self,
        connection_id: &str,
        search: Option<&str>,
        page: u32,
        per_page: u32,
    ) -> AppResult<GitLabProjectPageDto> {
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
        let query = GitLabMergeRequestQueryDto {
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
        Ok(GitLabProjectPageDto { items, page_info })
    }

    pub async fn branch_page(
        &self,
        connection_id: &str,
        project_id: i64,
        search: Option<&str>,
        page: u32,
        per_page: u32,
    ) -> AppResult<GitLabBranchPageDto> {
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
        let query = GitLabMergeRequestQueryDto {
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
        Ok(GitLabBranchPageDto { items, page_info })
    }

    pub async fn create_pipeline(
        &self,
        input: GitLabPipelineCreateInput,
    ) -> AppResult<GitLabPipelineDto> {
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
        input: GitLabArtifactDownloadInput,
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
    ) -> AppResult<GitLabPipelinePageDto> {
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
        let query = GitLabMergeRequestQueryDto {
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
        Ok(GitLabPipelinePageDto { items, page_info })
    }

    pub async fn pipeline_report(
        &self,
        connection_id: &str,
        project_id: i64,
        pipeline_id: i64,
    ) -> AppResult<GitLabPipelineReportDto> {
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
        Ok(GitLabPipelineReportDto {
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
    ) -> AppResult<GitLabJobPageDto> {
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
        let query = GitLabMergeRequestQueryDto {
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
        Ok(GitLabJobPageDto { items, page_info })
    }

    pub async fn pipeline_action(
        &self,
        input: GitLabCiActionInput,
    ) -> AppResult<GitLabPipelineDto> {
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

    pub async fn job_action(&self, input: GitLabCiActionInput) -> AppResult<GitLabJobDto> {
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
    ) -> AppResult<crate::models::GitLabCommitDiffDto> {
        let connection = self.get_connection(connection_id)?;
        let (project_path, reference) = parse_commit_url(&connection, &Url::parse(url)?)?;
        let project: RemoteProjectSummary = self
            .request(
                &connection,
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
        let refs = self
            .local_commit_refs(&connection, project.id, &commit.id)
            .await?;
        let files = self
            .local_diff_files(&connection, project.id, &refs, ignore_whitespace)
            .await?;
        let selection = GitLabDiffSelectionDto {
            mode: "commit".into(),
            commit_sha: Some(commit.id.clone()),
            version_id: None,
            ignore_whitespace,
        };
        Ok(crate::models::GitLabCommitDiffDto {
            project_id: project.id.to_string(),
            project_path: project.path_with_namespace,
            commit: commit.into(),
            diff: GitLabDiffDto {
                source: "local_git".into(),
                completeness: "complete".into(),
                refs,
                files,
                selection,
                commentable: false,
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
        let connection = self.get_connection(connection_id)?;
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

    pub async fn commit_file_blob(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        path: &str,
        side: &str,
    ) -> AppResult<GitLabDiffBlobDto> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let connection = self.get_connection(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_file_blob(&connection, project_id, &refs, path, side)
            .await
    }

    async fn local_commit_refs(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        sha: &str,
    ) -> AppResult<GitLabDiffRefsDto> {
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
            if self
                .git_output(
                    &cache,
                    connection,
                    ["cat-file", "-e", &format!("{parent}^{{commit}}")],
                )
                .await
                .is_err()
            {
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
        Ok(GitLabDiffRefsDto {
            base_sha: base.clone(),
            start_sha: base,
            head_sha: sha.to_owned(),
        })
    }

    async fn fetch_commit_objects(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        sha: &str,
    ) -> AppResult<()> {
        validate_sha(sha)?;
        let cache = self.cache_path(&connection.id, project_id);
        let _guard = self.diff_cache.lock(&cache).await;
        if self
            .git_output(
                &cache,
                connection,
                ["cat-file", "-e", &format!("{sha}^{{commit}}")],
            )
            .await
            .is_ok()
        {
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

    pub async fn diff(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        selection: Option<GitLabDiffSelectionDto>,
    ) -> AppResult<GitLabDiffDto> {
        let connection = self.get_connection(connection_id)?;
        let mr = self
            .diff_merge_request(&connection, project_id, iid)
            .await?;
        let (selection, exact_refs, commentable) = self
            .resolve_diff_selection(&connection, &mr, project_id, iid, selection)
            .await?;
        self.prepare_git_cache(&connection, &mr, &exact_refs)
            .await?;
        let files = self
            .local_diff_files(
                &connection,
                project_id,
                &exact_refs,
                selection.ignore_whitespace,
            )
            .await?;
        Ok(GitLabDiffDto {
            source: "local_git".into(),
            completeness: "complete".into(),
            refs: exact_refs,
            files,
            selection,
            commentable,
        })
    }

    pub async fn file_patch(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        old_path: &str,
        new_path: &str,
        context_lines: Option<u32>,
        selection: Option<GitLabDiffSelectionDto>,
        refs: Option<GitLabDiffRefsDto>,
    ) -> AppResult<String> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let context_lines = validate_diff_context_lines(context_lines)?;
        let connection = self.get_connection(connection_id)?;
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

    async fn cached_file_patch(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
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
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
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
        selection: Option<GitLabDiffSelectionDto>,
        refs: Option<GitLabDiffRefsDto>,
    ) -> AppResult<GitLabDiffBlobDto> {
        validate_diff_path(path)?;
        if !matches!(side, "old" | "new") {
            return Err(AppError::InvalidInput("Diff blob side is invalid".into()));
        }
        let connection = self.get_connection(connection_id)?;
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
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
        path: &str,
        side: &str,
    ) -> AppResult<GitLabDiffBlobDto> {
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
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
        path: &str,
        side: &str,
    ) -> AppResult<GitLabDiffBlobDto> {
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
        let output = self
            .git_output(&cache, &connection, ["show", object.as_str()])
            .await?;
        let media_type = supported_image_media_type(&output).ok_or_else(|| {
            AppError::InvalidInput("Binary diff preview supports PNG, JPEG, GIF, and WebP".into())
        })?;
        Ok(GitLabDiffBlobDto {
            side: side.into(),
            path: path.into(),
            media_type: media_type.into(),
            size: output.len() as u64,
            data_url: format!("data:{media_type};base64,{}", STANDARD.encode(output)),
        })
    }

    async fn diff_merge_request(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        iid: i64,
    ) -> AppResult<GitLabMergeRequestDto> {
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
        connection: &GitLabConnectionDto,
        project_id: i64,
        iid: i64,
        selection: Option<GitLabDiffSelectionDto>,
        refs: Option<GitLabDiffRefsDto>,
    ) -> AppResult<(GitLabDiffRefsDto, bool)> {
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
        let mr = self.diff_merge_request(connection, project_id, iid).await?;
        let (selection, refs, _) = self
            .resolve_diff_selection(connection, &mr, project_id, iid, selection)
            .await?;
        self.prepare_git_cache(connection, &mr, &refs).await?;
        Ok((refs, selection.ignore_whitespace))
    }

    async fn restore_file_objects(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        iid: i64,
        refs: &GitLabDiffRefsDto,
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

    async fn resolve_diff_selection(
        &self,
        connection: &GitLabConnectionDto,
        mr: &GitLabMergeRequestDto,
        project_id: i64,
        iid: i64,
        selection: Option<GitLabDiffSelectionDto>,
    ) -> AppResult<(GitLabDiffSelectionDto, GitLabDiffRefsDto, bool)> {
        let current = mr
            .diff_refs
            .clone()
            .ok_or_else(|| AppError::Runtime("GitLab did not return exact diff refs".into()))?;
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
        let latest = GitLabDiffRefsDto {
            base_sha: version.base_commit_sha,
            start_sha: version.start_commit_sha,
            head_sha: version.head_commit_sha,
        };
        if latest != current {
            return Err(AppError::Runtime(
                "Merge request changed while preparing its diff; refresh and retry".into(),
            ));
        }

        let selection = selection.unwrap_or(GitLabDiffSelectionDto {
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
            let response = self
                .request(
                    connection,
                    Method::GET,
                    &format!("projects/{project_id}/merge_requests/{iid}/versions/{version_id}"),
                    None,
                )
                .await?;
            let version = response.json::<RemoteVersionSummary>().await?;
            let refs = GitLabDiffRefsDto {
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
            GitLabDiffRefsDto {
                base_sha: parent.clone(),
                start_sha: parent,
                head_sha: commit.id,
            }
        } else {
            GitLabDiffRefsDto {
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
    ) -> AppResult<Vec<GitLabDiscussionDto>> {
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
            .map(|value| GitLabDiscussionDto {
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

    pub async fn create_comment(
        &self,
        mut input: GitLabCommentInput,
    ) -> AppResult<GitLabDiscussionDto> {
        let project_id = parse_id(&input.project_id, "GitLab project id")?;
        let iid = parse_id(&input.merge_request_iid, "GitLab merge request iid")?;
        let body = normalized_comment_body(&input.body)?;
        let connection = self.get_connection(&input.connection_id)?;
        let mr = self
            .get_merge_request(&input.connection_id, project_id, iid)
            .await?;
        // Explicit commit comments use server-resolved parent/commit refs, not
        // client-supplied SHAs or the latest MR's line coordinates.
        let comment_refs = if let Some(commit_sha) = input.commit_sha.as_ref() {
            let (_, refs, _) = self
                .resolve_diff_selection(
                    &connection,
                    &mr,
                    project_id,
                    iid,
                    Some(GitLabDiffSelectionDto {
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
        let discussion = GitLabDiscussionDto {
            id: discussion_id,
            individual_note: false,
            notes,
        };
        self.db
            .gitlab_discussion_upsert(&input.connection_id, project_id, iid, &discussion)?;
        Ok(discussion)
    }

    pub async fn update_note(
        &self,
        input: GitLabNoteUpdateInput,
    ) -> AppResult<GitLabDiscussionDto> {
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
        let discussion = GitLabDiscussionDto {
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
    ) -> AppResult<Vec<GitLabDiscussionDto>> {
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
    ) -> AppResult<Vec<GitLabAwardEmojiDto>> {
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
    ) -> AppResult<GitLabAwardEmojiDto> {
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
    ) -> AppResult<Vec<GitLabDiscussionDto>> {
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
    ) -> AppResult<Vec<crate::models::GitLabOutboxItemDto>> {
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
        input: GitLabMergeRequestOperationInput,
    ) -> AppResult<GitLabMergeRequestDto> {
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
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn approval_state(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<GitLabApprovalStateDto> {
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
        input: &GitLabApprovalRuleInputDto,
    ) -> AppResult<GitLabApprovalStateDto> {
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
        input: &GitLabApprovalRuleInputDto,
    ) -> AppResult<GitLabApprovalStateDto> {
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
    ) -> AppResult<GitLabApprovalStateDto> {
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
    ) -> AppResult<Vec<GitLabUserDto>> {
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
    ) -> AppResult<Vec<GitLabReferenceSuggestionDto>> {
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
                Ok(GitLabReferenceSuggestionDto {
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
    ) -> AppResult<GitLabTodoStateDto> {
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
                return Ok(GitLabTodoStateDto {
                    pending: true,
                    todo_id: Some(todo_id),
                });
            }
            match next_page {
                Some(next) if next > page => page = next,
                _ => {
                    return Ok(GitLabTodoStateDto {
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
    ) -> AppResult<GitLabTodoStateDto> {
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
    ) -> AppResult<Vec<GitLabLabelDto>> {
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
    ) -> AppResult<Vec<GitLabMilestoneDto>> {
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
        input: GitLabAttachmentUploadInput,
    ) -> AppResult<GitLabAttachmentDto> {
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
        input: GitLabAssignmentInput,
    ) -> AppResult<GitLabMergeRequestDto> {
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
        self.get_merge_request(&input.connection_id, project_id, iid)
            .await
    }

    pub async fn create_merge_request(
        &self,
        input: GitLabMergeRequestCreateInput,
    ) -> AppResult<GitLabMergeRequestDto> {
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
    ) -> AppResult<GitLabRelationshipSummaryDto> {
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
        Ok(GitLabRelationshipSummaryDto {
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
    ) -> AppResult<GitLabDeploymentSummaryDto> {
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
        Ok(GitLabDeploymentSummaryDto {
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
    ) -> AppResult<GitLabTimeStatsDto> {
        let connection = self.get_connection(connection_id)?;
        Ok(self
            .request(
                &connection,
                Method::GET,
                &format!("projects/{project_id}/merge_requests/{iid}/time_stats"),
                None,
            )
            .await?
            .json::<GitLabTimeStatsDto>()
            .await?)
    }

    pub async fn time_tracking(
        &self,
        input: GitLabTimeTrackingInput,
    ) -> AppResult<GitLabTimeStatsDto> {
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
            .json::<GitLabTimeStatsDto>()
            .await?)
    }

    pub async fn revert_commit(&self, input: GitLabCommitRevertInput) -> AppResult<Value> {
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
        input: GitLabMergeRequestUpdateInput,
    ) -> AppResult<GitLabMergeRequestDto> {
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
    ) -> AppResult<GitLabDiscussionDto> {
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
        let discussion = GitLabDiscussionDto {
            id: value.id,
            individual_note: value.individual_note,
            notes: Value::Array(value.notes),
        };
        self.db
            .gitlab_discussion_upsert(connection_id, project_id, iid, &discussion)?;
        Ok(discussion)
    }

    pub fn watch_rules(&self, connection_id: Option<&str>) -> AppResult<Vec<GitLabWatchRuleDto>> {
        self.db.gitlab_watch_rules(connection_id)
    }

    pub fn set_project_watch(
        &self,
        connection_id: &str,
        project_id: i64,
        project_path: &str,
        enabled: bool,
    ) -> AppResult<GitLabWatchRuleDto> {
        self.db
            .gitlab_project_watch_set(connection_id, project_id, project_path, enabled)
    }

    pub fn notification_preferences(&self) -> AppResult<GitLabNotificationPreferencesDto> {
        self.db.gitlab_notification_preferences()
    }

    pub fn set_notification_preferences(
        &self,
        value: GitLabNotificationPreferencesDto,
    ) -> AppResult<GitLabNotificationPreferencesDto> {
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
                        discovered.push(GitLabPollEventDto {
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
        connection: &GitLabConnectionDto,
        target: &Url,
    ) -> AppResult<GitLabAuthentication> {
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
        connection: &GitLabConnectionDto,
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
        let store_id = store_id.to_owned();
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(cookies) = read_platform_web_session_cookies(&app, &store_id).await else {
                return;
            };
            let _file_guard = service.web_session_file_lock.lock();
            let signed_out_hosts: HashSet<String> = service
                .web_session_signed_out_hosts
                .lock()
                .iter()
                .filter(|(owner, _)| owner == &store_id)
                .map(|(_, host)| host.clone())
                .collect();
            let filtered = filter_signed_out_session_cookies(cookies, &signed_out_hosts);
            let _ =
                save_persisted_session_cookies(&service.web_sessions_root, &store_id, &filtered);
        });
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
        connection: &GitLabConnectionDto,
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

    fn ensure_web_session_host(&self, connection: &GitLabConnectionDto) -> AppResult<bool> {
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
        let page_load_service = self.clone();
        let page_load_store_id = store_id.clone();
        WebviewWindowBuilder::new(
            app,
            login_label,
            WebviewUrl::External(Url::parse(&connection.base_url)?),
        )
        .data_store_identifier(web_data_store_identifier(&store_id))
        .general_autofill_enabled(true)
        .title(format!("Sign in to {}", connection.display_name))
        .inner_size(980.0, 760.0)
        .skip_taskbar(true)
        .visible(false)
        .on_page_load(move |_window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                page_load_service.record_web_session_page_load(&page_load_store_id, payload.url());
            }
        })
        .build()
        .map_err(|error| AppError::Runtime(error.to_string()))?;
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
        if let Some(window) = app.get_webview_window(&web_login_window_label(&store_id)) {
            let _ = window.hide();
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }

    async fn request(
        &self,
        connection: &GitLabConnectionDto,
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
        connection: &GitLabConnectionDto,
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
        connection: &GitLabConnectionDto,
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

    async fn local_diff_files(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<GitLabDiffFileDto>> {
        let cache = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &cache,
                json!([
                    "files",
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
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
        ignore_whitespace: bool,
    ) -> AppResult<Vec<GitLabDiffFileDto>> {
        let cache = self.cache_path(&connection.id, project_id);
        let output = if ignore_whitespace {
            self.git_output(
                &cache,
                connection,
                [
                    "diff",
                    "--ignore-all-space",
                    "--name-status",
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
                [
                    "diff",
                    "--name-status",
                    "-z",
                    &refs.base_sha,
                    &refs.head_sha,
                ],
            )
            .await?
        };
        if output.len() > MAX_GIT_METADATA_BYTES {
            return Err(AppError::Runtime("Git diff metadata is too large".into()));
        }
        let mut files = parse_name_status(&output)?;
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

    async fn prepare_git_cache(
        &self,
        connection: &GitLabConnectionDto,
        mr: &GitLabMergeRequestDto,
        refs: &GitLabDiffRefsDto,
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
        let project_response = self
            .request(
                connection,
                Method::GET,
                &format!("projects/{project_id}"),
                None,
            )
            .await?;
        let project: RemoteProject = project_response.json().await?;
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
        connection: &GitLabConnectionDto,
        refs: &GitLabDiffRefsDto,
    ) -> bool {
        if !cache.join("HEAD").exists() {
            return false;
        }
        for sha in [&refs.base_sha, &refs.head_sha] {
            if self
                .git_output(
                    cache,
                    connection,
                    ["cat-file", "-e", &format!("{sha}^{{commit}}")],
                )
                .await
                .is_err()
            {
                return false;
            }
        }
        true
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
            if path == keep {
                continue;
            }
            std::fs::remove_dir_all(&path)?;
            total = total.saturating_sub(size);
        }
        Ok(())
    }

    async fn git_output<const N: usize>(
        &self,
        cache: &Path,
        connection: &GitLabConnectionDto,
        args: [&str; N],
    ) -> AppResult<Vec<u8>> {
        let git = which::which("git")
            .map_err(|_| AppError::Runtime("Git executable is unavailable".into()))?;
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
        timeout(Duration::from_secs(120), async {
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
        .map_err(|_| AppError::Runtime("Git operation timed out".into()))?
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
    connection: &GitLabConnectionDto,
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
    refs: Option<&GitLabDiffRefsDto>,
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
        let mut value = serde_json::to_value(GitLabUserDto::from(self.user)).ok()?;
        let object = value.as_object_mut()?;
        object.insert("reviewState".into(), Value::String(self.state));
        if let Some(created_at) = self.created_at {
            object.insert("reviewRequestedAt".into(), Value::String(created_at));
        }
        Some(value)
    }
}

impl From<RemoteProjectUser> for GitLabUserDto {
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

impl From<RemoteLabel> for GitLabLabelDto {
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

impl From<RemoteAttachment> for GitLabAttachmentDto {
    fn from(value: RemoteAttachment) -> Self {
        Self {
            alt: value.alt,
            url: value.url,
            full_path: value.full_path,
            markdown: value.markdown,
        }
    }
}

impl From<RemoteMilestone> for GitLabMilestoneDto {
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
    fn into_dto(
        self,
        connection_id: &str,
        watched: &[GitLabWatchRuleDto],
    ) -> GitLabMergeRequestDto {
        let project_path = self
            .references
            .as_ref()
            .and_then(|value| value.full.rsplit_once('!').map(|value| value.0.to_owned()))
            .unwrap_or_else(|| project_path_from_web_url(&self.web_url));
        GitLabMergeRequestDto {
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
impl From<RemoteDiffRefs> for GitLabDiffRefsDto {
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
    fn into_dto(self, current: bool) -> GitLabDiffVersionSummaryDto {
        GitLabDiffVersionSummaryDto {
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

impl From<RemoteCommit> for GitLabCommitDto {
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

impl From<RemotePipeline> for GitLabPipelineDto {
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

impl From<RemoteJob> for GitLabJobDto {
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

impl From<RemoteAwardEmoji> for GitLabAwardEmojiDto {
    fn from(value: RemoteAwardEmoji) -> Self {
        Self {
            id: value.id.to_string(),
            name: value.name,
            user: value.user,
        }
    }
}
#[derive(Deserialize)]
struct RemoteProject {
    http_url_to_repo: String,
    ssh_url_to_repo: String,
}

#[derive(Deserialize)]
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

impl From<RemoteProjectSummary> for GitLabProjectDto {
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

impl From<RemoteBranch> for GitLabBranchDto {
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

fn approval_state_from_value(
    connection: &GitLabConnectionDto,
    value: &Value,
) -> GitLabApprovalStateDto {
    let approved_by = value
        .get("approved_by")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let user = entry.get("user")?;
            Some(GitLabApprovalUserDto {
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
    GitLabApprovalStateDto {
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

fn approval_rule_payload(input: &GitLabApprovalRuleInputDto, creating: bool) -> AppResult<Value> {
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

fn explicit_merge_request_list_path(query: &GitLabMergeRequestQueryDto) -> AppResult<String> {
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

fn page_info_from_headers(
    headers: &HeaderMap,
    query: &GitLabMergeRequestQueryDto,
) -> GitLabPageInfoDto {
    let parse_u32 = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u32>().ok())
    };
    GitLabPageInfoDto {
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
    mut items: Vec<GitLabMergeRequestDto>,
    query: &GitLabMergeRequestQueryDto,
) -> Vec<GitLabMergeRequestDto> {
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

fn web_data_store_identifier(id: &str) -> [u8; 16] {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("app.aiyou178.miaogit:gitlab-web:{id}").as_bytes(),
    )
    .into_bytes()
}

fn is_gitlab_sign_in_url(url: &Url) -> bool {
    let path = url.path().trim_end_matches('/');
    path.ends_with("/users/sign_in") || path.ends_with("/users/auth")
}

fn web_session_source_signed_out(connection: &GitLabConnectionDto, url: &Url) -> bool {
    same_gitlab_instance(connection, url) && is_gitlab_sign_in_url(url)
}

fn is_gitlab_remember_cookie(name: &str) -> bool {
    name == "remember_user_token" || name.starts_with("remember_user_token_")
}

#[cfg(target_os = "macos")]
fn web_panel_layout(
    _app: &AppHandle,
    bounds: &GitLabWebPanelBoundsDto,
) -> AppResult<(LogicalPosition<f64>, LogicalSize<f64>)> {
    Ok((
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width, bounds.height),
    ))
}

#[cfg(not(target_os = "macos"))]
fn web_panel_layout(
    app: &AppHandle,
    bounds: &GitLabWebPanelBoundsDto,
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
    bounds: &GitLabWebPanelBoundsDto,
    content_offset_x: f64,
    content_offset_y: f64,
) -> LogicalPosition<f64> {
    LogicalPosition::new(
        bounds.x + content_offset_x.max(0.0),
        bounds.y + content_offset_y.max(0.0),
    )
}

fn validate_web_panel_bounds(
    bounds: GitLabWebPanelBoundsDto,
) -> AppResult<GitLabWebPanelBoundsDto> {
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

fn same_gitlab_instance(connection: &GitLabConnectionDto, target: &Url) -> bool {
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
    connections: impl IntoIterator<Item = GitLabConnectionDto>,
    target: &Url,
) -> Option<GitLabConnectionDto> {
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

fn gitlab_diff_navigation_script(connection: &GitLabConnectionDto) -> String {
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
    _connection: &GitLabConnectionDto,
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

fn gitlab_web_page_action_allowed(
    connection: &GitLabConnectionDto,
    current: &Url,
    target: &Url,
) -> bool {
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
    connection: &GitLabConnectionDto,
    saved_url: Option<&str>,
) -> AppResult<Url> {
    let fallback = Url::parse(&connection.base_url)?;
    let Some(saved_url) = saved_url else {
        return Ok(fallback);
    };
    let Ok(saved_url) = Url::parse(saved_url) else {
        return Ok(fallback);
    };
    Ok(if valid_web_panel_location(&saved_url) {
        saved_url
    } else {
        fallback
    })
}

fn valid_commit_reference(value: &str) -> bool {
    (7..=40).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_commit_url(connection: &GitLabConnectionDto, target: &Url) -> AppResult<(String, String)> {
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
    connection: &GitLabConnectionDto,
    target: &Url,
) -> Option<GitLabLocalDiffRequestDto> {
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
    if parse_commit_url(connection, target).is_err() {
        let (_, tail) = relative.split_once("/-/merge_requests/")?;
        let mut parts = tail.split('/');
        let iid = parts.next()?;
        if iid.parse::<i64>().ok().filter(|value| *value > 0).is_none() {
            return None;
        }
        if !matches!(parts.next(), Some("diffs" | "changes")) {
            return None;
        }
    }
    Some(GitLabLocalDiffRequestDto {
        request_id: Uuid::now_v7().to_string(),
        connection_id: connection_id.to_owned(),
        browser_connection_id: None,
        page_id: page_id.to_owned(),
        url: target.to_string(),
        version_id: target.query_pairs().find_map(|(key, value)| {
            (key == "diff_id" && !value.is_empty()).then(|| value.into_owned())
        }),
    })
}

fn native_local_diff_navigation_allowed(
    connection: &GitLabConnectionDto,
    current: Option<&Url>,
    explicitly_requested: bool,
) -> bool {
    explicitly_requested
        || current.is_some_and(|current| {
            valid_web_panel_location(current) && same_gitlab_instance(connection, current)
        })
}

fn local_diff_route_key(connection: &GitLabConnectionDto, target: &Url) -> Option<String> {
    local_diff_request("route-key", "route-key", connection, target)?;
    web_panel_diff_route_key(target)
}

fn web_panel_diff_route_key(target: &Url) -> Option<String> {
    let path = target.path();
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
    match (
        left.rsplit_once("/-/commit/"),
        right.rsplit_once("/-/commit/"),
    ) {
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

fn validate_repository_url(connection: &GitLabConnectionDto, value: &str) -> AppResult<()> {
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

fn validate_ssh_repository_url(connection: &GitLabConnectionDto, value: &str) -> AppResult<()> {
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

fn validated_avatar_url(connection: &GitLabConnectionDto, value: &str) -> AppResult<(Url, bool)> {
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

fn supported_image_media_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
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

fn prepare_comment_position(
    position: &mut Value,
    current: Option<&GitLabDiffRefsDto>,
) -> AppResult<()> {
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
    rule: &GitLabWatchRuleDto,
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

fn parse_merge_request_reference(
    connection: &GitLabConnectionDto,
    input: &str,
) -> AppResult<(String, i64)> {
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

fn parse_name_status(output: &[u8]) -> AppResult<Vec<GitLabDiffFileDto>> {
    let parts = output
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    let mut files = Vec::new();
    let mut index = 0;
    while index < parts.len() {
        let status = std::str::from_utf8(parts[index])
            .map_err(|_| AppError::Runtime("Git diff metadata is not UTF-8".into()))?;
        index += 1;
        if index >= parts.len() {
            return Err(AppError::Runtime("Git diff metadata is truncated".into()));
        }
        let first = std::str::from_utf8(parts[index])
            .map_err(|_| AppError::Runtime("Git path is not UTF-8".into()))?
            .to_owned();
        index += 1;
        let (old_path, new_path) = if status.starts_with('R') || status.starts_with('C') {
            if index >= parts.len() {
                return Err(AppError::Runtime("Git rename metadata is truncated".into()));
            }
            let second = std::str::from_utf8(parts[index])
                .map_err(|_| AppError::Runtime("Git path is not UTF-8".into()))?
                .to_owned();
            index += 1;
            (first, second)
        } else {
            (first.clone(), first)
        };
        files.push(GitLabDiffFileDto {
            old_path,
            new_path,
            change_kind: match status.as_bytes().first().copied() {
                Some(b'A') => "added",
                Some(b'D') => "deleted",
                Some(b'R') => "renamed",
                Some(b'C') => "copied",
                _ => "modified",
            }
            .into(),
            additions: None,
            deletions: None,
            binary: false,
            too_large: false,
            patch: None,
        });
    }
    Ok(files)
}

fn apply_numstat(files: &mut [GitLabDiffFileDto], output: &[u8]) -> AppResult<()> {
    let file_indexes = files
        .iter()
        .enumerate()
        .flat_map(|(index, file)| {
            [
                (file.new_path.clone(), index),
                (file.old_path.clone(), index),
            ]
        })
        .collect::<HashMap<_, _>>();
    let mut records = output.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(3, |byte| *byte == b'\t');
        let additions = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat additions are missing".into()))?;
        let deletions = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat deletions are missing".into()))?;
        let inline_path = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat path is missing".into()))?;
        let path = if inline_path.is_empty() {
            records
                .next()
                .ok_or_else(|| AppError::Runtime("Git rename source path is missing".into()))?;
            records
                .next()
                .ok_or_else(|| AppError::Runtime("Git rename target path is missing".into()))?
        } else {
            inline_path
        };
        let path = std::str::from_utf8(path)
            .map_err(|_| AppError::Runtime("Git numstat path is not UTF-8".into()))?;
        if let Some(index) = file_indexes.get(path).copied() {
            let binary = additions == b"-" || deletions == b"-";
            files[index].binary = binary;
            files[index].additions = parse_numstat_count(additions)?;
            files[index].deletions = parse_numstat_count(deletions)?;
        }
    }
    Ok(())
}

fn parse_numstat_count(value: &[u8]) -> AppResult<Option<i64>> {
    if value == b"-" {
        return Ok(None);
    }
    std::str::from_utf8(value)
        .map_err(|_| AppError::Runtime("Git numstat count is not UTF-8".into()))?
        .parse::<i64>()
        .map(Some)
        .map_err(|_| AppError::Runtime("Git numstat count is invalid".into()))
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
mod tests {
    use super::*;
    use crate::crypto::MemorySecretStore;
    use tokio::net::TcpListener;

    fn repository_commit_fixture() -> (GitLabService, tempfile::TempDir, GitLabConnectionDto) {
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let directory = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, directory.path()).unwrap();
        let connection = service
            .save_connection(GitLabConnectionInput {
                id: Some("commit-history".into()),
                display_name: "History".into(),
                base_url: "https://gitlab.example.test/root".into(),
                token: Some("fixture-token".into()),
                use_web_session: false,
                enabled: Some(true),
            })
            .unwrap();
        (service, directory, connection)
    }

    #[test]
    fn repository_commit_routes_preserve_instance_boundaries_and_fallback_identity() {
        let (_service, _directory, connection) = repository_commit_fixture();
        let address = "https://gitlab.example.test/root/nested/team/app/-/commit/abcdef1234567";
        let target = Url::parse(address).unwrap();
        assert_eq!(
            parse_commit_url(&connection, &target).unwrap(),
            ("nested/team/app".into(), "abcdef1234567".into())
        );
        assert!(local_diff_request(&connection.id, "main", &connection, &target).is_some());
        let bypass = Mutex::new(HashMap::from([(
            "panel".into(),
            WebPanelNavigationBypass {
                route_key: local_diff_route_key(&connection, &target).unwrap(),
            },
        )]));
        let changed_view = Url::parse(&format!("{address}/?view=parallel#file")).unwrap();
        assert!(take_web_panel_navigation_bypass(
            &bypass,
            "panel",
            &changed_view
        ));
        let canonical = Url::parse(
            &address.replace("abcdef1234567", &format!("abcdef1234567{}", "a".repeat(27))),
        )
        .unwrap();
        assert!(take_web_panel_navigation_bypass(
            &bypass, "panel", &canonical
        ));
        reconcile_committed_web_panel_navigation(
            &bypass,
            &Mutex::new(HashMap::new()),
            "panel",
            local_diff_route_key(&connection, &canonical).as_deref(),
        );
        assert!(take_web_panel_navigation_bypass(
            &bypass, "panel", &canonical
        ));
        let other_commit = Url::parse(&address.replace("abcdef1234567", "bbbbbbb")).unwrap();
        assert!(!take_web_panel_navigation_bypass(
            &bypass,
            "panel",
            &other_commit
        ));
        for invalid in [
            "https://evil.example/root/team/app/-/commit/abcdef1",
            "https://gitlab.example.test/rooted/team/app/-/commit/abcdef1",
            "https://user:secret@gitlab.example.test/root/team/app/-/commit/abcdef1",
            "https://gitlab.example.test/root/team/app/-/commit/HEAD",
            "https://gitlab.example.test/root/team/app/-/commit/abcdef1/notes",
            "https://gitlab.example.test/root/team/app/-/commits/main",
        ] {
            assert!(
                parse_commit_url(&connection, &Url::parse(invalid).unwrap()).is_err(),
                "{invalid}"
            );
            assert!(local_diff_request(
                &connection.id,
                "main",
                &connection,
                &Url::parse(invalid).unwrap()
            )
            .is_none());
        }
    }

    #[test]
    fn repository_commit_parent_uses_first_parent_and_ignores_the_message() {
        let parent = "a".repeat(40);
        let second = "b".repeat(40);
        assert_eq!(
            first_commit_parent(
                format!("tree {parent}\nparent {parent}\nparent {second}\n\nmessage").as_bytes()
            )
            .unwrap(),
            Some(parent.clone())
        );
        assert_eq!(
            first_commit_parent(format!("tree {parent}\n\nparent {second}").as_bytes()).unwrap(),
            None
        );
        assert!(first_commit_parent(b"tree test\nparent --unsafe\n\nmessage").is_err());
    }

    #[tokio::test]
    async fn repository_commit_local_diff_supports_root_merge_context_and_images() {
        let (service, _directory, connection) = repository_commit_fixture();
        let cache = service.cache_path(&connection.id, 42);
        std::fs::create_dir_all(&cache).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .current_dir(&cache)
                .args([
                    "-c",
                    "user.name=History fixture",
                    "-c",
                    "user.email=history@example.test",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8_lossy(&output.stdout).trim().to_owned()
        };
        git(&["init"]);
        std::fs::write(cache.join("history.txt"), "old\n").unwrap();
        std::fs::write(cache.join("image.png"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
        git(&["add", "."]);
        git(&["commit", "-m", "Root"]);
        let root = git(&["rev-parse", "HEAD"]);
        let refs = service
            .local_commit_refs(&connection, 42, &root)
            .await
            .unwrap();
        assert_eq!(refs.base_sha, "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
        let files = service
            .local_diff_files(&connection, 42, &refs, false)
            .await
            .unwrap();
        assert_eq!(files.len(), 2);
        assert!(files.iter().all(|file| file.change_kind == "added"));
        let image = service
            .commit_file_blob(&connection.id, 42, &root, "image.png", "new")
            .await
            .unwrap();
        assert_eq!(image.media_type, "image/png");
        std::fs::write(cache.join("history.txt"), "new\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-m", "Second"]);
        let second = git(&["rev-parse", "HEAD"]);
        let tree = git(&["rev-parse", "HEAD^{tree}"]);
        let merge = git(&[
            "commit-tree",
            &tree,
            "-p",
            &root,
            "-p",
            &second,
            "-m",
            "Merge",
        ]);
        let refs = service
            .local_commit_refs(&connection, 42, &merge)
            .await
            .unwrap();
        assert_eq!(refs.base_sha, root);
        let patch = service
            .commit_file_patch(
                &connection.id,
                42,
                &merge,
                "history.txt",
                "history.txt",
                Some(23),
                false,
            )
            .await
            .unwrap();
        assert!(patch.contains("-old\n+new"));
        assert!(service
            .commit_file_patch(
                &connection.id,
                42,
                &merge,
                "../secret",
                "history.txt",
                None,
                false
            )
            .await
            .is_err());
        assert!(service
            .commit_file_patch(
                &connection.id,
                42,
                "--unsafe",
                "history.txt",
                "history.txt",
                None,
                false
            )
            .await
            .is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn webview_native_url_handles_unloaded_and_loaded_pages() {
        use objc2_foundation::{NSString, NSURL};

        // A newly created or failed WKWebView can return nil. Hiding it must
        // skip URL persistence, not panic inside the native event loop.
        assert!(parse_webview_native_url(None).is_err());

        let address =
            "https://gitlab.example.com/group/project/-/merge_requests/7?view=parallel#note_42";
        let native = NSURL::URLWithString(&NSString::from_str(address)).unwrap();
        assert_eq!(
            parse_webview_native_url(Some(&native)).unwrap().as_str(),
            address
        );
    }

    #[tokio::test]
    async fn retries_one_failed_gitlab_get_transport() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0_u8; 4096];
                let size = stream.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..size]);
                assert!(request.starts_with("GET /api/v4/projects/2/merge_requests/848/commits "));
                assert!(request
                    .to_ascii_lowercase()
                    .contains("private-token: test-token"));
                if attempt == 0 {
                    // Close before response headers to simulate the transport
                    // failure seen while opening a local diff.
                    continue;
                }
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]").await.unwrap();
            }
        });
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .secrets
            .set(&token_account("retry-test"), "test-token")
            .unwrap();
        let connection = GitLabConnectionDto {
            id: "retry-test".into(),
            display_name: "Retry test".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let response = service
            .request(
                &connection,
                Method::GET,
                "projects/2/merge_requests/848/commits",
                None,
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.json::<Vec<Value>>().await.unwrap(),
            Vec::<Value>::new()
        );
        timeout(Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn git_fetch_recovers_from_network_failures_but_bounds_retries_and_rejects_bad_auth() {
        for (failure, attempts, recovers) in [
            (None, 2, true),
            (Some("503 Service Unavailable"), 2, true),
            (Some("503 Service Unavailable"), 3, false),
            (Some("403 Forbidden"), 1, false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let db = Database::in_memory().unwrap();
            let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
            let cache = tempfile::tempdir().unwrap();
            let service = GitLabService::new(db, secrets, cache.path()).unwrap();
            service
                .secrets
                .set(&token_account("git-retry"), "test-token")
                .unwrap();
            let connection = GitLabConnectionDto {
                id: "git-retry".into(),
                display_name: "Git retry".into(),
                base_url: format!("http://{address}/"),
                api_base_url: format!("http://{address}/api/v4/"),
                normalized_origin: format!("http://{address}"),
                remote_user_id: None,
                remote_username: None,
                auth_state: "ready".into(),
                enabled: true,
                has_token: true,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            };
            service
                .git_output(cache.path(), &connection, ["init", "--bare"])
                .await
                .unwrap();
            // Let real Git generate the empty repository advertisement. The
            // fixture only controls HTTP availability, not the fetch result.
            let mut advertisement = b"001e# service=git-upload-pack\n0000".to_vec();
            advertisement.extend(
                service
                    .git_output(
                        cache.path(),
                        &connection,
                        ["upload-pack", "--stateless-rpc", "--advertise-refs", "."],
                    )
                    .await
                    .unwrap(),
            );
            let server = tokio::spawn(async move {
                for attempt in 0..attempts {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut request = Vec::new();
                    while !request.ends_with(b"\r\n\r\n") {
                        let mut chunk = [0_u8; 4096];
                        let size = stream.read(&mut chunk).await.unwrap();
                        assert!(size > 0);
                        request.extend_from_slice(&chunk[..size]);
                        assert!(request.len() <= 16 * 1024);
                    }
                    let request = String::from_utf8(request).unwrap();
                    assert!(request
                        .starts_with("GET /repository.git/info/refs?service=git-upload-pack "));
                    let authorization = request
                        .lines()
                        .find_map(|line| {
                            line.split_once(':')
                                .filter(|(name, _)| name.eq_ignore_ascii_case("authorization"))
                        })
                        .unwrap()
                        .1
                        .trim()
                        .strip_prefix("Basic ")
                        .unwrap();
                    assert_eq!(
                        STANDARD.decode(authorization).unwrap(),
                        b"oauth2:test-token"
                    );
                    if !recovers || attempt + 1 < attempts {
                        if let Some(status) = failure {
                            stream
                                .write_all(
                                    format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                        .as_bytes(),
                                )
                                .await
                                .unwrap();
                        }
                        continue;
                    }
                    stream
                        .write_all(
                            format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-git-upload-pack-advertisement\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", advertisement.len())
                                .as_bytes(),
                        )
                        .await
                        .unwrap();
                    stream.write_all(&advertisement).await.unwrap();
                }
            });
            let repository_url = format!("http://{address}/repository.git");
            let result = timeout(
                Duration::from_secs(10),
                service.git_output(
                    cache.path(),
                    &connection,
                    ["fetch", &repository_url, "+refs/heads/*:refs/miaogit/*"],
                ),
            )
            .await
            .unwrap();
            if recovers {
                assert!(result.is_ok(), "{result:?}");
            } else {
                let message = result.unwrap_err().to_string();
                if failure == Some("403 Forbidden") {
                    assert!(message.contains("read_repository"), "{message}");
                } else {
                    assert!(message.contains("HTTPS connection"), "{message}");
                    assert!(!message.contains("read_repository"), "{message}");
                }
                assert!(!message.contains("test-token"));
            }
            timeout(Duration::from_secs(2), server)
                .await
                .unwrap()
                .unwrap();
        }
    }

    #[tokio::test]
    async fn selected_commit_comments_and_drafts_keep_parent_refs() {
        for draft in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                for _ in 0..6 {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut bytes = Vec::new();
                    loop {
                        let mut chunk = [0u8; 8192];
                        let n = stream.read(&mut chunk).await.unwrap();
                        assert!(n > 0);
                        bytes.extend_from_slice(&chunk[..n]);
                        let text = String::from_utf8_lossy(&bytes);
                        if let Some((headers, body)) = text.split_once("\r\n\r\n") {
                            let length = headers
                                .lines()
                                .find_map(|line| {
                                    line.to_ascii_lowercase()
                                        .strip_prefix("content-length: ")
                                        .and_then(|v| v.parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            if body.len() >= length {
                                break;
                            }
                        }
                    }
                    let request = String::from_utf8(bytes).unwrap();
                    let body = if request.starts_with("POST ") {
                        assert!(request.starts_with(&format!("POST /api/v4/projects/52/merge_requests/1/{} ", if draft { "draft_notes" } else { "discussions" })));
                        let payload: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
                        assert_eq!(payload["commit_id"], "b".repeat(40));
                        assert_eq!(payload["position"]["base_sha"], "a".repeat(40));
                        assert_eq!(payload["position"]["start_sha"], "a".repeat(40));
                        assert_eq!(payload["position"]["head_sha"], "b".repeat(40));
                        assert_eq!(payload["position"]["new_line"], 2);
                        json!({"id":"discussion-1","notes":[{"id":1,"body":"commit feedback","position":payload["position"]}]})
                    } else if request.contains("/versions?") {
                        json!([{"id":1,"base_commit_sha":"c".repeat(40),"start_commit_sha":"c".repeat(40),"head_commit_sha":"d".repeat(40)}])
                    } else if request.contains("/commits?") {
                        json!([{"id":"b".repeat(40),"short_id":"bbbbbbbb","parent_ids":["a".repeat(40)],"title":"Selected commit","author_name":"test","author_email":"test@example.test","authored_date":"","committer_name":"test","committer_email":"test@example.test","committed_date":""}])
                    } else if request.contains("/participants?") || request.contains("/reviewers ") {
                        json!([])
                    } else {
                        assert!(request.starts_with("GET /api/v4/projects/52/merge_requests/1?"));
                        json!({"id":1,"iid":1,"target_project_id":52,"title":"MR","state":"opened","source_branch":"feature","target_branch":"main","author":{},"web_url":"http://example.test/mr/1","created_at":"2026-09-14T00:00:00Z","updated_at":"2026-09-14T00:00:00Z","diff_refs":{"base_sha":"c".repeat(40),"start_sha":"c".repeat(40),"head_sha":"d".repeat(40)}})
                    }.to_string();
                    stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
                }
            });
            let db = Database::in_memory().unwrap();
            let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
            let cache = tempfile::tempdir().unwrap();
            let service = GitLabService::new(db, secrets, cache.path()).unwrap();
            service
                .db
                .gitlab_connection_upsert(&GitLabConnectionDto {
                    id: "commit-test".into(),
                    display_name: "Commit test".into(),
                    base_url: format!("http://{address}/"),
                    api_base_url: format!("http://{address}/api/v4/"),
                    normalized_origin: format!("http://{address}"),
                    remote_user_id: None,
                    remote_username: None,
                    auth_state: "ready".into(),
                    enabled: true,
                    has_token: true,
                    last_tested_at: None,
                    last_success_at: None,
                    last_error_code: None,
                    created_at: String::new(),
                    updated_at: String::new(),
                })
                .unwrap();
            service
                .secrets
                .set(&token_account("commit-test"), "test-token")
                .unwrap();
            service.create_comment(GitLabCommentInput {
                connection_id: "commit-test".into(), project_id: "52".into(), merge_request_iid: "1".into(), body: "commit feedback".into(),
                parent_discussion_id: None, commit_sha: Some("b".repeat(40)), draft: Some(draft),
                position: Some(json!({"position_type":"text","base_sha":"a".repeat(40),"start_sha":"a".repeat(40),"head_sha":"b".repeat(40),"old_path":"file.rs","new_path":"file.rs","new_line":2})),
            }).await.unwrap();
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn deletes_merge_request_through_the_documented_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = vec![0_u8; 4096];
            let size = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..size]);
            assert!(request.starts_with("DELETE /api/v4/projects/52/merge_requests/9 "));
            assert!(request
                .to_ascii_lowercase()
                .contains("private-token: test-token"));
            stream
                .write_all(
                    b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .db
            .gitlab_connection_upsert(&GitLabConnectionDto {
                id: "delete-test".into(),
                display_name: "Delete test".into(),
                base_url: format!("http://{address}/"),
                api_base_url: format!("http://{address}/api/v4/"),
                normalized_origin: format!("http://{address}"),
                remote_user_id: None,
                remote_username: None,
                auth_state: "ready".into(),
                enabled: true,
                has_token: true,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();
        service
            .secrets
            .set(&token_account("delete-test"), "test-token")
            .unwrap();

        service
            .delete_merge_request("delete-test", 52, 9)
            .await
            .unwrap();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn creates_merge_request_approval_rule_with_documented_payload() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for step in 0..4 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = vec![0_u8; 8192];
                let size = stream.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..size]);
                let (status, body) = match step {
                    0 => {
                        assert!(request.starts_with(
                            "POST /api/v4/projects/52/merge_requests/1/approval_rules "
                        ));
                        assert!(request.contains("\"name\":\"Parity rule\""));
                        assert!(request.contains("\"approvals_required\":2"));
                        assert!(request.contains("\"user_ids\":[14]"));
                        (
                            "201 Created",
                            r#"{"id":91,"name":"Parity rule","rule_type":"regular","approvals_required":2}"#,
                        )
                    }
                    1 => {
                        assert!(request.starts_with("GET /api/v4/user "));
                        (
                            "200 OK",
                            r#"{"id":14,"name":"Review User","username":"reviewer","state":"active","avatar_url":null,"web_url":"http://gitlab.test/reviewer"}"#,
                        )
                    }
                    2 => {
                        assert!(request
                            .starts_with("GET /api/v4/projects/52/merge_requests/1/approvals "));
                        (
                            "200 OK",
                            r#"{"approved":false,"approvals_required":2,"approvals_left":2,"approved_by":[]}"#,
                        )
                    }
                    _ => {
                        assert!(request.starts_with(
                            "GET /api/v4/projects/52/merge_requests/1/approval_state "
                        ));
                        (
                            "200 OK",
                            r#"{"rules":[{"id":91,"name":"Parity rule","rule_type":"regular","approvals_required":2,"users":[],"groups":[]}]}"#,
                        )
                    }
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .db
            .gitlab_connection_upsert(&GitLabConnectionDto {
                id: "approval-rule-test".into(),
                display_name: "Approval rule test".into(),
                base_url: format!("http://{address}/"),
                api_base_url: format!("http://{address}/api/v4/"),
                normalized_origin: format!("http://{address}"),
                remote_user_id: Some("14".into()),
                remote_username: Some("reviewer".into()),
                auth_state: "ready".into(),
                enabled: true,
                has_token: true,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();
        service
            .secrets
            .set(&token_account("approval-rule-test"), "test-token")
            .unwrap();

        let state = service
            .create_approval_rule(&GitLabApprovalRuleInputDto {
                connection_id: "approval-rule-test".into(),
                project_id: "52".into(),
                merge_request_iid: "1".into(),
                rule_id: None,
                name: "Parity rule".into(),
                approvals_required: 2,
                user_ids: vec!["14".into()],
                group_ids: vec![],
                remove_hidden_groups: None,
            })
            .await
            .unwrap();
        assert!(state.rules_supported);
        assert_eq!(state.rules.as_array().unwrap().len(), 1);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn downloads_job_artifacts_to_the_authorized_destination() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = vec![0_u8; 4096];
            let size = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..size]);
            assert!(request.starts_with("GET /api/v4/projects/52/jobs/9/artifacts "));
            assert!(request
                .to_ascii_lowercase()
                .contains("private-token: test-token"));
            let body = b"PK\x03\x04test-artifact";
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            stream.write_all(body).await.unwrap();
        });
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .db
            .gitlab_connection_upsert(&GitLabConnectionDto {
                id: "artifact-test".into(),
                display_name: "Artifact test".into(),
                base_url: format!("http://{address}/"),
                api_base_url: format!("http://{address}/api/v4/"),
                normalized_origin: format!("http://{address}"),
                remote_user_id: None,
                remote_username: None,
                auth_state: "ready".into(),
                enabled: true,
                has_token: true,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();
        service
            .secrets
            .set(&token_account("artifact-test"), "test-token")
            .unwrap();
        let destination = cache.path().join("artifacts.zip");
        service
            .download_job_artifacts(GitLabArtifactDownloadInput {
                connection_id: "artifact-test".into(),
                project_id: "52".into(),
                job_id: "9".into(),
                destination: destination.to_string_lossy().into_owned(),
            })
            .await
            .unwrap();
        server.await.unwrap();
        assert_eq!(
            std::fs::read(destination).unwrap(),
            b"PK\x03\x04test-artifact"
        );
    }

    #[test]
    fn web_panel_accepts_saved_connections_without_exporting_api_tokens() {
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets.clone(), cache.path()).unwrap();
        for (id, token) in [
            ("web-preview", None),
            ("token-preview", Some("native-token".to_owned())),
        ] {
            let saved = service
                .save_connection(GitLabConnectionInput {
                    id: Some(id.into()),
                    display_name: "GitLab".into(),
                    base_url: "https://gitlab.example.com".into(),
                    use_web_session: token.is_none(),
                    token,
                    enabled: Some(true),
                })
                .unwrap();
            let connection = service.web_panel_connection(&saved.id).unwrap();
            assert_eq!(connection.auth_state, "unverified");
            assert_eq!(connection.has_token, id == "token-preview");
        }
        assert_eq!(
            secrets
                .get(&token_account("token-preview"))
                .unwrap()
                .as_ref()
                .map(|value| value.as_str()),
            Some("native-token")
        );
    }

    #[test]
    fn switching_to_web_login_removes_the_access_token() {
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets.clone(), cache.path()).unwrap();
        let connection = service
            .save_connection(GitLabConnectionInput {
                id: Some("web-login-test".into()),
                display_name: "Web login test".into(),
                base_url: "https://gitlab.example.com".into(),
                token: Some("test-token".into()),
                use_web_session: false,
                enabled: Some(true),
            })
            .unwrap();
        assert!(connection.has_token);

        let connection = service
            .save_connection(GitLabConnectionInput {
                id: Some("web-login-test".into()),
                display_name: "Web login test".into(),
                base_url: "https://gitlab.example.com".into(),
                token: None,
                use_web_session: true,
                enabled: Some(true),
            })
            .unwrap();

        assert!(!connection.has_token);
        assert_eq!(connection.auth_state, "unverified");
        assert!(secrets
            .get(&token_account("web-login-test"))
            .unwrap()
            .is_none());
    }

    fn watch_rule(scope_kind: &str, remote_scope_id: Option<&str>) -> GitLabWatchRuleDto {
        GitLabWatchRuleDto {
            id: format!("test:{scope_kind}"),
            connection_id: "test".into(),
            scope_kind: scope_kind.into(),
            remote_scope_id: remote_scope_id.map(str::to_owned),
            scope_label: None,
            enabled: true,
            baseline_state: "active".into(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn builds_all_accessible_and_project_notification_queries() {
        assert_eq!(
            notification_poll_path(&watch_rule("all_accessible", None), 2, None).unwrap(),
            "merge_requests?scope=all&state=opened&order_by=updated_at&sort=desc&per_page=100&page=2"
        );
        assert_eq!(
            notification_poll_path(&watch_rule("project", Some("42")), 3, None).unwrap(),
            "projects/42/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=100&page=3"
        );
        assert!(notification_poll_path(&watch_rule("project", None), 1, None).is_err());
    }

    #[test]
    fn builds_incremental_all_state_merge_request_query() {
        assert_eq!(
            merge_request_list_path(1, Some("2026-08-26T08:30:00+08:00")),
            "merge_requests?scope=all&state=all&updated_after=2026-08-26T08%3A30%3A00%2B08%3A00&order_by=updated_at&sort=asc&per_page=100&page=1"
        );
        assert_eq!(
            normalize_gitlab_timestamp("2026-08-26 08:30:00"),
            "2026-08-26T08:29:58Z"
        );
        assert_eq!(
            normalize_gitlab_timestamp("2026-08-26T08:30:00+08:00"),
            "2026-08-26T08:29:58+08:00"
        );
        assert_eq!(
            recent_merge_request_sync_floor(
                DateTime::parse_from_rfc3339("2026-08-26T08:30:00Z")
                    .unwrap()
                    .with_timezone(&Utc)
            ),
            "2026-08-12T08:30:00Z"
        );
    }

    #[test]
    fn builds_explicit_filtered_merge_request_query_without_an_internal_page_cap() {
        let query = GitLabMergeRequestQueryDto {
            state: Some("opened".into()),
            draft: Some(false),
            scope: Some("reviews_for_me".into()),
            search: Some("runtime".into()),
            search_in: Some(vec!["title".into(), "description".into()]),
            author_username: Some("reviewer".into()),
            labels: Some(vec!["backend".into(), "priority::high".into()]),
            target_branch: Some("master".into()),
            order_by: Some("updated_at".into()),
            sort: Some("desc".into()),
            page: Some(27),
            per_page: Some(100),
            ..Default::default()
        };
        let path = explicit_merge_request_list_path(&query).unwrap();
        assert!(path.starts_with("merge_requests?"));
        assert!(path.contains("state=opened"));
        assert!(path.contains("draft=false"));
        assert!(path.contains("scope=reviews_for_me"));
        assert!(path.contains("search=runtime"));
        assert!(path.contains("in=title%2Cdescription"));
        assert!(path.contains("author_username=reviewer"));
        assert!(path.contains("labels=backend%2Cpriority%3A%3Ahigh"));
        assert!(path.contains("target_branch=master"));
        assert!(path.contains("page=27"));
        assert!(path.contains("per_page=100"));
    }

    #[test]
    fn extracts_only_valid_outbox_markers() {
        let id = Uuid::now_v7().to_string();
        assert_eq!(
            outbox_marker_id(&format!("comment\n\n<!-- miaogit-comment:{id} -->")),
            Some(id)
        );
        assert_eq!(
            outbox_marker_id("<!-- miaogit-comment:not-a-uuid -->"),
            None
        );
        assert_eq!(outbox_marker_id("ordinary comment"), None);
    }

    #[test]
    fn normalizes_instance_paths_without_credentials() {
        let (base, api, origin) =
            normalize_instance_url("https://gitlab.example.test/root/").unwrap();
        assert_eq!(base, "https://gitlab.example.test/root");
        assert_eq!(api, "https://gitlab.example.test/root/api/v4/");
        assert_eq!(origin, "https://gitlab.example.test");
        assert!(normalize_instance_url("http://gitlab.example.test").is_err());
        assert!(normalize_instance_url("https://token@gitlab.example.test").is_err());
    }

    #[test]
    fn parses_nul_delimited_renames() {
        let files = parse_name_status(b"M\0src/main.rs\0R100\0old.rs\0new.rs\0").unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[1].old_path, "old.rs");
        assert_eq!(files[1].new_path, "new.rs");
    }

    #[test]
    fn applies_numstat_counts_for_regular_renamed_and_binary_files() {
        let mut files =
            parse_name_status(b"M\0src/main.rs\0R100\0old.rs\0new.rs\0M\0assets/photo.png\0")
                .unwrap();
        apply_numstat(
            &mut files,
            b"8\t27\tsrc/main.rs\0\
              55\t36\t\0old.rs\0new.rs\0\
              -\t-\tassets/photo.png\0",
        )
        .unwrap();

        assert_eq!(
            (files[0].additions, files[0].deletions),
            (Some(8), Some(27))
        );
        assert_eq!(
            (files[1].additions, files[1].deletions),
            (Some(55), Some(36))
        );
        assert!(files[2].binary);
        assert_eq!((files[2].additions, files[2].deletions), (None, None));
    }

    #[test]
    fn detects_only_supported_raster_preview_formats() {
        assert_eq!(
            supported_image_media_type(b"\x89PNG\r\n\x1a\nrest"),
            Some("image/png")
        );
        assert_eq!(
            supported_image_media_type(b"\xff\xd8\xffrest"),
            Some("image/jpeg")
        );
        assert_eq!(supported_image_media_type(b"GIF89arest"), Some("image/gif"));
        assert_eq!(
            supported_image_media_type(b"RIFF\x00\x00\x00\x00WEBPrest"),
            Some("image/webp")
        );
        assert_eq!(supported_image_media_type(b"<svg onload='alert(1)'>"), None);
        assert_eq!(supported_image_media_type(b"plain text"), None);
    }

    #[test]
    fn rejects_inline_comments_pinned_to_an_old_version() {
        let current = GitLabDiffRefsDto {
            base_sha: "a".repeat(40),
            start_sha: "a".repeat(40),
            head_sha: "b".repeat(40),
        };
        let mut stale = serde_json::json!({
            "position_type": "text",
            "base_sha": "a".repeat(40), "start_sha": "a".repeat(40),
            "head_sha": "c".repeat(40), "old_path": "src/main.rs",
            "new_path": "src/main.rs", "new_line": 10
        });
        assert!(prepare_comment_position(&mut stale, Some(&current)).is_err());
    }

    #[test]
    fn accepts_inline_comments_on_unchanged_lines_with_both_coordinates() {
        let current = GitLabDiffRefsDto {
            base_sha: "a".repeat(40),
            start_sha: "a".repeat(40),
            head_sha: "b".repeat(40),
        };
        let mut position = serde_json::json!({
            "position_type": "text",
            "base_sha": current.base_sha,
            "start_sha": current.start_sha,
            "head_sha": current.head_sha,
            "old_path": "doc/role_related_permissions.md",
            "new_path": "doc/role_related_permissions.md",
            "old_line": 37,
            "new_line": 33
        });

        assert!(prepare_comment_position(&mut position, Some(&current)).is_ok());
    }

    #[test]
    fn prepares_old_side_and_multiline_comment_positions() {
        let current = GitLabDiffRefsDto {
            base_sha: "a".repeat(40),
            start_sha: "a".repeat(40),
            head_sha: "b".repeat(40),
        };
        let mut old = serde_json::json!({
            "position_type": "text",
            "base_sha": current.base_sha,
            "start_sha": current.start_sha,
            "head_sha": current.head_sha,
            "old_path": "src/main.rs",
            "new_path": "src/main.rs",
            "old_line": 8
        });
        assert!(prepare_comment_position(&mut old, Some(&current)).is_ok());

        let mut range = serde_json::json!({
            "position_type": "text",
            "base_sha": current.base_sha,
            "start_sha": current.start_sha,
            "head_sha": current.head_sha,
            "old_path": "src/main.rs",
            "new_path": "src/main.rs",
            "new_line": 12,
            "line_range": {
                "start": { "type": "new", "new_line": 10 },
                "end": { "type": "new", "new_line": 12 }
            }
        });
        prepare_comment_position(&mut range, Some(&current)).unwrap();
        assert_eq!(
            range["line_range"]["start"]["line_code"],
            Value::String(diff_line_code("src/main.rs", None, Some(10)))
        );
        assert_eq!(
            range["line_range"]["end"]["line_code"],
            Value::String(diff_line_code("src/main.rs", None, Some(12)))
        );
    }

    #[test]
    fn validates_requested_diff_context() {
        assert_eq!(validate_diff_context_lines(None).unwrap(), 3);
        assert_eq!(validate_diff_context_lines(Some(23)).unwrap(), 23);
        assert!(validate_diff_context_lines(Some(MAX_DIFF_CONTEXT_LINES + 1)).is_err());
    }

    #[test]
    fn validates_and_deduplicates_assignee_ids() {
        assert_eq!(validated_assignee_ids(&[]).unwrap(), Vec::<i64>::new());
        assert_eq!(
            validated_assignee_ids(&["2".into(), "14".into(), "2".into()]).unwrap(),
            vec![2, 14]
        );
        assert!(validated_assignee_ids(&["0".into()]).is_err());
        assert!(validated_assignee_ids(&["not-an-id".into()]).is_err());
        assert!(validated_assignee_ids(&vec!["1".into(); 101]).is_err());
    }

    #[test]
    fn restricts_avatar_fetches_to_the_instance_and_gravatar() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test".into(),
            api_base_url: "https://gitlab.example.test/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let (_, authenticated) = validated_avatar_url(
            &connection,
            "https://gitlab.example.test/uploads/avatar.png",
        )
        .unwrap();
        assert!(authenticated);
        let (_, authenticated) = validated_avatar_url(
            &connection,
            "https://secure.gravatar.com/avatar/digest?s=80",
        )
        .unwrap();
        assert!(!authenticated);
        assert!(
            validated_avatar_url(&connection, "http://gitlab.example.test/avatar.png").is_err()
        );
        assert!(validated_avatar_url(&connection, "https://127.0.0.1/avatar.png").is_err());
        assert!(
            validated_avatar_url(&connection, "https://gitlab.example.test.evil/avatar.png")
                .is_err()
        );
    }

    #[test]
    fn comment_digest_covers_context_and_canonicalizes_position_keys() {
        let refs = GitLabDiffRefsDto {
            base_sha: "a".repeat(40),
            start_sha: "a".repeat(40),
            head_sha: "b".repeat(40),
        };
        let first_position: Value = serde_json::from_str(
            r#"{"new_path":"src/main.rs","new_line":28,"position_type":"text"}"#,
        )
        .unwrap();
        let reordered_position: Value = serde_json::from_str(
            r#"{"position_type":"text","new_line":28,"new_path":"src/main.rs"}"#,
        )
        .unwrap();
        let first = comment_content_digest(
            "connection-1",
            42,
            7,
            None,
            "Please update this call.",
            Some(&first_position),
            Some(&refs),
        )
        .unwrap();
        let reordered = comment_content_digest(
            "connection-1",
            42,
            7,
            None,
            "Please update this call.",
            Some(&reordered_position),
            Some(&refs),
        )
        .unwrap();
        let reply = comment_content_digest(
            "connection-1",
            42,
            7,
            Some("discussion-1"),
            "Please update this call.",
            Some(&first_position),
            Some(&refs),
        )
        .unwrap();

        assert_eq!(first, reordered);
        assert_ne!(first, reply);
    }

    #[test]
    fn gitlab_status_errors_include_redacted_remote_detail() {
        let detail = redact_gitlab_error_detail(
            r#"{"message":"token glpat-secret cannot comment"}"#,
            "glpat-secret",
        );
        let error = status_error(StatusCode::FORBIDDEN, Some(&detail)).to_string();
        assert!(error.contains("GitLab token lacks the required permission (403)"));
        assert!(error.contains("[REDACTED] cannot comment"));
        assert!(!error.contains("glpat-secret"));
    }

    #[test]
    fn web_session_auth_failures_refresh_without_misclassifying_missing_resources() {
        assert!(web_session_status_may_need_refresh(
            StatusCode::UNAUTHORIZED
        ));
        assert!(web_session_status_may_need_refresh(StatusCode::FORBIDDEN));
        assert!(!web_session_status_may_need_refresh(StatusCode::NOT_FOUND));

        let forbidden = status_error_for_auth(
            StatusCode::FORBIDDEN,
            Some(r#"{"message":"insufficient access"}"#),
            true,
        )
        .to_string();
        assert!(forbidden.contains("web session lacks permission"));
        assert!(!forbidden.contains("expired"));

        let missing = status_error_for_auth(
            StatusCode::NOT_FOUND,
            Some(r#"{"message":"404 Project Not Found"}"#),
            true,
        )
        .to_string();
        assert!(missing.contains("resource was not found or is not visible"));
        assert!(!missing.contains("expired"));
    }

    #[test]
    fn web_session_writes_use_csrf_tokens_from_gitlab_pages() {
        assert!(!request_method_requires_csrf(&Method::GET));
        assert!(!request_method_requires_csrf(&Method::HEAD));
        assert!(request_method_requires_csrf(&Method::POST));
        assert!(request_method_requires_csrf(&Method::PUT));
        assert!(request_method_requires_csrf(&Method::DELETE));

        assert_eq!(
            gitlab_csrf_token_from_html(
                r#"<html><head><meta name="csrf-token" content="masked/token+="></head></html>"#,
            ),
            Some("masked/token+=".into())
        );
        assert_eq!(
            gitlab_csrf_token_from_html(
                r#"<meta CONTENT='second-token' data-extra='x' NAME='csrf-token'>"#,
            ),
            Some("second-token".into())
        );
        assert_eq!(
            gitlab_csrf_token_from_html(r#"<meta name="description" content="csrf-token">"#),
            None
        );
    }

    #[test]
    fn repository_authentication_and_fetch_errors() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test/root".into(),
            api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: false,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let web = GitLabAuthentication::WebSession(Zeroizing::new("session-secret".into()));
        let token = GitLabAuthentication::Token(Zeroizing::new("token-secret".into()));

        assert_eq!(
            web.git_repository_transport(),
            GitRepositoryTransport::SystemSsh
        );
        assert!(web.git_http_extra_header().is_none());
        assert_eq!(
            token.git_repository_transport(),
            GitRepositoryTransport::TokenHttps
        );
        assert!(token
            .git_http_extra_header()
            .is_some_and(|header| header.starts_with("Authorization: Basic ")));
        assert!(validate_ssh_repository_url(
            &connection,
            "git@gitlab.example.test:team/miaogit.git"
        )
        .is_ok());
        assert!(validate_ssh_repository_url(
            &connection,
            "ssh://git@gitlab.example.test:2222/team/miaogit.git"
        )
        .is_ok());
        assert!(
            validate_ssh_repository_url(&connection, "git@evil.example.test:team/miaogit.git")
                .is_err()
        );

        let error = git_operation_error(
            &connection,
            GitRepositoryTransport::SystemSsh,
            &["fetch"],
            128,
            b"Permission denied (publickey): session-secret",
            "session-secret",
        )
        .to_string();
        assert!(error.contains("Configure an SSH key for git@gitlab.example.test"));
        assert!(error.contains("token-authenticated GitLab connection"));
        assert!(error.contains("read_repository"));
        assert!(error.contains("Permission denied (publickey): [REDACTED]"));
        assert!(!error.contains("session-secret"));

        for (stderr, expected, permission_error) in [
            (
                "fatal: unable to access 'https://gitlab.example.test/team/miaogit.git/': LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to gitlab.example.test:443",
                "HTTPS connection",
                false,
            ),
            (
                "fatal: unable to access repository: SSL_connect: certificate verify failed",
                "could not verify the HTTPS certificate",
                false,
            ),
            (
                "remote: HTTP Basic: Access denied\nfatal: Authentication failed",
                "read_repository",
                true,
            ),
            (
                "fatal: couldn't find remote ref refs/merge-requests/7/head",
                "Git could not fetch this repository over HTTPS",
                false,
            ),
        ] {
            let error = git_operation_error(
                &connection,
                GitRepositoryTransport::TokenHttps,
                &["fetch"],
                128,
                format!("{stderr}: token-secret").as_bytes(),
                "token-secret",
            )
            .to_string();
            assert!(error.contains(expected), "{error}");
            assert_eq!(error.contains("read_repository"), permission_error, "{error}");
            assert!(error.contains("[REDACTED]"));
            assert!(!error.contains("token-secret"));
        }
    }

    #[test]
    fn approval_state_identifies_the_authenticated_user() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test".into(),
            api_base_url: "https://gitlab.example.test/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: Some("9".into()),
            remote_username: Some("reviewer".into()),
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let state = approval_state_from_value(
            &connection,
            &json!({
                "approved": true,
                "approvals_required": 1,
                "approvals_left": 0,
                "approved_by": [{"approved_at":"2026-08-25T10:00:00Z","user":{"id":9,"name":"Review User","username":"reviewer","avatar_url":"https://gitlab.example/avatar.png"}}]
            }),
        );

        assert!(state.approved);
        assert!(state.user_has_approved);
        assert_eq!(state.approved_by[0].id, "9");
        assert_eq!(state.approved_by[0].username, "reviewer");
    }

    #[test]
    fn parses_same_instance_merge_request_references() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test/root".into(),
            api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        assert_eq!(
            parse_merge_request_reference(&connection, "team/miaogit!42").unwrap(),
            ("team/miaogit".into(), 42)
        );
        assert_eq!(
            parse_merge_request_reference(
                &connection,
                "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7"
            )
            .unwrap(),
            ("team/miaogit".into(), 7)
        );
        assert_eq!(
            parse_merge_request_reference(
                &connection,
                "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=19#file"
            )
            .unwrap(),
            ("team/miaogit".into(), 7)
        );
        assert!(parse_merge_request_reference(
            &connection,
            "https://evil.example/team/miaogit/-/merge_requests/7"
        )
        .is_err());
    }

    #[test]
    fn isolates_and_validates_embedded_gitlab_page_labels() {
        assert_eq!(
            web_panel_label("connection-1", "page-2"),
            "gitlab-panel-connection-1--page-2"
        );
        assert!(validate_web_page_id("main").is_ok());
        assert!(validate_web_page_id("page-019f_test").is_ok());
        assert!(validate_web_page_id("").is_err());
        assert!(validate_web_page_id("../main").is_err());
        assert!(validate_web_page_id(&"a".repeat(97)).is_err());
    }

    #[test]
    fn embedded_gitlab_script_opens_shift_clicks_in_new_pages() {
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("event.shiftKey"));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window.open(url.href, '_blank')"));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window.location.assign(url.href)"));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("event.metaKey || event.ctrlKey"));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("__miaogit_gitlab_page_shortcut="));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window !== window.top"));
        assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("current.origin !== base.origin"));
        assert!(
            GITLAB_DIFF_NAVIGATION_SCRIPT.contains("current.pathname.startsWith(`${basePath}/`)")
        );
    }

    #[test]
    fn recognizes_only_numbered_gitlab_page_shortcuts() {
        let first =
            Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=1")
                .unwrap();
        assert_eq!(gitlab_web_page_shortcut(&first), Some(1));
        let ninth =
            Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=9")
                .unwrap();
        assert_eq!(gitlab_web_page_shortcut(&ninth), Some(9));
        let zero =
            Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=0")
                .unwrap();
        assert_eq!(gitlab_web_page_shortcut(&zero), None);
        let ordinary = Url::parse("https://gitlab.example.test/team/miaogit#notes").unwrap();
        assert_eq!(gitlab_web_page_shortcut(&ordinary), None);
    }

    #[test]
    fn accepts_http_web_panel_reports_only_for_the_current_top_level_page() {
        let report = |location: &str| {
            let mut target = Url::parse(location)
                .unwrap_or_else(|_| Url::parse("https://gitlab.example.test/root/").unwrap());
            let encoded =
                url::form_urlencoded::byte_serialize(location.as_bytes()).collect::<String>();
            target.set_fragment(Some(&format!("__miaogit_gitlab_location={encoded}")));
            target
        };
        for location in [
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44&search=%E4%B8%AD+en#file-2",
            "https://docs.example.test/guide?page=2#usage",
            "http://localhost:8080/app/route?q=test#section",
            "https://gitlab.example.test/outside-saved-base/",
        ] {
            let current = Url::parse(location).unwrap();
            let marker = report(location);
            assert!(is_web_panel_location_report(&marker));
            assert_eq!(web_panel_reported_location(&marker, &current), Some(current));
            assert!(!valid_web_panel_location(&marker));
        }
        let current = Url::parse("https://docs.example.test/guide?page=2#usage").unwrap();
        let marker = report(current.as_str());
        for invalid in [
            "https://user:secret@gitlab.example.test/root/",
            "http://tauri.localhost/",
            "https://ipc.localhost/",
            "javascript:alert(1)",
            "data:text/html,hello",
            "file:///tmp/test.html",
            "not a url",
        ] {
            assert!(web_panel_reported_location(&report(invalid), &current).is_none());
        }
        let mut outside = marker.clone();
        outside.set_host(Some("evil.example")).unwrap();
        assert!(web_panel_reported_location(&outside, &current).is_none());
        assert!(web_panel_reported_location(
            &marker,
            &Url::parse("https://gitlab.example.test/root/").unwrap(),
        )
        .is_none());
        let mut forged_hash = current.clone();
        forged_hash.set_fragment(Some("forged"));
        assert!(web_panel_reported_location(&report(forged_hash.as_str()), &current).is_none());
        let mut ambiguous = marker;
        ambiguous.set_fragment(Some("__miaogit_gitlab_location=https%3A%2F%2Fdocs.example.test%2Fguide%3Fpage%3D2%23usage&extra=1"));
        assert!(web_panel_reported_location(&ambiguous, &current).is_none());
    }

    #[test]
    fn gitlab_detection_reports_require_exact_native_page_and_same_origin_https_base() {
        let current =
            Url::parse("https://code.example.test/gitlab/group/project/-/merge_requests/8#note_1")
                .unwrap();
        let carrier = |page: &Url, url: &str, base: &str| {
            let mut target = page.clone();
            let payload = json!({ "url": url, "baseUrl": base }).to_string();
            let fragment = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("__miaogit_gitlab_detected", &payload)
                .finish();
            target.set_fragment(Some(&fragment));
            target
        };
        let valid = carrier(
            &current,
            current.as_str(),
            "https://code.example.test/gitlab/",
        );
        assert_eq!(
            validated_gitlab_detection(&valid, &current)
                .unwrap()
                .as_str(),
            "https://code.example.test/gitlab/"
        );
        assert!(!valid_web_panel_location(&valid));
        for base in [
            "http://code.example.test/gitlab/",
            "https://other.example.test/gitlab/",
            "https://user:private@code.example.test/gitlab/",
            "https://code.example.test/not-gitlab/",
            "https://code.example.test/gitlab/?extra=1",
            "https://code.example.test/gitlab/#fragment",
        ] {
            assert!(
                validated_gitlab_detection(&carrier(&current, current.as_str(), base), &current)
                    .is_none(),
                "{base}"
            );
        }
        let other = Url::parse("https://code.example.test/gitlab/another").unwrap();
        assert!(validated_gitlab_detection(&valid, &other).is_none());
        assert!(validated_gitlab_detection(
            &carrier(
                &other,
                current.as_str(),
                "https://code.example.test/gitlab/"
            ),
            &current
        )
        .is_none());
        let sibling_prefix = Url::parse("https://code.example.test/gitlab-other/project").unwrap();
        assert!(validated_gitlab_detection(
            &carrier(
                &sibling_prefix,
                sibling_prefix.as_str(),
                "https://code.example.test/gitlab"
            ),
            &sibling_prefix
        )
        .is_none());
        let reserved = Url::parse("https://tauri.localhost/").unwrap();
        assert!(validated_gitlab_detection(
            &carrier(&reserved, reserved.as_str(), reserved.as_str()),
            &reserved
        )
        .is_none());
    }

    #[test]
    fn discovered_gitlab_sites_preserve_browser_profiles_existing_auth_and_cache_isolation() {
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db.clone(), secrets.clone(), cache.path()).unwrap();
        let site_a_lock = service.web_session_load_lock("browser-a");
        let site_b_lock = service.web_session_load_lock("browser-b");
        let _site_a_loading = site_a_lock.try_lock().unwrap();
        assert!(
            site_b_lock.try_lock().is_ok(),
            "credential refresh must not serialize unrelated sites"
        );
        for (id, base, token) in [
            ("browser-a", "https://original.example.test", None),
            ("browser-b", "https://second.example.test", None),
            (
                "saved-token",
                "https://token.example.test",
                Some("synthetic-native-token"),
            ),
        ] {
            service
                .save_connection(GitLabConnectionInput {
                    id: Some(id.into()),
                    display_name: id.into(),
                    base_url: base.into(),
                    use_web_session: token.is_none(),
                    token: token.map(str::to_owned),
                    enabled: Some(true),
                })
                .unwrap();
        }
        db.gitlab_web_panel_url_set("browser-a", "main", "https://code.example.test/gitlab/")
            .unwrap();
        service.web_session_auth_cache.lock().insert(
            "browser-a".into(),
            Zeroizing::new("synthetic-cookie".into()),
        );
        service
            .web_session_csrf_cache
            .lock()
            .insert("browser-a".into(), Zeroizing::new("synthetic-csrf".into()));
        let base = Url::parse("https://code.example.test/gitlab/").unwrap();
        let site = service
            .confirm_detected_site(&base, "browser-a", "browser-a")
            .unwrap();
        assert_eq!(
            site.id,
            discovered_gitlab_site_id("https://code.example.test/gitlab")
        );
        assert!(!site.enabled);
        assert!(!site.has_token);
        assert!(web_session_source_signed_out(
            &site,
            &Url::parse("https://code.example.test/gitlab/users/sign_in").unwrap()
        ));
        assert!(!web_session_source_signed_out(
            &site,
            &Url::parse("https://original.example.test/users/sign_in").unwrap()
        ));
        assert_eq!(
            db.gitlab_web_session_store_id(&site.id).unwrap(),
            "browser-a"
        );
        assert_eq!(
            db.gitlab_web_panel_url("browser-a", "main")
                .unwrap()
                .as_deref(),
            Some("https://code.example.test/gitlab/")
        );
        let duplicate = service
            .confirm_detected_site(&base, "browser-b", "browser-b")
            .unwrap();
        assert_eq!(site.id, duplicate.id);
        assert_eq!(
            db.gitlab_web_session_store_id(&site.id).unwrap(),
            "browser-a",
            "anonymous discovery in another profile must not replace existing auth"
        );
        let token_site = service
            .confirm_detected_site(
                &Url::parse("https://token.example.test/").unwrap(),
                "browser-a",
                "browser-a",
            )
            .unwrap();
        assert_eq!(token_site.id, "saved-token");
        assert_eq!(
            db.gitlab_web_session_store_id("saved-token").unwrap(),
            "saved-token"
        );
        assert!(service.get_connection("saved-token").unwrap().has_token);
        assert!(service
            .web_session_auth_cache
            .lock()
            .contains_key("browser-a"));
        assert!(service
            .web_session_csrf_cache
            .lock()
            .contains_key("browser-a"));
        assert!(!service.web_session_auth_cache.lock().contains_key(&site.id));
    }

    #[test]
    fn chooses_longest_gitlab_base_path_without_cross_site_diff_bypasses() {
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        for (id, base) in [
            ("root-site", "https://code.example.test"),
            ("nested-site", "https://code.example.test/gitlab"),
        ] {
            service
                .save_connection(GitLabConnectionInput {
                    id: Some(id.into()),
                    display_name: id.into(),
                    base_url: base.into(),
                    use_web_session: true,
                    token: None,
                    enabled: Some(true),
                })
                .unwrap();
        }
        let nested =
            Url::parse("https://code.example.test/gitlab/team/app/-/merge_requests/7/diffs")
                .unwrap();
        assert_eq!(service.site_for_url(&nested).unwrap().id, "nested-site");
        let other_prefix =
            Url::parse("https://code.example.test/gitlab-other/team/app/-/merge_requests/7/diffs")
                .unwrap();
        assert_eq!(service.site_for_url(&other_prefix).unwrap().id, "root-site");
        let foreign =
            Url::parse("https://other.example.test/gitlab/team/app/-/merge_requests/7/diffs")
                .unwrap();
        assert!(service.site_for_url(&foreign).is_none());
        let site = service.site_for_url(&nested).unwrap();
        let bypass = Mutex::new(HashMap::from([(
            "panel".into(),
            WebPanelNavigationBypass {
                route_key: local_diff_route_key(&site, &nested).unwrap(),
            },
        )]));
        assert!(!take_web_panel_navigation_bypass(
            &bypass, "panel", &foreign
        ));
        let intercepted = Mutex::new(HashMap::new());
        assert!(begin_web_panel_diff_interception(
            &intercepted,
            "panel",
            &nested
        ));
        assert!(begin_web_panel_diff_interception(
            &intercepted,
            "panel",
            &foreign
        ));
    }

    #[test]
    fn host_only_gitlab_cookies_are_not_shared_with_sibling_or_child_instances() {
        let mut cookie = WebSessionCookie {
            name: "_gitlab_session".into(),
            value: "synthetic".into(),
            domain: "gitlab.example.test".into(),
            path: "/gitlab".into(),
            secure: true,
        };
        let own = Url::parse("https://gitlab.example.test/gitlab/api/v4/user").unwrap();
        let child = Url::parse("https://child.gitlab.example.test/gitlab/api/v4/user").unwrap();
        assert!(web_session_cookie_matches(&cookie, &own));
        assert!(!web_session_cookie_matches(&cookie, &child));
        cookie.domain = ".gitlab.example.test".into();
        assert!(web_session_cookie_matches(&cookie, &child));
        cookie.domain.clear();
        assert!(!web_session_cookie_matches(&cookie, &own));
        assert!(!web_session_cookie_matches(&cookie, &child));
    }

    #[test]
    fn embedded_browser_accepts_arbitrary_http_sites_but_not_local_app_origins_or_credentials() {
        for allowed in [
            "https://example.com/",
            "http://example.com:8080/site?q=test#section",
            "http://localhost:3000/",
            "http://127.0.0.1:8080/",
            "http://[::1]:8080/",
        ] {
            assert!(
                valid_web_panel_location(&Url::parse(allowed).unwrap()),
                "{allowed}"
            );
        }
        for blocked in [
            "https://user@example.com/",
            "https://user:password@example.com/",
            "http://tauri.localhost/",
            "https://tauri.localhost./",
            "http://ipc.localhost/",
            "https://asset.localhost:9999/",
            "javascript:alert(1)",
            "data:text/html,hello",
            "file:///tmp/test.html",
            "mailto:test@example.com",
            "tauri://localhost/",
            "https://example.com/#__miaogit_gitlab_location=spoofed",
        ] {
            assert!(
                !valid_web_panel_location(&Url::parse(blocked).unwrap()),
                "{blocked}"
            );
        }
    }

    #[test]
    fn identifies_same_instance_local_diff_navigation() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test/root".into(),
            api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: false,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let current = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs#file",
        )
        .unwrap();
        let current = local_diff_request("test", "main", &connection, &current).unwrap();
        assert_eq!(current.connection_id, "test");
        assert_eq!(current.page_id, "main");
        assert_eq!(current.version_id, None);

        let historical = Url::parse(
            "https://gitlab.example.test/root/nested/team/miaogit/-/merge_requests/9/changes?diff_id=44&start_sha=abc",
        )
        .unwrap();
        assert_eq!(
            local_diff_request("test", "main", &connection, &historical)
                .unwrap()
                .version_id,
            Some("44".into())
        );

        let overview =
            Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/7").unwrap();
        assert!(local_diff_request("test", "main", &connection, &overview).is_none());
        let outside =
            Url::parse("https://gitlab.example.test/other/team/miaogit/-/merge_requests/7/diffs")
                .unwrap();
        assert!(!same_gitlab_instance(&connection, &outside));
        assert!(local_diff_request("test", "main", &connection, &outside).is_none());
        let hostile =
            Url::parse("https://evil.example/root/team/miaogit/-/merge_requests/7/diffs").unwrap();
        assert!(local_diff_request("test", "main", &connection, &hostile).is_none());
        assert!(valid_web_panel_location(&hostile));
        assert!(!native_local_diff_navigation_allowed(
            &connection,
            Some(&hostile),
            false
        ));
        assert!(!native_local_diff_navigation_allowed(
            &connection,
            Some(&outside),
            false
        ));
        assert!(!native_local_diff_navigation_allowed(
            &connection,
            None,
            false
        ));
        assert!(native_local_diff_navigation_allowed(
            &connection,
            Some(&hostile),
            true
        ));
        assert!(native_local_diff_navigation_allowed(
            &connection,
            Some(&overview),
            false
        ));
        let credentialed = Url::parse(
            "https://user:secret@gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs",
        )
        .unwrap();
        assert!(local_diff_request("test", "main", &connection, &credentialed).is_none());

        let current =
            Url::parse("https://gitlab.example.test/root/team/miaogit/-/issues/3#note_1").unwrap();
        let mut shortcut = current.clone();
        shortcut.set_fragment(Some("__miaogit_gitlab_page_shortcut=1"));
        assert!(gitlab_web_page_action_allowed(
            &connection,
            &current,
            &shortcut
        ));
        assert!(!gitlab_web_page_action_allowed(
            &connection,
            &hostile,
            &shortcut
        ));
        assert!(!gitlab_web_page_action_allowed(
            &connection,
            &current,
            &hostile
        ));
        assert!(!gitlab_web_page_action_allowed(
            &connection,
            &current,
            &outside
        ));
        let mut different_route = shortcut;
        different_route.set_path("/root/team/miaogit/-/issues/4");
        assert!(!gitlab_web_page_action_allowed(
            &connection,
            &current,
            &different_route
        ));

        let script = gitlab_diff_navigation_script(&connection);
        assert!(script.contains("new URL(\"https://gitlab.example.test/root\")"));
        assert!(!script.contains("__MIAOGIT_GITLAB_BASE_URL__"));
    }

    #[test]
    fn keeps_web_fallback_on_the_same_diff_route_during_redirects() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test/root".into(),
            api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: false,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let original = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/changes?diff_id=44",
        )
        .unwrap();
        let redirected = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44&view=parallel",
        )
        .unwrap();
        let other =
            Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/8/diffs")
                .unwrap();
        let bypass = Mutex::new(HashMap::from([(
            "panel".to_owned(),
            WebPanelNavigationBypass {
                route_key: local_diff_route_key(&connection, &original).unwrap(),
            },
        )]));

        assert!(take_web_panel_navigation_bypass(
            &bypass,
            "panel",
            &redirected
        ));
        assert!(!take_web_panel_navigation_bypass(&bypass, "panel", &other));
        assert!(bypass.lock().get("panel").is_none());
    }

    #[test]
    fn explicit_native_diff_navigation_is_exact_short_lived_and_single_use() {
        let target = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44",
        )
        .unwrap();
        let other = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=45",
        )
        .unwrap();
        let requests = Mutex::new(HashMap::from([(
            "panel".to_owned(),
            WebPanelDiffNavigationRequest {
                url: target.to_string(),
                expires_at: Instant::now() + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
            },
        )]));
        assert!(!take_web_panel_diff_navigation_request(
            &requests,
            "other-panel",
            &target
        ));
        assert!(!take_web_panel_diff_navigation_request(
            &requests, "panel", &other
        ));
        assert!(take_web_panel_diff_navigation_request(
            &requests, "panel", &target
        ));
        assert!(!take_web_panel_diff_navigation_request(
            &requests, "panel", &target
        ));
        requests.lock().insert(
            "panel".into(),
            WebPanelDiffNavigationRequest {
                url: target.to_string(),
                expires_at: Instant::now() - Duration::from_secs(1),
            },
        );
        assert!(!take_web_panel_diff_navigation_request(
            &requests, "panel", &target
        ));
        assert!(requests.lock().is_empty());
    }

    #[test]
    fn reconciles_web_fallback_only_after_a_top_level_page_commits() {
        let route_key = "/root/team/miaogit/-/merge_requests/7";
        let bypass = Mutex::new(HashMap::from([(
            "panel".to_owned(),
            WebPanelNavigationBypass {
                route_key: route_key.into(),
            },
        )]));
        let interceptions = Mutex::new(HashMap::from([(
            "panel".to_owned(),
            WebPanelDiffInterception {
                route_key: route_key.into(),
                expires_at: Instant::now() + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
            },
        )]));
        reconcile_committed_web_panel_navigation(&bypass, &interceptions, "panel", Some(route_key));
        assert!(bypass.lock().contains_key("panel"));
        assert!(interceptions.lock().is_empty());
        reconcile_committed_web_panel_navigation(&bypass, &interceptions, "other-panel", None);
        assert!(bypass.lock().contains_key("panel"));
        reconcile_committed_web_panel_navigation(&bypass, &interceptions, "panel", None);
        assert!(bypass.lock().is_empty());
    }

    #[test]
    fn suppresses_repeated_local_diff_callbacks_while_switching_surfaces() {
        let current = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?view=parallel",
        )
        .unwrap();
        let repeated = Url::parse(
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/changes?diff_id=44",
        )
        .unwrap();
        let other =
            Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/8/diffs")
                .unwrap();
        let interceptions = Mutex::new(HashMap::new());

        assert!(begin_web_panel_diff_interception(
            &interceptions,
            "panel",
            &current,
        ));
        assert!(!begin_web_panel_diff_interception(
            &interceptions,
            "panel",
            &repeated,
        ));
        assert!(begin_web_panel_diff_interception(
            &interceptions,
            "panel",
            &other,
        ));
    }

    #[test]
    fn keeps_each_web_connection_in_a_stable_isolated_data_store() {
        assert_eq!(
            web_data_store_identifier("connection-a"),
            web_data_store_identifier("connection-a")
        );
        assert_ne!(
            web_data_store_identifier("connection-a"),
            web_data_store_identifier("connection-b")
        );
    }

    #[test]
    fn restores_saved_http_urls_from_any_website_without_expanding_gitlab_identity() {
        let connection = GitLabConnectionDto {
            id: "test".into(),
            display_name: "Test".into(),
            base_url: "https://gitlab.example.test/root".into(),
            api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: false,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let saved = "https://gitlab.example.test/root/team/miaogit/-/merge_requests/11";

        assert_eq!(
            validated_web_panel_url(&connection, Some(saved))
                .unwrap()
                .as_str(),
            saved,
        );
        assert_eq!(
            validated_web_panel_url(
                &connection,
                Some("https://gitlab.example.test/other/team/miaogit"),
            )
            .unwrap()
            .as_str(),
            "https://gitlab.example.test/other/team/miaogit",
        );
        assert_eq!(
            validated_web_panel_url(&connection, Some("https://evil.example/root"))
                .unwrap()
                .as_str(),
            "https://evil.example/root",
        );
        for invalid in [
            "file:///tmp/page.html",
            "javascript:alert(1)",
            "https://user:secret@example.com/",
            "https://tauri.localhost/",
            "not a url",
        ] {
            assert_eq!(
                validated_web_panel_url(&connection, Some(invalid))
                    .unwrap()
                    .as_str(),
                connection.base_url,
            );
        }
    }

    #[test]
    fn stores_the_last_web_panel_url_per_page() {
        let db = Database::in_memory().unwrap();
        db.gitlab_connection_upsert(&GitLabConnectionDto {
            id: "gitlab-web".into(),
            display_name: "GitLab web".into(),
            base_url: "https://gitlab.example.test".into(),
            api_base_url: "https://gitlab.example.test/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: false,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        })
        .unwrap();
        assert_eq!(db.gitlab_web_panel_url("gitlab-web", "main").unwrap(), None,);

        let url = "https://gitlab.example.test/team/miaogit/-/merge_requests/11";
        let issue_url = "https://gitlab.example.test/team/miaogit/-/issues/3";
        db.gitlab_web_panel_url_set("gitlab-web", "main", url)
            .unwrap();
        db.gitlab_web_panel_url_set("gitlab-web", "page-2", issue_url)
            .unwrap();

        assert_eq!(
            db.gitlab_web_panel_url("gitlab-web", "main")
                .unwrap()
                .as_deref(),
            Some(url),
        );
        assert_eq!(
            db.gitlab_web_panel_url("gitlab-web", "page-2")
                .unwrap()
                .as_deref(),
            Some(issue_url),
        );
    }

    #[test]
    fn recognizes_gitlab_sign_in_routes_with_instance_prefixes() {
        assert!(is_gitlab_sign_in_url(
            &Url::parse("https://gitlab.example.test/users/sign_in").unwrap()
        ));
        assert!(is_gitlab_sign_in_url(
            &Url::parse("https://gitlab.example.test/root/users/sign_in/").unwrap()
        ));
        assert!(!is_gitlab_sign_in_url(
            &Url::parse("https://gitlab.example.test/root/dashboard/projects").unwrap()
        ));
    }

    #[test]
    fn recognizes_only_gitlab_remember_login_cookies() {
        assert!(is_gitlab_remember_cookie("remember_user_token"));
        assert!(is_gitlab_remember_cookie("remember_user_token_gitlab"));
        assert!(!is_gitlab_remember_cookie("_gitlab_session"));
        assert!(!is_gitlab_remember_cookie("preferred_language"));
    }

    #[test]
    fn filters_web_session_cookies_by_origin_path_and_transport() {
        let cookie = WebSessionCookie {
            name: "_gitlab_session".into(),
            value: "secret".into(),
            domain: ".example.test".into(),
            path: "/gitlab".into(),
            secure: true,
        };

        assert!(web_session_cookie_matches(
            &cookie,
            &Url::parse("https://gitlab.example.test/gitlab/api/v4/user").unwrap()
        ));
        assert!(!web_session_cookie_matches(
            &cookie,
            &Url::parse("http://gitlab.example.test/gitlab/api/v4/user").unwrap()
        ));
        assert!(!web_session_cookie_matches(
            &cookie,
            &Url::parse("https://gitlab.example.test/gitlab-other").unwrap()
        ));
        assert!(!web_session_cookie_matches(
            &cookie,
            &Url::parse("https://example.invalid/gitlab/api/v4/user").unwrap()
        ));
    }

    #[test]
    fn offsets_child_panel_below_the_native_window_decoration() {
        let bounds = GitLabWebPanelBoundsDto {
            x: 0.0,
            y: 56.0,
            width: 1200.0,
            height: 744.0,
        };
        assert_eq!(
            translated_web_panel_position(&bounds, 0.0, 28.0),
            LogicalPosition::new(0.0, 84.0)
        );
        assert_eq!(
            translated_web_panel_position(&bounds, -4.0, -8.0),
            LogicalPosition::new(0.0, 56.0)
        );
    }

    #[test]
    fn sign_out_and_connection_removal_preserve_sibling_host_sessions_in_shared_store() {
        let db = Database::in_memory().unwrap();
        let secrets = Arc::new(MemorySecretStore::default());
        let dir = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db.clone(), secrets, dir.path()).unwrap();
        let primary = service
            .save_connection(GitLabConnectionInput {
                id: Some("store-owner".into()),
                display_name: "Primary".into(),
                base_url: "https://gitlab.aiyou178.com".into(),
                token: None,
                enabled: Some(true),
                use_web_session: true,
            })
            .unwrap();
        let sibling = service
            .confirm_detected_site(
                &Url::parse("https://gitlab.idatatlas.com").unwrap(),
                &primary.id,
                &primary.id,
            )
            .unwrap();

        save_persisted_session_cookies(
            &service.web_sessions_root,
            &primary.id,
            &[
                PersistedSessionCookie {
                    name: "_gitlab_session".into(),
                    value: "primary-session".into(),
                    domain: "gitlab.aiyou178.com".into(),
                    path: "/".into(),
                    secure: true,
                    http_only: true,
                    same_site: Some("Lax".into()),
                },
                PersistedSessionCookie {
                    name: "_gitlab_session".into(),
                    value: "sibling-session".into(),
                    domain: "gitlab.idatatlas.com".into(),
                    path: "/".into(),
                    secure: true,
                    http_only: true,
                    same_site: Some("Lax".into()),
                },
            ],
        )
        .unwrap();

        service.record_web_session_page_load(
            &primary.id,
            &Url::parse("https://gitlab.aiyou178.com/users/sign_in").unwrap(),
        );
        let remaining = load_persisted_session_cookies(&service.web_sessions_root, &primary.id);
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].domain, "gitlab.idatatlas.com");

        service.delete_connection(&primary.id).unwrap();
        let still_preserved =
            load_persisted_session_cookies(&service.web_sessions_root, &primary.id);
        assert_eq!(still_preserved.len(), 1);
        assert_eq!(still_preserved[0].domain, "gitlab.idatatlas.com");

        service.delete_connection(&sibling.id).unwrap();
        assert!(load_persisted_session_cookies(&service.web_sessions_root, &primary.id).is_empty());
    }
}

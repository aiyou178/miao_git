use super::*;
use crate::forge::{
    chrome_session_import::{read_cookies, ImportedCookie},
    types::ChromeSessionImportResult,
};
#[path = "chrome_session_response.rs"]
mod response;

const MAX_IDENTITY_BYTES: usize = 64 * 1024;

impl GitLabService {
    /// Import only after a fresh request made with the proposed browser cookies
    /// proves the connection's identity. OAuth and PAT credentials are independent.
    pub(crate) async fn import_chrome_session(
        &self,
        connection_id: &str,
        profile_id: &str,
        browser_connection_id: Option<&str>,
        page_id: Option<&str>,
    ) -> AppResult<ChromeSessionImportResult> {
        let service = self.clone();
        let connection_id = connection_id.to_owned();
        let profile_id = profile_id.to_owned();
        let browser_connection_id = browser_connection_id.map(str::to_owned);
        let page_id = page_id.map(str::to_owned);
        // Dropping an IPC response must not release the store lock while an
        // already-dispatched WebKit mutation or its rollback is still running.
        // A Tokio JoinHandle detaches on drop; the transaction owns every guard.
        tokio::spawn(async move {
            service
                .import_chrome_session_transaction(
                    &connection_id,
                    &profile_id,
                    browser_connection_id.as_deref(),
                    page_id.as_deref(),
                )
                .await
        })
        .await
        .map_err(|_| AppError::Runtime("Chrome login import was interrupted".into()))?
    }

    async fn import_chrome_session_transaction(
        &self,
        connection_id: &str,
        profile_id: &str,
        browser_connection_id: Option<&str>,
        page_id: Option<&str>,
    ) -> AppResult<ChromeSessionImportResult> {
        if !cfg!(target_os = "macos") {
            return Err(AppError::InvalidInput(
                "Chrome login import requires macOS".into(),
            ));
        }
        let app = self.app.as_ref().ok_or_else(|| {
            AppError::Runtime("Chrome login import requires the desktop app".into())
        })?;
        let initial = self.chrome_import_connection(connection_id)?;
        let endpoint = identity_endpoint(&initial)?;
        let target = Url::parse(&initial.connection.base_url)?;
        let host = target
            .host_str()
            .ok_or_else(|| AppError::InvalidInput("GitLab site has no host".into()))?
            .to_owned();
        let store_id = self.chrome_import_store(&initial, browser_connection_id, page_id)?;
        // This may display the normal macOS Keychain prompt. Keep it off the UI
        // thread and never pass the resulting credentials through an IPC DTO.
        let selected_profile = profile_id.to_owned();
        let source_site = target.clone();
        let cookies =
            tokio::task::spawn_blocking(move || read_cookies(&selected_profile, &source_site))
                .await
                .map_err(|_| AppError::Runtime("Chrome login import was interrupted".into()))??;
        let header = imported_cookie_header(&cookies, &endpoint)?;
        let client = identity_client()?;
        let (user, response_headers) =
            request_import_identity(&client, endpoint.clone(), header).await?;
        self.validate_chrome_import_binding(&initial, &user)?;
        // GitLab can refresh its session/remember cookies during verification.
        // Apply the authenticated same-origin response's cookie semantics rather
        // than writing a token which the server has just rotated or deleted.
        let cookies = response::merge_response_cookies(
            cookies,
            &response_headers,
            &target,
            Utc::now().timestamp_millis() as f64 / 1000.0,
        )?;
        let refreshed_header = imported_cookie_header(&cookies, &endpoint)?;
        let verified_header = Zeroizing::new(
            refreshed_header
                .to_str()
                .map_err(|_| AppError::Security("GitLab returned an invalid login cookie".into()))?
                .to_owned(),
        );

        self.restore_web_session_cookies_if_needed(&store_id).await;
        // Authentication loads take their connection lock before consulting the
        // store. Use the same order so an old in-flight header cannot replace
        // the freshly verified session after the import clears the cache.
        let mut affected: Vec<_> = self
            .db
            .gitlab_connection_list()?
            .into_iter()
            .filter(|connection| {
                connection.normalized_origin == initial.connection.normalized_origin
                    && self
                        .db
                        .gitlab_web_session_store_id(&connection.id)
                        .ok()
                        .as_deref()
                        == Some(&store_id)
            })
            .map(|connection| connection.id)
            .collect();
        affected.sort();
        let mut load_guards = Vec::new();
        for id in &affected {
            load_guards.push(self.web_session_load_lock(id).lock_owned().await);
        }
        let write_lock = self.web_session_restore_lock(&store_id);
        let _guard = write_lock.lock().await;
        // The account or tab may have changed while the Keychain prompt was open.
        // Recheck immediately before touching its WebKit store.
        let current = self.chrome_import_connection(connection_id)?;
        if current.forge != initial.forge
            || current.connection.base_url != initial.connection.base_url
            || self.chrome_import_store(&current, browser_connection_id, page_id)? != store_id
        {
            return Err(AppError::Security(
                "The target website changed; open the import dialog again".into(),
            ));
        }
        self.validate_chrome_import_binding(&current, &user)?;
        let connections = self.db.gitlab_connection_list()?;
        for sibling in &connections {
            if sibling.normalized_origin == current.connection.normalized_origin
                && self
                    .db
                    .gitlab_web_session_store_id(&sibling.id)
                    .ok()
                    .as_deref()
                    == Some(&store_id)
            {
                validate_import_identity(sibling.remote_user_id.as_deref(), &user)?;
            }
        }
        let canonical_store = self.db.gitlab_web_session_store_id(connection_id)? == store_id;
        web_session_store::import_platform_web_session_cookies(app, &store_id, &host, &cookies)
            .await?;

        self.web_session_signed_out_hosts
            .lock()
            .remove(&(store_id.clone(), host));
        for sibling in &connections {
            if sibling.normalized_origin == current.connection.normalized_origin
                && self
                    .db
                    .gitlab_web_session_store_id(&sibling.id)
                    .ok()
                    .as_deref()
                    == Some(&store_id)
            {
                self.web_session_auth_cache.lock().remove(&sibling.id);
                self.web_session_csrf_cache.lock().remove(&sibling.id);
            }
        }
        // The existing session persistence path retains session cookies across
        // full app restarts; WebKit persists cookies with explicit expirations.
        let live = read_platform_web_session_cookies(app, &store_id)
            .await
            .map_err(|_| imported_but_incomplete("read back its restart state"))?;
        {
            let _file_guard = self.web_session_file_lock.lock();
            let signed_out = self
                .web_session_signed_out_hosts
                .lock()
                .iter()
                .filter(|(store, _)| store == &store_id)
                .map(|(_, host)| host.clone())
                .collect();
            let persisted = filter_signed_out_session_cookies(live, &signed_out);
            save_persisted_session_cookies(&self.web_sessions_root, &store_id, &persisted)
                .map_err(|_| imported_but_incomplete("save its restart state"))?;
            self.restored_web_session_stores
                .lock()
                .insert(store_id.clone(), persisted);
        }
        let mut updated = self
            .chrome_import_connection(connection_id)
            .map_err(|_| imported_but_incomplete("refresh the connection status"))?;
        // A browser import can authenticate a session-backed connection. It
        // must not report an expired API token as repaired or replace OAuth.
        if updated.auth_method == "legacy" && !updated.connection.has_token && canonical_store {
            updated.connection = self
                .db
                .gitlab_connection_auth_set(
                    connection_id,
                    "ready",
                    Some(user.id),
                    Some(&user.username),
                    None,
                    None,
                )
                .map_err(|_| imported_but_incomplete("save the connection status"))?;
            self.db
                .forge_connection_save(&updated)
                .map_err(|_| imported_but_incomplete("save the connection status"))?;
            // Existing embedded tabs may still display the old sign-in URL.
            // Use the independently verified cookie header for session-backed
            // API calls while the website reload completes.
            self.web_session_auth_cache
                .lock()
                .insert(connection_id.to_owned(), verified_header);
        }
        Ok(ChromeSessionImportResult {
            connection: updated,
            imported_cookies: cookies.len(),
        })
    }

    fn chrome_import_connection(&self, id: &str) -> AppResult<ForgeConnection> {
        let mut connection = self.db.forge_connection(id)?;
        if connection.forge == ForgeKind::Gitlab && connection.auth_method == "legacy" {
            // PAT presence is resolved from the credential store, not from the
            // migration's cached hasToken=false field in the forge payload.
            connection.connection = self.get_connection(id)?;
        }
        Ok(connection)
    }

    fn validate_chrome_import_binding(
        &self,
        connection: &ForgeConnection,
        user: &RemoteUser,
    ) -> AppResult<()> {
        validate_import_identity(connection.connection.remote_user_id.as_deref(), user)?;
        let current = self.db.gitlab_connection_get(&connection.connection.id)?;
        validate_import_identity(current.remote_user_id.as_deref(), user)
    }

    fn chrome_import_store(
        &self,
        target: &ForgeConnection,
        browser_connection_id: Option<&str>,
        page_id: Option<&str>,
    ) -> AppResult<String> {
        match (browser_connection_id, page_id) {
            (None, None) => self.db.gitlab_web_session_store_id(&target.connection.id),
            (Some(owner), Some(page)) => {
                validate_web_page_id(page)?;
                self.db.forge_connection(owner)?;
                let label = web_panel_label(owner, page);
                let webview = self
                    .app
                    .as_ref()
                    .and_then(|app| app.get_webview(&label))
                    .ok_or_else(|| {
                        AppError::InvalidInput("The website tab is no longer open".into())
                    })?;
                let current = webview_current_url(&webview)?;
                let base = Url::parse(&target.connection.base_url)?;
                if current.origin() != base.origin() || current.scheme() != "https" {
                    return Err(AppError::Security(
                        "Open this GitLab site before importing its Chrome login".into(),
                    ));
                }
                self.web_panel_store_owners
                    .lock()
                    .get(&label)
                    .cloned()
                    .ok_or_else(|| AppError::Runtime("The website tab has no session store".into()))
            }
            _ => Err(AppError::InvalidInput(
                "The website tab context is incomplete".into(),
            )),
        }
    }
}

fn imported_but_incomplete(step: &str) -> AppError {
    AppError::Runtime(format!(
        "Chrome login was imported, but MiaoGit could not {step}; retry the import"
    ))
}

fn identity_endpoint(connection: &ForgeConnection) -> AppResult<Url> {
    if connection.forge != ForgeKind::Gitlab {
        return Err(AppError::InvalidInput(
            "Chrome login import currently supports GitLab".into(),
        ));
    }
    let base = Url::parse(&connection.connection.base_url)?;
    let api = Url::parse(&connection.connection.api_base_url)?;
    if base.scheme() != "https"
        || base.host_str().is_none()
        || !base.username().is_empty()
        || base.password().is_some()
        || !api.username().is_empty()
        || api.password().is_some()
        || api.origin() != base.origin()
    {
        return Err(AppError::Security(
            "Chrome login can only be imported into its HTTPS GitLab site".into(),
        ));
    }
    if !base.path().trim_matches('/').is_empty() {
        return Err(AppError::InvalidInput(
            "Chrome login import does not yet support GitLab hosted under a URL subpath".into(),
        ));
    }
    let endpoint = api.join("user")?;
    if endpoint.origin() != base.origin() {
        return Err(AppError::Security(
            "GitLab identity endpoint has a different origin".into(),
        ));
    }
    Ok(endpoint)
}

fn imported_cookie_header(cookies: &[ImportedCookie], target: &Url) -> AppResult<HeaderValue> {
    let mut applicable: Vec<_> = cookies
        .iter()
        .filter(|cookie| {
            let path = target.path();
            let cookie_path = cookie.path.as_str();
            let path_matches = path == cookie_path
                || path.starts_with(cookie_path)
                    && (cookie_path.ends_with('/')
                        || path.as_bytes().get(cookie_path.len()) == Some(&b'/'));
            cookie.secure
                && target.scheme() == "https"
                && path_matches
                && target.host_str().is_some_and(|host| {
                    cookie.domain == host || cookie.domain == format!(".{host}")
                })
                && matches!(
                    cookie.name.as_str(),
                    "_gitlab_session" | "remember_user_token"
                )
        })
        .collect();
    applicable.sort_by_key(|cookie| std::cmp::Reverse(cookie.path.len()));
    let mut value = Zeroizing::new(String::new());
    let mut names = HashSet::new();
    for cookie in applicable {
        // Recreating cookies cannot preserve Chromium's creation-time ordering
        // between duplicate auth names. Never verify one ordering and then let
        // WebKit silently authenticate a different cookie after installation.
        if !names.insert(cookie.name.as_str()) {
            return Err(AppError::InvalidInput("Chrome has multiple login cookies for this GitLab site; use a profile with a single signed-in account".into()));
        }
        if cookie.value.is_empty() || cookie.value.chars().any(|c| c.is_control() || c == ';') {
            return Err(AppError::Security(
                "Chrome supplied an invalid login cookie".into(),
            ));
        }
        if !value.is_empty() {
            value.push_str("; ");
        }
        value.push_str(&cookie.name);
        value.push('=');
        value.push_str(&cookie.value);
    }
    if value.is_empty() {
        return Err(AppError::InvalidInput(
            "Sign into this GitLab site in the selected Chrome profile, then import again".into(),
        ));
    }
    let mut header = HeaderValue::from_str(value.as_str())
        .map_err(|_| AppError::Security("Chrome supplied an invalid login cookie".into()))?;
    header.set_sensitive(true);
    Ok(header)
}

fn identity_client() -> AppResult<Client> {
    Ok(Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(20))
        .user_agent("MiaoGit")
        .build()?)
}

async fn request_import_identity(
    client: &Client,
    endpoint: Url,
    header: HeaderValue,
) -> AppResult<(RemoteUser, HeaderMap)> {
    let response = client
        .get(endpoint)
        .header(ACCEPT, "application/json")
        .header("cookie", header)
        .send()
        .await
        .map_err(|_| {
            AppError::Runtime(
                "Could not verify the Chrome login with GitLab; check the connection and retry"
                    .into(),
            )
        })?;
    if !response.status().is_success() {
        return Err(AppError::InvalidInput(
            "The Chrome GitLab session could not be verified; sign in there and import again"
                .into(),
        ));
    }
    let response_headers = response.headers().clone();
    let mut bytes = Zeroizing::new(Vec::new());
    let mut chunks = response.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| {
            AppError::Runtime("Could not read GitLab's login verification result".into())
        })?;
        if bytes.len() + chunk.len() > MAX_IDENTITY_BYTES {
            return Err(AppError::Runtime(
                "GitLab's login verification result is too large".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let user: RemoteUser = serde_json::from_slice(&bytes)
        .map_err(|_| AppError::Runtime("GitLab did not return a valid login identity".into()))?;
    if user.id <= 0
        || user.username.is_empty()
        || user.username.len() > 255
        || user.username.chars().any(char::is_control)
    {
        return Err(AppError::Runtime(
            "GitLab did not return a valid login identity".into(),
        ));
    }
    Ok((user, response_headers))
}

fn validate_import_identity(expected: Option<&str>, user: &RemoteUser) -> AppResult<()> {
    if expected.is_some_and(|id| id != user.id.to_string()) {
        return Err(AppError::Security("Chrome is signed into a different GitLab account; use the matching profile or create a separate connection".into()));
    }
    Ok(())
}

#[cfg(test)]
#[path = "../test/forge/chrome_session_flow.rs"]
mod tests;

use super::types::*;
use crate::{
    crypto::SecretStore,
    db::Database,
    error::{AppError, AppResult},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use parking_lot::Mutex;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex as AsyncMutex;
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

pub const REDIRECT_URI: &str = "miaogit://oauth/gitlab/callback";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub id: String,
    pub connection_id: String,
    pub state: String,
    pub verification_url: Option<String>,
    pub user_code: Option<String>,
    pub error: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Tokens {
    client_id: Option<String>,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
    refresh_expires_at: Option<i64>,
}
struct Flow {
    status: OAuthStatus,
    connection: ForgeConnection,
    expires: Instant,
    verifier: Option<Zeroizing<String>>,
    state: Option<String>,
}
#[derive(Clone)]
pub struct OAuthManager {
    db: Database,
    secrets: Arc<dyn SecretStore>,
    client: Client,
    flows: Arc<Mutex<HashMap<String, Flow>>>,
    refresh: Arc<Mutex<HashMap<String, Arc<AsyncMutex<()>>>>>,
    app: Arc<Mutex<Option<tauri::AppHandle>>>,
}
impl OAuthManager {
    pub fn new(db: Database, secrets: Arc<dyn SecretStore>) -> AppResult<Self> {
        Ok(Self {
            db,
            secrets,
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .user_agent("MiaoGit/0.1")
                .build()?,
            flows: Default::default(),
            refresh: Default::default(),
            app: Default::default(),
        })
    }
    pub fn with_app(&self, app: tauri::AppHandle) {
        *self.app.lock() = Some(app);
    }
    fn client_id(connection: &ForgeConnection) -> AppResult<String> {
        connection
            .oauth_client_id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                match connection.forge {
                    ForgeKind::Github => option_env!("MIAOGIT_GITHUB_CLIENT_ID"),
                    ForgeKind::Gitlab => {
                        if connection.connection.base_url == "https://gitlab.com" {
                            option_env!("MIAOGIT_GITLAB_CLIENT_ID")
                        } else {
                            None
                        }
                    }
                }
                .map(str::to_owned)
            })
            .ok_or_else(|| {
                AppError::InvalidInput("Configure this site's OAuth application client ID".into())
            })
    }
    fn endpoint(connection: &ForgeConnection, path: &str) -> AppResult<Url> {
        Ok(Url::parse(&format!(
            "{}/",
            connection.connection.base_url.trim_end_matches('/')
        ))?
        .join(path)?)
    }
    fn open(&self, url: &str) -> AppResult<()> {
        if let Some(app) = self.app.lock().as_ref() {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|_| AppError::Runtime("Could not open the system browser".into()))?;
        }
        Ok(())
    }
    pub async fn start(&self, id: &str) -> AppResult<OAuthStatus> {
        let connection = self.db.forge_connection(id)?;
        let client_id = Self::client_id(&connection)?;
        self.cancel_connection(id);
        let path = if connection.forge == ForgeKind::Github {
            "login/device/code"
        } else {
            "oauth/authorize_device"
        };
        let scopes = if connection.forge == ForgeKind::Github {
            "repo read:org offline_access"
        } else {
            "api read_repository"
        };
        let response = self
            .client
            .post(Self::endpoint(&connection, path)?)
            .header("Accept", "application/json")
            .form(&[("client_id", client_id.as_str()), ("scope", scopes)])
            .send()
            .await?;
        let status = response.status();
        if connection.forge == ForgeKind::Gitlab
            && matches!(
                status,
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
            )
        {
            return self.start_pkce(connection, &client_id);
        }
        let body: Value = response.json().await?;
        if connection.forge == ForgeKind::Gitlab && body["error"] == "unsupported_grant_type" {
            return self.start_pkce(connection, &client_id);
        }
        if !status.is_success() || body.get("error").is_some() {
            return Err(AppError::InvalidInput(oauth_error(&body)));
        }
        let device = body["device_code"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| AppError::Runtime("OAuth server did not return a device code".into()))?
            .to_owned();
        let url = body["verification_uri_complete"]
            .as_str()
            .or_else(|| body["verification_uri"].as_str())
            .ok_or_else(|| {
                AppError::Runtime("OAuth server did not return a verification URL".into())
            })?;
        let url = Url::parse(url)?;
        validate_verification(&connection, &url)?;
        let lifetime =
            Duration::from_secs(body["expires_in"].as_u64().unwrap_or(300).clamp(1, 1800));
        let status = OAuthStatus {
            id: Uuid::new_v4().to_string(),
            connection_id: id.into(),
            state: "waiting".into(),
            verification_url: Some(url.to_string()),
            user_code: body["user_code"].as_str().map(str::to_owned),
            error: None,
        };
        self.flows.lock().insert(
            status.id.clone(),
            Flow {
                status: status.clone(),
                connection: connection.clone(),
                expires: Instant::now() + lifetime,
                verifier: None,
                state: None,
            },
        );
        if let Err(e) = self.open(url.as_str()) {
            self.cancel(&status.id);
            return Err(e);
        }
        let this = self.clone();
        let flow_id = status.id.clone();
        let interval = body["interval"].as_u64().unwrap_or(5).clamp(1, 60);
        tokio::spawn(async move {
            this.poll_device(
                flow_id,
                connection,
                client_id,
                Zeroizing::new(device),
                interval,
            )
            .await;
        });
        Ok(status)
    }
    fn start_pkce(&self, connection: ForgeConnection, client_id: &str) -> AppResult<OAuthStatus> {
        let state = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let verifier = Zeroizing::new(format!(
            "{}{}",
            Uuid::new_v4().simple(),
            Uuid::new_v4().simple()
        ));
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut url = Self::endpoint(&connection, "oauth/authorize")?;
        url.query_pairs_mut().extend_pairs([
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "api read_repository"),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        let status = OAuthStatus {
            id: Uuid::new_v4().to_string(),
            connection_id: connection.connection.id.clone(),
            state: "waiting".into(),
            verification_url: Some(url.to_string()),
            user_code: None,
            error: None,
        };
        self.flows.lock().insert(
            status.id.clone(),
            Flow {
                status: status.clone(),
                connection,
                expires: Instant::now() + Duration::from_secs(600),
                verifier: Some(verifier),
                state: Some(state),
            },
        );
        if let Err(e) = self.open(url.as_str()) {
            self.cancel(&status.id);
            return Err(e);
        }
        Ok(status)
    }
    async fn poll_device(
        &self,
        flow_id: String,
        connection: ForgeConnection,
        client_id: String,
        device: Zeroizing<String>,
        mut interval: u64,
    ) {
        loop {
            tokio::time::sleep(Duration::from_secs(interval)).await;
            if !self.waiting(&flow_id) {
                return;
            }
            let path = if connection.forge == ForgeKind::Github {
                "login/oauth/access_token"
            } else {
                "oauth/token"
            };
            let response = self
                .client
                .post(match Self::endpoint(&connection, path) {
                    Ok(v) => v,
                    Err(_) => return,
                })
                .header("Accept", "application/json")
                .form(&[
                    ("client_id", client_id.as_str()),
                    ("device_code", device.as_str()),
                    ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ])
                .send()
                .await;
            let result = match response {
                Ok(v) => v.json::<Value>().await,
                Err(_) => {
                    self.fail(
                        &flow_id,
                        "Authorization network request failed; start sign-in again",
                    );
                    return;
                }
            };
            let body = match result {
                Ok(v) => v,
                Err(_) => {
                    self.fail(&flow_id, "Invalid authorization response");
                    return;
                }
            };
            match body["error"].as_str() {
                Some("authorization_pending") => continue,
                Some("slow_down") => {
                    interval = body["interval"]
                        .as_u64()
                        .unwrap_or(interval + 5)
                        .max(interval + 5);
                    continue;
                }
                Some(_) => {
                    self.fail(&flow_id, &oauth_error(&body));
                    return;
                }
                None => {}
            }
            if !self.waiting(&flow_id) {
                return;
            }
            if let Err(error) = self.complete(&flow_id, &connection, body).await {
                self.fail(&flow_id, &safe_error(&error));
            }
            return;
        }
    }
    pub async fn callback(&self, url: &str) -> AppResult<()> {
        let uri = Url::parse(url)?;
        if uri.scheme() != "miaogit"
            || uri.host_str() != Some("oauth")
            || uri.path() != "/gitlab/callback"
            || uri.port().is_some()
            || uri.fragment().is_some()
            || !uri.username().is_empty()
            || uri.password().is_some()
        {
            return Err(AppError::Security("Invalid OAuth callback".into()));
        }
        let values = uri.query_pairs().collect::<HashMap<_, _>>();
        let state = values
            .get("state")
            .ok_or_else(|| AppError::Security("OAuth state is missing".into()))?;
        let (id, connection, verifier) = {
            let mut flows = self.flows.lock();
            let (id, flow) = flows
                .iter_mut()
                .find(|(_, v)| {
                    v.state.as_deref() == Some(state.as_ref())
                        && v.status.state == "waiting"
                        && v.expires > Instant::now()
                })
                .ok_or_else(|| {
                    AppError::Security("OAuth request expired or was already used".into())
                })?;
            flow.state = None;
            flow.status.state = "exchanging".into();
            (
                id.clone(),
                flow.connection.clone(),
                flow.verifier
                    .take()
                    .ok_or_else(|| AppError::Security("Missing PKCE verifier".into()))?,
            )
        };
        if values.contains_key("error") {
            self.fail(&id, "Authorization was denied");
            return Ok(());
        }
        let code = values
            .get("code")
            .filter(|code| !code.is_empty())
            .ok_or_else(|| AppError::Security("OAuth code is missing".into()))?;
        let result = async {
            let response = self
                .client
                .post(Self::endpoint(&connection, "oauth/token")?)
                .header("Accept", "application/json")
                .form(&[
                    ("client_id", Self::client_id(&connection)?.as_str()),
                    ("code", code.as_ref()),
                    ("grant_type", "authorization_code"),
                    ("redirect_uri", REDIRECT_URI),
                    ("code_verifier", verifier.as_str()),
                ])
                .send()
                .await?;
            let body: Value = response.json().await?;
            self.complete(&id, &connection, body).await
        }
        .await;
        if let Err(error) = result {
            self.fail(&id, &safe_error(&error));
            return Err(error);
        }
        Ok(())
    }
    async fn complete(&self, id: &str, connection: &ForgeConnection, body: Value) -> AppResult<()> {
        if let Some(scope) = body["scope"].as_str() {
            let scopes: std::collections::HashSet<_> = scope
                .split(|c: char| c.is_whitespace() || c == ',')
                .filter(|s| !s.is_empty())
                .collect();
            let required = if connection.forge == ForgeKind::Gitlab {
                vec!["api", "read_repository"]
            } else {
                vec!["repo"]
            };
            if required.iter().any(|s| !scopes.contains(s)) {
                return Err(AppError::InvalidInput(
                    "OAuth application did not grant the required repository and API permissions"
                        .into(),
                ));
            }
        }
        let mut tokens = parse_tokens(&body, None)?;
        tokens.client_id = Some(Self::client_id(connection)?);
        let endpoint = if connection.forge == ForgeKind::Github {
            Url::parse("https://api.github.com/user")?
        } else {
            Self::endpoint(connection, "api/v4/user")?
        };
        let response = self
            .client
            .get(endpoint)
            .bearer_auth(&tokens.access_token)
            .header("Accept", "application/json")
            .send()
            .await?;
        if !response.status().is_success() {
            return Err(AppError::InvalidInput(
                "OAuth identity could not be verified".into(),
            ));
        }
        let user: Value = response.json().await?;
        let user_id = user["id"]
            .as_i64()
            .map(|v| v.to_string())
            .ok_or_else(|| AppError::Runtime("OAuth identity has no user ID".into()))?;
        if connection
            .connection
            .remote_user_id
            .as_deref()
            .is_some_and(|old| old != user_id)
        {
            return Err(AppError::Security(
                "This connection belongs to another account; create a separate connection".into(),
            ));
        }
        let lock = self
            .refresh
            .lock()
            .entry(connection.connection.id.clone())
            .or_default()
            .clone();
        let _guard = lock.lock().await;
        if !self.flows.lock().get(id).is_some_and(|f| {
            matches!(f.status.state.as_str(), "waiting" | "exchanging")
                && f.expires > Instant::now()
        }) {
            return Err(AppError::InvalidInput(
                "Sign-in was canceled or expired".into(),
            ));
        }
        let mut updated = connection.clone();
        updated.auth_method = "oauth".into();
        updated.connection.auth_state = "ready".into();
        updated.connection.has_token = true;
        updated.connection.remote_user_id = Some(user_id.clone());
        updated.connection.remote_username = user["login"]
            .as_str()
            .or_else(|| user["username"].as_str())
            .map(str::to_owned);
        updated.connection.last_success_at = Some(chrono::Utc::now().to_rfc3339());
        let key = token_key(&connection.connection.id);
        let previous = self.secrets.get(&key)?;
        self.secrets.set(&key, &serde_json::to_string(&tokens)?)?;
        if let Err(error) = self.db.forge_connection_save(&updated) {
            if let Some(old) = previous {
                let _ = self.secrets.set(&key, &old);
            } else {
                let _ = self.secrets.delete(&key);
            }
            return Err(error);
        }
        if connection.forge == ForgeKind::Gitlab {
            self.db.gitlab_connection_auth_set(
                &connection.connection.id,
                "ready",
                user_id.parse().ok(),
                updated.connection.remote_username.as_deref(),
                None,
                None,
            )?;
        }
        if let Some(flow) = self.flows.lock().get_mut(id) {
            flow.status.state = "ready".into();
            flow.verifier = None;
        }
        if let Some(app) = self.app.lock().as_ref() {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        Ok(())
    }
    pub fn status(&self, id: &str) -> AppResult<OAuthStatus> {
        let mut flows = self.flows.lock();
        let flow = flows
            .get_mut(id)
            .ok_or_else(|| AppError::NotFound("Authorization request".into()))?;
        if flow.expires <= Instant::now()
            && matches!(flow.status.state.as_str(), "waiting" | "exchanging")
        {
            flow.status.state = "expired".into();
            flow.verifier = None;
            flow.state = None;
        }
        Ok(flow.status.clone())
    }
    fn waiting(&self, id: &str) -> bool {
        self.status(id).is_ok_and(|v| v.state == "waiting")
    }
    fn fail(&self, id: &str, error: &str) {
        if let Some(flow) = self
            .flows
            .lock()
            .get_mut(id)
            .filter(|flow| matches!(flow.status.state.as_str(), "waiting" | "exchanging"))
        {
            flow.status.state = "error".into();
            flow.status.error = Some(error.into());
            flow.verifier = None;
            flow.state = None;
        }
    }
    pub fn cancel(&self, id: &str) {
        if let Some(flow) = self.flows.lock().get_mut(id) {
            flow.status.state = "canceled".into();
            flow.verifier = None;
            flow.state = None;
        }
    }
    pub fn cancel_connection(&self, id: &str) {
        let mut flows = self.flows.lock();
        flows.retain(|_, f| f.connection.connection.id != id && f.expires > Instant::now());
    }
    pub async fn disconnect(&self, id: &str) -> AppResult<()> {
        self.cancel_connection(id);
        let lock = self.refresh.lock().entry(id.into()).or_default().clone();
        let _guard = lock.lock().await;
        self.secrets.delete(&token_key(id))
    }
    pub async fn token(&self, id: &str) -> AppResult<Zeroizing<String>> {
        let lock = self.refresh.lock().entry(id.into()).or_default().clone();
        let _guard = lock.lock().await;
        let stored = self
            .secrets
            .get(&token_key(id))?
            .ok_or_else(|| AppError::InvalidInput("Sign in to continue".into()))?;
        let mut tokens: Tokens = serde_json::from_str(&stored)?;
        let now = chrono::Utc::now().timestamp();
        if tokens.expires_at.is_some_and(|expiry| expiry <= now + 60) {
            if tokens
                .refresh_expires_at
                .is_some_and(|expiry| expiry <= now)
            {
                return Err(AppError::InvalidInput(
                    "Authorization expired; sign in again".into(),
                ));
            }
            let refresh = tokens.refresh_token.as_deref().ok_or_else(|| {
                AppError::InvalidInput("Sign in again to renew authorization".into())
            })?;
            let connection = self.db.forge_connection(id)?;
            let client_id = tokens
                .client_id
                .clone()
                .map(Ok)
                .unwrap_or_else(|| Self::client_id(&connection))?;
            let mut form = vec![
                ("client_id", client_id.as_str()),
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh),
            ];
            if connection.forge == ForgeKind::Gitlab {
                form.push(("redirect_uri", REDIRECT_URI));
            }
            let endpoint = if connection.forge == ForgeKind::Github {
                "login/oauth/access_token"
            } else {
                "oauth/token"
            };
            let response = self
                .client
                .post(Self::endpoint(&connection, endpoint)?)
                .header("Accept", "application/json")
                .form(&form)
                .send()
                .await?;
            let value: Value = response.json().await?;
            tokens = parse_tokens(&value, Some(&tokens))?;
            self.secrets
                .set(&token_key(id), &serde_json::to_string(&tokens)?)?;
        }
        Ok(Zeroizing::new(tokens.access_token))
    }
}
fn token_key(id: &str) -> String {
    format!("forge:{id}:oauth")
}
fn parse_tokens(body: &Value, previous: Option<&Tokens>) -> AppResult<Tokens> {
    let access_token = body["access_token"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::InvalidInput(oauth_error(body)))?
        .to_owned();
    let now = chrono::Utc::now().timestamp();
    Ok(Tokens {
        client_id: previous.and_then(|v| v.client_id.clone()),
        access_token,
        refresh_token: body["refresh_token"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| previous.and_then(|t| t.refresh_token.clone())),
        expires_at: body["expires_in"].as_i64().map(|v| now + v),
        refresh_expires_at: body["refresh_token_expires_in"]
            .as_i64()
            .map(|v| now + v)
            .or_else(|| previous.and_then(|t| t.refresh_expires_at)),
    })
}
fn oauth_error(body: &Value) -> String {
    match body["error"].as_str() {
        Some("access_denied") => "Authorization was denied",
        Some("expired_token" | "invalid_grant") => "Authorization expired; sign in again",
        Some("invalid_client" | "incorrect_client_credentials") => {
            "Check this site's OAuth application client ID"
        }
        Some("device_flow_disabled") => {
            "Enable device authorization in the OAuth application settings"
        }
        _ => "OAuth authorization failed",
    }
    .into()
}
fn safe_error(error: &AppError) -> String {
    match error {
        AppError::InvalidInput(v) | AppError::Security(v) => v.clone(),
        _ => "Authorization failed; start sign-in again".into(),
    }
}
fn validate_verification(connection: &ForgeConnection, url: &Url) -> AppResult<()> {
    let base = Url::parse(&connection.connection.base_url)?;
    if url.scheme() != base.scheme()
        || url.origin() != base.origin()
        || !url.username().is_empty()
        || url.password().is_some()
        || !(base.path().trim_end_matches('/').is_empty()
            || url
                .path()
                .starts_with(&format!("{}/", base.path().trim_end_matches('/'))))
    {
        return Err(AppError::Security(
            "OAuth verification URL belongs to another site".into(),
        ));
    }
    Ok(())
}
#[cfg(test)]
#[path = "../test/forge/oauth.rs"]
mod tests;

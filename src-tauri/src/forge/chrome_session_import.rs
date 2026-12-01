//! User-requested, site-limited reads of Chrome's macOS sign-in cookies.
//! Cookie values and Chrome's key stay out of frontend IPC and diagnostics.
use crate::error::{AppError, AppResult};
use serde::Serialize;
use url::Url;
use zeroize::Zeroizing;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChromeProfile {
    pub id: String,
    pub name: String,
}

#[derive(Clone)]
pub(crate) struct ImportedCookie {
    pub name: String,
    pub value: Zeroizing<String>,
    pub domain: String,
    pub host_only: bool,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: Option<String>,
    pub expires_unix: Option<f64>,
}

impl std::fmt::Debug for ImportedCookie {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImportedCookie")
            .field("name", &self.name)
            .field("value", &"[redacted]")
            .field("domain", &self.domain)
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn discover_profiles() -> AppResult<(Vec<ChromeProfile>, bool)> {
    Ok((Vec::new(), false))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn read_cookies(_profile_id: &str, _target: &Url) -> AppResult<Vec<ImportedCookie>> {
    Err(AppError::InvalidInput(
        "Chrome session import is available on macOS".into(),
    ))
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn select_profile(_app: tauri::AppHandle) -> AppResult<Option<ChromeProfile>> {
    Err(AppError::InvalidInput(
        "Chrome session import is available on macOS".into(),
    ))
}

#[cfg(target_os = "macos")]
pub(crate) use mac::{discover_profiles, read_cookies, select_profile};

#[cfg(target_os = "macos")]
#[path = "chrome_session_import/macos.rs"]
mod mac;

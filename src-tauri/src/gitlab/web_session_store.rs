use std::{
    collections::{HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::AppResult;

use super::{is_gitlab_remember_cookie, web_session_cookie_matches, WebSessionCookie};

const PERSISTED_SESSION_COOKIES_VERSION: u32 = 1;
const MAX_PERSISTED_SESSION_COOKIES: usize = 512;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct PersistedSessionCookie {
    pub(super) name: String,
    pub(super) value: String,
    pub(super) domain: String,
    pub(super) path: String,
    pub(super) secure: bool,
    pub(super) http_only: bool,
    #[serde(default)]
    pub(super) same_site: Option<String>,
}

impl std::fmt::Debug for PersistedSessionCookie {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PersistedSessionCookie")
            .field("name", &self.name)
            .field("domain", &self.domain)
            .field("path", &self.path)
            .field("secure", &self.secure)
            .field("http_only", &self.http_only)
            .field("same_site", &self.same_site)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedSessionCookieFile {
    version: u32,
    cookies: Vec<PersistedSessionCookie>,
}

pub(super) fn valid_store_id(store_id: &str) -> bool {
    !store_id.is_empty()
        && store_id.len() <= 80
        && store_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

pub(super) fn persisted_session_cookies_path(root: &Path, store_id: &str) -> Option<PathBuf> {
    if !valid_store_id(store_id) {
        return None;
    }
    Some(root.join(format!("{store_id}.json")))
}

pub(super) fn cookie_domain_matches_host(cookie_domain: &str, host: &str) -> bool {
    let host = host.trim().to_ascii_lowercase();
    let domain = cookie_domain
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if host.is_empty() || domain.is_empty() {
        return false;
    }
    host == domain
        || (cookie_domain.trim().starts_with('.')
            && host
                .strip_suffix(&domain)
                .is_some_and(|prefix| prefix.ends_with('.')))
}

pub(super) fn format_set_cookie_header(
    cookie: &PersistedSessionCookie,
) -> Option<(String, String)> {
    let name = cookie.name.trim();
    if name.is_empty()
        || name
            .chars()
            .any(|character| character.is_control() || matches!(character, ';' | '='))
        || cookie
            .value
            .chars()
            .any(|character| character.is_control() || character == ';')
    {
        return None;
    }
    let raw_domain = cookie.domain.trim();
    let host = raw_domain.trim_start_matches('.');
    if host.is_empty()
        || host.chars().any(|character| {
            character.is_control()
                || character.is_whitespace()
                || matches!(character, '/' | '?' | '#' | ';')
        })
    {
        return None;
    }
    let path = if cookie.path.starts_with('/')
        && !cookie
            .path
            .chars()
            .any(|character| character.is_control() || character == ';')
    {
        cookie.path.as_str()
    } else {
        "/"
    };
    let scheme = if cookie.secure { "https" } else { "http" };
    let origin_url = format!("{scheme}://{host}{path}");
    Url::parse(&origin_url).ok()?;

    let mut header = format!("{name}={}; Path={path}", cookie.value);
    if raw_domain.starts_with('.') {
        header.push_str("; Domain=");
        header.push_str(host);
    }
    if cookie.secure {
        header.push_str("; Secure");
    }
    if cookie.http_only {
        header.push_str("; HttpOnly");
    }
    if let Some(same_site) = cookie.same_site.as_deref() {
        if same_site.eq_ignore_ascii_case("lax") {
            header.push_str("; SameSite=Lax");
        } else if same_site.eq_ignore_ascii_case("strict") {
            header.push_str("; SameSite=Strict");
        } else if same_site.eq_ignore_ascii_case("none") && cookie.secure {
            header.push_str("; SameSite=None");
        }
    }
    Some((origin_url, header))
}

pub(super) fn deduplicate_persisted_cookies(
    cookies: &[PersistedSessionCookie],
) -> Vec<PersistedSessionCookie> {
    let mut order = Vec::new();
    let mut latest = HashMap::new();
    for cookie in cookies {
        if format_set_cookie_header(cookie).is_none() {
            continue;
        }
        let key = (
            cookie.domain.trim().to_ascii_lowercase(),
            if cookie.path.is_empty() {
                "/".to_owned()
            } else {
                cookie.path.clone()
            },
            cookie.name.trim().to_owned(),
        );
        if !latest.contains_key(&key) {
            order.push(key.clone());
        }
        latest.insert(key, cookie.clone());
    }
    let mut result = Vec::with_capacity(order.len().min(MAX_PERSISTED_SESSION_COOKIES));
    for key in order.into_iter().take(MAX_PERSISTED_SESSION_COOKIES) {
        if let Some(cookie) = latest.remove(&key) {
            result.push(cookie);
        }
    }
    result
}

pub(super) fn load_persisted_session_cookies(
    root: &Path,
    store_id: &str,
) -> Vec<PersistedSessionCookie> {
    let Some(path) = persisted_session_cookies_path(root, store_id) else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_slice::<PersistedSessionCookieFile>(&bytes) else {
        return Vec::new();
    };
    if parsed.version != PERSISTED_SESSION_COOKIES_VERSION {
        return Vec::new();
    }
    deduplicate_persisted_cookies(&parsed.cookies)
}

pub(super) fn save_persisted_session_cookies(
    root: &Path,
    store_id: &str,
    cookies: &[PersistedSessionCookie],
) -> AppResult<()> {
    let Some(path) = persisted_session_cookies_path(root, store_id) else {
        return Ok(());
    };
    let normalized = deduplicate_persisted_cookies(cookies);
    if normalized.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    std::fs::create_dir_all(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700));
    }
    let payload = serde_json::to_vec(&PersistedSessionCookieFile {
        version: PERSISTED_SESSION_COOKIES_VERSION,
        cookies: normalized,
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    temp.write_all(&payload)?;
    temp.as_file().sync_all()?;
    temp.persist(&path).map_err(|error| error.error)?;
    Ok(())
}

pub(super) fn clear_persisted_session_cookies_for_host(
    root: &Path,
    store_id: &str,
    host: &str,
) -> AppResult<()> {
    let existing = load_persisted_session_cookies(root, store_id);
    if existing.is_empty() {
        return Ok(());
    }
    let remaining: Vec<PersistedSessionCookie> = existing
        .into_iter()
        .filter(|cookie| !cookie_domain_matches_host(&cookie.domain, host))
        .collect();
    save_persisted_session_cookies(root, store_id, &remaining)
}

pub(super) fn delete_persisted_session_cookies_for_store(root: &Path, store_id: &str) {
    if let Some(path) = persisted_session_cookies_path(root, store_id) {
        let _ = std::fs::remove_file(path);
    }
}

pub(super) fn filter_signed_out_session_cookies(
    cookies: Vec<PersistedSessionCookie>,
    signed_out_hosts: &HashSet<String>,
) -> Vec<PersistedSessionCookie> {
    if signed_out_hosts.is_empty() {
        return cookies;
    }
    cookies
        .into_iter()
        .filter(|cookie| {
            !signed_out_hosts
                .iter()
                .any(|host| cookie_domain_matches_host(&cookie.domain, host))
        })
        .collect()
}

pub(super) fn has_persisted_login_cookie(
    live_cookies: &[WebSessionCookie],
    restored_cookies: &[PersistedSessionCookie],
    target: &Url,
) -> bool {
    if live_cookies
        .iter()
        .any(|cookie| is_gitlab_remember_cookie(&cookie.name))
    {
        return true;
    }
    restored_cookies.iter().any(|restored| {
        let candidate = WebSessionCookie {
            name: restored.name.clone(),
            value: String::new(),
            domain: restored.domain.clone(),
            path: restored.path.clone(),
            secure: restored.secure,
        };
        web_session_cookie_matches(&candidate, target)
            && live_cookies.iter().any(|live| {
                live.name == restored.name
                    && live.domain.eq_ignore_ascii_case(&restored.domain)
                    && live.path == restored.path
            })
    })
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        cell::RefCell,
        collections::{HashMap, HashSet},
        ptr::NonNull,
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        },
        time::Duration,
    };

    use block2::RcBlock;
    use objc2::{rc::Retained, MainThreadMarker};
    use objc2_foundation::{NSArray, NSDictionary, NSHTTPCookie, NSString, NSURL, NSUUID};
    use objc2_web_kit::WKWebsiteDataStore;
    use parking_lot::Mutex;
    use tauri::AppHandle;
    use tokio::{sync::oneshot, time::timeout};

    use crate::error::{AppError, AppResult};

    use super::{format_set_cookie_header, PersistedSessionCookie};
    use crate::gitlab::web_data_store_identifier;

    thread_local! {
        // Keep WKWebsiteDataStore instances alive across restore -> WKWebView
        // creation (and when all tabs of a store are temporarily closed) so
        // WebKit does not tear down the NetworkProcess and drop session cookies.
        static RETAINED_DATA_STORES: RefCell<HashMap<String, Retained<WKWebsiteDataStore>>> =
            RefCell::new(HashMap::new());
    }

    fn retained_data_store(store_id: &str, mtm: MainThreadMarker) -> Retained<WKWebsiteDataStore> {
        RETAINED_DATA_STORES.with(|stores| {
            let mut stores = stores.borrow_mut();
            if let Some(existing) = stores.get(store_id) {
                return existing.clone();
            }
            let identifier = NSUUID::from_bytes(web_data_store_identifier(store_id));
            let store = unsafe { WKWebsiteDataStore::dataStoreForIdentifier(&identifier, mtm) };
            stores.insert(store_id.to_owned(), store.clone());
            store
        })
    }

    pub(super) fn release_retained_data_store(app: &AppHandle, store_id: &str) {
        let store_id = store_id.to_owned();
        let _ = app.run_on_main_thread(move || {
            RETAINED_DATA_STORES.with(|stores| {
                stores.borrow_mut().remove(&store_id);
            });
        });
    }

    pub(super) fn persisted_cookie_to_ns_http_cookie(
        cookie: &PersistedSessionCookie,
    ) -> Option<Retained<NSHTTPCookie>> {
        let (origin_url, header_value) = format_set_cookie_header(cookie)?;
        let ns_url = NSURL::URLWithString(&NSString::from_str(&origin_url))?;
        let header_name = NSString::from_str("Set-Cookie");
        let header_value = NSString::from_str(&header_value);
        let headers = NSDictionary::from_slices(&[&*header_name], &[&*header_value]);
        let parsed = NSHTTPCookie::cookiesWithResponseHeaderFields_forURL(&headers, &ns_url);
        parsed.firstObject()
    }

    fn ns_http_cookie_to_persisted(cookie: &NSHTTPCookie) -> Option<PersistedSessionCookie> {
        if !cookie.isSessionOnly() {
            return None;
        }
        let name = cookie.name().to_string();
        let value = cookie.value().to_string();
        let domain = cookie.domain().to_string();
        if name.is_empty() || domain.is_empty() {
            return None;
        }
        let path = cookie.path().to_string();
        let same_site = cookie.sameSitePolicy().map(|policy| policy.to_string());
        Some(PersistedSessionCookie {
            name,
            value,
            domain,
            path: if path.is_empty() {
                "/".to_owned()
            } else {
                path
            },
            secure: cookie.isSecure(),
            http_only: cookie.isHTTPOnly(),
            same_site,
        })
    }

    pub(super) async fn read_platform_web_session_cookies(
        app: &AppHandle,
        store_id: &str,
    ) -> AppResult<Vec<PersistedSessionCookie>> {
        let (sender, receiver) = oneshot::channel::<Vec<PersistedSessionCookie>>();
        let sender = Arc::new(Mutex::new(Some(sender)));
        let store_id = store_id.to_owned();
        app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                if let Some(sender) = sender.lock().take() {
                    let _ = sender.send(Vec::new());
                }
                return;
            };
            let data_store = retained_data_store(&store_id, mtm);
            unsafe {
                let cookie_store = data_store.httpCookieStore();
                let callback_sender = Arc::clone(&sender);
                cookie_store.getAllCookies(&RcBlock::new(
                    move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
                        let session_cookies = cookies
                            .as_ref()
                            .iter()
                            .filter_map(|cookie| ns_http_cookie_to_persisted(&cookie))
                            .collect();
                        if let Some(sender) = callback_sender.lock().take() {
                            let _ = sender.send(session_cookies);
                        }
                    },
                ));
            }
        })
        .map_err(|error| AppError::Runtime(error.to_string()))?;

        timeout(Duration::from_secs(5), receiver)
            .await
            .map_err(|_| AppError::Runtime("GitLab web session cookie read timed out".into()))?
            .map_err(|_| AppError::Runtime("GitLab web session cookie read was cancelled".into()))
    }

    pub(super) async fn restore_platform_web_session_cookies(
        app: &AppHandle,
        store_id: &str,
        cookies: &[PersistedSessionCookie],
    ) -> Vec<PersistedSessionCookie> {
        if cookies.is_empty() {
            return Vec::new();
        }
        let (sender, receiver) = oneshot::channel::<Vec<PersistedSessionCookie>>();
        let sender = Arc::new(Mutex::new(Some(sender)));
        let store_id = store_id.to_owned();
        let cookies = cookies.to_vec();
        let dispatched = app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                if let Some(sender) = sender.lock().take() {
                    let _ = sender.send(Vec::new());
                }
                return;
            };
            let data_store = retained_data_store(&store_id, mtm);
            unsafe {
                let cookie_store = data_store.httpCookieStore();
                let cookie_store_for_set = cookie_store.clone();
                let callback_sender = Arc::clone(&sender);
                cookie_store.getAllCookies(&RcBlock::new(
                    move |existing: NonNull<NSArray<NSHTTPCookie>>| {
                        let existing_keys: HashSet<(String, String, String)> = existing
                            .as_ref()
                            .iter()
                            .map(|cookie| {
                                let path = cookie.path().to_string();
                                (
                                    cookie.domain().to_string().to_ascii_lowercase(),
                                    if path.is_empty() {
                                        "/".to_owned()
                                    } else {
                                        path
                                    },
                                    cookie.name().to_string(),
                                )
                            })
                            .collect();

                        let mut pending: Vec<(PersistedSessionCookie, Retained<NSHTTPCookie>)> =
                            Vec::new();
                        for cookie in &cookies {
                            let path = if cookie.path.is_empty() {
                                "/".to_owned()
                            } else {
                                cookie.path.clone()
                            };
                            let key = (
                                cookie.domain.trim().to_ascii_lowercase(),
                                path,
                                cookie.name.trim().to_owned(),
                            );
                            if existing_keys.contains(&key) {
                                continue;
                            }
                            if let Some(ns_cookie) = persisted_cookie_to_ns_http_cookie(cookie) {
                                pending.push((cookie.clone(), ns_cookie));
                            }
                        }

                        if pending.is_empty() {
                            if let Some(sender) = callback_sender.lock().take() {
                                let _ = sender.send(Vec::new());
                            }
                            return;
                        }

                        let remaining = Arc::new(AtomicUsize::new(pending.len()));
                        let restored = Arc::new(
                            pending
                                .iter()
                                .map(|(cookie, _)| cookie.clone())
                                .collect::<Vec<_>>(),
                        );
                        for (_, ns_cookie) in pending {
                            let remaining = Arc::clone(&remaining);
                            let restored = Arc::clone(&restored);
                            let done_sender = Arc::clone(&callback_sender);
                            let done = RcBlock::new(move || {
                                if remaining.fetch_sub(1, Ordering::AcqRel) == 1 {
                                    if let Some(sender) = done_sender.lock().take() {
                                        let _ = sender.send((*restored).clone());
                                    }
                                }
                            });
                            cookie_store_for_set
                                .setCookie_completionHandler(&ns_cookie, Some(&done));
                        }
                    },
                ));
            }
        });
        if dispatched.is_err() {
            return Vec::new();
        }
        timeout(Duration::from_secs(5), receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default()
    }
}

#[cfg(target_os = "macos")]
pub(super) async fn read_platform_web_session_cookies(
    app: &AppHandle,
    store_id: &str,
) -> AppResult<Vec<PersistedSessionCookie>> {
    macos::read_platform_web_session_cookies(app, store_id).await
}

#[cfg(target_os = "macos")]
pub(super) async fn restore_platform_web_session_cookies(
    app: &AppHandle,
    store_id: &str,
    cookies: &[PersistedSessionCookie],
) -> Vec<PersistedSessionCookie> {
    macos::restore_platform_web_session_cookies(app, store_id, cookies).await
}

#[cfg(target_os = "macos")]
pub(super) fn release_retained_data_store(app: &AppHandle, store_id: &str) {
    macos::release_retained_data_store(app, store_id);
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn read_platform_web_session_cookies(
    _app: &AppHandle,
    _store_id: &str,
) -> AppResult<Vec<PersistedSessionCookie>> {
    Ok(Vec::new())
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn restore_platform_web_session_cookies(
    _app: &AppHandle,
    _store_id: &str,
    _cookies: &[PersistedSessionCookie],
) -> Vec<PersistedSessionCookie> {
    Vec::new()
}

#[cfg(not(target_os = "macos"))]
pub(super) fn release_retained_data_store(_app: &AppHandle, _store_id: &str) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_cookie(domain: &str, name: &str, value: &str) -> PersistedSessionCookie {
        PersistedSessionCookie {
            name: name.into(),
            value: value.into(),
            domain: domain.into(),
            path: "/".into(),
            secure: true,
            http_only: true,
            same_site: Some("Lax".into()),
        }
    }

    #[test]
    fn persists_deduplicates_and_clears_session_cookies_per_host() {
        let dir = tempfile::tempdir().unwrap();
        let store_id = "01a1dd8c-683c-7200-a3ad-b16dc54db1d6";
        let cookies = vec![
            sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "old-session"),
            sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "fresh-session"),
            sample_cookie("gitlab.idatatlas.com", "_gitlab_session", "other-session"),
        ];
        save_persisted_session_cookies(dir.path(), store_id, &cookies).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = persisted_session_cookies_path(dir.path(), store_id).unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let loaded = load_persisted_session_cookies(dir.path(), store_id);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].value, "fresh-session");
        assert_eq!(loaded[1].domain, "gitlab.idatatlas.com");

        clear_persisted_session_cookies_for_host(dir.path(), store_id, "gitlab.aiyou178.com")
            .unwrap();
        let after_sign_out = load_persisted_session_cookies(dir.path(), store_id);
        assert_eq!(after_sign_out.len(), 1);
        assert_eq!(after_sign_out[0].domain, "gitlab.idatatlas.com");

        clear_persisted_session_cookies_for_host(dir.path(), store_id, "gitlab.idatatlas.com")
            .unwrap();
        assert!(load_persisted_session_cookies(dir.path(), store_id).is_empty());
        assert!(!persisted_session_cookies_path(dir.path(), store_id)
            .unwrap()
            .exists());
    }

    #[test]
    fn rejects_invalid_store_ids_for_session_cookie_paths() {
        let dir = tempfile::tempdir().unwrap();
        assert!(persisted_session_cookies_path(dir.path(), "../escape").is_none());
        assert!(persisted_session_cookies_path(dir.path(), "").is_none());
        assert!(persisted_session_cookies_path(dir.path(), "valid-store-123").is_some());
    }

    #[test]
    fn recognizes_restored_session_cookies_without_accepting_anonymous_sessions() {
        let target = Url::parse("https://gitlab.aiyou178.com/api/v4/user").unwrap();
        let live_gitlab_session = vec![WebSessionCookie {
            name: "_gitlab_session".into(),
            value: "rotated-session".into(),
            domain: "gitlab.aiyou178.com".into(),
            path: "/".into(),
            secure: true,
        }];

        assert!(!has_persisted_login_cookie(
            &live_gitlab_session,
            &[],
            &target
        ));

        let restored_other_host = vec![sample_cookie(
            "gitlab.idatatlas.com",
            "_gitlab_session",
            "other",
        )];
        assert!(!has_persisted_login_cookie(
            &live_gitlab_session,
            &restored_other_host,
            &target
        ));

        let restored_same_host = vec![sample_cookie(
            "gitlab.aiyou178.com",
            "_gitlab_session",
            "initial-session",
        )];
        assert!(has_persisted_login_cookie(
            &live_gitlab_session,
            &restored_same_host,
            &target
        ));

        let live_remember = vec![WebSessionCookie {
            name: "remember_user_token".into(),
            value: "token".into(),
            domain: "gitlab.aiyou178.com".into(),
            path: "/".into(),
            secure: true,
        }];
        assert!(has_persisted_login_cookie(&live_remember, &[], &target));
    }

    #[test]
    fn formats_host_only_and_domain_set_cookie_headers_safely() {
        let host_only = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "abc=123");
        let (url, header) = format_set_cookie_header(&host_only).unwrap();
        assert_eq!(url, "https://gitlab.aiyou178.com/");
        assert_eq!(
            header,
            "_gitlab_session=abc=123; Path=/; Secure; HttpOnly; SameSite=Lax"
        );

        let domain_cookie = PersistedSessionCookie {
            domain: ".aiyou178.com".into(),
            path: "/gitlab".into(),
            secure: false,
            http_only: false,
            same_site: Some("Strict".into()),
            ..host_only.clone()
        };
        let (url, header) = format_set_cookie_header(&domain_cookie).unwrap();
        assert_eq!(url, "http://aiyou178.com/gitlab");
        assert_eq!(
            header,
            "_gitlab_session=abc=123; Path=/gitlab; Domain=aiyou178.com; SameSite=Strict"
        );

        let injected = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "abc; Path=/evil");
        assert!(format_set_cookie_header(&injected).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn round_trips_session_cookies_through_ns_http_cookie() {
        let host_only = sample_cookie("gitlab.aiyou178.com", "_gitlab_session", "secret-val");
        let ns_host_only = macos::persisted_cookie_to_ns_http_cookie(&host_only).unwrap();
        assert_eq!(ns_host_only.name().to_string(), "_gitlab_session");
        assert_eq!(ns_host_only.value().to_string(), "secret-val");
        assert_eq!(ns_host_only.domain().to_string(), "gitlab.aiyou178.com");
        assert_eq!(ns_host_only.path().to_string(), "/");
        assert!(ns_host_only.isSecure());
        assert!(ns_host_only.isHTTPOnly());
        assert!(ns_host_only.isSessionOnly());
        assert_eq!(
            ns_host_only
                .sameSitePolicy()
                .map(|value| value.to_string().to_ascii_lowercase()),
            Some("lax".into())
        );

        let subdomain = PersistedSessionCookie {
            domain: ".aiyou178.com".into(),
            path: "/sub".into(),
            http_only: false,
            same_site: None,
            ..host_only
        };
        let ns_subdomain = macos::persisted_cookie_to_ns_http_cookie(&subdomain).unwrap();
        assert_eq!(ns_subdomain.domain().to_string(), ".aiyou178.com");
        assert_eq!(ns_subdomain.path().to_string(), "/sub");
        assert!(ns_subdomain.isSecure());
        assert!(!ns_subdomain.isHTTPOnly());
        assert!(ns_subdomain.isSessionOnly());
    }
}

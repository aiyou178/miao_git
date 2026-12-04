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

#[cfg(any(target_os = "macos", test))]
use crate::{error::AppError, forge::chrome_session_import::ImportedCookie};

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

#[cfg(any(target_os = "macos", test))]
fn selected_chrome_import_cookie(host: &str, domain: &str, path: &str, name: &str) -> bool {
    path == "/"
        && matches!(name, "_gitlab_session" | "remember_user_token")
        && (domain.eq_ignore_ascii_case(host) || domain.eq_ignore_ascii_case(&format!(".{host}")))
}

#[cfg(any(target_os = "macos", test))]
fn chrome_import_error() -> AppError {
    AppError::Security("Chrome supplied unsupported GitLab login cookie attributes".into())
}

#[cfg(any(target_os = "macos", test))]
fn canonical_chrome_import_domain(host: &str, cookie: &ImportedCookie) -> String {
    if cookie.host_only {
        host.to_owned()
    } else {
        format!(".{host}")
    }
}

#[cfg(any(target_os = "macos", test))]
fn prepare_chrome_import_headers(
    host: &str,
    cookies: &[ImportedCookie],
) -> AppResult<Vec<zeroize::Zeroizing<String>>> {
    let origin = Url::parse(&format!("https://{host}/")).map_err(|_| chrome_import_error())?;
    if host.is_empty()
        || origin.host_str() != Some(host)
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.port().is_some()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || cookies.is_empty()
        || cookies.len() > 16
    {
        return Err(chrome_import_error());
    }
    let now = chrono::Utc::now().timestamp_millis() as f64 / 1000.0;
    let mut names = HashSet::new();
    let mut headers = Vec::with_capacity(cookies.len());
    for cookie in cookies {
        if !selected_chrome_import_cookie(host, &cookie.domain, &cookie.path, &cookie.name)
            || cookie.host_only && !cookie.domain.eq_ignore_ascii_case(host)
            || !cookie.secure
            || cookie.value.is_empty()
            || cookie.value.len() > 8192
            || cookie
                .value
                .chars()
                .any(|character| character.is_control() || matches!(character, ';' | '\\'))
            || !matches!(cookie.same_site.as_deref(), Some("Lax" | "Strict" | "None"))
            || !names.insert(cookie.name.as_str())
        {
            return Err(chrome_import_error());
        }
        let mut header =
            zeroize::Zeroizing::new(format!("{}={}; Path=/", cookie.name, cookie.value.as_str()));
        if !cookie.host_only {
            header.push_str("; Domain=");
            header.push_str(host);
        }
        header.push_str("; Secure");
        if cookie.http_only {
            header.push_str("; HttpOnly");
        }
        header.push_str("; SameSite=");
        header.push_str(
            cookie
                .same_site
                .as_deref()
                .ok_or_else(chrome_import_error)?,
        );
        if let Some(expires) = cookie.expires_unix {
            if !expires.is_finite() || expires <= now || expires > 253_402_300_799.0 {
                return Err(chrome_import_error());
            }
            let date = chrono::DateTime::<chrono::Utc>::from_timestamp(expires.floor() as i64, 0)
                .ok_or_else(chrome_import_error)?;
            header.push_str("; Expires=");
            header.push_str(&date.format("%a, %d %b %Y %H:%M:%S GMT").to_string());
        }
        headers.push(header);
    }
    Ok(headers)
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        cell::{Cell, RefCell},
        collections::{HashMap, HashSet},
        ptr::NonNull,
        rc::Rc,
        sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc,
        },
        time::Duration,
    };

    use block2::RcBlock;
    use objc2::{rc::Retained, MainThreadMarker};
    use objc2_foundation::{NSArray, NSDictionary, NSHTTPCookie, NSString, NSURL, NSUUID};
    use objc2_web_kit::{WKHTTPCookieStore, WKWebsiteDataStore};
    use parking_lot::Mutex;
    use tauri::AppHandle;
    use tokio::{sync::oneshot, time::timeout};

    use crate::error::{AppError, AppResult};

    use super::{
        canonical_chrome_import_domain, chrome_import_error, format_set_cookie_header,
        prepare_chrome_import_headers, selected_chrome_import_cookie, ImportedCookie,
        PersistedSessionCookie,
    };
    use crate::gitlab::web_data_store_identifier;

    thread_local! {
        // Keep WKWebsiteDataStore instances alive across restore -> WKWebView
        // creation (and when all tabs of a store are temporarily closed) so
        // WebKit does not tear down the NetworkProcess and drop session cookies.
        static RETAINED_DATA_STORES: RefCell<HashMap<String, Retained<WKWebsiteDataStore>>> =
            RefCell::new(HashMap::new());
        static CHROME_IMPORTS: RefCell<HashMap<String, Rc<ChromeImport>>> = RefCell::new(HashMap::new());
    }

    struct ChromeImport {
        store: Retained<WKHTTPCookieStore>,
        host: String,
        expected: Vec<ImportedCookie>,
        incoming: Vec<Retained<NSHTTPCookie>>,
        original: Vec<Retained<NSHTTPCookie>>,
        cancelled: Arc<AtomicBool>,
    }

    type ImportSender = Arc<Mutex<Option<oneshot::Sender<AppResult<()>>>>>;

    #[derive(Clone, Copy)]
    enum ImportStep {
        DeleteSelected,
        SetIncoming,
        VerifyIncoming,
        RestoreOriginal,
        VerifyOriginal,
    }

    fn complete_import_step(sender: &ImportSender, result: AppResult<()>) {
        if let Some(sender) = sender.lock().take() {
            let _ = sender.send(result);
        }
    }

    fn import_runtime_error() -> AppError {
        AppError::Runtime("The app could not update its GitLab login cookies".into())
    }

    pub(super) fn imported_cookie_matches_native(
        host: &str,
        expected: &ImportedCookie,
        actual: &NSHTTPCookie,
    ) -> bool {
        let value = zeroize::Zeroizing::new(actual.value().to_string());
        let expiry = actual
            .expiresDate()
            .map(|date| date.timeIntervalSince1970());
        let same_site = actual.sameSitePolicy().map(|policy| policy.to_string());
        // Older Foundation versions expose SameSite=None as nil. The import
        // header still specifies the policy, and an unspecified Chrome policy is rejected.
        let same_site = same_site.as_deref().unwrap_or("None");
        actual.name().to_string() == expected.name
            && value.as_str() == expected.value.as_str()
            && actual.domain().to_string() == canonical_chrome_import_domain(host, expected)
            && actual.path().to_string() == expected.path
            && actual.isSecure() == expected.secure
            && actual.isHTTPOnly() == expected.http_only
            && actual.isSessionOnly() == expected.expires_unix.is_none()
            && expected
                .same_site
                .as_deref()
                .is_some_and(|policy| same_site.eq_ignore_ascii_case(policy))
            && match (expiry, expected.expires_unix) {
                (None, None) => true,
                (Some(actual), Some(expected)) => (actual - expected).abs() <= 1.0,
                _ => false,
            }
    }

    pub(super) fn imported_cookie_to_native(
        host: &str,
        expected: &ImportedCookie,
        header: &str,
    ) -> AppResult<Retained<NSHTTPCookie>> {
        let url = NSURL::URLWithString(&NSString::from_str(&format!("https://{host}/")))
            .ok_or_else(chrome_import_error)?;
        let field = NSString::from_str("Set-Cookie");
        let value = NSString::from_str(header);
        let headers = NSDictionary::from_slices(&[&*field], &[&*value]);
        let parsed = NSHTTPCookie::cookiesWithResponseHeaderFields_forURL(&headers, &url);
        if parsed.count() != 1 {
            return Err(chrome_import_error());
        }
        let native = parsed.firstObject().ok_or_else(chrome_import_error)?;
        if !imported_cookie_matches_native(host, expected, &native) {
            return Err(chrome_import_error());
        }
        Ok(native)
    }

    fn selected_native_cookie(host: &str, cookie: &NSHTTPCookie) -> bool {
        selected_chrome_import_cookie(
            host,
            &cookie.domain().to_string(),
            &cookie.path().to_string(),
            &cookie.name().to_string(),
        )
    }

    pub(super) fn native_cookies_equal(expected: &NSHTTPCookie, actual: &NSHTTPCookie) -> bool {
        expected.name() == actual.name()
            && expected.value() == actual.value()
            && expected.domain() == actual.domain()
            && expected.path() == actual.path()
            && expected.isSecure() == actual.isSecure()
            && expected.isHTTPOnly() == actual.isHTTPOnly()
            && expected.isSessionOnly() == actual.isSessionOnly()
            && expected.sameSitePolicy() == actual.sameSitePolicy()
            && match (expected.expiresDate(), actual.expiresDate()) {
                (None, None) => true,
                (Some(left), Some(right)) => {
                    (left.timeIntervalSince1970() - right.timeIntervalSince1970()).abs() <= 1.0
                }
                _ => false,
            }
    }

    fn change_cookie_batch(
        store: &WKHTTPCookieStore,
        cookies: &[Retained<NSHTTPCookie>],
        delete: bool,
        sender: ImportSender,
    ) {
        if cookies.is_empty() {
            complete_import_step(&sender, Ok(()));
            return;
        }
        let remaining = Rc::new(Cell::new(cookies.len()));
        for cookie in cookies {
            let remaining = Rc::clone(&remaining);
            let sender = Arc::clone(&sender);
            let callback = RcBlock::new(move || {
                remaining.set(remaining.get() - 1);
                if remaining.get() == 0 {
                    complete_import_step(&sender, Ok(()));
                }
            });
            unsafe {
                if delete {
                    store.deleteCookie_completionHandler(cookie, Some(&callback));
                } else {
                    store.setCookie_completionHandler(cookie, Some(&callback));
                }
            }
        }
    }

    pub(super) async fn wait_import_completion(
        receiver: oneshot::Receiver<AppResult<()>>,
        mutating: bool,
        deadline: Duration,
    ) -> AppResult<()> {
        // WebKit does not cancel a dispatched mutation when its Rust receiver
        // times out. Drain set/delete callbacks before any rollback can begin.
        let received = if mutating {
            receiver.await
        } else {
            timeout(deadline, receiver)
                .await
                .map_err(|_| import_runtime_error())?
        };
        received.map_err(|_| import_runtime_error())?
    }

    async fn begin_chrome_import(
        app: &AppHandle,
        id: &str,
        store_id: &str,
        host: &str,
        cookies: Vec<ImportedCookie>,
        cancelled: Arc<AtomicBool>,
    ) -> AppResult<()> {
        let (sender, receiver) = oneshot::channel();
        let sender = Arc::new(Mutex::new(Some(sender)));
        let id = id.to_owned();
        let store_id = store_id.to_owned();
        let host = host.to_owned();
        app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                complete_import_step(&sender, Err(import_runtime_error()));
                return;
            };
            let prepared = prepare_chrome_import_headers(&host, &cookies).and_then(|headers| {
                cookies
                    .iter()
                    .zip(headers)
                    .map(|(cookie, header)| imported_cookie_to_native(&host, cookie, &header))
                    .collect::<AppResult<Vec<_>>>()
            });
            let incoming = match prepared {
                Ok(incoming) => incoming,
                Err(error) => {
                    complete_import_step(&sender, Err(error));
                    return;
                }
            };
            if cancelled.load(Ordering::Acquire) {
                complete_import_step(&sender, Err(import_runtime_error()));
                return;
            }
            let data_store = retained_data_store(&store_id, mtm);
            let store = unsafe { data_store.httpCookieStore() };
            let callback_store = store.clone();
            unsafe {
                store.getAllCookies(&RcBlock::new(move |all: NonNull<NSArray<NSHTTPCookie>>| {
                    if cancelled.load(Ordering::Acquire) {
                        complete_import_step(&sender, Err(import_runtime_error()));
                        return;
                    }
                    let original = all
                        .as_ref()
                        .iter()
                        .filter(|cookie| selected_native_cookie(&host, cookie))
                        .collect();
                    CHROME_IMPORTS.with(|imports| {
                        imports.borrow_mut().insert(
                            id.clone(),
                            Rc::new(ChromeImport {
                                store: callback_store.clone(),
                                host: host.clone(),
                                expected: cookies.clone(),
                                incoming: incoming.clone(),
                                original,
                                cancelled: Arc::clone(&cancelled),
                            }),
                        );
                    });
                    complete_import_step(&sender, Ok(()));
                }));
            }
        })
        .map_err(|_| import_runtime_error())?;
        wait_import_completion(receiver, false, Duration::from_secs(5)).await
    }

    async fn chrome_import_step(
        app: &AppHandle,
        id: &str,
        operation: ImportStep,
        rollback: bool,
    ) -> AppResult<()> {
        let (sender, receiver) = oneshot::channel();
        let sender = Arc::new(Mutex::new(Some(sender)));
        let id = id.to_owned();
        app.run_on_main_thread(move || {
            let transaction = CHROME_IMPORTS.with(|imports| imports.borrow().get(&id).cloned());
            let Some(transaction) = transaction else {
                complete_import_step(&sender, Err(import_runtime_error()));
                return;
            };
            if !rollback && transaction.cancelled.load(Ordering::Acquire) {
                complete_import_step(&sender, Err(import_runtime_error()));
                return;
            }
            match operation {
                ImportStep::SetIncoming => {
                    change_cookie_batch(&transaction.store, &transaction.incoming, false, sender)
                }
                ImportStep::RestoreOriginal => {
                    change_cookie_batch(&transaction.store, &transaction.original, false, sender)
                }
                ImportStep::DeleteSelected
                | ImportStep::VerifyIncoming
                | ImportStep::VerifyOriginal => {
                    let callback_transaction = Rc::clone(&transaction);
                    unsafe {
                        transaction.store.getAllCookies(&RcBlock::new(
                            move |all: NonNull<NSArray<NSHTTPCookie>>| {
                                let transaction = &callback_transaction;
                                if !rollback && transaction.cancelled.load(Ordering::Acquire) {
                                    complete_import_step(&sender, Err(import_runtime_error()));
                                    return;
                                }
                                let selected: Vec<_> = all
                                    .as_ref()
                                    .iter()
                                    .filter(|cookie| {
                                        selected_native_cookie(&transaction.host, cookie)
                                    })
                                    .collect();
                                if matches!(operation, ImportStep::DeleteSelected) {
                                    change_cookie_batch(
                                        &transaction.store,
                                        &selected,
                                        true,
                                        Arc::clone(&sender),
                                    );
                                    return;
                                }
                                let matches = if matches!(operation, ImportStep::VerifyIncoming) {
                                    selected.len() == transaction.expected.len()
                                        && transaction.expected.iter().all(|expected| {
                                            selected.iter().any(|actual| {
                                                imported_cookie_matches_native(
                                                    &transaction.host,
                                                    expected,
                                                    actual,
                                                )
                                            })
                                        })
                                } else {
                                    selected.len() == transaction.original.len()
                                        && transaction.original.iter().all(|expected| {
                                            selected.iter().any(|actual| {
                                                native_cookies_equal(expected, actual)
                                            })
                                        })
                                };
                                complete_import_step(
                                    &sender,
                                    if matches {
                                        Ok(())
                                    } else {
                                        Err(import_runtime_error())
                                    },
                                );
                            },
                        ));
                    }
                }
            }
        })
        .map_err(|_| import_runtime_error())?;
        let mutating = matches!(
            operation,
            ImportStep::DeleteSelected | ImportStep::SetIncoming | ImportStep::RestoreOriginal
        );
        wait_import_completion(receiver, mutating, Duration::from_secs(5)).await
    }

    async fn rollback_chrome_import(app: &AppHandle, id: &str) -> AppResult<()> {
        chrome_import_step(app, id, ImportStep::DeleteSelected, true).await?;
        chrome_import_step(app, id, ImportStep::RestoreOriginal, true).await?;
        chrome_import_step(app, id, ImportStep::VerifyOriginal, true).await
    }

    fn forget_chrome_import(app: &AppHandle, id: &str) {
        let id = id.to_owned();
        let _ = app.run_on_main_thread(move || {
            CHROME_IMPORTS.with(|imports| imports.borrow_mut().remove(&id));
        });
    }

    struct CancelChromeImport {
        app: AppHandle,
        id: String,
        cancelled: Arc<AtomicBool>,
        armed: bool,
    }

    impl Drop for CancelChromeImport {
        fn drop(&mut self) {
            if !self.armed {
                return;
            }
            self.cancelled.store(true, Ordering::Release);
            let app = self.app.clone();
            let id = self.id.clone();
            tauri::async_runtime::spawn(async move {
                let _ = rollback_chrome_import(&app, &id).await;
                forget_chrome_import(&app, &id);
            });
        }
    }

    pub(super) async fn import_platform_web_session_cookies(
        app: &AppHandle,
        store_id: &str,
        host: &str,
        cookies: &[ImportedCookie],
    ) -> AppResult<()> {
        if !super::valid_store_id(store_id) {
            return Err(chrome_import_error());
        }
        prepare_chrome_import_headers(host, cookies)?;
        let id = uuid::Uuid::new_v4().to_string();
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut guard = CancelChromeImport {
            app: app.clone(),
            id: id.clone(),
            cancelled: Arc::clone(&cancelled),
            armed: true,
        };
        if let Err(error) = begin_chrome_import(
            app,
            &id,
            store_id,
            host,
            cookies.to_vec(),
            Arc::clone(&cancelled),
        )
        .await
        {
            cancelled.store(true, Ordering::Release);
            forget_chrome_import(app, &id);
            guard.armed = false;
            return Err(error);
        }
        let result = async {
            chrome_import_step(app, &id, ImportStep::DeleteSelected, false).await?;
            chrome_import_step(app, &id, ImportStep::SetIncoming, false).await?;
            chrome_import_step(app, &id, ImportStep::VerifyIncoming, false).await
        }
        .await;
        let result = match result {
            Ok(()) => Ok(()),
            Err(error) => {
                cancelled.store(true, Ordering::Release);
                if rollback_chrome_import(app, &id).await.is_ok() {
                    Err(error)
                } else {
                    Err(AppError::Runtime("Chrome login import failed; the app could not fully restore its previous login cookies".into()))
                }
            }
        };
        forget_chrome_import(app, &id);
        guard.armed = false;
        result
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

    pub(super) async fn release_all_data_stores(app: &AppHandle) {
        let (sender, receiver) = oneshot::channel();
        if app
            .run_on_main_thread(move || {
                RETAINED_DATA_STORES.with(|stores| stores.borrow_mut().clear());
                let _ = sender.send(());
            })
            .is_ok()
        {
            let _ = timeout(Duration::from_secs(1), receiver).await;
        }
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
pub(super) async fn import_platform_web_session_cookies(
    app: &AppHandle,
    store_id: &str,
    host: &str,
    cookies: &[crate::forge::chrome_session_import::ImportedCookie],
) -> AppResult<()> {
    macos::import_platform_web_session_cookies(app, store_id, host, cookies).await
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn import_platform_web_session_cookies(
    _app: &AppHandle,
    _store_id: &str,
    _host: &str,
    _cookies: &[crate::forge::chrome_session_import::ImportedCookie],
) -> AppResult<()> {
    Err(crate::error::AppError::InvalidInput(
        "Chrome session import is available on macOS".into(),
    ))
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

#[cfg(target_os = "macos")]
pub(super) async fn release_all_data_stores(app: &AppHandle) {
    macos::release_all_data_stores(app).await;
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn release_all_data_stores(_app: &AppHandle) {}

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
#[path = "../test/forge/web_session_store.rs"]
mod tests;

#[cfg(test)]
#[path = "../test/forge/chrome_cookie_store.rs"]
mod chrome_cookie_store_tests;

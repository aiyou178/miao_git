use super::*;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{NSString, NSURL};
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::{BTreeSet, HashMap},
    ffi::{c_char, c_void},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

// NSOpenPanel and its NSURL scope leases stay on the AppKit main thread. The
// frontend receives only a profile ID, never a URL, bookmark or native path.
thread_local! {
    static PROFILE_ACCESS: RefCell<HashMap<String,DirectoryAccess<Retained<NSURL>>>> = RefCell::new(HashMap::new());
}
// Only native-picker selections enter this process-lifetime metadata cache.
// NSURL objects and their scope leases remain exclusively on the main thread.
static SELECTED_PROFILE_IDS: parking_lot::Mutex<BTreeSet<String>> =
    parking_lot::Mutex::new(BTreeSet::new());

struct DirectoryAccess<T> {
    resource: T,
    release: Option<fn(&T)>,
}

impl<T> DirectoryAccess<T> {
    fn new(resource: T, started: bool, release: fn(&T)) -> Self {
        Self {
            resource,
            release: started.then_some(release),
        }
    }
}

impl<T> Drop for DirectoryAccess<T> {
    fn drop(&mut self) {
        if let Some(release) = self.release.take() {
            release(&self.resource);
        }
    }
}

pub(crate) async fn select_profile(app: tauri::AppHandle) -> AppResult<Option<ChromeProfile>> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(select_profile_on_main_thread());
    })
    .map_err(|_| AppError::Runtime("Chrome's profile folder chooser could not be opened".into()))?;
    receiver
        .await
        .map_err(|_| AppError::Runtime("Chrome's profile folder chooser was closed".into()))?
}

fn select_profile_on_main_thread() -> AppResult<Option<ChromeProfile>> {
    let marker = MainThreadMarker::new().ok_or_else(|| {
        AppError::Runtime("Chrome's profile folder chooser requires the main thread".into())
    })?;
    let panel = NSOpenPanel::openPanel(marker);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setAllowsMultipleSelection(false);
    panel.setCanCreateDirectories(false);
    panel.setTitle(Some(&NSString::from_str("Choose Chrome profile folder")));
    panel.setPrompt(Some(&NSString::from_str("Allow access")));
    let root = chrome_root();
    let default = NSURL::fileURLWithPath_isDirectory(
        &NSString::from_str(&root.join("Default").to_string_lossy()),
        true,
    );
    panel.setDirectoryURL(Some(&default));
    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    if response != NSModalResponseOK {
        return Err(AppError::Runtime(
            "Chrome's profile folder chooser could not complete".into(),
        ));
    }
    let url = panel
        .URL()
        .ok_or_else(|| invalid("Select a Chrome profile folder"))?;
    // A plain URL in a nonsandboxed app can return false while the native panel
    // has already authorized the selection. Validate the resource itself rather
    // than treating that return value as an automatic permission failure.
    let started = unsafe { url.startAccessingSecurityScopedResource() };
    let access = DirectoryAccess::new(url, started, |url| unsafe {
        url.stopAccessingSecurityScopedResource();
    });
    let path = access
        .resource
        .path()
        .ok_or_else(|| invalid("Select a local Chrome profile folder"))?;
    let profile = selected_profile(&root, Path::new(&path.to_string()))?;
    PROFILE_ACCESS.with(|registry| {
        // Replacing a lease drops it on this main thread and balances its start.
        registry.borrow_mut().insert(profile.id.clone(), access);
    });
    SELECTED_PROFILE_IDS.lock().insert(profile.id.clone());
    Ok(Some(profile))
}

fn selected_profile(root: &Path, selected: &Path) -> AppResult<ChromeProfile> {
    let root = root
        .canonicalize()
        .map_err(|_| invalid("Chrome profiles could not be opened"))?;
    let selected = selected
        .canonicalize()
        .map_err(|_| invalid("The selected Chrome profile is unavailable"))?;
    if selected.parent() != Some(root.as_path()) || !selected.is_dir() {
        return Err(invalid(
            "Choose Default or Profile N inside Chrome's profile directory",
        ));
    }
    let id = selected
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|id| safe_profile_id(id))
        .ok_or_else(|| invalid("Choose Default or Profile N inside Chrome's profile directory"))?
        .to_owned();
    if profile_path(&root, &id)? != selected {
        return Err(invalid(
            "The selected Chrome profile is outside Chrome's profile directory",
        ));
    }
    Ok(ChromeProfile {
        name: id.clone(),
        id,
    })
}

const MAX_COOKIES: usize = 16;
const MAX_COOKIE_BYTES: usize = 16 * 1024;
const CHROME_EPOCH_MICROS: i64 = 11_644_473_600_000_000;

// CommonCrypto is part of macOS libSystem. These declarations match Apple's
// CommonKeyDerivation.h and CommonCryptor.h; all calls use bounded buffers.
#[link(name = "System")]
unsafe extern "C" {
    #[link_name = "CCKeyDerivationPBKDF"]
    fn cc_key_derivation_pbkdf(
        algorithm: u32,
        password: *const c_char,
        password_len: usize,
        salt: *const u8,
        salt_len: usize,
        prf: u32,
        rounds: u32,
        derived_key: *mut u8,
        derived_key_len: usize,
    ) -> i32;
    #[link_name = "CCCrypt"]
    fn cc_crypt(
        operation: u32,
        algorithm: u32,
        options: u32,
        key: *const c_void,
        key_len: usize,
        iv: *const c_void,
        input: *const c_void,
        input_len: usize,
        output: *mut c_void,
        output_len: usize,
        moved: *mut usize,
    ) -> i32;
}

fn invalid(message: &'static str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn safe_profile_id(id: &str) -> bool {
    id == "Default"
        || id.strip_prefix("Profile ").is_some_and(|number| {
            !number.is_empty() && number.len() <= 16 && number.bytes().all(|b| b.is_ascii_digit())
        })
}

fn chrome_root() -> PathBuf {
    PathBuf::from(objc2_foundation::NSHomeDirectory().to_string())
        .join("Library/Application Support/Google/Chrome")
}

fn profile_path(root: &Path, id: &str) -> AppResult<PathBuf> {
    if !safe_profile_id(id) {
        return Err(invalid("Select a valid Chrome profile"));
    }
    let root = root
        .canonicalize()
        .map_err(|_| invalid("Chrome profiles could not be opened"))?;
    let profile = root
        .join(id)
        .canonicalize()
        .map_err(|_| invalid("The selected Chrome profile is unavailable"))?;
    if profile == root || !profile.starts_with(&root) || !profile.is_dir() {
        return Err(invalid(
            "The selected Chrome profile is outside Chrome's profile directory",
        ));
    }
    Ok(profile)
}

fn access_denied(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(error.raw_os_error(), Some(1 | 13))
}

fn default_profile_candidate() -> ChromeProfile {
    ChromeProfile {
        id: "Default".into(),
        name: "Default".into(),
    }
}

fn access_catalog(
    default_metadata: std::io::Result<bool>,
) -> AppResult<(Vec<ChromeProfile>, bool)> {
    match default_metadata {
        // An access-required result is a fixed candidate, not a claim that
        // directory enumeration or cookie reading succeeded.
        Ok(true) => Ok((vec![default_profile_candidate()], true)),
        Ok(false) => Ok((Vec::new(), true)),
        Err(error) if access_denied(&error) => Ok((vec![default_profile_candidate()], true)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok((Vec::new(), true)),
        Err(_) => Err(invalid("Chrome profile discovery could not be completed")),
    }
}

fn directory_read_failure(
    root: &Path,
    error: &std::io::Error,
) -> AppResult<(Vec<ChromeProfile>, bool)> {
    catalog_after_denial(root, error, &SELECTED_PROFILE_IDS.lock())
}

fn catalog_after_denial(
    root: &Path,
    error: &std::io::Error,
    selected_ids: &BTreeSet<String>,
) -> AppResult<(Vec<ChromeProfile>, bool)> {
    if !access_denied(error) {
        return Err(invalid("Chrome profile discovery could not be completed"));
    }
    let selected: Vec<_> = selected_ids
        .iter()
        .filter(|id| safe_profile_id(id))
        .filter_map(|id| {
            // Revalidate fixed directory metadata only. A cache entry never
            // bypasses path checks, reads cookies, or grants filesystem access.
            selected_profile(root, &root.join(id))
                .ok()
                .filter(|profile| profile.id == *id)
        })
        .collect();
    if !selected.is_empty() {
        return Ok((selected, false));
    }
    // The caller has already confirmed the root directory. TCC can deny its
    // enumeration while allowing metadata, or deny the child metadata as well.
    access_catalog(fs::metadata(root.join("Default")).map(|meta| meta.is_dir()))
}

fn discover_profiles_at(root: &Path) -> AppResult<(Vec<ChromeProfile>, bool)> {
    let metadata = match fs::metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((Vec::new(), false));
        }
        Err(error) if access_denied(&error) => {
            return directory_read_failure(root, &error);
        }
        Err(_) => return Err(invalid("Chrome profile discovery could not be completed")),
    };
    if !metadata.is_dir() {
        return Err(invalid("Chrome profile discovery could not be completed"));
    }
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) => {
            // The root is known to exist. TCC can still reject enumeration or
            // metadata for Default; retain its conventional fixed location and
            // let the native folder panel acquire permission on explicit click.
            return directory_read_failure(root, &error);
        }
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                return directory_read_failure(root, &error);
            }
        };
        let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if safe_profile_id(&id) && profile_path(root, &id).is_ok() {
            result.push(ChromeProfile {
                name: id.clone(),
                id,
            });
        }
    }
    result.sort_by(|a, b| a.id.cmp(&b.id));
    Ok((result, false))
}

pub(crate) fn discover_profiles() -> AppResult<(Vec<ChromeProfile>, bool)> {
    discover_profiles_at(&chrome_root())
}

pub(crate) fn read_cookies(profile_id: &str, target: &Url) -> AppResult<Vec<ImportedCookie>> {
    let host = target_host(target)?;
    let database = cookie_database(&chrome_root(), profile_id)?;
    read_database(
        &database,
        &host,
        chrono::Utc::now().timestamp_micros(),
        || {
            let options = security_framework::passwords::PasswordOptions::new_generic_password(
                "Chrome Safe Storage",
                "Chrome",
            );
            let key = security_framework::passwords::generic_password(options).map_err(|_| {
                AppError::Runtime(
                    "Chrome Safe Storage access was denied or is unavailable in macOS Keychain"
                        .into(),
                )
            })?;
            if key.is_empty() {
                return Err(invalid("Chrome's encryption key is unavailable"));
            }
            Ok(Zeroizing::new(key))
        },
    )
}

fn cookie_database(root: &Path, profile_id: &str) -> AppResult<PathBuf> {
    let profile = profile_path(root, profile_id)?;
    let database = profile
        .join("Cookies")
        .canonicalize()
        .map_err(|_| invalid("The selected Chrome profile has no readable cookie database"))?;
    if !database.starts_with(&profile) || !database.is_file() {
        return Err(invalid(
            "Chrome's cookie database is outside the selected profile",
        ));
    }
    Ok(database)
}

fn target_host(target: &Url) -> AppResult<String> {
    if target.scheme() != "https"
        || !target.username().is_empty()
        || target.password().is_some()
        || target.query().is_some()
        || target.fragment().is_some()
    {
        return Err(invalid("Chrome import requires an HTTPS GitLab site"));
    }
    if !matches!(target.path(), "" | "/") {
        return Err(invalid(
            "Chrome import currently supports GitLab sites at the origin root",
        ));
    }
    target
        .host_str()
        .map(str::to_owned)
        .filter(|host| !host.is_empty())
        .ok_or_else(|| invalid("The GitLab site has no hostname"))
}

struct StoredCookie {
    domain: String,
    name: String,
    plaintext: Zeroizing<String>,
    encrypted: Zeroizing<Vec<u8>>,
    path: String,
    expires: i64,
    secure: bool,
    http_only: bool,
    persistent: bool,
    same_site: i64,
    partition_site: String,
}

fn read_database(
    database: &Path,
    host: &str,
    now_micros: i64,
    read_key: impl FnOnce() -> AppResult<Zeroizing<Vec<u8>>>,
) -> AppResult<Vec<ImportedCookie>> {
    let mut connection = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| invalid("Chrome's cookie database could not be opened read-only"))?;
    connection
        .busy_timeout(Duration::from_secs(2))
        .map_err(|_| invalid("Chrome's cookie database is busy"))?;
    connection
        .pragma_update(None, "query_only", true)
        .map_err(|_| invalid("Chrome's cookie database could not be opened read-only"))?;
    let transaction = connection
        .transaction()
        .map_err(|_| invalid("Chrome's cookie database is busy"))?;
    let version: String = transaction
        .query_row(
            "SELECT CAST(value AS TEXT) FROM meta WHERE key='version'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| invalid("Chrome's cookie database version could not be read"))?;
    let version: i64 = version
        .parse()
        .map_err(|_| invalid("Chrome's cookie database version could not be read"))?;
    if !matches!(version, 23 | 24) {
        return Err(invalid(
            "This Chrome cookie database version is not supported",
        ));
    }
    let stored = {
        let mut statement = transaction.prepare(
            "SELECT host_key,name,value,encrypted_value,path,expires_utc,is_secure,is_httponly,has_expires,is_persistent,samesite,top_frame_site_key FROM cookies \
             WHERE host_key IN (?1,?2) AND name IN ('_gitlab_session','remember_user_token') AND path='/' \
             AND (has_expires=0 OR is_persistent=0 OR expires_utc>?3) LIMIT 17"
        ).map_err(|_| invalid("Chrome's cookie database schema is not supported"))?;
        let rows = statement
            .query_map(
                rusqlite::params![
                    host,
                    format!(".{host}"),
                    now_micros.saturating_add(CHROME_EPOCH_MICROS)
                ],
                |row| {
                    Ok(StoredCookie {
                        domain: row.get(0)?,
                        name: row.get(1)?,
                        plaintext: Zeroizing::new(row.get(2)?),
                        encrypted: Zeroizing::new(row.get(3)?),
                        path: row.get(4)?,
                        expires: row.get(5)?,
                        secure: row.get(6)?,
                        http_only: row.get(7)?,
                        persistent: row.get::<_, bool>(8)? && row.get::<_, bool>(9)?,
                        same_site: row.get(10)?,
                        partition_site: row.get(11)?,
                    })
                },
            )
            .map_err(|_| invalid("Chrome's sign-in cookies could not be read"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|_| invalid("Chrome's sign-in cookies could not be read"))?
    };
    transaction
        .commit()
        .map_err(|_| invalid("Chrome's cookie database snapshot could not be closed"))?;
    drop(connection);
    if stored.is_empty() {
        return Err(invalid(
            "No unexpired GitLab sign-in cookies were found in this Chrome profile",
        ));
    }
    if stored.len() > MAX_COOKIES {
        return Err(invalid("Too many Chrome sign-in cookies match this site"));
    }
    for row in &stored {
        validate_cookie(row, host)?;
    }
    // No SQLite read transaction remains open during a Keychain prompt.
    // Exactly one native lookup is made, and only if encrypted rows need it.
    let key = if stored.iter().any(|row| !row.encrypted.is_empty()) {
        Some(derive_key(&read_key()?)?)
    } else {
        None
    };
    stored
        .into_iter()
        .map(|row| {
            let value = if row.encrypted.is_empty() {
                row.plaintext
            } else {
                decrypt_value(
                    &row.encrypted,
                    key.as_ref().expect("encrypted rows require a key"),
                    &row.domain,
                    version,
                )?
            };
            Ok(ImportedCookie {
                name: row.name,
                value,
                host_only: !row.domain.starts_with('.'),
                domain: row.domain,
                path: row.path,
                secure: row.secure,
                http_only: row.http_only,
                same_site: Some(
                    match row.same_site {
                        0 => "None",
                        1 => "Lax",
                        2 => "Strict",
                        _ => unreachable!(),
                    }
                    .into(),
                ),
                expires_unix: row
                    .persistent
                    .then(|| row.expires.saturating_sub(CHROME_EPOCH_MICROS) as f64 / 1_000_000.0),
            })
        })
        .collect()
}

fn validate_cookie(row: &StoredCookie, host: &str) -> AppResult<()> {
    if row.domain != host && row.domain != format!(".{host}") {
        return Err(invalid(
            "Chrome's sign-in cookie domain does not match this GitLab site",
        ));
    }
    // FromStorage(empty, true) is unpartitioned in Chromium. The ancestor
    // flag alone must not be interpreted as a partition key.
    if !row.partition_site.is_empty() {
        return Err(invalid(
            "Partitioned Chrome sign-in cookies cannot be imported",
        ));
    }
    if !row.path.starts_with('/') || row.path.bytes().any(|b| b < 0x20 || b == b';' || b == 0x7f) {
        return Err(invalid("Chrome's sign-in cookie path is invalid"));
    }
    if !matches!(row.same_site, 0..=2) || row.same_site == 0 && !row.secure {
        return Err(invalid(
            "Chrome's sign-in cookie SameSite policy cannot be preserved",
        ));
    }
    if row.plaintext.len() > MAX_COOKIE_BYTES || row.encrypted.len() > MAX_COOKIE_BYTES {
        return Err(invalid(
            "Chrome's sign-in cookie exceeds the supported size",
        ));
    }
    if !row.encrypted.is_empty() {
        if !row.plaintext.is_empty()
            || !row.encrypted.starts_with(b"v10")
            || row.encrypted.len() <= 3
            || (row.encrypted.len() - 3) % 16 != 0
        {
            return Err(invalid(
                "This Chrome sign-in cookie encryption format is not supported",
            ));
        }
    } else {
        validate_value(&row.plaintext)?;
    }
    Ok(())
}

fn validate_value(value: &str) -> AppResult<()> {
    if value.bytes().any(|b| b < 0x20 || b == 0x7f || b == b';') {
        return Err(invalid("Chrome's sign-in cookie value is invalid"));
    }
    Ok(())
}

fn derive_key(password: &[u8]) -> AppResult<Zeroizing<[u8; 16]>> {
    if password.is_empty() {
        return Err(invalid("Chrome's encryption key is unavailable"));
    }
    let mut key = Zeroizing::new([0u8; 16]);
    // kCCPBKDF2=2, kCCPRFHmacAlgSHA1=1. Chrome's macOS v10 parameters.
    let status = unsafe {
        cc_key_derivation_pbkdf(
            2,
            password.as_ptr().cast(),
            password.len(),
            b"saltysalt".as_ptr(),
            9,
            1,
            1003,
            key.as_mut_ptr(),
            key.len(),
        )
    };
    if status != 0 {
        return Err(invalid("Chrome's encryption key could not be derived"));
    }
    Ok(key)
}

fn decrypt_value(
    encrypted: &[u8],
    key: &[u8; 16],
    host: &str,
    version: i64,
) -> AppResult<Zeroizing<String>> {
    let mut plaintext = Zeroizing::new(vec![0u8; encrypted.len() - 3]);
    let mut length = 0usize;
    let iv = [b' '; 16];
    // kCCDecrypt=1, kCCAlgorithmAES=0, kCCOptionPKCS7Padding=1.
    let status = unsafe {
        cc_crypt(
            1,
            0,
            1,
            key.as_ptr().cast(),
            key.len(),
            iv.as_ptr().cast(),
            encrypted[3..].as_ptr().cast(),
            encrypted.len() - 3,
            plaintext.as_mut_ptr().cast(),
            plaintext.len(),
            &mut length,
        )
    };
    if status != 0 || length > plaintext.len() {
        return Err(invalid("Chrome's sign-in cookies could not be decrypted"));
    }
    plaintext.truncate(length);
    let bytes = if version == 24 {
        let digest = Sha256::digest(host.as_bytes());
        if !plaintext.starts_with(&digest) {
            return Err(invalid(
                "Chrome's sign-in cookie failed its domain verification",
            ));
        }
        &plaintext[32..]
    } else {
        plaintext.as_slice()
    };
    let value = Zeroizing::new(
        std::str::from_utf8(bytes)
            .map_err(|_| invalid("Chrome's sign-in cookie value is not supported"))?
            .to_owned(),
    );
    validate_value(&value)?;
    Ok(value)
}

#[cfg(test)]
#[path = "../../test/forge/chrome_session_import.rs"]
mod tests;

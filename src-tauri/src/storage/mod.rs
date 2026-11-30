//! Bounded LocalStorage writes and lock-aware WAL maintenance. WebKit owns its
//! database schema and connections; maintenance only asks SQLite to checkpoint.
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use futures_util::FutureExt;
use parking_lot::Mutex;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{commands::AppState, db::Database};

const CHECKPOINT_BYTES: u64 = 16 * 1024 * 1024;
const PROFILE_WAL_BYTES: u64 = 64 * 1024 * 1024;
const TOTAL_WAL_BYTES: u64 = 256 * 1024 * 1024;
const SCAN_INTERVAL: Duration = Duration::from_secs(5);
const MAX_DATABASES: usize = 128;
const MAX_SCAN_ENTRIES: usize = 4096;
const MAX_DEPTH: usize = 8;
const GUARD: &str = include_str!("web_storage.js");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Checkpoint {
    NotNeeded,
    Truncated,
    Busy,
    Failed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WalFile {
    profile: String,
    database_bytes: u64,
    wal_bytes_before: u64,
    wal_bytes: u64,
    checkpoint: Checkpoint,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    version: u8,
    checked_at: i64,
    complete: bool,
    total_wal_bytes: u64,
    reclaimed_bytes: u64,
    paused_profiles: Vec<String>,
    files: Vec<WalFile>,
}

#[derive(Default)]
struct State {
    paused: HashSet<String>,
    all_paused: bool,
    // label -> (physical profile identifier, last applied pause state)
    webviews: HashMap<String, (String, Option<bool>)>,
}

pub(crate) struct StorageBudget {
    root: Option<PathBuf>,
    report: PathBuf,
    state: Mutex<State>,
    ready: tokio::sync::watch::Sender<bool>,
    stopping: AtomicBool,
    exit_ready: AtomicBool,
    maintenance: Mutex<()>,
}

pub(crate) fn start(app: &AppHandle, data: &Path, db: Database) {
    #[cfg(target_os = "macos")]
    let root = app
        .path()
        .home_dir()
        .ok()
        .map(|home| home.join("Library/WebKit").join(&app.config().identifier));
    #[cfg(not(target_os = "macos"))]
    let root = None;
    let (ready, _) = tokio::sync::watch::channel(false);
    let budget = Arc::new(StorageBudget {
        root,
        report: data.join("storage-health.json"),
        state: Mutex::new(State::default()),
        ready,
        stopping: AtomicBool::new(false),
        exit_ready: AtomicBool::new(false),
        maintenance: Mutex::new(()),
    });
    app.manage(budget.clone());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let first = budget.clone();
        let first_db = db.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || first.maintain(&first_db, true)).await;
        budget.ready.send_replace(true);
        while !budget.stopping.load(Ordering::Acquire) {
            tokio::time::sleep(SCAN_INTERVAL).await;
            if budget.stopping.load(Ordering::Acquire) {
                break;
            }
            let next = budget.clone();
            let next_db = db.clone();
            let _ =
                tauri::async_runtime::spawn_blocking(move || next.maintain(&next_db, false)).await;
            budget.apply(&handle);
        }
    });
}

pub(crate) async fn wait_ready(app: &AppHandle) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        let mut ready = budget.ready.subscribe();
        let _ = ready.wait_for(|value| *value).await;
    }
}

fn physical_profile(store: &str) -> String {
    uuid::Uuid::from_bytes(crate::gitlab::web_data_store_identifier(store)).to_string()
}

pub(crate) fn navigation_allowed(app: &AppHandle, store: &str) -> bool {
    app.try_state::<Arc<StorageBudget>>().is_none_or(|budget| {
        !budget.stopping.load(Ordering::Acquire) && !budget.paused(&physical_profile(store))
    })
}

pub(crate) fn is_stopping(app: &AppHandle) -> bool {
    app.try_state::<Arc<StorageBudget>>()
        .is_some_and(|budget| budget.stopping.load(Ordering::Acquire))
}

pub(crate) fn shutdown_phase(app: &AppHandle, phase: &'static str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        budget.shutdown_record(phase, None);
    }
}

pub(crate) fn guard_script(app: &AppHandle, store: &str) -> String {
    GUARD.replace(
        "__MIAOGIT_STORAGE_PAUSED__",
        if navigation_allowed(app, store) {
            "false"
        } else {
            "true"
        },
    )
}

pub(crate) fn register_webview(app: &AppHandle, label: &str, store: &str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        let mut state = budget.state.lock();
        state
            .webviews
            .insert(label.to_owned(), (physical_profile(store), None));
    }
}

pub(crate) fn document_loaded(app: &AppHandle, label: &str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        if let Some((_, applied)) = budget.state.lock().webviews.get_mut(label) {
            *applied = None;
        }
        budget.apply(app);
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn install_quit_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    // The predefined macOS Quit item calls NSApplication.terminate directly;
    // it bypasses Tauri's cancellable ExitRequested event. Keep the standard
    // menus and route just this item/accelerator through AppHandle::exit.
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
        let items = application.items()?;
        if let Some(MenuItemKind::Predefined(quit)) = items.last() {
            let item = MenuItem::with_id(
                app,
                "miaogit.storage.quit",
                quit.text()?,
                true,
                Some("CmdOrCtrl+Q"),
            )?;
            application.remove_at(items.len() - 1)?;
            application.append(&item)?;
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == "miaogit.storage.quit" {
            app.exit(0);
        }
    });
    Ok(())
}

impl StorageBudget {
    fn shutdown_record(&self, phase: &'static str, outcome: Option<ShutdownOutcome>) {
        #[derive(Serialize)]
        struct Record {
            phase: &'static str,
            outcome: Option<ShutdownOutcome>,
            at: i64,
        }
        let _ = write_report(
            &self.report.with_file_name("storage-shutdown.json"),
            &Record {
                phase,
                outcome,
                at: chrono::Utc::now().timestamp(),
            },
        );
    }

    fn paused(&self, profile: &str) -> bool {
        let state = self.state.lock();
        state.all_paused || state.paused.contains(profile)
    }

    fn maintain(&self, db: &Database, all: bool) -> bool {
        let _guard = self.maintenance.lock();
        self.maintain_locked(db, all)
    }

    fn maintain_locked(&self, db: &Database, all: bool) -> bool {
        let mut snapshot = self.root.as_deref().map_or_else(
            || Snapshot {
                complete: true,
                ..Default::default()
            },
            |root| scan(root, all),
        );
        db.maintain_wal();
        snapshot.version = 1;
        snapshot.checked_at = chrono::Utc::now().timestamp();
        let paused = paused_profiles(&snapshot);
        snapshot.paused_profiles = paused.iter().cloned().collect();
        snapshot.paused_profiles.sort();
        {
            let mut state = self.state.lock();
            state.all_paused = !snapshot.complete || snapshot.total_wal_bytes > TOTAL_WAL_BYTES;
            state.paused = paused;
        }
        // Replace one small diagnostic file; do not append a growing log or
        // include URLs, cookie values, LocalStorage contents or credentials.
        let _ = write_report(&self.report, &snapshot);
        snapshot.complete
            && snapshot
                .files
                .iter()
                .all(|file| !matches!(file.checkpoint, Checkpoint::Busy | Checkpoint::Failed))
    }

    fn apply(&self, app: &AppHandle) {
        let views = app.webviews();
        let mut state = self.state.lock();
        let all_paused = state.all_paused;
        let paused = state.paused.clone();
        state.webviews.retain(|label, _| views.contains_key(label));
        for (label, (profile, applied)) in &mut state.webviews {
            let blocked = all_paused || paused.contains(profile);
            if *applied != Some(blocked) {
                if let Some(view) = views.get(label) {
                    let script = format!("window.__miaogitStorageBudget?.pause({blocked});");
                    if view.eval(script).is_ok() {
                        *applied = Some(blocked);
                    }
                }
            }
        }
        if let Some(main) = views.get("main") {
            let blocked = all_paused || paused.contains("default");
            let _ = main.eval(format!("globalThis.__miaogitStorageReadOnly = {blocked};"));
        }
    }
}

pub(crate) fn final_exit(app: &AppHandle) {
    let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
        return;
    };
    if budget.exit_ready.load(Ordering::Acquire) {
        return;
    }
    // Dock/system termination may reach Exit without ExitRequested. Do one
    // non-waiting attempt there; a still-busy WebKit reader is retried on
    // launch. Never block the terminating UI on an existing maintenance job.
    budget.stopping.store(true, Ordering::Release);
    let Some(state) = app.try_state::<Arc<AppState>>() else {
        return;
    };
    let _ = budget
        .maintenance
        .try_lock()
        .map(|_guard| budget.maintain_locked(&state.db, true));
}

fn paused_profiles(snapshot: &Snapshot) -> HashSet<String> {
    let mut totals = HashMap::<&str, u64>::new();
    for file in &snapshot.files {
        *totals.entry(&file.profile).or_default() += file.wal_bytes;
    }
    totals
        .into_iter()
        .filter(|(_, bytes)| *bytes > PROFILE_WAL_BYTES)
        .map(|(profile, _)| profile.to_owned())
        .collect()
}

fn scan(root: &Path, all: bool) -> Snapshot {
    let mut snapshot = Snapshot {
        complete: true,
        ..Default::default()
    };
    if !root.exists() {
        return snapshot;
    }
    let mut remaining = MAX_SCAN_ENTRIES;
    visit(root, root, 0, &mut remaining, all, &mut snapshot);
    snapshot.total_wal_bytes = snapshot.files.iter().map(|file| file.wal_bytes).sum();
    snapshot.reclaimed_bytes = snapshot
        .files
        .iter()
        .map(|file| file.wal_bytes_before.saturating_sub(file.wal_bytes))
        .sum();
    snapshot
}

fn visit(
    root: &Path,
    path: &Path,
    depth: usize,
    remaining: &mut usize,
    all: bool,
    snapshot: &mut Snapshot,
) {
    if *remaining == 0 || snapshot.files.len() >= MAX_DATABASES {
        snapshot.complete = false;
        return;
    }
    *remaining -= 1;
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        snapshot.complete = false;
        return;
    };
    if metadata.file_type().is_symlink() {
        return;
    }
    if metadata.is_dir() {
        // Only LocalStorage paths, never caches/IndexedDB/service worker data.
        if depth > MAX_DEPTH || !storage_directory(root, path) {
            return;
        }
        let Ok(children) = std::fs::read_dir(path) else {
            snapshot.complete = false;
            return;
        };
        for child in children {
            if *remaining == 0 {
                snapshot.complete = false;
                break;
            }
            match child {
                Ok(child) => visit(root, &child.path(), depth + 1, remaining, all, snapshot),
                Err(_) => snapshot.complete = false,
            }
        }
    } else if metadata.is_file() {
        if let Some(profile) = local_storage_profile(root, path) {
            let wal = sidecar(path, "-wal");
            let before = file_bytes(&wal);
            let checkpoint = if before > 0 && (all || before > CHECKPOINT_BYTES) {
                checkpoint(path)
            } else {
                Checkpoint::NotNeeded
            };
            snapshot.files.push(WalFile {
                profile,
                database_bytes: metadata.len(),
                wal_bytes_before: before,
                wal_bytes: file_bytes(&wal),
                checkpoint,
            });
        }
    }
}

fn storage_directory(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let parts: Vec<_> = relative.iter().filter_map(|part| part.to_str()).collect();
    match parts.as_slice() {
        [] => true,
        ["WebsiteDataStore"] | ["WebsiteData"] => true,
        ["WebsiteDataStore", profile] => uuid::Uuid::parse_str(profile).is_ok(),
        ["WebsiteDataStore", _, "Origins", ..] | ["WebsiteData", "Default", ..] => {
            parts.iter().all(|part| {
                !matches!(
                    *part,
                    "CacheStorage" | "IndexedDB" | "ServiceWorkers" | "FileSystem" | "NetworkCache"
                )
            })
        }
        _ => false,
    }
}

fn local_storage_profile(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let parts: Vec<_> = relative
        .components()
        .map(|part| match part {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .collect::<Option<_>>()?;
    if !parts.iter().all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    }) {
        return None;
    }
    let name = *parts.last()?;
    if !parts.contains(&"LocalStorage")
        || !(name == "localstorage.sqlite3" || name.ends_with(".localstorage"))
    {
        return None;
    }
    match parts.first().copied()? {
        "WebsiteDataStore" if parts.len() >= 5 => {
            Some(uuid::Uuid::parse_str(parts[1]).ok()?.to_string())
        }
        "WebsiteData" => Some("default".to_owned()),
        _ => None,
    }
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn file_bytes(path: &Path) -> u64 {
    std::fs::symlink_metadata(path)
        .ok()
        .filter(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
        .map_or(0, |metadata| metadata.len())
}

fn checkpoint(path: &Path) -> Checkpoint {
    let safe = || -> Result<Checkpoint, Box<dyn std::error::Error>> {
        // Reject sidecar symlinks too. SQLite's locks, not file removal or
        // direct truncation, decide whether a running WebKit reader can yield.
        for candidate in [
            path.to_owned(),
            sidecar(path, "-wal"),
            sidecar(path, "-shm"),
        ] {
            if std::fs::symlink_metadata(candidate)
                .is_ok_and(|metadata| metadata.file_type().is_symlink())
            {
                return Ok(Checkpoint::Failed);
            }
        }
        let mut header = [0u8; 16];
        std::fs::File::open(path)?.read_exact(&mut header)?;
        if &header != b"SQLite format 3\0" {
            return Ok(Checkpoint::Failed);
        }
        let connection = Connection::open_with_flags(
            // Platform temp/home ancestors can be aliases (e.g. /var on
            // macOS). Traversal below the owned root already rejected links.
            path.canonicalize()?,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        connection.busy_timeout(Duration::ZERO)?;
        let (busy, log, completed): (i64, i64, i64) =
            connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?;
        Ok(if busy != 0 || log != completed {
            Checkpoint::Busy
        } else {
            Checkpoint::Truncated
        })
    };
    safe().unwrap_or(Checkpoint::Failed)
}

fn write_report(path: &Path, snapshot: &impl Serialize) -> std::io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut file, snapshot)?;
    file.flush()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

pub(crate) fn exit_requested(app: &AppHandle, api: tauri::ExitRequestApi, code: Option<i32>) {
    let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
        return;
    };
    if budget.exit_ready.load(Ordering::Acquire) {
        return;
    }
    if budget.stopping.swap(true, Ordering::AcqRel) {
        // A second explicit quit must remain an escape from a failing cleanup.
        // SQLite recovery on the next launch handles any unfinished checkpoint.
        return;
    }
    api.prevent_exit();
    budget.shutdown_record("started", None);
    let budget = budget.inner().clone();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let work_app = handle.clone();
        let work_budget = budget.clone();
        let outcome = bounded_shutdown(
            async move {
                let state = work_app.state::<Arc<AppState>>().inner().clone();
                // Closing WebKit readers is normal application shutdown, after session
                // cookies have been persisted. Never rotate a live tab to reclaim WAL.
                state.gitlab.prepare_storage_shutdown().await;
                work_budget.shutdown_record("checkpointing", None);
                for _ in 0..20 {
                    let maintenance = work_budget.clone();
                    let db = state.db.clone();
                    if tauri::async_runtime::spawn_blocking(move || maintenance.maintain(&db, true))
                        .await
                        .unwrap_or(false)
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            },
            Duration::from_secs(10),
        )
        .await;
        budget.shutdown_record("finished", Some(outcome));
        budget.exit_ready.store(true, Ordering::Release);
        handle.exit(code.unwrap_or(0));
    });
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum ShutdownOutcome {
    Completed,
    TimedOut,
    Panicked,
}

async fn bounded_shutdown(
    work: impl std::future::Future<Output = ()>,
    limit: Duration,
) -> ShutdownOutcome {
    match tokio::time::timeout(limit, std::panic::AssertUnwindSafe(work).catch_unwind()).await {
        Ok(Ok(())) => ShutdownOutcome::Completed,
        Ok(Err(_)) => ShutdownOutcome::Panicked,
        Err(_) => ShutdownOutcome::TimedOut,
    }
}

#[cfg(test)]
#[path = "../test/app/storage.rs"]
mod tests;

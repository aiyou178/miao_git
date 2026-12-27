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
    time::{Duration, Instant},
};

use futures_util::FutureExt;
use parking_lot::Mutex;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{commands::AppState, db::Database};

#[cfg(target_os = "macos")]
mod page_cycle;
#[cfg(target_os = "macos")]
mod rotation;
#[cfg(target_os = "macos")]
mod webkit_guard;

const CHECKPOINT_BYTES: u64 = 16 * 1024 * 1024;
const PROFILE_WAL_BYTES: u64 = 64 * 1024 * 1024;
const TOTAL_WAL_BYTES: u64 = 256 * 1024 * 1024;
const SCAN_INTERVAL: Duration = Duration::from_secs(5);
const ROTATION_COOLDOWN: Duration = Duration::from_secs(5 * 60);
const ROTATION_PROBE_INTERVAL: Duration = Duration::from_secs(30);
const MAX_DATABASES: usize = 128;
const MAX_SCAN_ENTRIES: usize = 4096;
const MAX_DEPTH: usize = 8;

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

impl Snapshot {
    fn checkpoint_complete(&self, profile: Option<&str>) -> bool {
        self.complete
            && self
                .files
                .iter()
                .filter(|file| profile.is_none_or(|profile| file.profile == profile))
                .all(|file| !matches!(file.checkpoint, Checkpoint::Busy | Checkpoint::Failed))
    }
}

#[derive(Default)]
struct State {
    paused: HashSet<String>,
    all_paused: bool,
    // label -> (physical profile identifier, last applied pause state)
    webviews: HashMap<String, (String, Option<bool>)>,
    rotation_needed: HashSet<String>,
    rotating: HashSet<String>,
    cycling_pages: HashSet<String>,
    retry_after: HashMap<String, Instant>,
    operations: HashMap<String, usize>,
    recovered_pending: bool,
}

impl State {
    fn begin_rotation(&mut self, now: Instant) -> Option<(String, Vec<String>)> {
        self.retry_after.retain(|_, after| now < *after);
        let profile = self
            .rotation_needed
            .iter()
            .find(|profile| {
                self.operations.get(*profile).copied().unwrap_or(0) == 0
                    && !self.rotating.contains(*profile)
                    && !self.retry_after.contains_key(*profile)
                    && self.webviews.values().any(|(owner, _)| owner == *profile)
            })?
            .clone();
        let labels = self
            .webviews
            .iter()
            .filter(|(_, (owner, _))| owner == &profile)
            .map(|(label, _)| label.clone())
            .collect();
        self.rotating.insert(profile.clone());
        self.retry_after
            .insert(profile.clone(), now + ROTATION_COOLDOWN);
        Some((profile, labels))
    }

    fn defer_rotation(&mut self, profile: &str, now: Instant) {
        self.retry_after
            .insert(profile.to_owned(), now + ROTATION_PROBE_INTERVAL);
    }
}

pub(crate) struct StorageBudget {
    root: Option<PathBuf>,
    report: PathBuf,
    state: Mutex<State>,
    ready: tokio::sync::watch::Sender<bool>,
    rotation_finished: tokio::sync::Notify,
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
        rotation_finished: tokio::sync::Notify::new(),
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
            #[cfg(target_os = "macos")]
            budget.rotate_if_needed(&handle, &db).await;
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

pub(crate) fn is_stopping(app: &AppHandle) -> bool {
    app.try_state::<Arc<StorageBudget>>()
        .is_some_and(|budget| budget.stopping.load(Ordering::Acquire))
}

pub(crate) fn is_rotating(app: &AppHandle, label: &str) -> bool {
    app.try_state::<Arc<StorageBudget>>()
        .is_some_and(|budget| budget.state.lock().cycling_pages.contains(label))
}

pub(crate) fn has_active_operation(app: &AppHandle, store: &str) -> bool {
    let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
        return false;
    };
    let profile = physical_profile(store);
    let state = budget.state.lock();
    state.rotating.contains(&profile) || state.operations.get(&profile).copied().unwrap_or(0) > 0
}

pub(crate) fn unregister_webview(app: &AppHandle, label: &str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        let mut state = budget.state.lock();
        state.webviews.remove(label);
        state.cycling_pages.remove(label);
    }
}

pub(crate) async fn evict_memory_cache(app: &AppHandle, label: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = rotation::evict_memory_cache(app, label).await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
    }
}

pub(crate) async fn can_hibernate_webview(app: &AppHandle, label: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        rotation::can_hibernate(app, label).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
        true
    }
}

/// Only the page being replaced has special navigation rules. During restore
/// the site's redirects and subframes need the normal website policy.
pub(crate) fn rotation_navigation(label: &str, url: &url::Url, allowed_website: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        rotation::navigation(label, url, allowed_website)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (label, url, allowed_website);
        false
    }
}

/// A website request, especially a comment, must finish before its document is cycled.
pub(crate) struct WebsiteOperation(Option<(Arc<StorageBudget>, String)>);

impl Drop for WebsiteOperation {
    fn drop(&mut self) {
        if let Some((budget, profile)) = self.0.take() {
            let mut state = budget.state.lock();
            if let Some(count) = state.operations.get_mut(&profile) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    state.operations.remove(&profile);
                }
            }
        }
    }
}

pub(crate) fn website_operation(
    app: &AppHandle,
    label: &str,
) -> crate::error::AppResult<WebsiteOperation> {
    let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
        return Ok(WebsiteOperation(None));
    };
    let Some((profile, _)) = budget.state.lock().webviews.get(label).cloned() else {
        return Ok(WebsiteOperation(None));
    };
    budget.inner().try_operation(&profile).ok_or_else(|| {
        crate::error::AppError::Runtime(
            "Website storage maintenance is in progress; retry shortly".into(),
        )
    })
}

/// Browser commands wait behind an in-progress cycle. Keep the lease until
/// WebKit receives the command so a queued reveal, reload or back isn't dropped.
pub(crate) async fn website_navigation(
    app: &AppHandle,
    store: &str,
) -> crate::error::AppResult<WebsiteOperation> {
    let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
        return Ok(WebsiteOperation(None));
    };
    budget
        .inner()
        .wait_operation(&physical_profile(store))
        .await
}

pub(crate) fn shutdown_phase(app: &AppHandle, phase: &'static str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        budget.shutdown_record(phase, None);
    }
}

pub(crate) fn guard_script(app: &AppHandle, store: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        let paused = app
            .try_state::<Arc<StorageBudget>>()
            .is_some_and(|budget| budget.state.lock().write_paused(&physical_profile(store)));
        webkit_guard::script(paused)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, store);
        include_str!("web_storage.js").replace("__MIAOGIT_STORAGE_PAUSED__", "false")
    }
}

pub(crate) fn register_webview(app: &AppHandle, label: &str, store: &str) {
    if let Some(budget) = app.try_state::<Arc<StorageBudget>>() {
        let mut state = budget.state.lock();
        state
            .webviews
            .insert(label.to_owned(), (physical_profile(store), None));
    }
    sync_website_pause(app, label, true);
}

pub(crate) fn document_loaded(app: &AppHandle, label: &str) {
    sync_website_pause(app, label, true);
}

pub(crate) fn sync_website_pause(app: &AppHandle, label: &str, current_document: bool) {
    #[cfg(target_os = "macos")]
    {
        let Some(budget) = app.try_state::<Arc<StorageBudget>>() else {
            return;
        };
        if !current_document && budget.state.lock().pending_write_policy(label).is_none() {
            return;
        }
        let Some(view) = app.get_webview(label) else {
            return;
        };
        let budget = budget.inner().clone();
        let label = label.to_owned();
        let _ = view.with_webview(move |platform| {
            let (paused, changed) = {
                let mut state = budget.state.lock();
                let Some((profile, applied)) = state.webviews.get(&label) else {
                    return;
                };
                let paused = state.write_paused(profile);
                let changed = *applied != Some(paused);
                if changed {
                    state.webviews.get_mut(&label).unwrap().1 = Some(paused);
                }
                (paused, changed)
            };
            if changed || current_document {
                // SAFETY: Tauri lends the native WKWebView on the AppKit thread.
                let native = unsafe { &*platform.inner().cast::<objc2_web_kit::WKWebView>() };
                if changed {
                    webkit_guard::update(native, paused);
                }
                unsafe {
                    native.evaluateJavaScript_completionHandler(
                        &objc2_foundation::NSString::from_str(&format!(
                            "window.__miaogitStorageBudget?.pause({paused});"
                        )),
                        None,
                    );
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, label, current_document);
}

impl State {
    fn write_paused(&self, profile: &str) -> bool {
        self.all_paused || self.paused.contains(profile)
    }

    #[cfg(target_os = "macos")]
    fn pending_write_policy(&self, label: &str) -> Option<bool> {
        let (profile, applied) = self.webviews.get(label)?;
        let paused = self.write_paused(profile);
        (*applied != Some(paused)).then_some(paused)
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

    fn try_operation(self: &Arc<Self>, profile: &str) -> Option<WebsiteOperation> {
        let mut state = self.state.lock();
        if state.rotating.contains(profile) {
            return None;
        }
        *state.operations.entry(profile.to_owned()).or_default() += 1;
        Some(WebsiteOperation(Some((self.clone(), profile.to_owned()))))
    }

    async fn wait_operation(
        self: &Arc<Self>,
        profile: &str,
    ) -> crate::error::AppResult<WebsiteOperation> {
        loop {
            let finished = self.rotation_finished.notified();
            if self.stopping.load(Ordering::Acquire) {
                return Err(crate::error::AppError::Runtime("MiaoGit is closing".into()));
            }
            if let Some(operation) = self.try_operation(profile) {
                return Ok(operation);
            }
            finished.await;
        }
    }

    #[cfg(target_os = "macos")]
    fn finish_rotation(&self, profile: &str, labels: &[String]) {
        {
            let mut state = self.state.lock();
            state.rotating.remove(profile);
            for label in labels {
                state.cycling_pages.remove(label);
            }
        }
        self.rotation_finished.notify_waiters();
    }

    fn maintain(&self, db: &Database, all: bool) -> Snapshot {
        let _guard = self.maintenance.lock();
        self.maintain_locked(db, all)
    }

    fn maintain_locked(&self, db: &Database, all: bool) -> Snapshot {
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
        let paused = paused_profiles(&snapshot.files);
        let rotation_needed = rotation_candidates(&snapshot, &paused);
        snapshot.paused_profiles = paused.iter().cloned().collect();
        snapshot.paused_profiles.sort();
        {
            let mut state = self.state.lock();
            let all_paused = !snapshot.complete || snapshot.total_wal_bytes > TOTAL_WAL_BYTES;
            state.recovered_pending |= (state.all_paused && !all_paused)
                || state.paused.iter().any(|profile| !paused.contains(profile));
            state.all_paused = all_paused;
            state.paused = paused;
            state.rotation_needed = rotation_needed;
        }
        // Replace one small diagnostic file; do not append a growing log or
        // include URLs, cookie values, LocalStorage contents or credentials.
        let _ = write_report(&self.report, &snapshot);
        snapshot
    }

    fn apply(&self, app: &AppHandle) {
        let views = app.webviews();
        let (notify, shell_paused) = {
            let mut state = self.state.lock();
            state.webviews.retain(|label, _| views.contains_key(label));
            let notify = state.recovered_pending && state.rotating.is_empty();
            if notify {
                state.recovered_pending = false;
            }
            (notify, state.write_paused("default"))
        };
        for label in views.keys() {
            sync_website_pause(app, label, false);
        }
        if let Some(main) = views.get("main") {
            let _ = main.eval(format!(
                "globalThis.__miaogitStorageReadOnly = {shell_paused};"
            ));
        }
        if notify {
            use tauri::Emitter;
            let _ = app.emit_to("main", "miaogit://storage-ready", ());
        }
    }

    #[cfg(target_os = "macos")]
    async fn rotate_if_needed(self: &Arc<Self>, app: &AppHandle, db: &Database) {
        let plan = {
            let mut state = self.state.lock();
            if self.stopping.load(Ordering::Acquire) {
                return;
            }
            state.begin_rotation(Instant::now())
        };
        let Some((profile, labels)) = plan else {
            return;
        };
        let guard = RotationGuard {
            budget: self.clone(),
            app: app.clone(),
            profile: profile.clone(),
            labels: labels.clone(),
        };
        let outcome = rotation::run(app, &profile, &labels, self.clone(), db.clone()).await;
        if outcome == rotation::Outcome::Deferred {
            self.state.lock().defer_rotation(&profile, Instant::now());
        }
        drop(guard);
        let retry = self.clone();
        let retry_db = db.clone();
        let _ =
            tauri::async_runtime::spawn_blocking(move || retry.maintain(&retry_db, false)).await;
        let recovered = !self.state.lock().write_paused(&profile);
        let _ = write_report(
            &self.report.with_file_name("storage-rotation.json"),
            &serde_json::json!({
                "at": chrono::Utc::now().timestamp(), "profile": profile,
                "outcome": outcome, "recovered": recovered,
            }),
        );
        self.apply(app);
    }
}

#[cfg(target_os = "macos")]
struct RotationGuard {
    budget: Arc<StorageBudget>,
    app: AppHandle,
    profile: String,
    labels: Vec<String>,
}

#[cfg(target_os = "macos")]
impl Drop for RotationGuard {
    fn drop(&mut self) {
        // Also restore if shutdown/cancellation interrupts an asynchronous step.
        rotation::restore(&self.app, &self.labels);
        self.budget.finish_rotation(&self.profile, &self.labels);
    }
}

fn rotation_candidates(snapshot: &Snapshot, paused: &HashSet<String>) -> HashSet<String> {
    let total_over_budget = snapshot.total_wal_bytes > TOTAL_WAL_BYTES;
    snapshot
        .files
        .iter()
        .filter(|file| {
            file.profile != "default"
                && file.wal_bytes > 0
                && matches!(file.checkpoint, Checkpoint::Busy)
                && (total_over_budget || paused.contains(&file.profile))
        })
        .map(|file| file.profile.clone())
        .collect()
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

fn paused_profiles<'a>(files: impl IntoIterator<Item = &'a WalFile>) -> HashSet<String> {
    let mut totals = HashMap::<&str, u64>::new();
    for file in files {
        *totals.entry(&file.profile).or_default() += file.wal_bytes;
    }
    totals
        .into_iter()
        .filter(|(_, bytes)| *bytes > PROFILE_WAL_BYTES)
        .map(|(profile, _)| profile.to_owned())
        .collect()
}

fn scan(root: &Path, all: bool) -> Snapshot {
    let mut located = Vec::new();
    let mut complete = true;
    if root.exists() {
        let mut remaining = MAX_SCAN_ENTRIES;
        visit(root, root, 0, &mut remaining, &mut located, &mut complete);
    }
    let totals_over_budget =
        located.iter().map(|(_, file)| file.wal_bytes).sum::<u64>() > TOTAL_WAL_BYTES;
    let profiles_over_budget = paused_profiles(located.iter().map(|(_, file)| file));
    let mut files = Vec::with_capacity(located.len());
    for (path, mut file) in located {
        // Aggregate pressure can come from several WALs below the normal
        // checkpoint threshold. Try reclaiming those too before cycling pages.
        if file.wal_bytes_before > 0
            && (all
                || file.wal_bytes_before > CHECKPOINT_BYTES
                || totals_over_budget
                || profiles_over_budget.contains(&file.profile))
        {
            file.checkpoint = checkpoint(&path);
            file.wal_bytes = file_bytes(&sidecar(&path, "-wal"));
        }
        files.push(file);
    }
    let total_wal_bytes = files.iter().map(|file| file.wal_bytes).sum();
    let reclaimed_bytes = files
        .iter()
        .map(|file| file.wal_bytes_before.saturating_sub(file.wal_bytes))
        .sum();
    Snapshot {
        complete,
        total_wal_bytes,
        reclaimed_bytes,
        files,
        ..Default::default()
    }
}

fn visit(
    root: &Path,
    path: &Path,
    depth: usize,
    remaining: &mut usize,
    located: &mut Vec<(PathBuf, WalFile)>,
    complete: &mut bool,
) {
    if *remaining == 0 || located.len() >= MAX_DATABASES {
        *complete = false;
        return;
    }
    *remaining -= 1;
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        *complete = false;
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
            *complete = false;
            return;
        };
        for child in children {
            if *remaining == 0 {
                *complete = false;
                break;
            }
            match child {
                Ok(child) => visit(root, &child.path(), depth + 1, remaining, located, complete),
                Err(_) => *complete = false,
            }
        }
    } else if metadata.is_file() {
        if let Some(profile) = local_storage_profile(root, path) {
            let wal_bytes = file_bytes(&sidecar(path, "-wal"));
            located.push((
                path.to_owned(),
                WalFile {
                    profile,
                    database_bytes: metadata.len(),
                    wal_bytes_before: wal_bytes,
                    wal_bytes,
                    checkpoint: Checkpoint::NotNeeded,
                },
            ));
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
                // Persist sessions before closing readers during application shutdown.
                state.gitlab.prepare_storage_shutdown().await;
                work_budget.shutdown_record("checkpointing", None);
                for _ in 0..20 {
                    let maintenance = work_budget.clone();
                    let db = state.db.clone();
                    if tauri::async_runtime::spawn_blocking(move || maintenance.maintain(&db, true))
                        .await
                        .is_ok_and(|snapshot| snapshot.checkpoint_complete(None))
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

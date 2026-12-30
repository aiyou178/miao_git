//! Narrow, same-user handoff to the trusted shell. Never expose the debug bridge,
//! a page's contents or arbitrary commands to a DSH client.
use parking_lot::Mutex;
#[cfg(unix)]
use serde::Deserialize;
#[cfg(any(unix, test))]
use serde::Serialize;
#[cfg(unix)]
use std::path::PathBuf;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::Path,
    sync::Arc,
};
#[cfg(unix)]
use tauri::Emitter;
use tauri::{AppHandle, Manager, State, Webview};
use tokio::sync::{oneshot, watch};
use url::Url;
use uuid::Uuid;

const MAX_TABS: usize = 32;
const MAX_ORIGIN_LEN: usize = 512;
#[cfg(any(unix, test))]
const MAX_URL: usize = 4096;
#[cfg(unix)]
const MAX_FRAME_BYTES: usize = 8192;
#[cfg(unix)]
const MAX_SESSIONS: usize = 4;

#[cfg(any(unix, test))]
#[derive(Serialize)]
struct SitesFrame<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    generation: &'a str,
    origins: &'a BTreeSet<String>,
}

#[derive(Clone)]
struct Sites {
    generation: String,
    origins: Arc<HashSet<String>>,
    #[cfg(any(unix, test))]
    wire_frame: Arc<[u8]>,
}

impl Sites {
    fn new(generation: String, origins: BTreeSet<String>) -> Self {
        #[cfg(any(unix, test))]
        let wire_frame = {
            let mut bytes = Vec::with_capacity(96 + origins.len() * 40);
            let _ = serde_json::to_writer(
                &mut bytes,
                &SitesFrame {
                    kind: "sites",
                    version: 1,
                    generation: &generation,
                    origins: &origins,
                },
            );
            bytes.push(b'\n');
            Arc::<[u8]>::from(bytes)
        };
        let origins = Arc::new(origins.into_iter().collect());
        Self {
            generation,
            origins,
            #[cfg(any(unix, test))]
            wire_frame,
        }
    }
}

#[cfg(unix)]
struct SocketIdentity {
    path: PathBuf,
    uid: u32,
    dev: u64,
    ino: u64,
}

pub(crate) struct Bridge {
    sites: watch::Sender<Sites>,
    pending: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    shutdown: watch::Sender<bool>,
    #[cfg(unix)]
    socket: Mutex<Option<SocketIdentity>>,
}

impl Bridge {
    fn new() -> Self {
        Self {
            sites: watch::channel(Sites::new(Uuid::new_v4().to_string(), BTreeSet::new())).0,
            pending: Mutex::default(),
            shutdown: watch::channel(false).0,
            #[cfg(unix)]
            socket: Mutex::default(),
        }
    }

    pub(super) fn stop(&self) {
        let _ = self.shutdown.send_replace(true);
        self.pending.lock().clear();
        #[cfg(unix)]
        if let Some(socket) = self.socket.lock().take() {
            local::cleanup_socket(&socket);
        }
    }
}

struct OriginBuf {
    buf: [u8; MAX_ORIGIN_LEN],
    len: usize,
}

impl OriginBuf {
    fn new() -> Self {
        Self {
            buf: [0; MAX_ORIGIN_LEN],
            len: 0,
        }
    }

    fn push_bytes(&mut self, bytes: &[u8]) -> Option<()> {
        let end = self.len.checked_add(bytes.len())?;
        if end > self.buf.len() {
            return None;
        }
        self.buf[self.len..end].copy_from_slice(bytes);
        self.len = end;
        Some(())
    }

    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.buf[..self.len]).unwrap_or("")
    }
}

fn write_site<'a>(url: &Url, out: &'a mut OriginBuf) -> Option<&'a str> {
    let scheme = url.scheme();
    if !matches!(scheme, "http" | "https") || !url.username().is_empty() || url.password().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    if matches!(
        host.trim_end_matches('.'),
        "tauri.localhost" | "asset.localhost" | "ipc.localhost"
    ) {
        return None;
    }
    out.len = 0;
    out.push_bytes(scheme.as_bytes())?;
    out.push_bytes(b"://")?;
    out.push_bytes(host.as_bytes())?;
    if let Some(port) = url.port() {
        out.push_bytes(b":")?;
        let mut digits = [0u8; 5];
        let mut n = port;
        let mut pos = digits.len();
        loop {
            pos -= 1;
            digits[pos] = b'0' + (n % 10) as u8;
            n /= 10;
            if n == 0 {
                break;
            }
        }
        out.push_bytes(&digits[pos..])?;
    }
    Some(out.as_str())
}

#[cfg(any(unix, test))]
fn raw_origin_prefix(raw: &str) -> Option<&str> {
    let bytes = raw.as_bytes();
    let auth_start = if bytes.starts_with(b"https://") {
        8
    } else if bytes.starts_with(b"http://") {
        7
    } else {
        return None;
    };
    let mut i = auth_start;
    while i < bytes.len() {
        match bytes[i] {
            b'/' => return (i > auth_start).then_some(&raw[..i]),
            b'@' | b'?' | b'#' | b'\\' => return None,
            b if b < 0x20 || b == 0x7f => return None,
            _ => i += 1,
        }
    }
    None
}

#[cfg(any(unix, test))]
fn is_auth_segment(part: &str) -> bool {
    match part.len() {
        4 => part.eq_ignore_ascii_case("auth") || part.eq_ignore_ascii_case("saml"),
        5 => part.eq_ignore_ascii_case("login") || part.eq_ignore_ascii_case("oauth"),
        6 => part.eq_ignore_ascii_case("logout") || part.eq_ignore_ascii_case("oauth2"),
        7 => part.eq_ignore_ascii_case("sign_in") || part.eq_ignore_ascii_case("session"),
        8 => {
            part.eq_ignore_ascii_case("sign_out")
                || part.eq_ignore_ascii_case("sessions")
                || part.eq_ignore_ascii_case("callback")
        }
        _ => false,
    }
}

#[cfg(any(unix, test))]
fn contains_ascii_ci(haystack: &[u8], needle: &[u8]) -> bool {
    if haystack.len() < needle.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle))
}

#[cfg(any(unix, test))]
fn is_sensitive_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    let exact = match bytes.len() {
        3 => key.eq_ignore_ascii_case("key"),
        4 => key.eq_ignore_ascii_case("code") || key.eq_ignore_ascii_case("auth"),
        5 => key.eq_ignore_ascii_case("state"),
        6 => key.eq_ignore_ascii_case("ticket"),
        7 => key.eq_ignore_ascii_case("api_key"),
        9 => key.eq_ignore_ascii_case("signature"),
        11 => key.eq_ignore_ascii_case("samlrequest"),
        12 => key.eq_ignore_ascii_case("samlresponse"),
        13 => key.eq_ignore_ascii_case("authorization"),
        15 => key.eq_ignore_ascii_case("x-amz-signature"),
        _ => false,
    };
    exact
        || contains_ascii_ci(bytes, b"token")
        || contains_ascii_ci(bytes, b"secret")
        || contains_ascii_ci(bytes, b"password")
}

#[cfg(any(unix, test))]
fn query_has_sensitive(query: &str) -> bool {
    if query.is_empty() {
        return false;
    }
    if !query.as_bytes().iter().any(|&b| b == b'%' || b == b'+') {
        return query.split('&').any(|pair| {
            let key = pair.split_once('=').map_or(pair, |(k, _)| k);
            !key.is_empty() && is_sensitive_key(key)
        });
    }
    url::form_urlencoded::parse(query.as_bytes()).any(|(key, _)| is_sensitive_key(&key))
}

#[cfg(any(unix, test))]
fn fragment_has_sensitive(frag: &str) -> bool {
    frag.starts_with("__miaogit_") || frag.split('?').any(query_has_sensitive)
}

#[cfg(any(unix, test))]
fn destination<'a>(raw: &'a str, sites: &Sites) -> Option<&'a str> {
    if raw.is_empty() || raw.len() > MAX_URL || sites.origins.is_empty() {
        return None;
    }
    let prefix = raw_origin_prefix(raw)?;
    if prefix.len() > MAX_ORIGIN_LEN || !sites.origins.contains(prefix) {
        return None;
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f)
        || (!raw.is_ascii() && raw.chars().any(char::is_control))
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.as_str() != raw {
        return None;
    }
    let mut origin_buf = OriginBuf::new();
    let origin = write_site(&url, &mut origin_buf)?;
    if !sites.origins.contains(origin) {
        return None;
    }
    let raw_path = url.path();
    if raw_path.as_bytes().contains(&b'%') {
        let decoded = percent_encoding::percent_decode_str(raw_path)
            .decode_utf8()
            .ok()?;
        if decoded.split(['/', '\\']).any(is_auth_segment) {
            return None;
        }
    } else if raw_path.split(['/', '\\']).any(is_auth_segment) {
        return None;
    }
    if let Some(query) = url.query() {
        if query_has_sensitive(query) {
            return None;
        }
    }
    if let Some(frag) = url.fragment() {
        if fragment_has_sensitive(frag) {
            return None;
        }
    }
    Some(raw)
}

#[tauri::command]
pub(crate) fn dsh_sites(
    webview: Webview,
    state: State<'_, Arc<Bridge>>,
    generation: String,
    origins: Vec<String>,
) -> Result<(), &'static str> {
    let mut origin_buf = OriginBuf::new();
    if webview.label() != "main"
        || Uuid::parse_str(&generation).is_err()
        || origins.len() > MAX_TABS
        || !origins.iter().all(|origin| {
            origin.len() <= MAX_ORIGIN_LEN
                && Url::parse(origin)
                    .ok()
                    .and_then(|url| write_site(&url, &mut origin_buf).map(|s| s == origin))
                    .unwrap_or(false)
        })
    {
        return Err("INVALID_DSH_SITES");
    }
    state
        .sites
        .send_replace(Sites::new(generation, origins.into_iter().collect()));
    Ok(())
}

#[tauri::command]
pub(crate) fn dsh_ack(
    webview: Webview,
    state: State<'_, Arc<Bridge>>,
    ticket: String,
    opened: bool,
) {
    if webview.label() == "main" {
        if let Some(reply) = state.pending.lock().remove(&ticket) {
            let _ = reply.send(opened);
        }
    }
}

pub(super) fn install(app: &AppHandle, _data: &Path) {
    let bridge = Arc::new(Bridge::new());
    app.manage(bridge.clone());
    #[cfg(unix)]
    crate::diagnostics::Attempt::start(_data, "dsh_bridge", serde_json::json!({}))
        .finish(&local::start(app.clone(), bridge, _data));
}

pub(super) fn shutdown(app: &AppHandle) {
    if let Some(bridge) = app.try_state::<Arc<Bridge>>() {
        bridge.stop();
    }
}

#[cfg(unix)]
mod local {
    use super::*;
    use std::{
        fs, io,
        os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt},
        time::Duration,
    };
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::{UnixListener, UnixStream},
        sync::Semaphore,
        time::timeout,
    };

    #[derive(Clone, Serialize)]
    struct OpenEvent<'a> {
        ticket: &'a str,
        url: &'a str,
        generation: &'a str,
    }

    #[derive(Serialize)]
    struct ResultFrame<'a> {
        #[serde(rename = "type")]
        kind: &'static str,
        id: &'a str,
        opened: bool,
    }

    struct PendingTicketGuard<'a> {
        pending: &'a Mutex<HashMap<String, oneshot::Sender<bool>>>,
        ticket: String,
    }

    impl Drop for PendingTicketGuard<'_> {
        fn drop(&mut self) {
            self.pending.lock().remove(&self.ticket);
        }
    }

    struct UnlinkOnDrop<'a> {
        path: &'a Path,
        armed: bool,
    }

    impl Drop for UnlinkOnDrop<'_> {
        fn drop(&mut self) {
            if self.armed {
                let _ = fs::remove_file(self.path);
            }
        }
    }

    // A fresh main-only event ticket, never a caller-provided event name or JS expression.
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
    enum Request {
        Focus {
            id: String,
        },
        Open {
            id: String,
            generation: String,
            url: String,
        },
    }

    async fn open(app: &AppHandle, bridge: &Bridge, generation: &str, raw: &str) -> Option<bool> {
        let target = {
            let sites = bridge.sites.borrow();
            if sites.generation != generation {
                return Some(false);
            }
            let Some(url) = destination(raw, &sites) else {
                return Some(false);
            };
            url
        };
        let ticket = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        bridge.pending.lock().insert(ticket.clone(), tx);
        let _guard = PendingTicketGuard {
            pending: &bridge.pending,
            ticket: ticket.clone(),
        };
        let mut shutdown = bridge.shutdown.subscribe();
        if *shutdown.borrow() {
            return None;
        }
        if app
            .emit_to(
                tauri::EventTarget::webview("main"),
                "miaogit://dsh-open",
                OpenEvent {
                    ticket: &ticket,
                    url: target,
                    generation,
                },
            )
            .is_ok()
        {
            // An absent acknowledgement is not a rejection. Never open a second copy.
            tokio::select! {
                result = timeout(Duration::from_secs(4), rx) => result.ok().and_then(Result::ok),
                _ = shutdown.changed() => None,
            }
        } else {
            Some(false)
        }
    }

    async fn session(app: AppHandle, bridge: Arc<Bridge>, socket: UnixStream) -> io::Result<()> {
        let (reader, mut writer) = socket.into_split();
        let mut input = BufReader::new(reader);
        let mut updates = bridge.sites.subscribe();
        let mut shutdown = bridge.shutdown.subscribe();
        let mut buffer = Vec::with_capacity(512);
        let mut out_buf = Vec::with_capacity(128);
        updates.mark_changed();
        loop {
            if *shutdown.borrow() {
                return Ok(());
            }
            // read_until may have retained partial input when a site update won select!.
            let mut bounded =
                (&mut input).take((MAX_FRAME_BYTES as u64).saturating_sub(buffer.len() as u64));
            tokio::select! {
                _ = shutdown.changed() => return Ok(()),
                changed = updates.changed() => {
                    if changed.is_err() { return Ok(()); }
                    let frame = updates.borrow_and_update().wire_frame.clone();
                    timeout(Duration::from_secs(5), writer.write_all(&frame)).await??;
                }
                result = bounded.read_until(b'\n', &mut buffer) => {
                    if result? == 0 || buffer.len() > MAX_FRAME_BYTES || buffer.last() != Some(&b'\n') {
                        return Ok(());
                    }
                    let Ok(request) = serde_json::from_slice::<Request>(&buffer) else {
                        return Ok(());
                    };
                    buffer.clear();
                    let id = match &request {
                        Request::Focus { id } | Request::Open { id, .. } => id,
                    };
                    if Uuid::parse_str(id).is_err() {
                        return Ok(());
                    }
                    // Each website is a child webview. get_webview_window("main")
                    // stops matching as soon as the first real site is attached.
                    let Some(window) = app.get_window("main") else {
                        return Ok(());
                    };
                    let status = match &request {
                        Request::Focus { .. } => Some(true),
                        Request::Open { url, generation, .. } => {
                            open(&app, &bridge, generation, url).await
                        }
                    };
                    let Some(opened) = status else {
                        return Ok(());
                    };
                    if opened {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                    out_buf.clear();
                    serde_json::to_writer(
                        &mut out_buf,
                        &ResultFrame {
                            kind: "result",
                            id,
                            opened,
                        },
                    )?;
                    out_buf.push(b'\n');
                    timeout(Duration::from_secs(5), writer.write_all(&out_buf)).await??;
                }
            }
        }
    }

    fn ensure_replaceable_socket(path: &Path, uid: u32) -> io::Result<bool> {
        match fs::symlink_metadata(path) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
            Ok(old) => {
                if !old.file_type().is_socket()
                    || old.uid() != uid
                    || !matches!(
                        std::os::unix::net::UnixStream::connect(path),
                        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused
                    )
                {
                    return Err(io::ErrorKind::AddrInUse.into());
                }
                Ok(true)
            }
        }
    }

    pub(super) fn cleanup_socket(socket: &SocketIdentity) {
        if let Ok(meta) = fs::symlink_metadata(&socket.path) {
            if meta.file_type().is_socket()
                && meta.uid() == socket.uid
                && meta.dev() == socket.dev
                && meta.ino() == socket.ino
            {
                let _ = fs::remove_file(&socket.path);
            }
        }
    }

    pub(super) fn bind(
        data: &Path,
    ) -> io::Result<(std::os::unix::net::UnixListener, SocketIdentity)> {
        let path = data.join("dsh-v1.sock");
        // Keep the temporary socket shorter than dsh-v1.sock so macOS SUN_LEN (104) never fails.
        let temp = data.join(".dsh.sock");
        let dir = fs::symlink_metadata(data)?;
        // SAFETY: geteuid has no preconditions and does not dereference a pointer.
        let uid = unsafe { libc::geteuid() };
        if !dir.is_dir() || dir.uid() != uid || dir.mode() & 0o022 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        ensure_replaceable_socket(&path, uid)?;
        if ensure_replaceable_socket(&temp, uid)? {
            fs::remove_file(&temp)?;
        }
        let listener = std::os::unix::net::UnixListener::bind(&temp)?;
        let mut guard = UnlinkOnDrop {
            path: &temp,
            armed: true,
        };
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        ensure_replaceable_socket(&path, uid)?;
        fs::rename(&temp, &path)?;
        guard.armed = false;
        let meta = fs::symlink_metadata(&path)?;
        Ok((
            listener,
            SocketIdentity {
                path,
                uid,
                dev: meta.dev(),
                ino: meta.ino(),
            },
        ))
    }

    pub(super) fn start(app: AppHandle, bridge: Arc<Bridge>, data: &Path) -> io::Result<()> {
        let (listener, identity) = bind(data)?;
        let uid = identity.uid;
        *bridge.socket.lock() = Some(identity);
        let mut shutdown = bridge.shutdown.subscribe();
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = UnixListener::from_std(listener) else {
                return;
            };
            let limit = Arc::new(Semaphore::new(MAX_SESSIONS));
            loop {
                if *shutdown.borrow() {
                    break;
                }
                tokio::select! {
                    _ = shutdown.changed() => break,
                    accepted = listener.accept() => match accepted {
                        Ok((socket, _)) => {
                            if !socket.peer_cred().is_ok_and(|cred| cred.uid() == uid) {
                                continue;
                            }
                            let Ok(permit) = limit.clone().try_acquire_owned() else {
                                continue;
                            };
                            let app = app.clone();
                            let bridge = bridge.clone();
                            tauri::async_runtime::spawn(async move {
                                let _permit = permit;
                                let _ = session(app, bridge, socket).await;
                            });
                        }
                        Err(err) if matches!(
                            err.kind(),
                            io::ErrorKind::Interrupted
                                | io::ErrorKind::ConnectionAborted
                                | io::ErrorKind::ConnectionReset
                                | io::ErrorKind::WouldBlock
                        ) => continue,
                        Err(_) => {
                            tokio::select! {
                                _ = shutdown.changed() => break,
                                _ = tokio::time::sleep(Duration::from_millis(50)) => {}
                            }
                        }
                    }
                }
            }
        });
        Ok(())
    }
}

#[cfg(test)]
#[path = "test/dsh.rs"]
mod tests;

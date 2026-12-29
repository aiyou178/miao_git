//! Narrow, same-user handoff to the trusted shell. Never expose the debug bridge,
//! a page's contents or arbitrary commands to a DSH client.
use parking_lot::Mutex;
#[cfg(unix)]
use serde::Deserialize;
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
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
#[cfg(any(unix, test))]
const MAX_URL: usize = 4096;

#[derive(Clone, Serialize)]
struct Sites {
    generation: String,
    origins: BTreeSet<String>,
}

pub(crate) struct Bridge {
    sites: watch::Sender<Sites>,
    pending: Mutex<HashMap<String, oneshot::Sender<bool>>>,
}

impl Bridge {
    fn new() -> Self {
        Self {
            sites: watch::channel(Sites {
                generation: Uuid::new_v4().to_string(),
                origins: BTreeSet::new(),
            })
            .0,
            pending: Mutex::default(),
        }
    }
}

fn site(url: &Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || matches!(
            url.host_str()?.trim_end_matches('.'),
            "tauri.localhost" | "asset.localhost" | "ipc.localhost"
        )
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

#[cfg(any(unix, test))]
fn destination(raw: &str, sites: &Sites) -> Option<String> {
    if raw.len() > MAX_URL || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let sensitive = |key: &str| {
        let key = key.to_ascii_lowercase();
        key.contains("token")
            || key.contains("password")
            || key.contains("secret")
            || matches!(
                key.as_str(),
                "code"
                    | "state"
                    | "samlrequest"
                    | "samlresponse"
                    | "signature"
                    | "x-amz-signature"
                    | "key"
                    | "ticket"
                    | "auth"
                    | "authorization"
                    | "api_key"
            )
    };
    let path = percent_encoding::percent_decode_str(url.path())
        .decode_utf8()
        .ok()?;
    if !sites.origins.contains(&site(&url)?)
        || url.as_str() != raw
        || path.split(['/', '\\']).any(|part| {
            matches!(
                part.to_ascii_lowercase().as_str(),
                "login"
                    | "logout"
                    | "oauth"
                    | "oauth2"
                    | "auth"
                    | "sign_in"
                    | "sign_out"
                    | "saml"
                    | "session"
                    | "sessions"
                    | "callback"
            )
        })
        || url.query_pairs().any(|(key, _)| sensitive(&key))
        || url.fragment().is_some_and(|frag| {
            frag.starts_with("__miaogit_")
                || frag.split('?').any(|part| {
                    url::form_urlencoded::parse(part.as_bytes()).any(|(key, _)| sensitive(&key))
                })
        })
    {
        return None;
    }
    Some(url.into())
}

#[tauri::command]
pub(crate) fn dsh_sites(
    webview: Webview,
    state: State<'_, Arc<Bridge>>,
    generation: String,
    origins: Vec<String>,
) -> Result<(), &'static str> {
    if webview.label() != "main"
        || Uuid::parse_str(&generation).is_err()
        || origins.len() > MAX_TABS
        || !origins.iter().all(|origin| {
            origin.len() <= 512
                && Url::parse(origin).ok().and_then(|url| site(&url)).as_ref() == Some(origin)
        })
    {
        return Err("INVALID_DSH_SITES");
    }
    state.sites.send_replace(Sites {
        generation,
        origins: origins.into_iter().collect(),
    });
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

#[cfg(unix)]
mod local {
    use super::*;
    use serde_json::json;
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
        let result = if app
            .emit_to(
                tauri::EventTarget::webview("main"),
                "miaogit://dsh-open",
                json!({"ticket":ticket,"url":target,"generation":generation}),
            )
            .is_ok()
        {
            // An absent acknowledgement is not a rejection. Never open a second copy.
            timeout(Duration::from_secs(4), rx)
                .await
                .ok()
                .and_then(Result::ok)
        } else {
            Some(false)
        };
        bridge.pending.lock().remove(&ticket);
        result
    }

    async fn session(app: AppHandle, bridge: Arc<Bridge>, socket: UnixStream) -> io::Result<()> {
        let (reader, mut writer) = socket.into_split();
        let mut input = BufReader::new(reader);
        let mut updates = bridge.sites.subscribe();
        let mut buffer = Vec::new();
        updates.mark_changed();
        loop {
            // read_until may have retained partial input when a site update won select!.
            let mut bounded = (&mut input).take(8192_u64.saturating_sub(buffer.len() as u64));
            let message = tokio::select! {
                changed = updates.changed() => {
                    if changed.is_err() { return Ok(()); }
                    let sites = updates.borrow_and_update();
                    json!({"type":"sites","version":1,"generation":sites.generation,"origins":sites.origins})
                }
                result = bounded.read_until(b'\n', &mut buffer) => {
                    if result? == 0 || buffer.len() > 8192 || buffer.last()!=Some(&b'\n') {return Ok(());}
                    let Ok(request) = serde_json::from_slice::<Request>(&buffer) else {return Ok(())};
                    buffer.clear();
                    let id = match &request {Request::Focus{id}|Request::Open{id,..} => id};
                    if Uuid::parse_str(id).is_err() {return Ok(());}
                    // Each website is a child webview. get_webview_window("main")
                    // stops matching as soon as the first real site is attached.
                    let Some(window) = app.get_window("main") else {return Ok(())};
                    let status = match &request {
                        Request::Focus{..}=>Some(true),
                        Request::Open{url,generation,..}=>open(&app,&bridge,generation,url).await,
                    };
                    let Some(opened) = status else {return Ok(())};
                    if opened {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                    json!({"type":"result","id":id,"opened":opened})
                }
            };
            let mut bytes = serde_json::to_vec(&message)?;
            bytes.push(b'\n');
            timeout(Duration::from_secs(5), writer.write_all(&bytes)).await??;
        }
    }

    pub(super) fn bind(data: &Path) -> io::Result<(std::os::unix::net::UnixListener, u32)> {
        let path = data.join("dsh-v1.sock");
        let dir = fs::symlink_metadata(data)?;
        // SAFETY: geteuid has no preconditions and does not dereference a pointer.
        let uid = unsafe { libc::geteuid() };
        if !dir.is_dir() || dir.uid() != uid || dir.mode() & 0o022 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if let Ok(old) = fs::symlink_metadata(&path) {
            if !old.file_type().is_socket()
                || old.uid() != uid
                || !matches!(std::os::unix::net::UnixStream::connect(&path), Err(e) if e.kind() == io::ErrorKind::ConnectionRefused)
            {
                return Err(io::ErrorKind::AddrInUse.into());
            }
            fs::remove_file(&path)?;
        }
        let listener = std::os::unix::net::UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        Ok((listener, uid))
    }
    pub(super) fn start(app: AppHandle, bridge: Arc<Bridge>, data: &Path) -> io::Result<()> {
        let (listener, uid) = bind(data)?;
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = UnixListener::from_std(listener) else {
                return;
            };
            let limit = Arc::new(Semaphore::new(4));
            while let Ok((socket, _)) = listener.accept().await {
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
        });
        Ok(())
    }
}

#[cfg(test)]
#[path = "test/dsh.rs"]
mod tests;

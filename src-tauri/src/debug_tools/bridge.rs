//! Same-user local socket for inspecting live WebViews without desktop automation.
use super::{current, evaluate};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
enum Request {
    List,
    Eval {
        webview: Option<String>,
        script: String,
    },
    Capture {
        webview: Option<String>,
        action: Action,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Start,
    Drain,
    Stop,
}

async fn dispatch(app: &AppHandle, request: Request) -> Result<Value, String> {
    let (label, script) = match request {
        Request::List => {
            let active = current(app).map(|view| view.label().to_owned());
            return Ok(
                json!({"active":active,"webviews":app.webviews().keys().collect::<Vec<_>>()}),
            );
        }
        Request::Eval { webview, script } => (webview, script),
        Request::Capture { webview, action } => (
            webview,
            match action {
                Action::Start => include_str!("recorder.js"),
                Action::Drain => "window.__miaogitDebugCapture?.drain()",
                Action::Stop => "window.__miaogitDebugCapture?.stop()",
            }
            .to_owned(),
        ),
    };
    let view = match label {
        Some(label) => app.get_webview(&label),
        None => current(app),
    }
    .ok_or_else(|| "WebView is unavailable".to_owned())?;
    // Native evaluation works under the shell's CSP without enabling unsafe-eval.
    // Accept a JavaScript expression. An IIFE supports multi-statement probes.
    let wrapped = format!("(() => {{ try {{ return {{ok:true,result:(\n{script}\n)}}; }} catch(error) {{ return {{ok:false,error:String(error),stack:error.stack}}; }} }})()");
    evaluate(&view, &wrapped).await
}

async fn handle(app: AppHandle, stream: UnixStream) {
    let mut reader = BufReader::new(stream);
    let mut bytes = Vec::new();
    // One bounded request per connection, so clients cannot hold unlimited input.
    let reply = async {
        use tokio::io::AsyncReadExt;
        let mut limited = (&mut reader).take(256 * 1024);
        let read = limited.read_until(b'\n', &mut bytes);
        tokio::time::timeout(std::time::Duration::from_secs(5), read)
            .await
            .map_err(|_| "Request timed out".to_owned())?
            .map_err(|error| error.to_string())?;
        if bytes.last() != Some(&b'\n') {
            return Err("Request exceeds 256 KiB or is incomplete".to_owned());
        }
        let request = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
        dispatch(&app, request).await
    }
    .await;
    let reply = match reply {
        Ok(result) => json!({"ok":true,"result":result}),
        Err(error) => json!({"ok":false,"error":error}),
    };
    let mut bytes = serde_json::to_vec(&reply).unwrap();
    bytes.push(b'\n');
    let _ = reader.get_mut().write_all(&bytes).await;
}

pub(super) fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;
    let path = app.path().app_data_dir()?.join("debug.sock");
    if path.exists() {
        std::fs::remove_file(&path)?;
    }
    let listener = std::os::unix::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    listener.set_nonblocking(true)?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = UnixListener::from_std(listener) else {
            return;
        };
        while let Ok((stream, _)) = listener.accept().await {
            let app = app.clone();
            tauri::async_runtime::spawn(handle(app, stream));
        }
    });
    Ok(())
}

//! On-demand inspection of the actual website WebView or native review shell.
#[cfg(unix)]
mod bridge;
use crate::{commands::AppState, diagnostics};
use parking_lot::Mutex;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tauri::{
    menu::{MenuItem, Submenu},
    AppHandle, Manager, Webview,
};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;

const INSPECT: &str = "miaogit.debug.inspect";
const SHELL: &str = "miaogit.debug.shell";
const START: &str = "miaogit.debug.start";
const STOP: &str = "miaogit.debug.stop";
const LOGS: &str = "miaogit.debug.logs";

fn current(app: &AppHandle) -> Option<Webview> {
    app.state::<Arc<AppState>>()
        .gitlab
        .active_web_panel()
        .or_else(|| app.get_webview("main"))
}

async fn evaluate(webview: &Webview, script: &str) -> Result<serde_json::Value, String> {
    let (send, receive) = oneshot::channel();
    let send = Mutex::new(Some(send));
    webview
        .eval_with_callback(script, move |value| {
            if let Some(send) = send.lock().take() {
                let _ = send.send(value);
            }
        })
        .map_err(|error| error.to_string())?;
    let reply = tokio::time::timeout(Duration::from_secs(3), receive)
        .await
        .map_err(|_| "WebView evaluation timed out".to_owned())?
        .map_err(|_| "WebView closed during evaluation".to_owned())?;
    serde_json::from_str(&reply).map_err(|error| error.to_string())
}

pub(crate) fn install(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(unix)]
    if let Ok(root) = app.path().app_data_dir() {
        diagnostics::Attempt::start(&root, "debug_bridge", json!({})).finish(&bridge::install(app));
    }
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let inspect = MenuItem::with_id(
        app,
        INSPECT,
        "Inspect current page",
        true,
        Some("CmdOrCtrl+Alt+I"),
    )?;
    let shell = MenuItem::with_id(app, SHELL, "Inspect app shell", true, None::<&str>)?;
    let start = MenuItem::with_id(
        app,
        START,
        "Record current page (30 seconds)",
        true,
        None::<&str>,
    )?;
    let stop = MenuItem::with_id(app, STOP, "Stop recording", false, None::<&str>)?;
    let logs = MenuItem::with_id(app, LOGS, "Show diagnostic logs", true, None::<&str>)?;
    menu.append(&Submenu::with_items(
        app,
        "Debug",
        true,
        &[&inspect, &shell, &start, &stop, &logs],
    )?)?;
    let recording = Arc::new(Mutex::new(None::<tokio::sync::watch::Sender<bool>>));
    app.on_menu_event(move |app, event| match event.id().as_ref() {
            INSPECT => { if let Some(view) = current(app) { view.open_devtools(); } }
            SHELL => { if let Some(view) = app.get_webview("main") { view.open_devtools(); } }
            LOGS => {
                if let Ok(root) = app.path().app_data_dir() {
                    let directory = root.join("logs");
                    let result = std::fs::create_dir_all(&directory)
                        .map_err(|error| error.to_string())
                        .and_then(|_| app.opener().open_path(directory.to_string_lossy(), None::<&str>).map_err(|error| error.to_string()));
                    diagnostics::Attempt::start(&root, "debug_open_logs", json!({})).finish(&result);
                }
            }
            STOP => {
                if let Some(send) = recording.lock().as_ref() {
                    send.send_replace(true);
                }
            }
            START => {
                let mut active = recording.lock();
                if active.is_some() { return; }
                let (Some(view), Ok(root)) = (current(app), app.path().app_data_dir()) else { return; };
                let (send, mut stopped) = tokio::sync::watch::channel(false);
                *active = Some(send);
                let _ = start.set_enabled(false);
                let _ = stop.set_enabled(true);
                let start = start.clone();
                let stop = stop.clone();
                let recording = recording.clone();
                tauri::async_runtime::spawn(async move {
                    let id = uuid::Uuid::new_v4().to_string();
                    let attempt = diagnostics::Attempt::start(&root, "webview_capture", json!({"captureId":id,"webview":view.label()}));
                    let result = async {
                        evaluate(&view, include_str!("debug_tools/recorder.js")).await?;
                        for tick in 0..30 {
                            let finished = tokio::select! {
                                _ = stopped.changed() => true,
                                _ = tokio::time::sleep(Duration::from_secs(1)) => tick == 29,
                            };
                            let script = if finished {
                                "window.__miaogitDebugCapture?.stop()"
                            } else {
                                "window.__miaogitDebugCapture?.drain()"
                            };
                            let sample = evaluate(&view, script).await?;
                            let ended = sample.is_null() || sample["stopped"] == true;
                            diagnostics::record(&root, json!({"operation":"webview_sample","captureId":id,"webview":view.label(),"sample":sample}));
                            if finished || ended { break; }
                        }
                        Ok::<(), String>(())
                    }.await;
                    // Remove observers even if polling failed or the page stopped responding.
                    let _ = view.eval("window.__miaogitDebugCapture?.stop()");
                    attempt.finish(&result);
                    recording.lock().take();
                    let _ = start.set_enabled(true);
                    let _ = stop.set_enabled(false);
                });
            }
            _ => {}
    });
    Ok(())
}

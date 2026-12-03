//! Recycle idle website documents, not their persistent data or the native editor.
//! The same WKWebView keeps its history, session storage and cookie store.
use std::{cell::RefCell, collections::HashMap, sync::Arc, time::Duration};

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::WKWebView;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use super::page_cycle::{self, Page};
use super::StorageBudget;
use crate::db::Database;

thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
}

pub(super) fn navigation(label: &str, url: &url::Url) -> bool {
    PAGES.with_borrow(|pages| {
        pages.get(label).is_some_and(|p| {
            url.as_str() == "about:blank"
                || unsafe {
                    p.item
                        .URL()
                        .absoluteString()
                        .is_some_and(|s| s.to_string() == url.as_str())
                }
        })
    })
}

async fn evaluate(app: &AppHandle, label: &str, script: &'static str) -> Option<String> {
    let view = app.get_webview(label)?;
    let (tx, rx) = oneshot::channel();
    view.with_webview(move |p| unsafe {
        let native = &*p.inner().cast::<WKWebView>();
        if native.isLoading() {
            return;
        }
        let tx = RefCell::new(Some(tx));
        let cb = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
            let text = error
                .is_null()
                .then(|| {
                    result
                        .as_ref()
                        .and_then(|v| v.downcast_ref::<NSString>())
                        .map(ToString::to_string)
                })
                .flatten();
            if let Some(tx) = tx.borrow_mut().take() {
                let _ = tx.send(text);
            }
        });
        native.evaluateJavaScript_completionHandler(&NSString::from_str(script), Some(&cb));
    })
    .ok()?;
    tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .ok()?
        .ok()?
}

async fn prepare(app: &AppHandle, label: &str) -> bool {
    let Some(text) = evaluate(
        app,
        label,
        "JSON.stringify(window.__miaogitStorageBudget?.prepareRotation() ?? null)",
    )
    .await
    else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    if value["ready"] != true {
        return false;
    }
    let Some(view) = app.get_webview(label) else {
        return false;
    };
    let label = label.to_owned();
    let (tx, rx) = oneshot::channel();
    if view
        .with_webview(move |p| unsafe {
            let native = &*p.inner().cast::<WKWebView>();
            let page = Page::capture(
                native,
                value["x"].as_f64().unwrap_or(0.),
                value["y"].as_f64().unwrap_or(0.),
            );
            if page.is_none() {
                let _ = tx.send(false);
                return;
            }
            PAGES.with_borrow_mut(|pages| {
                pages.insert(label, page.unwrap());
            });
            let _ = tx.send(true);
        })
        .is_err()
    {
        return false;
    }
    tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false)
}

async fn blank(app: &AppHandle, label: &str) -> bool {
    let Some(view) = app.get_webview(label) else {
        return true;
    };
    let owned_label = label.to_owned();
    if view
        .with_webview(move |p| unsafe {
            let native = &*p.inner().cast::<WKWebView>();
            PAGES.with_borrow(|pages| {
                if let Some(page) = pages.get(&owned_label) {
                    page.blank(native);
                }
            });
        })
        .is_err()
    {
        return false;
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        let Some(view) = app.get_webview(label) else {
            return true;
        };
        let (tx, rx) = oneshot::channel();
        let _ = view.with_webview(move |p| unsafe {
            let n = &*p.inner().cast::<WKWebView>();
            let blank = n.URL().is_some_and(|u| {
                u.absoluteString()
                    .is_some_and(|s| s.to_string() == "about:blank")
            });
            let _ = tx.send(blank && !n.isLoading());
        });
        if tokio::time::timeout(Duration::from_secs(1), rx)
            .await
            .ok()
            .and_then(Result::ok)
            == Some(true)
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

async fn evict_memory_cache(app: &AppHandle, label: &str) -> bool {
    let Some(view) = app.get_webview(label) else {
        return true;
    };
    let (tx, rx) = oneshot::channel();
    let tx = RefCell::new(Some(tx));
    if view
        .with_webview(move |p| unsafe {
            let native = &*p.inner().cast::<WKWebView>();
            let cb = RcBlock::new(move || {
                if let Some(tx) = tx.borrow_mut().take() {
                    let _ = tx.send(());
                }
            });
            // Public WebKit API: evict the in-memory/back-forward document cache
            // so old Storage objects disconnect. Never remove LocalStorage, cookies,
            // session storage, IndexedDB, or any on-disk website data.
            page_cycle::evict_memory_cache(native, &cb);
        })
        .is_err()
    {
        return false;
    }
    tokio::time::timeout(Duration::from_secs(3), rx)
        .await
        .is_ok_and(|v| v.is_ok())
}

pub(super) fn restore(app: &AppHandle, labels: &[String]) {
    for label in labels {
        let Some(view) = app.get_webview(label) else {
            continue;
        };
        let label = label.clone();
        let _ = view.with_webview(move |p| unsafe {
            let native = &*p.inner().cast::<WKWebView>();
            PAGES.with_borrow(|pages| {
                if let Some(page) = pages.get(&label) {
                    page.restore(native);
                }
            });
        });
    }
}

async fn finish(app: &AppHandle, labels: &[String]) {
    restore(app, labels);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        let mut done = true;
        for label in labels {
            let Some(view) = app.get_webview(label) else {
                continue;
            };
            let label = label.clone();
            let (tx, rx) = oneshot::channel();
            let _ = view.with_webview(move |p| unsafe {
                let n = &*p.inner().cast::<WKWebView>();
                let script = PAGES.with_borrow_mut(|pages| {
                    let Some(page) = pages.get(&label) else {
                        return Some(String::new());
                    };
                    if n.isLoading() || n.URL().as_deref() != Some(&*page.item.URL()) {
                        return None;
                    }
                    let script = format!(
                        "scrollTo({}, {}); window.__miaogitStorageBudget?.cancelRotation();",
                        page.x, page.y
                    );
                    pages.remove(&label);
                    Some(script)
                });
                if let Some(script) = script.as_ref().filter(|s| !s.is_empty()) {
                    n.evaluateJavaScript_completionHandler(&NSString::from_str(script), None);
                }
                let _ = tx.send(script.is_some());
            });
            done &= tokio::time::timeout(Duration::from_secs(1), rx)
                .await
                .ok()
                .and_then(Result::ok)
                == Some(true);
        }
        if done || tokio::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    for label in labels {
        // This also unfreezes prepared pages when another page deferred the cycle.
        if let Some(view) = app.get_webview(label) {
            let _ = view.eval("window.__miaogitStorageBudget?.cancelRotation();");
        }
    }
    let _ = app.run_on_main_thread(|| PAGES.with_borrow_mut(HashMap::clear));
}

pub(super) async fn run(
    app: &AppHandle,
    labels: &[String],
    budget: Arc<StorageBudget>,
    db: Database,
) -> &'static str {
    let work = async {
        let mut prepared = !labels.is_empty();
        for label in labels {
            if !prepare(app, label).await {
                prepared = false;
                break;
            }
        }
        if !prepared || budget.stopping.load(std::sync::atomic::Ordering::Acquire) {
            return "deferred";
        }
        let mut blanked = true;
        for label in labels {
            blanked &= blank(app, label).await;
        }
        if blanked {
            for label in labels {
                if !evict_memory_cache(app, label).await {
                    break;
                }
            }
            for _ in 0..15 {
                let maintenance = budget.clone();
                let db = db.clone();
                if tauri::async_runtime::spawn_blocking(move || maintenance.maintain(&db, true))
                    .await
                    .unwrap_or(false)
                {
                    return "recovered";
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        "busy"
    };
    let outcome = tokio::time::timeout(Duration::from_secs(20), work)
        .await
        .unwrap_or("timed_out");
    finish(app, labels).await;
    outcome
}

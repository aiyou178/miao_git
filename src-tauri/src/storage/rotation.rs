//! Recycle idle website documents, not their persistent data or the native editor.
//! The same WKWebView keeps its history, session storage and cookie store.
use std::{cell::RefCell, collections::HashMap, sync::Arc, time::Duration};

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::WKWebView;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use super::page_cycle::{self, Page};
use super::StorageBudget;
use crate::db::Database;

thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
}

#[derive(PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Outcome {
    Deferred,
    Recovered,
    Busy,
    TimedOut,
}

pub(super) fn navigation(label: &str, url: &url::Url, allowed_website: bool) -> bool {
    PAGES.with_borrow(|pages| {
        pages
            .get(label)
            .is_some_and(|p| p.allows_navigation(url.as_str() == "about:blank", allowed_website))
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

pub(super) async fn can_hibernate(app: &AppHandle, label: &str) -> bool {
    evaluate(
        app,
        label,
        "String(window.__miaogitStorageBudget?.canRotate() === true)",
    )
    .await
    .as_deref()
        == Some("true")
}

pub(super) async fn evict_memory_cache(app: &AppHandle, label: &str) -> bool {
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

async fn finish(app: &AppHandle, budget: &Arc<StorageBudget>, labels: &[String]) {
    restore(app, labels);
    let _ = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let mut done = true;
            for label in labels {
                let Some(view) = app.get_webview(label) else {
                    continue;
                };
                let label = label.clone();
                let budget = budget.clone();
                let (tx, rx) = oneshot::channel();
                let _ = view.with_webview(move |p| unsafe {
                    let n = &*p.inner().cast::<WKWebView>();
                    let script = PAGES.with_borrow_mut(|pages| {
                        let Some(page) = pages.get(&label) else {
                            return Some(String::new());
                        };
                        if n.isLoading()
                            || n.URL().is_none_or(|url| {
                                url.absoluteString()
                                    .is_none_or(|value| value.to_string() == "about:blank")
                            })
                        {
                            return None;
                        }
                        let scroll = if n.URL().as_deref() == Some(&*page.item.URL()) {
                            format!("scrollTo({}, {}); ", page.x, page.y)
                        } else {
                            String::new()
                        };
                        pages.remove(&label);
                        Some(format!(
                            "{scroll}window.__miaogitStorageBudget?.cancelRotation();"
                        ))
                    });
                    if let Some(script) = script.as_ref().filter(|s| !s.is_empty()) {
                        budget.state.lock().cycling_pages.remove(&label);
                        n.evaluateJavaScript_completionHandler(&NSString::from_str(script), None);
                    }
                    let _ = tx.send(script.is_some());
                });
                done &= rx.await == Ok(true);
            }
            if done {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    for label in labels {
        if let Some(view) = app.get_webview(label) {
            let _ = view.eval("window.__miaogitStorageBudget?.cancelRotation();");
        }
        super::sync_website_pause(app, label, true);
    }
    let labels = labels.to_vec();
    let budget = budget.clone();
    let (tx, rx) = oneshot::channel();
    let _ = app.run_on_main_thread(move || {
        let mut state = budget.state.lock();
        for label in labels {
            state.cycling_pages.remove(&label);
        }
        PAGES.with_borrow_mut(HashMap::clear);
        let _ = tx.send(());
    });
    let _ = tokio::time::timeout(Duration::from_secs(1), rx).await;
}

pub(super) async fn run(
    app: &AppHandle,
    profile: &str,
    labels: &[String],
    budget: Arc<StorageBudget>,
    db: Database,
) -> Outcome {
    let mut cycling = Vec::new();
    let work = async {
        let eligible = futures_util::future::join_all(labels.iter().map(|label| async {
            evaluate(
                app,
                label,
                "String(window.__miaogitStorageBudget?.canRotate() === true)",
            )
            .await
            .as_deref()
                == Some("true")
        }))
        .await;
        let mut blanked = true;
        for (label, eligible) in labels.iter().zip(eligible) {
            if budget.stopping.load(std::sync::atomic::Ordering::Acquire) {
                break;
            }
            if eligible && prepare(app, label).await {
                budget.state.lock().cycling_pages.insert(label.clone());
                cycling.push(label.clone());
                blanked &= blank(app, label).await;
            } else if eligible {
                // The page became busy between probing and capturing history.
                if let Some(view) = app.get_webview(label) {
                    let _ = view.eval("window.__miaogitStorageBudget?.cancelRotation();");
                }
            }
        }
        if cycling.is_empty() {
            return Outcome::Deferred;
        }
        if blanked {
            // All pages in this cycle share a data store.
            evict_memory_cache(app, &cycling[0]).await;
            for _ in 0..15 {
                let maintenance = budget.clone();
                let db = db.clone();
                if tauri::async_runtime::spawn_blocking(move || maintenance.maintain(&db, true))
                    .await
                    .is_ok_and(|snapshot| snapshot.checkpoint_complete(Some(profile)))
                {
                    return Outcome::Recovered;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        Outcome::Busy
    };
    let outcome = tokio::time::timeout(Duration::from_secs(20), work)
        .await
        .unwrap_or(Outcome::TimedOut);
    // Include candidates whose evaluation timed out after the script ran.
    finish(app, &budget, labels).await;
    outcome
}

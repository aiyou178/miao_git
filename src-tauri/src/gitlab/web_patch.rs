use super::*;
use crate::review::web_patch::File;

#[cfg(not(target_os = "macos"))]
pub(crate) async fn read(_: &GitLabService, _: &str, _: &str, _: &str) -> Option<Vec<File>> {
    None
}
#[cfg(target_os = "macos")]
pub(crate) async fn read(
    service: &GitLabService,
    id: &str,
    page: &str,
    expected: &str,
) -> Option<Vec<File>> {
    let target = Url::parse(expected).ok()?;
    if website::github_diff(&target) != Some(false)
        || !website::supported_selection(&target, true, false)
    {
        return None;
    }
    validate_web_page_id(page).ok()?;
    let active = || {
        service
            .web_panel_active_pages
            .lock()
            .get(id)
            .is_some_and(|p| p == page)
    };
    if !active() {
        return None;
    }
    let panel = service
        .app
        .as_ref()?
        .get_webview(&web_panel_label(id, page))?;
    if webview_current_url(&panel).ok()? != target {
        return None;
    }
    // A restored tab or full-page navigation can replace its JS world while
    // the first observation is running. Retry that observation once.
    let before = match stats(&panel, expected).await {
        Some(stats) => stats,
        None if active() && webview_current_url(&panel).ok()? == target => {
            stats(&panel, expected).await?
        }
        None => return None,
    };
    let mut source: crate::review::web_patch::Source = serde_json::from_str(&before).ok()?;
    let (repo, number) = crate::forge::github::parse_review_url(expected).ok()?;
    if !active() {
        return None;
    }
    source.patch = download::patch(
        &panel,
        format!("/{repo}/pull/{number}.diff"),
        expected.to_owned(),
    )
    .await?;
    if !active()
        || webview_current_url(&panel).ok()? != target
        || stats(&panel, expected).await? != before
    {
        return None;
    }
    tokio::task::spawn_blocking(move || crate::review::web_patch::parse(source))
        .await
        .ok()?
}

#[cfg(target_os = "macos")]
#[path = "web_patch_download.rs"]
mod download;

#[cfg(target_os = "macos")]
async fn stats(panel: &tauri::Webview, expected: &str) -> Option<String> {
    use block2::RcBlock;
    use objc2::{runtime::AnyObject, MainThreadMarker};
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentWorld, WKWebView};
    use std::cell::RefCell;
    let script = include_str!("webview/github_patch.js")
        .replace("__EXPECTED_URL__", &serde_json::to_string(expected).ok()?);
    let (send, recv) = oneshot::channel();
    panel
        .with_webview(move |platform| unsafe {
            let native = &*platform.inner().cast::<WKWebView>();
            if !objc2::available!(macos = 11.0) {
                return;
            }
            let send = RefCell::new(Some(send));
            let cb = RcBlock::new(move |result: *mut AnyObject, _: *mut NSError| {
                let text = result
                    .as_ref()
                    .and_then(|o| o.downcast_ref::<NSString>())
                    .filter(|s| s.length() < 512)
                    .map(|s| s.to_string());
                if let Some(s) = send.borrow_mut().take() {
                    let _ = s.send(text);
                }
            });
            native.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(&script),
                None,
                None,
                &WKContentWorld::defaultClientWorld(MainThreadMarker::new_unchecked()),
                Some(&cb),
            );
        })
        .ok()?;
    tokio::time::timeout(Duration::from_secs(8), recv)
        .await
        .ok()?
        .ok()?
}

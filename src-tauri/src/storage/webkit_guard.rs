use objc2::MainThreadOnly;
use objc2_foundation::NSString;
use objc2_web_kit::{WKUserScript, WKWebView};

pub(super) const SOURCE: &str = include_str!("web_storage.js");

pub(super) fn script(paused: bool) -> String {
    SOURCE.replace(
        "__MIAOGIT_STORAGE_PAUSED__",
        if paused { "true" } else { "false" },
    )
}

/// Keep the document-start guard consistent across navigations while the
/// same WebView is reused. Preserve the order and content world of other scripts.
pub(super) fn update(view: &WKWebView, paused: bool) {
    unsafe {
        let controller = view.configuration().userContentController();
        let scripts = controller.userScripts();
        let previous = script(!paused);
        let Some(index) = scripts
            .iter()
            .position(|s| s.source().to_string() == previous)
        else {
            return;
        };
        // WebKit mutates the returned array when scripts are removed.
        let scripts: Vec<_> = scripts.iter().collect();
        controller.removeAllUserScripts();
        for (i, existing) in scripts.iter().enumerate() {
            if i == index {
                let replacement = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                    WKUserScript::alloc(view.mtm()),
                    &NSString::from_str(&script(paused)),
                    existing.injectionTime(),
                    existing.isForMainFrameOnly(),
                );
                controller.addUserScript(&replacement);
            } else {
                controller.addUserScript(existing);
            }
        }
    }
}

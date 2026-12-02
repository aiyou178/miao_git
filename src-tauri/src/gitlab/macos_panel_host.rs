use std::cell::OnceCell;

use objc2::{rc::Retained, MainThreadOnly};
use objc2_app_kit::{NSBackingStoreType, NSView, NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};

thread_local! {
    // Wry needs a window even for operations on a background WKWebView.
    // This borderless AppKit window is never ordered on screen or made key.
    static BACKGROUND: OnceCell<Retained<NSWindow>> = const { OnceCell::new() };
}

pub(super) fn park(panel: &NSView) -> Result<(), &'static str> {
    BACKGROUND.with(|cell| {
        let window = cell.get_or_init(|| {
            // SAFETY: NSView is main-thread only; this window is owned by the cell.
            let window = unsafe {
                NSWindow::initWithContentRect_styleMask_backing_defer(
                    NSWindow::alloc(panel.mtm()),
                    NSRect::new(NSPoint::ZERO, NSSize::new(1., 1.)),
                    NSWindowStyleMask::Borderless,
                    NSBackingStoreType::Buffered,
                    true,
                )
            };
            window.setExcludedFromWindowsMenu(true);
            window
        });
        let host = window
            .contentView()
            .ok_or("Missing background content view")?;
        panel.setHidden(true);
        attach(panel, &host);
        Ok(())
    })
}

pub(super) fn attach(panel: &NSView, host: &NSView) {
    if !panel.isDescendantOf(host) {
        // Move the existing WKWebView (and its document) in one AppKit operation.
        host.addSubview(panel);
    }
}

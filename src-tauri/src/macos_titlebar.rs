use std::{cell::RefCell, io, ptr::NonNull};

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, ClassType, MainThreadMarker};
use objc2_app_kit::{NSButton, NSEvent, NSEventMask, NSWindow};
use objc2_foundation::NSObjectProtocol;

thread_local! {
    // AppKit monitors and the window they reference stay on the main thread.
    static TITLEBAR_MONITOR: RefCell<Option<EventMonitor>> = const { RefCell::new(None) };
}

struct EventMonitor(Retained<AnyObject>);

impl Drop for EventMonitor {
    fn drop(&mut self) {
        // SAFETY: This token came from AppKit and is removed on its owning thread.
        unsafe { NSEvent::removeMonitor(&self.0) };
    }
}

pub fn install(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| io::Error::other("Title bar setup must run on the main thread"))?;
    // SAFETY: Tauri owns a valid NSWindow; retaining it keeps the monitor's reference alive.
    let native = unsafe { Retained::retain(window.ns_window()?.cast::<NSWindow>()) }
        .ok_or_else(|| io::Error::other("The main window has no native window"))?;
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit supplies a valid event for the duration of this callback.
        let mouse = unsafe { event.as_ref() };
        if mouse.clickCount() != 2 {
            return event.as_ptr();
        }
        let Some(event_window) = mouse.window(mtm) else {
            return event.as_ptr();
        };
        if !std::ptr::eq(&*event_window, &*native) {
            return event.as_ptr();
        }

        // Window coordinates are in points, with the origin at the bottom left.
        // Use AppKit's content boundary rather than assuming a title bar height.
        let point = mouse.locationInWindow();
        let content = native.contentLayoutRect();
        let frame = native.frame();
        if point.x < 0.0
            || point.x >= frame.size.width
            || point.y < content.origin.y + content.size.height
            || point.y >= frame.size.height
        {
            return event.as_ptr();
        }

        // Preserve traffic lights and other native title bar buttons.
        if let Some(content_view) = native.contentView() {
            // SAFETY: The retained window keeps its view hierarchy alive on this thread.
            if let Some(frame_view) = unsafe { content_view.superview() } {
                let local = frame_view.convertPoint_fromView(point, None);
                let mut hit = frame_view.hitTest(local);
                while let Some(view) = hit {
                    if view.isKindOfClass(NSButton::class()) {
                        return event.as_ptr();
                    }
                    // SAFETY: The retained window owns the parent view hierarchy.
                    hit = unsafe { view.superview() };
                }
            }
        }

        native.zoom(None);
        // Consume the second mouse-down so AppKit cannot apply another title bar action.
        std::ptr::null_mut()
    });
    // SAFETY: The handler returns either the original, live event or null to consume it.
    // AppKit copies the block and invokes local monitors on the main thread.
    let token = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, &handler)
    }
    .ok_or_else(|| io::Error::other("Could not install the title bar event monitor"))?;
    TITLEBAR_MONITOR.with(|monitor| *monitor.borrow_mut() = Some(EventMonitor(token)));
    Ok(())
}

use std::{cell::RefCell, io, ptr::NonNull};

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSWindow};
use tauri::Emitter;

thread_local! {
    static TAB_MONITOR: RefCell<Option<EventMonitor>> = const { RefCell::new(None) };
}

struct EventMonitor(Retained<AnyObject>);

impl Drop for EventMonitor {
    fn drop(&mut self) {
        // SAFETY: AppKit created this token on the owning main thread.
        unsafe { NSEvent::removeMonitor(&self.0) };
    }
}

fn tab_number(characters: &str, flags: NSEventModifierFlags) -> Option<u8> {
    if !flags.contains(NSEventModifierFlags::Command)
        || flags.intersects(
            NSEventModifierFlags::Control
                | NSEventModifierFlags::Option
                | NSEventModifierFlags::Shift,
        )
    {
        return None;
    }
    match characters.as_bytes() {
        [digit @ b'1'..=b'9'] => Some(digit - b'0'),
        _ => None,
    }
}

pub fn install(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| io::Error::other("Tab shortcuts must be installed on the main thread"))?;
    // SAFETY: Tauri owns this NSWindow. Retain it for the local monitor's lifetime.
    let native = unsafe { Retained::retain(window.ns_window()?.cast::<NSWindow>()) }
        .ok_or_else(|| io::Error::other("The main window has no native window"))?;
    let target = window.clone();
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit keeps the event alive throughout this callback.
        let key = unsafe { event.as_ref() };
        let Some(event_window) = key.window(mtm) else {
            return event.as_ptr();
        };
        if !std::ptr::eq(&*event_window, &*native) {
            return event.as_ptr();
        }
        let Some(number) = key
            .charactersIgnoringModifiers()
            .and_then(|text| tab_number(&text.to_string(), key.modifierFlags()))
        else {
            return event.as_ptr();
        };
        if !key.isARepeat() {
            let _ = target.emit("miaogit://web-tab-shortcut", number);
        }
        // The native monitor handles both trusted UI and embedded website focus.
        // Consume once so page scripts and WebKit cannot also interpret the key.
        std::ptr::null_mut()
    });
    // SAFETY: AppKit copies the block and invokes it for live local key events.
    let token = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    }
    .ok_or_else(|| io::Error::other("Could not install web tab shortcuts"))?;
    TAB_MONITOR.with(|monitor| *monitor.borrow_mut() = Some(EventMonitor(token)));
    Ok(())
}

#[cfg(test)]
#[path = "test/app/macos_shortcuts.rs"]
mod tests;

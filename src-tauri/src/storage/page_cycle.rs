use std::cell::Cell;

use block2::DynBlock;
use objc2::rc::Retained;
use objc2_foundation::{NSDate, NSSet, NSString, NSURLRequest};
use objc2_web_kit::{WKBackForwardListItem, WKWebView, WKWebsiteDataTypeMemoryCache};

pub(super) struct Page {
    pub item: Retained<WKBackForwardListItem>,
    pub x: f64,
    pub y: f64,
    blanked: Cell<bool>,
    resumed: Cell<bool>,
}

impl Page {
    pub fn capture(native: &WKWebView, x: f64, y: f64) -> Option<Self> {
        // SAFETY: WKWebView is main-thread only; all helpers retain their history item.
        unsafe {
            if native.isLoading() {
                return None;
            }
            Some(Self {
                item: native.backForwardList().currentItem()?,
                x,
                y,
                blanked: Cell::new(false),
                resumed: Cell::new(false),
            })
        }
    }

    pub fn blank(&self, native: &WKWebView) {
        self.blanked.set(true);
        unsafe {
            native.loadHTMLString_baseURL(
                &NSString::from_str("<!doctype html><title></title>"),
                None,
            );
        }
    }

    pub fn restore(&self, native: &WKWebView) {
        if self.blanked.get() && !self.resumed.replace(true) {
            unsafe {
                if native.goToBackForwardListItem(&self.item).is_none() {
                    native.loadRequest(&NSURLRequest::requestWithURL(&self.item.URL()));
                }
            }
        }
    }

    pub fn allows_navigation(&self, blank: bool, allowed_website: bool) -> bool {
        if self.resumed.get() {
            allowed_website
        } else {
            blank
        }
    }
}

pub(super) fn evict_memory_cache(native: &WKWebView, completion: &DynBlock<dyn Fn()>) {
    // The public memory-cache type includes cached back/forward documents.
    // Persistent website data and session storage are deliberately excluded.
    unsafe {
        native
            .configuration()
            .websiteDataStore()
            .removeDataOfTypes_modifiedSince_completionHandler(
                &NSSet::from_slice(&[WKWebsiteDataTypeMemoryCache]),
                &NSDate::distantPast(),
                completion,
            );
    }
}

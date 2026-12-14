#[cfg(target_os = "macos")]
#[path = "../../gitlab/macos_panel_host.rs"]
mod macos_panel_host;
#[cfg(target_os = "macos")]
#[path = "../../storage/page_cycle.rs"]
mod page_cycle;
#[cfg(target_os = "macos")]
#[path = "../../storage/webkit_guard.rs"]
mod webkit_guard;

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        cell::Cell,
        ptr,
        rc::Rc,
        time::{Duration, Instant},
    };

    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSApplication, NSBackingStoreType, NSView, NSWindow, NSWindowStyleMask};
    use objc2_foundation::{NSDate, NSError, NSPoint, NSRect, NSRunLoop, NSSize, NSString};
    use objc2_web_kit::{WKWebView, WKWebViewConfiguration, WKWebsiteDataStore};

    use super::macos_panel_host::{attach, park};

    fn wait_for<T>(mut completed: impl FnMut() -> Option<T>) -> T {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(value) = completed() {
                return value;
            }
            assert!(
                Instant::now() < deadline,
                "WebKit did not complete the local request"
            );
            NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.01));
        }
    }

    fn javascript(page: &WKWebView, script: &str) -> String {
        let reply = Rc::new(Cell::new(None));
        let result = reply.clone();
        let callback = RcBlock::new(move |object: *mut AnyObject, error: *mut NSError| {
            let value = unsafe { object.as_ref() }
                .and_then(|v| v.downcast_ref::<NSString>())
                .map(ToString::to_string);
            result.set(Some((error.is_null(), value)));
        });
        unsafe {
            page.evaluateJavaScript_completionHandler(&NSString::from_str(script), Some(&callback));
        }
        let (ok, value) = wait_for(|| reply.take());
        assert!(ok, "local JavaScript evaluation failed");
        value.expect("expected a string from the local document")
    }

    fn is_responder(window: &NSWindow, view: &NSView) -> bool {
        window.firstResponder().is_some_and(|r| {
            r.downcast_ref::<NSView>()
                .is_some_and(|v| ptr::eq(v, view) || v.isDescendantOf(view))
        })
    }

    pub fn regression() {
        let mtm = MainThreadMarker::new().unwrap();
        let _app = NSApplication::sharedApplication(mtm);
        let frame = NSRect::new(NSPoint::ZERO, NSSize::new(400., 300.));
        // Both windows remain offscreen; no user sessions or network are involved.
        let main = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                NSWindowStyleMask::Titled,
                NSBackingStoreType::Buffered,
                true,
            )
        };
        let home = main.contentView().unwrap();
        let make_page = || -> Retained<WKWebView> {
            unsafe {
                let config = WKWebViewConfiguration::new(mtm);
                config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
                WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &config)
            }
        };
        let shell = make_page();
        let site = make_page();
        home.addSubview(&shell);
        home.addSubview(&site);
        unsafe {
            site.loadHTMLString_baseURL(
                &NSString::from_str("<input id='draft' value='website draft'>"),
                None,
            );
        }
        wait_for(|| (!unsafe { site.isLoading() }).then_some(()));
        assert_eq!(
            javascript(&site, "draft.value += '!'; draft.value"),
            "website draft!"
        );

        for _ in 0..2 {
            park(&site).unwrap();
            park(&site).unwrap();
            let hidden = site
                .window()
                .expect("Wry requires a window for background requests");
            assert!(!ptr::eq(&*main, &*hidden));
            assert!(
                site.isHidden()
                    && !hidden.isVisible()
                    && !hidden.canBecomeKeyWindow()
                    && !hidden.canBecomeMainWindow()
            );
            assert!(main.makeFirstResponder(Some(&shell)));
            assert!(is_responder(&main, &shell));

            // Emulate a page requesting keyboard focus after the user starts typing.
            assert_eq!(
                javascript(&site, "draft.focus(); draft.value"),
                "website draft!"
            );
            hidden.makeFirstResponder(Some(&site));
            assert!(is_responder(&main, &shell));

            attach(&site, &home);
            site.setHidden(false);
            assert!(ptr::eq(&*site.window().unwrap(), &*main));
            assert!(main.makeFirstResponder(Some(&site)) && is_responder(&main, &site));
            assert_eq!(
                javascript(&site, "draft.focus(); draft.value"),
                "website draft!"
            );
        }
        debug_capture(&site);
        file_tree_style(&site);
        storage_cycle(mtm, &home);
    }

    fn file_tree_style(page: &WKWebView) {
        let script = include_str!("../../gitlab/webview/file_tree.js");
        javascript(page, &format!("{script} 'installed'"));
        assert_eq!(
            javascript(
                page,
                r#"
          document.body.insertAdjacentHTML('beforeend', '<nav class="repository-tree-list"><ul role="tree"></ul></nav><div id="unrelated"></div>');
          // macOS 15 WebKit does not implement overflow-anchor. Its file rows
          // still need the minimum-height regression checked below.
          String(!CSS.supports('overflow-anchor', 'none') || (
            getComputedStyle(document.querySelector('[role=tree]')).overflowAnchor === 'none' &&
            getComputedStyle(document.getElementById('unrelated')).overflowAnchor === 'auto'
          ))
        "#
            ),
            "true"
        );
        assert_eq!(
            javascript(
                page,
                r#"
          (() => {
            const list = document.querySelector('[role=tree]');
            list.style.cssText = 'height:160px;overflow-y:auto;margin:0;padding:0';
            list.innerHTML = Array.from({length:80}, () => '<li><div style="height:32px"></div></li>').join('');
            list.scrollTop = 2400;
            const before = list.scrollTop;
            for (const row of list.children) row.replaceChildren();
            const during = list.scrollTop;
            for (const row of list.children) row.innerHTML = '<div style="height:32px"></div>';
            return JSON.stringify([before,during,list.scrollTop]);
          })()
        "#
            ),
            "[2400,2400,2400]"
        );
        assert_eq!(
            javascript(
                page,
                r#"
          (() => {
            const list = document.querySelector('[role=tree]');
            const checks = [];
            for (const rowHeight of [32, 40]) {
              list.style.setProperty('--file-row-height', `${rowHeight}px`);
              // Simulate replacement with a fresh list during SPA navigation.
              list.innerHTML = Array.from({length:80}, () => `<li><div style="height:${rowHeight}px"></div></li>`).join('');
              for (const target of [0, 1500, 80 * rowHeight - list.clientHeight]) {
                list.scrollTop = target;
                for (const row of list.children) row.replaceChildren();
                checks.push(list.scrollTop === target);
                for (const row of list.children) row.innerHTML = `<div style="height:${rowHeight}px"></div>`;
                checks.push(list.scrollTop === target);
              }
            }
            return String(checks.every(Boolean));
          })()
        "#
            ),
            "true"
        );
    }

    fn debug_capture(page: &WKWebView) {
        let recorder = include_str!("../../debug_tools/recorder.js");
        assert_eq!(
            javascript(page, &format!("JSON.stringify({recorder})")),
            "{\"started\":true}"
        );
        let sample = javascript(
            page,
            r#"
          draft.dispatchEvent(new WheelEvent('wheel', {bubbles:true, deltaY:-24}));
          JSON.stringify(window.__miaogitDebugCapture.drain())
        "#,
        );
        let sample: serde_json::Value = serde_json::from_str(&sample).unwrap();
        assert!(sample["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| { event["type"] == "wheel" && event["y"] == -24 }));
        assert!(!sample.to_string().contains("website draft"));
        assert_eq!(
            javascript(page, "String(window.__miaogitDebugCapture.stop().stopped)"),
            "true"
        );
        assert_eq!(
            javascript(
                page,
                r#"
          window.dispatchEvent(new WheelEvent('wheel', {deltaY:1}));
          String(window.__miaogitDebugCapture.drain().events.length)
        "#
            ),
            "0"
        );
    }

    fn storage_cycle(mtm: MainThreadMarker, home: &NSView) {
        use super::page_cycle::{evict_memory_cache, Page};
        use super::webkit_guard;
        use objc2_foundation::{NSURLRequest, NSURL};
        use objc2_web_kit::{WKUserScript, WKUserScriptInjectionTime};
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/fixture", listener.local_addr().unwrap());
        let html = r#"<!doctype html><head><script>
          try {
            localStorage.setItem('startup', location.pathname);
            window.startupWrite = 'written';
          } catch (error) {
            window.startupWrite = error.name;
          }
        </script></head><body><input><div style='height:2000px'></div></body>"#;
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut request = [0; 4096];
                if stream.read(&mut request).is_err() {
                    continue;
                }
                let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", html.len(), html);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        let store = unsafe { WKWebsiteDataStore::nonPersistentDataStore(mtm) };
        let mut sites = Vec::new();
        for _ in 0..2 {
            let page = unsafe {
                let config = WKWebViewConfiguration::new(mtm);
                config.setWebsiteDataStore(&store);
                for script in [
                    webkit_guard::script(false),
                    "window.otherFixtureScript = 'present';".to_owned(),
                ] {
                    config.userContentController().addUserScript(
                        &WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                            WKUserScript::alloc(mtm),
                            &NSString::from_str(&script),
                            WKUserScriptInjectionTime::AtDocumentStart,
                            false,
                        ),
                    );
                }
                WKWebView::initWithFrame_configuration(
                    WKWebView::alloc(mtm),
                    NSRect::new(NSPoint::ZERO, NSSize::new(400., 300.)),
                    &config,
                )
            };
            home.addSubview(&page);
            unsafe {
                page.loadRequest(&NSURLRequest::requestWithURL(
                    &NSURL::URLWithString(&NSString::from_str(&url)).unwrap(),
                ));
            }
            wait_for(|| (!unsafe { page.isLoading() }).then_some(()));
            assert_eq!(javascript(&page, "startupWrite"), "written");
            sites.push(page);
        }
        let site = &sites[0];
        let next = url.replace("/fixture", "/changes");
        webkit_guard::update(site, true);
        assert!(
            unsafe {
                site.configuration()
                    .userContentController()
                    .userScripts()
                    .iter()
                    .any(|script| script.source().to_string() == webkit_guard::script(true))
            },
            "WebKit must carry the updated guard script into the next document"
        );
        unsafe {
            site.loadRequest(&NSURLRequest::requestWithURL(
                &NSURL::URLWithString(&NSString::from_str(&next)).unwrap(),
            ));
        }
        wait_for(|| {
            (!unsafe { site.isLoading() }
                && unsafe { site.URL().unwrap().absoluteString().unwrap().to_string() } == next)
                .then_some(())
        });
        assert_eq!(
            javascript(
                site,
                "location.pathname + ':' + typeof window.__miaogitStorageBudget"
            ),
            "/changes:object"
        );
        assert_eq!(javascript(site, "startupWrite"), "QuotaExceededError");
        assert_eq!(javascript(site, "otherFixtureScript"), "present");
        assert_eq!(
            javascript(site, "localStorage.getItem('startup')"),
            "/fixture"
        );
        webkit_guard::update(site, false);
        unsafe {
            site.goBack();
        }
        wait_for(|| {
            (!unsafe { site.isLoading() }
                && unsafe { site.URL().unwrap().absoluteString().unwrap().to_string() } == url)
                .then_some(())
        });
        for (n, site) in sites.iter().enumerate() {
            assert_eq!(javascript(site, &format!("localStorage.setItem('keep','local'); sessionStorage.setItem('keep','tab-{n}'); document.cookie='login=synthetic'; 'ok'")), "ok");
            assert_eq!(
                javascript(
                    site,
                    "JSON.stringify(__miaogitStorageBudget.prepareRotation())"
                )
                .contains("\"ready\":true"),
                true
            );
        }
        let captured = sites
            .iter()
            .map(|site| Page::capture(site, 0., 100.).unwrap())
            .collect::<Vec<_>>();
        for (site, page) in sites.iter().zip(captured.iter()) {
            assert!(page.allows_navigation(true, false));
            assert!(!page.allows_navigation(false, true));
            page.blank(site);
            wait_for(|| {
                (!unsafe { site.isLoading() }
                    && unsafe { site.URL().unwrap().absoluteString().unwrap().to_string() }
                        == "about:blank")
                    .then_some(())
            });
        }
        let done = Rc::new(Cell::new(false));
        let completion = done.clone();
        evict_memory_cache(&sites[0], &RcBlock::new(move || completion.set(true)));
        wait_for(|| done.get().then_some(()));
        for ((site, page), n) in sites.iter().zip(captured.iter()).zip(0..) {
            assert_eq!((page.x, page.y), (0., 100.));
            page.restore(site);
            assert!(page.allows_navigation(false, true));
            assert!(!page.allows_navigation(false, false));
            wait_for(|| {
                (!unsafe { site.isLoading() }
                    && unsafe { site.URL().unwrap().absoluteString().unwrap().to_string() } == url)
                    .then_some(())
            });
            assert_eq!(javascript(site, "localStorage.getItem('keep')"), "local");
            assert_eq!(
                javascript(site, "sessionStorage.getItem('keep')"),
                format!("tab-{n}")
            );
            assert!(javascript(site, "document.cookie").contains("login=synthetic"));
        }
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    objc2::rc::autoreleasepool(|_| macos::regression());
}

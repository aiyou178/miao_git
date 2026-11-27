//! Download through the originating WKWebsiteDataStore. WebKit follows GitHub's signed
//! patch redirect; neither its URL nor the website's cookies leave this module.
use block2::{Block, RcBlock};
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{NSObject, ProtocolObject},
    MainThreadMarker, MainThreadOnly,
};
use objc2::{DefinedClass, Message};
use objc2_foundation::{
    NSData, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSObjectProtocol, NSProgressReporting,
    NSString, NSURLRequest, NSURLResponse, NSURL,
};
use objc2_web_kit::{WKDownload, WKDownloadDelegate, WKDownloadRedirectPolicy, WKWebView};
use std::{cell::RefCell, collections::HashMap, ptr::NonNull, time::Duration};
use tokio::sync::oneshot;
use url::Url;

const LIMIT: u64 = 8 * 1024 * 1024;
struct State {
    route: String,
    destination: Retained<NSURL>,
    done: RefCell<Option<oneshot::Sender<bool>>>,
}
impl State {
    fn allows(&self, url: Option<Retained<NSURL>>) -> bool {
        let Some(url) = url
            .and_then(|u| u.absoluteString())
            .and_then(|s| Url::parse(&s.to_string()).ok())
        else {
            return false;
        };
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && match url.host_str() {
                Some("github.com") => url.path() == self.route,
                Some("patch-diff.githubusercontent.com") => {
                    url.path().strip_prefix("/raw") == Some(&self.route)
                }
                Some("raw.githubusercontent.com") => {
                    self.route.split_once("/raw/").is_some_and(|(repo, tail)| {
                        url.path() == format!("{repo}/{tail}")
                            || url.path() == format!("{repo}/refs/heads/{tail}")
                    })
                }
                _ => false,
            }
    }
    fn finish(&self, ok: bool) {
        if let Some(done) = self.done.borrow_mut().take() {
            let _ = done.send(ok);
        }
    }
}
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = State]
    struct MiaoGitPatchDownload;
    unsafe impl NSObjectProtocol for MiaoGitPatchDownload {}
    unsafe impl WKDownloadDelegate for MiaoGitPatchDownload {
        #[unsafe(method(download:willPerformHTTPRedirection:newRequest:decisionHandler:))]
        fn redirect(
            &self,
            _: &WKDownload,
            _: &NSHTTPURLResponse,
            request: &NSURLRequest,
            decide: &Block<dyn Fn(WKDownloadRedirectPolicy)>,
        ) {
            let ok = self.ivars().allows(request.URL());
            decide.call((if ok {
                WKDownloadRedirectPolicy::Allow
            } else {
                WKDownloadRedirectPolicy::Cancel
            },));
            if !ok {
                self.ivars().finish(false)
            }
        }
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn destination(
            &self,
            _: &WKDownload,
            response: &NSURLResponse,
            _: &NSString,
            decide: &Block<dyn Fn(*const NSURL)>,
        ) {
            let http = response.downcast_ref::<NSHTTPURLResponse>();
            let ok = self.ivars().allows(response.URL())
                && http.is_some_and(|r| r.statusCode() == 200)
                && response.expectedContentLength() <= LIMIT as i64;
            decide.call((if ok {
                &*self.ivars().destination
            } else {
                std::ptr::null()
            },));
            if !ok {
                self.ivars().finish(false)
            }
        }
        #[unsafe(method(downloadDidFinish:))]
        fn finished(&self, _: &WKDownload) {
            self.ivars().finish(true);
        }
        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn failed(&self, _: &WKDownload, _: &NSError, _: Option<&NSData>) {
            self.ivars().finish(false);
        }
    }
);
// WKDownload.delegate is weak. Keep both native objects on the main thread until
// completion, cancellation or deadline; late start callbacks see a closed receiver.
type Entry = (Retained<MiaoGitPatchDownload>, Retained<WKDownload>);
thread_local! {static ACTIVE: RefCell<HashMap<uuid::Uuid,Entry>> = RefCell::default();}
pub(super) async fn bytes(
    panel: &tauri::Webview,
    route: String,
    expected: String,
) -> Option<Vec<u8>> {
    let dir = tempfile::Builder::new()
        .prefix("miaogit-diff-")
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .tempdir()
        .ok()?;
    let path = dir.path().join("review.diff");
    let dest = path.to_str()?.to_owned();
    let id = uuid::Uuid::new_v4();
    let (done, mut result) = oneshot::channel();
    panel
        .with_webview(move |p| unsafe {
            if !objc2::available!(macos = 11.3) {
                return;
            }
            let web = &*p.inner().cast::<WKWebView>();
            let mtm = MainThreadMarker::new_unchecked();
            let Some(current) = web.URL() else { return };
            if current.absoluteString().map(|s| s.to_string()).as_deref() != Some(&expected) {
                return;
            }
            let Some(url) =
                NSURL::URLWithString(&NSString::from_str(&format!("https://github.com{route}")))
            else {
                return;
            };
            let request = NSMutableURLRequest::requestWithURL(&url);
            request.setMainDocumentURL(Some(&current));
            request.setTimeoutInterval(20.0);
            let alloc = mtm.alloc::<MiaoGitPatchDownload>().set_ivars(State {
                route,
                destination: NSURL::fileURLWithPath(&NSString::from_str(&dest)),
                done: RefCell::new(Some(done)),
            });
            let delegate: Retained<MiaoGitPatchDownload> = msg_send![super(alloc), init];
            web.startDownloadUsingRequest_completionHandler(
                &request,
                &RcBlock::new(move |download: NonNull<WKDownload>| {
                    let download = download.as_ref();
                    if delegate
                        .ivars()
                        .done
                        .borrow()
                        .as_ref()
                        .is_none_or(|s| s.is_closed())
                    {
                        download.cancel(None);
                        return;
                    }
                    download.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                    ACTIVE.with_borrow_mut(|jobs| {
                        jobs.insert(id, (delegate.clone(), download.retain()))
                    });
                }),
            );
        })
        .ok()?;
    let wait = async {
        let mut ticks = tokio::time::interval(Duration::from_millis(250));
        loop {
            tokio::select! {
                r = &mut result => return r.unwrap_or(false),
                _ = ticks.tick() => {
                    let check = panel.with_webview(move |_| ACTIVE.with_borrow(|jobs| {
                        if let Some((delegate, task)) = jobs.get(&id) {
                            if task.progress().completedUnitCount() > LIMIT as i64 {
                                delegate.ivars().finish(false);
                            }
                        }
                    }));
                    if check.is_err() { return false; }
                }
            }
        }
    };
    let completed = tokio::time::timeout(Duration::from_secs(30), wait)
        .await
        .unwrap_or(false);
    drop(result);
    let _ = panel.with_webview(move |_| {
        ACTIVE.with_borrow_mut(|jobs| {
            if let Some((_, task)) = jobs.remove(&id) {
                unsafe {
                    task.setDelegate(None);
                    if !completed {
                        task.cancel(None)
                    }
                }
            }
        });
    });
    if !completed || std::fs::metadata(&path).ok()?.len() > LIMIT {
        return None;
    }
    tokio::task::spawn_blocking(move || {
        let _dir = dir;
        std::fs::read(path).ok()
    })
    .await
    .ok()?
}

use super::*;
use crate::review::web_patch::File;
use crate::review::web_sources;
#[derive(serde::Serialize)]
pub struct Review {
    detail: ReviewRequest,
    diff: DiffSnapshot,
    links: Value,
    history: Vec<String>,
}
struct Captured {
    detail: ReviewRequest,
    links: Value,
    stats: String,
    label: String,
    url: String,
    version: String,
    trees: Vec<String>,
    commits: Vec<String>,
    files: Vec<File>,
    blobs: Mutex<HashMap<String, Arc<Vec<u8>>>>,
    commentable: bool,
    comments: tokio::sync::Mutex<HashMap<String, (String, Result<Value, String>)>>,
}
impl Captured {
    fn review(&self) -> Review {
        let history: Vec<String> = SNAPSHOTS
            .lock()
            .iter()
            .filter(|v| v.label == self.label && v.url == self.url)
            .map(|v| v.version.clone())
            .collect();
        let diff = DiffSnapshot {
            stats_pending: false,
            source: "github_website".into(),
            completeness: "complete".into(),
            refs: DiffRefs {
                base_sha: self.commits.first().cloned().unwrap_or_default(),
                start_sha: String::new(),
                head_sha: self.commits.get(1).cloned().unwrap_or_default(),
            },
            selection: ReviewDiffSelection {
                mode: "target".into(),
                version_id: Some(self.version.clone()),
                ..Default::default()
            },
            files: self.files.iter().map(|v| v.diff.clone()).collect(),
            commentable: self.commentable && history.first() == Some(&self.version),
        };
        Review {
            detail: self.detail.clone(),
            diff,
            links: self.links.clone(),
            history,
        }
    }
}
// Only the four most recent tab snapshots can serve lazy file requests. Keys include
// the browser profile and page; a GitLab-owned GitHub tab keeps its own session.
static SNAPSHOTS: LazyLock<Mutex<std::collections::VecDeque<Arc<Captured>>>> =
    LazyLock::new(Default::default);

#[cfg(not(target_os = "macos"))]
pub(crate) async fn read(_: &GitLabService, _: &str, _: &str, _: &str) -> Option<Review> {
    None
}
#[cfg(target_os = "macos")]
pub(crate) async fn read(
    service: &GitLabService,
    id: &str,
    page: &str,
    expected: &str,
) -> Option<Review> {
    read_snapshot(service, id, page, expected, None).await
}
#[cfg(target_os = "macos")]
async fn read_snapshot(
    service: &GitLabService,
    id: &str,
    page: &str,
    expected: &str,
    refresh: Option<&Captured>,
) -> Option<Review> {
    let _operation =
        crate::storage::website_operation(service.app.as_ref()?, &web_panel_label(id, page))
            .ok()?;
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
            .map_or(refresh.is_some(), |p| p == page)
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
    if refresh.is_some() {
        service.reload_web_panel(id, page).ok()?;
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let (tx, rx) = oneshot::channel();
                panel
                    .with_webview(move |p| unsafe {
                        let w = &*p.inner().cast::<objc2_web_kit::WKWebView>();
                        let _ = tx.send(w.isLoading());
                    })
                    .ok()?;
                if !rx.await.ok()? {
                    return Some(());
                }
            }
        })
        .await
        .ok()??;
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
    if let Some(hit) = refresh.filter(|hit| {
        hit.stats == before
            && hit.commits.len() == 2
            && hit
                .commits
                .iter()
                .all(|s| crate::git::validate_sha(s).is_ok())
    }) {
        return Some(hit.review());
    }
    let (repo, number) = crate::forge::github::parse_review_url(expected).ok()?;
    if !active() {
        return None;
    }
    source.patch = String::from_utf8(
        download::bytes(
            &panel,
            format!("/{repo}/pull/{number}.diff"),
            expected.to_owned(),
        )
        .await?,
    )
    .ok()?;
    if !active()
        || webview_current_url(&panel).ok()? != target
        || stats(&panel, expected).await? != before
    {
        return None;
    }
    let label = web_panel_label(id, page);
    let url = expected.to_owned();
    let connection_id = id.to_owned();
    tokio::task::spawn_blocking(move || {
        let version = crate::review::web_patch::snapshot_id(&url, &source)?;
        let trees = std::mem::take(&mut source.trees);
        let commits = std::mem::take(&mut source.commits);
        let commentable = source.commentable;
        let files = crate::review::web_patch::parse(source)?;
        let branch = |n: usize| {
            trees
                .get(n)
                .and_then(|v| v.split_once("/tree/"))
                .map(|(_, r)| r.to_owned())
                .unwrap_or_default()
        };
        let detail = ReviewRequest {
            connection_id,
            project_id: format!("github.com/{repo}"),
            project_path: repo,
            iid: number,
            target_branch: branch(0),
            source_branch: branch(1),
            web_url: url.clone(),
            ..Default::default()
        };
        let link = |n: usize| {
            trees
                .get(n)
                .and_then(|s| s.split_once("/tree/"))
                .map(|(r, b)| {
                    format!(
                        "https://github.com{r}/blob/{}/",
                        commits
                            .get(n)
                            .filter(|s| crate::git::validate_sha(s).is_ok())
                            .map(String::as_str)
                            .unwrap_or(b)
                    )
                })
        };
        let links = match (link(0), link(1)) {
            (Some(old), Some(new)) => json!({"old":old,"new":new}),
            _ => Value::Null,
        };
        let entry = Arc::new(Captured {
            detail,
            links,
            stats: before,
            label: label.clone(),
            url,
            version,
            trees,
            commits,
            files,
            blobs: Default::default(),
            commentable,
            comments: Default::default(),
        });
        let mut cache = SNAPSHOTS.lock();
        cache.retain(|v| v.label != label || v.url != entry.url || v.version != entry.version);
        cache.push_front(entry.clone());
        cache.truncate(4);
        drop(cache);
        Some(entry.review())
    })
    .await
    .ok()?
}

#[cfg(target_os = "macos")]
#[path = "web_comment.rs"]
mod comment;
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
                    .filter(|s| s.length() < 8192)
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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Resource {
    Refresh,
    Version,
    Comment {
        input: crate::forge::github_website::WebsiteComment,
    },
    Location {
        path: String,
        side: String,
        start: u32,
        end: u32,
    },
    Files {
        ignore: bool,
    },
    ContextPage {
        path: String,
        gap: crate::review::context::Gap,
    },
    Context {
        path: String,
        lines: usize,
        ignore: bool,
    },
    Markdown {
        path: String,
    },
    Image {
        path: String,
        side: String,
    },
}

#[cfg(not(target_os = "macos"))]
pub async fn resource(
    _: &GitLabService,
    _: &str,
    _: &str,
    _: &str,
    _: &Resource,
) -> Result<Value, String> {
    Err("Website patches require macOS".into())
}
#[cfg(target_os = "macos")]
pub async fn resource(
    service: &GitLabService,
    id: &str,
    page: &str,
    version: &str,
    request: &Resource,
) -> Result<Value, String> {
    let label = web_panel_label(id, page);
    let app = service.app.as_ref().ok_or("Website tab closed")?;
    let _operation = crate::storage::website_operation(app, &label).map_err(|e| e.to_string())?;
    let entry = SNAPSHOTS
        .lock()
        .iter()
        .find(|v| v.label == label && v.version == version)
        .cloned()
        .ok_or("Website snapshot expired; refresh the diff")?;
    let panel = service
        .app
        .as_ref()
        .and_then(|app| app.get_webview(&label))
        .ok_or("Website tab closed")?;
    if webview_current_url(&panel)
        .map_err(|e| e.to_string())?
        .as_str()
        != entry.url
    {
        return Err("Website tab navigated away".into());
    }
    match request {
        Resource::Comment { input } => {
            return comment::publish(service, id, page, &entry, &panel, input).await
        }
        Resource::Refresh => {
            return read_snapshot(service, id, page, &entry.url, Some(&entry))
                .await
                .map(|v| json!(v))
                .ok_or_else(|| "Could not verify the refreshed GitHub comparison".into())
        }
        Resource::Version => return Ok(json!(entry.review())),
        _ => {}
    }
    let _permit = crate::review::markdown::WORKERS
        .acquire()
        .await
        .map_err(|e| e.to_string())?;
    if let Resource::Files { ignore } = *request {
        return tokio::task::spawn_blocking(move || {
            json!(entry
                .files
                .iter()
                .filter_map(|f| if ignore {
                    web_sources::without_whitespace(f)
                } else {
                    Some(f.diff.clone())
                })
                .collect::<Vec<_>>())
        })
        .await
        .map_err(|e| e.to_string());
    }
    let path = match request {
        Resource::Location { path, .. }
        | Resource::ContextPage { path, .. }
        | Resource::Context { path, .. }
        | Resource::Markdown { path }
        | Resource::Image { path, .. } => path,
        _ => unreachable!(),
    };
    if let Resource::Image { path, side } = request {
        let index = match side.as_str() {
            "old" => 0,
            "new" => 1,
            _ => return Err("Invalid image side".into()),
        };
        if !entry
            .files
            .iter()
            .any(|f| &f.diff.new_path == path || &f.diff.old_path == path)
        {
            if !entry
                .commits
                .get(index)
                .is_some_and(|s| crate::git::validate_sha(s).is_ok())
            {
                return Err("Image revision unavailable".into());
            }
            let mut bytes = raw_file(&entry, &panel, path, index).await?;
            if let Some(pointer) =
                crate::review::image::LfsPointer::parse(&bytes).map_err(|e| e.to_string())?
            {
                bytes = download::media(&panel, raw_route(&entry, path, index)?, entry.url.clone())
                    .await
                    .ok_or("GitHub could not supply the Git LFS image")?;
                pointer.verify(&bytes).map_err(|e| e.to_string())?;
            }
            return image_response(&bytes, path, side);
        }
    }
    let f = entry
        .files
        .iter()
        .find(|f| &f.diff.new_path == path || matches!(request, Resource::Image{side,..} if side=="old" && &f.diff.old_path==path))
        .ok_or("File is not in this snapshot")?;
    if let Resource::Location {
        side, start, end, ..
    } = request
    {
        let letter = match side.as_str() {
            "old" => "L",
            "new" => "R",
            _ => return Err("Invalid diff side".into()),
        };
        if *start == 0 || start > end {
            return Err("Invalid line range".into());
        }
        let suffix = if start == end {
            String::new()
        } else {
            format!("-{letter}{end}")
        };
        return Ok(Value::String(format!(
            "{}#diff-{:x}{letter}{start}{suffix}",
            entry.url,
            Sha256::digest(f.diff.new_path.as_bytes())
        )));
    }
    let patch = f.diff.patch.as_deref().unwrap_or_default();
    let fetch = async |old: bool| -> Result<Arc<Vec<u8>>, String> {
        let (a, b) = f
            .oids
            .as_ref()
            .ok_or("GitHub did not provide a blob identity")?;
        let (oid, path, side) = if old {
            (a, &f.diff.old_path, 0)
        } else {
            (b, &f.diff.new_path, 1)
        };
        if oid.bytes().all(|c| c == b'0') {
            return Ok(Arc::new(vec![]));
        }
        let key = format!("{side}:{path}");
        if let Some(hit) = entry.blobs.lock().get(&key).cloned() {
            return Ok(hit);
        }
        let bytes = if let Some(bytes) = web_sources::complete_blob(patch, oid, old) {
            bytes
        } else if !f.diff.binary && !old && f.diff.change_kind == "added" {
            web_sources::created_text(patch).into_bytes()
        } else if !f.diff.binary && old && f.diff.change_kind == "deleted" {
            web_sources::reverse("", patch)
                .ok_or("Invalid deleted file patch")?
                .into_bytes()
        } else {
            raw_file(&entry, &panel, path, side).await?
        };
        if !web_sources::matches_blob(&bytes, oid) {
            return Err("File revision changed; refresh the diff".into());
        }
        let result = Arc::new(bytes);
        let mut cache = entry.blobs.lock();
        if cache.values().map(|v| v.len()).sum::<usize>() + result.len() > 16 * 1024 * 1024 {
            cache.clear();
        }
        cache.insert(key, result.clone());
        Ok(result)
    };
    if let Resource::Image { side, .. } = request {
        if !matches!(side.as_str(), "old" | "new") {
            return Err("Invalid image side".into());
        }
        let bytes = fetch(side == "old").await?;
        if let Some(pointer) =
            crate::review::image::LfsPointer::parse(&bytes).map_err(|e| e.to_string())?
        {
            let index = usize::from(side == "new");
            let file_path = if index == 0 {
                &f.diff.old_path
            } else {
                &f.diff.new_path
            };
            let key = format!("lfs:{}", pointer.oid);
            if let Some(hit) = entry.blobs.lock().get(&key).cloned() {
                pointer.verify(&hit).map_err(|e| e.to_string())?;
                return image_response(&hit, path, side);
            }
            let route = raw_route(&entry, file_path, index)?;
            let body = download::bytes(&panel, route.clone(), entry.url.clone()).await;
            let body = if body.as_ref().is_some_and(|b| pointer.verify(b).is_ok()) {
                body.unwrap()
            } else {
                download::media(&panel, route, entry.url.clone())
                    .await
                    .ok_or("GitHub could not supply the Git LFS image")?
            };
            pointer.verify(&body).map_err(|e| e.to_string())?;
            let result = image_response(&body, path, side)?;
            let mut cache = entry.blobs.lock();
            if cache.values().map(|v| v.len()).sum::<usize>() + body.len() > 16 * 1024 * 1024 {
                cache.clear();
            }
            cache.insert(key, Arc::new(body));
            return Ok(result);
        }
        return image_response(&bytes, path, side);
    }
    let new = fetch(false).await?;
    // The post-image has already passed the snapshot's Git blob check.
    if let Resource::ContextPage { gap, .. } = request {
        return gap
            .read(&new)
            .map(|page| json!(page))
            .map_err(|e| e.to_string());
    }
    let new = std::str::from_utf8(&new)
        .map_err(|_| "Not a UTF-8 file")?
        .to_owned();
    let f = f.clone();
    let request = request.clone();
    tokio::task::spawn_blocking(move || {
        let patch = f.diff.patch.as_deref().unwrap_or_default();
        let old = web_sources::reverse(&new, patch).ok_or("Patch does not match the file")?;
        if let Some((oid, _)) = &f.oids {
            if !oid.bytes().all(|b| b == b'0') && !web_sources::matches_blob(old.as_bytes(), oid) {
                return Err("Original file does not match the patch".to_owned());
            }
        }
        match request {
            Resource::Markdown { .. } => {
                crate::review::markdown::prepare_markdown(&old, &new, patch)
                    .map(|v| json!(v))
                    .map_err(|e| e.to_string())
            }
            Resource::Context { lines, ignore, .. } if lines <= 10000 => {
                web_sources::expanded(&f, &old, &new, lines, ignore)
                    .map(Value::String)
                    .ok_or_else(|| "Invalid context".into())
            }
            _ => Err("Invalid file request".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn image_response(bytes: &[u8], path: &str, side: &str) -> Result<Value, String> {
    crate::review::image::preview(bytes, path, side)
        .map(|v| json!(v))
        .map_err(|e| e.to_string())
}
#[cfg(target_os = "macos")]
async fn raw_file(
    entry: &Captured,
    panel: &tauri::Webview,
    path: &str,
    side: usize,
) -> Result<Vec<u8>, String> {
    let route = raw_route(entry, path, side)?;
    download::bytes(panel, route, entry.url.clone())
        .await
        .ok_or_else(|| "GitHub could not supply the exact file".into())
}
#[cfg(target_os = "macos")]
fn raw_route(entry: &Captured, path: &str, side: usize) -> Result<String, String> {
    let tree = entry.trees.get(side).and_then(|v| v.split_once("/tree/"));
    let (repo, branch) = tree.ok_or("Website does not expose this revision")?;
    let reference = entry
        .commits
        .get(side)
        .filter(|s| crate::git::validate_sha(s).is_ok())
        .map(String::as_str)
        .unwrap_or(branch);
    crate::forge::github::validate_repo(repo.trim_start_matches('/')).map_err(|e| e.to_string())?;
    crate::git::validate_path(path).map_err(|e| e.to_string())?;
    if reference.is_empty()
        || reference.contains(['?', '#', '\\', '%'])
        || reference.split('/').any(|s| s == ".." || s == ".")
    {
        return Err("Invalid tree reference".into());
    }
    let mut u = Url::parse(&format!("https://github.com{repo}/raw/{reference}"))
        .map_err(|e| e.to_string())?;
    u.path_segments_mut()
        .map_err(|_| "Invalid path")?
        .extend(path.split('/'));
    Ok(u.path().into())
}

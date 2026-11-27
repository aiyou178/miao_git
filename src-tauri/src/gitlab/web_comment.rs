//! Native validation and duplicate suppression; website credentials remain in WebKit.
use super::*;
use crate::forge::github_website::{comment_payload, WebsiteComment};

pub(super) async fn publish(
    service: &GitLabService,
    id: &str,
    page: &str,
    entry: &Captured,
    panel: &tauri::Webview,
    input: &WebsiteComment,
) -> Result<Value, String> {
    let file = entry
        .files
        .iter()
        .find(|f| f.diff.new_path == input.path)
        .ok_or("File is outside this snapshot")?;
    let payload = comment_payload(file, &entry.commits, input)?;
    let signature = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(input).map_err(|e| e.to_string())?)
    );
    let mut requests = entry.comments.lock().await;
    if let Some((previous, result)) = requests.get(&input.request_id) {
        if previous != &signature {
            return Err("Comment request identifier was already used".into());
        }
        return result.clone();
    }
    if !entry.commentable {
        return Err("Sign in to the GitHub website before commenting".into());
    }
    if SNAPSHOTS
        .lock()
        .iter()
        .find(|v| v.label == entry.label && v.url == entry.url)
        .is_none_or(|v| v.version != entry.version)
    {
        return Err("Historical snapshots cannot receive comments; refresh the diff".into());
    }
    // Re-read through the original profile before any write. A stale selection never
    // moves silently to the latest commit, and the UI retains its unsent draft.
    let current = read_snapshot(service, id, page, &entry.url, Some(entry))
        .await
        .ok_or("Could not verify the current GitHub revision; refresh before commenting")?;
    if current.diff.selection.version_id.as_deref() != Some(&entry.version)
        || current.diff.refs.base_sha != entry.commits[0]
        || current.diff.refs.head_sha != entry.commits[1]
    {
        return Err(
            "PR changed; refresh the diff before commenting. Your draft has been kept.".into(),
        );
    }
    if requests.len() >= 64 {
        return Err("Refresh this comparison before sending more comments".into());
    }
    let unknown =
        "Comment delivery is unconfirmed. Check the GitHub discussion before trying again.";
    requests.insert(
        input.request_id.clone(),
        (signature.clone(), Err(unknown.into())),
    );
    let result = send(panel, &entry.url, &payload).await;
    let outcome = match result {
        Ok(response) if response["ok"] == true => {
            let note = &response["comment"];
            let thread_id = response["threadId"].as_str().filter(|s| !s.is_empty());
            let note_id = note["id"].as_str().filter(|s| !s.is_empty());
            match (thread_id, note_id) {
                (Some(thread), Some(note_id)) => {
                    let mut position = json!({"old_path":file.diff.old_path,"new_path":file.diff.new_path,"base_sha":entry.commits[0],"head_sha":entry.commits[1],"start_sha":entry.commits[0]});
                    position[if input.side == "old" {
                        "old_line"
                    } else {
                        "new_line"
                    }] = json!(input.end);
                    Ok(json!(ReviewThread {
                        id: format!("website:{thread}"),
                        individual_note: false,
                        notes: json!([{
                            "id":format!("website:{note_id}"),"body":input.body,"note":input.body,"draft":input.draft,"position":position,
                            "author":{"username":note["login"],"name":note["login"]},"created_at":note["createdAt"],
                            "web_url":format!("{}#discussion_r{note_id}", entry.url.split('#').next().unwrap_or(&entry.url))
                        }])
                    }))
                }
                _ => Err(unknown.into()),
            }
        }
        Ok(response) => {
            let message = response["error"]
                .as_str()
                .unwrap_or(unknown)
                .chars()
                .take(1000)
                .collect::<String>();
            if response["rejected"] == true {
                // A definitive preflight/HTTP rejection is safe for a deliberate retry.
                requests.remove(&input.request_id);
                return Err(message);
            }
            Err(message)
        }
        Err(_) => Err(unknown.into()),
    };
    requests.insert(input.request_id.clone(), (signature, outcome.clone()));
    outcome
}

async fn send(panel: &tauri::Webview, expected: &str, payload: &Value) -> Result<Value, String> {
    use block2::RcBlock;
    use objc2::{runtime::AnyObject, MainThreadMarker};
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentWorld, WKWebView};
    use std::cell::RefCell;
    let script = format!(
        "const expected = {}; const payload = {};\n{}",
        serde_json::to_string(expected).map_err(|e| e.to_string())?,
        serde_json::to_string(payload).map_err(|e| e.to_string())?,
        include_str!("webview/github_comment.js")
    );
    let (sender, receiver) = oneshot::channel();
    panel
        .with_webview(move |platform| unsafe {
            if !objc2::available!(macos = 11.0) {
                return;
            }
            let native = &*platform.inner().cast::<WKWebView>();
            let sender = RefCell::new(Some(sender));
            let callback = RcBlock::new(move |value: *mut AnyObject, _: *mut NSError| {
                let result = value
                    .as_ref()
                    .and_then(|v| v.downcast_ref::<NSString>())
                    .filter(|v| v.length() < 8192)
                    .map(|v| v.to_string());
                if let Some(sender) = sender.borrow_mut().take() {
                    let _ = sender.send(result);
                }
            });
            native.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(&script),
                None,
                None,
                &WKContentWorld::defaultClientWorld(MainThreadMarker::new_unchecked()),
                Some(&callback),
            );
        })
        .map_err(|e| e.to_string())?;
    let text = tokio::time::timeout(Duration::from_secs(35), receiver)
        .await
        .map_err(|_| "Comment response timed out")?
        .map_err(|_| "Comment response unavailable")?
        .ok_or("Comment response unavailable")?;
    serde_json::from_str(&text).map_err(|_| "Invalid comment response".into())
}

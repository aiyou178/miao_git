//! GitHub website request contract; the shared diff engine contains no site payloads.
use crate::review::web_patch::File;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteComment {
    pub path: String,
    pub side: String,
    pub start: u32,
    pub end: u32,
    pub body: String,
    pub draft: bool,
    pub request_id: String,
}
pub(crate) fn comment_payload(
    file: &File,
    commits: &[String],
    input: &WebsiteComment,
) -> Result<serde_json::Value, String> {
    use serde_json::json;
    crate::git::validate_path(&input.path).map_err(|e| e.to_string())?;
    uuid::Uuid::parse_str(&input.request_id).map_err(|_| "Invalid comment request identifier")?;
    if input.body.trim().is_empty() || input.body.len() > 64 * 1024 {
        return Err("Comment must contain between 1 and 65536 bytes".into());
    }
    if input.path != file.diff.new_path
        || !matches!(input.side.as_str(), "old" | "new")
        || input.start == 0
        || input.start > input.end
        || input.end - input.start > 1000
        || file.diff.binary
    {
        return Err("Invalid comment range".into());
    }
    if commits.len() != 2 || commits.iter().any(|s| crate::git::validate_sha(s).is_err()) {
        return Err(
            "GitHub did not expose the reviewed commit IDs; open the diff on the website".into(),
        );
    }
    let in_hunk = file
        .diff
        .patch
        .as_deref()
        .unwrap_or_default()
        .lines()
        .filter(|l| l.starts_with("@@ "))
        .any(|l| {
            let Some(range) = l
                .split_whitespace()
                .nth(if input.side == "old" { 1 } else { 2 })
            else {
                return false;
            };
            let Some(range) = range.get(1..) else {
                return false;
            };
            let (start, count) = range.split_once(',').unwrap_or((range, "1"));
            let (Ok(start), Ok(count)) = (start.parse::<u32>(), count.parse::<u32>()) else {
                return false;
            };
            start <= input.start && start.checked_add(count).is_some_and(|end| input.end < end)
        });
    if !in_hunk {
        return Err(
            "The comment range is outside the reviewed diff; select lines in a changed hunk".into(),
        );
    }
    let old = input.side == "old";
    let side = if old { "left" } else { "right" };
    let path = if old {
        &file.diff.old_path
    } else {
        &file.diff.new_path
    };
    let commit = &commits[usize::from(!old)];
    let multi = input.start != input.end;
    let mut value = json!({"text": input.body, "submitBatch": !input.draft, "path": path, "line": input.end, "side":side,
        "subjectType": if multi { "multiline" } else { "line" }, "comparisonStartOid":commits[0], "comparisonEndOid":commits[1]});
    let positioning = if multi {
        value["startLine"] = json!(input.start);
        value["startSide"] = json!(side);
        json!({"type":"multiline","baseCommitOid":commits[0],"headCommitOid":commits[1],"startPath":path,"startLine":input.start,"startCommitOid":commit,"endPath":path,"endLine":input.end,"endCommitOid":commit})
    } else {
        json!({"type":"line","baseCommitOid":commits[0],"headCommitOid":commits[1],"path":path,"line":input.end,"commitOid":commit})
    };
    value["positioning"] = positioning;
    Ok(value)
}

#[cfg(test)]
#[path = "../test/forge/github_website.rs"]
mod tests;

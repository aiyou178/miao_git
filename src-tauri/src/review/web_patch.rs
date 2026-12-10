//! Website snapshots and comment coordinates share the same validated patch.
use crate::models::DiffFile;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::LazyLock};

#[derive(Deserialize)]
pub(crate) struct Source {
    #[serde(default)]
    pub(crate) trees: Vec<String>,
    #[serde(default)]
    pub(crate) commits: Vec<String>,
    #[serde(default)]
    pub(crate) commentable: bool,
    count: usize,
    added: usize,
    removed: usize,
    #[serde(default)]
    pub(crate) patch: String,
}
#[derive(Clone, Serialize)]
pub struct File {
    #[serde(flatten)]
    pub diff: DiffFile,
    #[serde(skip)]
    pub oids: Option<(String, String)>,
}
pub(crate) fn snapshot_id(url: &str, source: &Source) -> Option<String> {
    use sha2::{Digest, Sha256};
    Some(format!(
        "web:{:x}",
        Sha256::new()
            .chain_update(url.as_bytes())
            .chain_update([0])
            .chain_update(serde_json::to_vec(&source.commits).ok()?)
            .chain_update([0])
            .chain_update(source.patch.as_bytes())
            .finalize()
    ))
}
static HUNK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: |$)").unwrap());

pub(crate) fn parse(source: Source) -> Option<Vec<File>> {
    let text = source.patch;
    if text.len() > 8 * 1024 * 1024
        || !(1..=3000).contains(&source.count)
        || !text.starts_with("diff --git ")
        || !text.ends_with('\n')
    {
        return None;
    }
    let mut paths = HashSet::new();
    let mut files = Vec::new();
    let mut totals = (0, 0);
    let mut starts: Vec<_> = text
        .match_indices("\ndiff --git ")
        .map(|(i, _)| i + 1)
        .collect();
    starts.insert(0, 0);
    starts.push(text.len());
    if starts.len() != source.count + 1 {
        return None;
    }
    for region in starts.windows(2) {
        let patch = &text[region[0]..region[1]];
        let mut lines = patch.lines();
        let header = lines.next()?.strip_prefix("diff --git a/")?;
        let (old, new) = header.split_once(" b/")?;
        if new.is_empty() || old.is_empty() || new.contains(" b/") || !paths.insert(new) {
            return None;
        }
        let mut added = 0;
        let mut removed = 0;
        let mut left = 0usize;
        let mut right = 0usize;
        let mut hunk = false;
        let mut metadata_change = false;
        let mut kind = if old != new { "renamed" } else { "modified" };
        let mut binary = false;
        let mut oids = None;
        for line in lines {
            if left > 0 || right > 0 {
                match line.as_bytes().first()? {
                    b' ' => {
                        left = left.checked_sub(1)?;
                        right = right.checked_sub(1)?;
                    }
                    b'+' => {
                        right = right.checked_sub(1)?;
                        added += 1;
                    }
                    b'-' => {
                        left = left.checked_sub(1)?;
                        removed += 1;
                    }
                    _ if line == "\\ No newline at end of file" => {}
                    _ => return None,
                }
                continue;
            }
            if let Some(c) = HUNK.captures(line) {
                let length = |i| {
                    c.get(i)
                        .map_or(Some(1), |m| m.as_str().parse::<usize>().ok())
                };
                left = length(1)?;
                right = length(2)?;
                hunk = true;
            } else if line == "\\ No newline at end of file" && hunk {
            } else if !hunk && line.starts_with("Binary files ") && line.ends_with(" differ") {
                binary = true;
            } else if !hunk && line.starts_with("index ") {
                let (a, b) = line.split_whitespace().nth(1)?.split_once("..")?;
                if ![a, b].iter().all(|v| {
                    (7..=40).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_hexdigit())
                }) {
                    return None;
                }
                oids = Some((a.to_owned(), b.to_owned()));
            } else if !hunk
                && [
                    "old mode ",
                    "new mode ",
                    "new file mode ",
                    "deleted file mode ",
                    "rename from ",
                    "rename to ",
                    "copy from ",
                    "copy to ",
                ]
                .iter()
                .any(|s| line.starts_with(s))
            {
                metadata_change = true;
                if line.starts_with("new file mode ") {
                    kind = "added";
                } else if line.starts_with("deleted file mode ") {
                    kind = "deleted";
                }
            } else if hunk
                || ![
                    "index ",
                    "--- ",
                    "+++ ",
                    "similarity index ",
                    "dissimilarity index ",
                ]
                .iter()
                .any(|s| line.starts_with(s))
            {
                return None;
            }
        }
        if left != 0 || right != 0 || !(hunk || metadata_change || (binary && oids.is_some())) {
            return None;
        }
        totals.0 += added;
        totals.1 += removed;
        files.push(File {
            diff: DiffFile {
                old_path: old.into(),
                new_path: new.into(),
                change_kind: kind.into(),
                additions: Some(added as i64),
                deletions: Some(removed as i64),
                binary,
                too_large: false,
                patch: Some(patch.into()),
                review_key: Some(if let Some((old, new_oid)) = &oids {
                    super::viewed::file_key(
                        new,
                        kind,
                        if kind == "deleted" { old } else { new_oid },
                    )
                } else {
                    // Pure metadata changes may have no index line.
                    super::viewed::file_key(new, kind, patch)
                }),
            },
            oids,
        });
    }
    (totals == (source.added, source.removed)).then_some(files)
}
#[cfg(test)]
#[path = "../test/review/web_patch.rs"]
mod tests;

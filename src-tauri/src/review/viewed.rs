use sha2::{Digest, Sha256};

// Like GitLab's code_review_id, this follows the resulting file, not the MR head
// or the old side of the comparison. Deleted files use their old blob instead.
pub(crate) fn file_key(path: &str, kind: &str, blob: &str) -> String {
    let identity = serde_json::json!([
        path,
        kind == "added",
        kind == "deleted",
        kind == "renamed",
        blob
    ]);
    format!("file-v1:{:x}", Sha256::digest(identity.to_string()))
}

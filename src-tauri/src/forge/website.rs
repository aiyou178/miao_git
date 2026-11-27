use super::github;
use url::Url;

pub(crate) const LINK_MARKER: &str = "__miaogit_review_link=";

pub(crate) fn github_diff(url: &Url) -> Option<bool> {
    let path = url.path().trim_end_matches('/');
    if let Ok((_, sha)) = github::parse_commit_url(url.as_str()) {
        return ((7..=40).contains(&sha.len()) && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .then_some(true);
    }
    let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
    if let [_, _, "pull", number, "files" | "changes"] = parts.as_slice() {
        if number.bytes().all(|byte| byte.is_ascii_digit())
            && github::parse_review_url(url.as_str()).is_ok()
        {
            return Some(false);
        }
    }
    None
}

pub(crate) fn supported_selection(url: &Url, github: bool, commit: bool) -> bool {
    if url.fragment().is_some_and(|fragment| !fragment.is_empty()) {
        return false;
    }
    let mut selected_revision = false;
    url.query_pairs().all(|(key, value)| match key.as_ref() {
        "view" => matches!(value.as_ref(), "parallel" | "inline" | "unified" | "split"),
        "diff_id" if !github && !commit && !selected_revision => {
            selected_revision = true;
            !value.is_empty()
                && value.len() <= 256
                && value.bytes().all(|byte| !byte.is_ascii_control())
        }
        "commit_id" if !github && !commit && !selected_revision => {
            selected_revision = true;
            (7..=40).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        }
        _ => false,
    })
}

pub(crate) fn clicked_url(carrier: &Url, current: &Url, key: &str) -> Option<Url> {
    let payload = carrier.fragment()?.strip_prefix(LINK_MARKER)?;
    let (proof, target) = payload.split_once('&')?;
    if proof != key || target.len() > 16_384 {
        return None;
    }
    let mut source = carrier.clone();
    source.set_fragment(None);
    let mut top = current.clone();
    top.set_fragment(None);
    if source != top {
        return None;
    }
    let mut fields = url::form_urlencoded::parse(target.as_bytes());
    let (name, value) = fields.next()?;
    if name != "url" || fields.next().is_some() {
        return None;
    }
    let target = Url::parse(&value).ok()?;
    (target.origin() == top.origin() && target.username().is_empty() && target.password().is_none())
        .then_some(target)
}

#[cfg(test)]
#[path = "../test/forge/website.rs"]
mod tests;

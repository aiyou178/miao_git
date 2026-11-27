use super::*;

#[test]
fn recognizes_github_files_and_commit_routes_without_accepting_overview_or_other_hosts() {
    let pull = Url::parse("https://github.com/owner/repo/pull/42/files").unwrap();
    assert_eq!(github_diff(&pull), Some(false));
    assert!(supported_selection(&pull, true, false));

    let changes = Url::parse("https://github.com/aiyou178/miao_git/pull/4/changes").unwrap();
    assert_eq!(github_diff(&changes), Some(false));
    assert!(supported_selection(&changes, true, false));

    let commit = Url::parse(&format!(
        "https://github.com/owner/repo/commit/{}",
        "a".repeat(40)
    ))
    .unwrap();
    assert_eq!(github_diff(&commit), Some(true));
    assert!(supported_selection(&commit, true, true));

    for value in [
        "https://github.com/owner/repo/pull/42",
        "https://github.example.com/owner/repo/pull/42/files",
        "https://github.com/owner/repo/pull/42/files/notes",
        "https://github.com/owner/repo/commit/HEAD",
    ] {
        let url = Url::parse(value).unwrap();
        assert_eq!(github_diff(&url), None, "{value}");
    }
}

#[test]
fn keeps_only_explicit_supported_revision_parameters() {
    let gitlab = Url::parse(
        "https://gitlab.example.com/group/repo/-/merge_requests/7/diffs?diff_id=44&view=parallel",
    )
    .unwrap();
    assert!(supported_selection(&gitlab, false, false));
    assert!(!supported_selection(
        &Url::parse("https://gitlab.example.com/group/repo/-/merge_requests/7/diffs?unknown=1")
            .unwrap(),
        false,
        false,
    ));
    assert!(!supported_selection(
        &Url::parse("https://github.com/owner/repo/pull/7/files#discussion_r1").unwrap(),
        true,
        false,
    ));
}

#[test]
fn accepts_only_same_origin_proven_link_carriers() {
    let current = Url::parse("https://github.com/owner/repo/pull/7").unwrap();
    let mut carrier = current.clone();
    carrier.set_fragment(Some(
        "__miaogit_review_link=panel&url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F7%2Ffiles",
    ));
    assert_eq!(
        clicked_url(&carrier, &current, "panel").unwrap().as_str(),
        "https://github.com/owner/repo/pull/7/files"
    );
    let foreign = Url::parse("https://evil.example.com/owner/repo/pull/7/files").unwrap();
    let mut forged = carrier.clone();
    forged.set_fragment(Some(
        "__miaogit_review_link=panel&url=https%3A%2F%2Fevil.example.com%2Fowner%2Frepo%2Fpull%2F7%2Ffiles",
    ));
    assert!(clicked_url(&forged, &current, "panel").is_none());
    assert!(clicked_url(&carrier, &foreign, "panel").is_none());
}

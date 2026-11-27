use super::*;
#[test]
fn site_boundaries_keep_self_hosted_paths_and_reject_other_github_hosts() {
    assert_eq!(
        canonical_base("https://code.example.test/gitlab/", ForgeKind::Gitlab).unwrap(),
        "https://code.example.test/gitlab"
    );
    for site in [
        "http://github.com",
        "https://user:pass@github.com",
        "https://github.com/other",
        "https://enterprise.example.test",
    ] {
        assert!(canonical_base(site, ForgeKind::Github).is_err());
    }
}
#[test]
fn common_anchors_convert_ranges_in_rust_and_validate_both_sides() {
    let refs = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "b".repeat(40),
        head_sha: "c".repeat(40),
    };
    let point = |line| DiffLinePoint {
        side: "new".into(),
        old_line: None,
        new_line: Some(line),
    };
    let anchor = DiffAnchor {
        refs,
        old_path: "guide.md".into(),
        new_path: "guide.md".into(),
        start: point(2),
        end: point(3),
    };
    let position = anchor_position(&anchor).unwrap();
    assert_eq!(position["line_range"]["start"]["new_line"], 2);
    assert_eq!(position["new_line"], 3);
    let patch = "@@ -1,2 +1,3 @@\n first\n+added\n last\n";
    validate_comment_patch(&position, patch).unwrap();
    let mut outside = position;
    outside["new_line"] = json!(900);
    assert!(validate_comment_patch(&outside, patch).is_err());
}

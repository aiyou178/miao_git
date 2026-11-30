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

#[test]
fn comment_anchors_omit_the_absent_side_for_added_and_deleted_lines_and_ranges() {
    for side in ["old", "new"] {
        for multiline in [false, true] {
            let point = |line| DiffLinePoint {
                side: side.into(),
                old_line: (side == "old").then_some(line),
                new_line: (side == "new").then_some(line),
            };
            let anchor = DiffAnchor {
                refs: DiffRefs {
                    base_sha: "a".repeat(40),
                    start_sha: "b".repeat(40),
                    head_sha: "c".repeat(40),
                },
                old_path: "docker/pg-redis-async.yml".into(),
                new_path: "docker/pg-redis-async.yml".into(),
                start: point(if multiline { 2 } else { 3 }),
                end: point(3),
            };
            let position = anchor_position(&anchor).unwrap();
            let coordinate = format!("{side}_line");
            let absent = if side == "old" {
                "new_line"
            } else {
                "old_line"
            };
            assert_eq!(position[&coordinate], 3);
            assert!(position.get(absent).is_none());
            if multiline {
                for (boundary, line) in [("start", 2), ("end", 3)] {
                    assert_eq!(position["line_range"][boundary][&coordinate], line);
                    assert!(position["line_range"][boundary].get(absent).is_none());
                }
            } else {
                assert!(position.get("line_range").is_none());
            }
        }
    }
}

#[test]
fn context_anchors_retain_both_coordinates_and_reject_a_missing_selected_side() {
    let mut anchor = DiffAnchor {
        refs: DiffRefs {
            base_sha: "a".repeat(40),
            start_sha: "b".repeat(40),
            head_sha: "c".repeat(40),
        },
        old_path: "context.rs".into(),
        new_path: "context.rs".into(),
        start: DiffLinePoint {
            side: "new".into(),
            old_line: Some(9),
            new_line: Some(10),
        },
        end: DiffLinePoint {
            side: "new".into(),
            old_line: Some(9),
            new_line: Some(10),
        },
    };
    let position = anchor_position(&anchor).unwrap();
    assert_eq!(position["old_line"], 9);
    assert_eq!(position["new_line"], 10);
    anchor.start.new_line = None;
    assert!(anchor_position(&anchor).is_err());
}

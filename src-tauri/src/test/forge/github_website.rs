use super::*;
use crate::review::web_patch::parse;

fn source(patch: &str) -> crate::review::web_patch::Source {
    serde_json::from_value(serde_json::json!({"count":1,"added":2,"removed":1,"patch":patch}))
        .unwrap()
}

#[test]
fn website_comments_bind_side_range_and_rename_path_to_verified_hunks() {
    let patch = "diff --git a/old.txt b/new.txt\nindex 1111111..2222222 100644\n@@ -4,3 +7,4 @@\n context\n-old\n+new\n+extra\n tail\n";
    let file = parse(source(patch)).unwrap().remove(0);
    let commits = vec!["a".repeat(40), "b".repeat(40)];
    let mut input = WebsiteComment {
        path: "new.txt".into(),
        side: "new".into(),
        start: 8,
        end: 9,
        body: "Review this\n\"quoted\" <script> stays text".into(),
        draft: true,
        request_id: uuid::Uuid::new_v4().to_string(),
    };
    let payload = comment_payload(&file, &commits, &input).unwrap();
    assert_eq!(payload["path"], "new.txt");
    assert_eq!(payload["side"], "right");
    assert_eq!(payload["startLine"], 8);
    assert_eq!(payload["line"], 9);
    assert_eq!(payload["subjectType"], "multiline");
    assert_eq!(payload["positioning"]["type"], "multiline");
    assert_eq!(payload["positioning"]["endCommitOid"], commits[1]);
    assert_eq!(payload["text"], input.body);
    assert_eq!(payload["submitBatch"], false);
    input.side = "old".into();
    input.start = 5;
    input.end = 5;
    input.draft = false;
    let payload = comment_payload(&file, &commits, &input).unwrap();
    assert_eq!(payload["path"], "old.txt");
    assert_eq!(payload["side"], "left");
    assert_eq!(payload["subjectType"], "line");
    assert_eq!(payload["positioning"]["type"], "line");
    assert_eq!(payload["positioning"]["commitOid"], commits[0]);
    assert_eq!(payload["submitBatch"], true);
    assert!(payload.get("startLine").is_none());
    for (side, start, end) in [
        ("old", 7, 8),
        ("new", 0, 1),
        ("new", 8, 7),
        ("new", 8, 11),
        ("both", 5, 5),
        ("new", u32::MAX, u32::MAX),
    ] {
        let bad = WebsiteComment {
            side: side.into(),
            start,
            end,
            ..input.clone()
        };
        assert!(comment_payload(&file, &commits, &bad).is_err());
    }
    for body in [" ".into(), "a".repeat(65537)] {
        assert!(comment_payload(
            &file,
            &commits,
            &WebsiteComment {
                body,
                ..input.clone()
            }
        )
        .is_err());
    }
    assert!(comment_payload(&file, &[], &input).is_err());
    assert!(comment_payload(
        &file,
        &commits,
        &WebsiteComment {
            path: "../secret".into(),
            ..input.clone()
        }
    )
    .is_err());
    assert!(comment_payload(
        &file,
        &commits,
        &WebsiteComment {
            request_id: "invalid".into(),
            ..input
        }
    )
    .is_err());
}

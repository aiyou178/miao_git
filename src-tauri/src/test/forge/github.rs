use super::*;
use crate::test_support::{auth, connection, Server};

fn github_at(server: &Server) -> GitHub {
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    api.graphql = api.api.join("graphql").unwrap();
    api
}

#[test]
fn lfs_downloads_reject_unrelated_origins_and_embedded_credentials() {
    for value in [
        "https://github-cloud.githubusercontent.com/a?token=fixture",
        "https://media.githubusercontent.com/media/a/b/c.png",
    ] {
        validate_lfs_download(&Url::parse(value).unwrap()).unwrap();
    }
    for value in [
        "http://github.com/a",
        "https://github.com.evil.test/a",
        "https://user:token@github.com/a",
        "https://127.0.0.1/a",
        "https://media.githubusercontent.com:444/a",
    ] {
        assert!(validate_lfs_download(&Url::parse(value).unwrap()).is_err());
    }
}
#[test]
fn routes_and_opaque_comment_ids_reject_cross_site_and_traversal() {
    assert_eq!(
        parse_review_url("https://github.com/a/b/pull/42/files").unwrap(),
        ("a/b".into(), "42".into())
    );
    for url in [
        "https://github.com.evil.test/a/b/pull/1",
        "https://user@github.com/a/b/pull/1",
        "https://github.com:444/a/b/pull/1",
        "https://github.com/a/b/issues/1",
    ] {
        assert!(parse_review_url(url).is_err());
    }
    for repo in ["a", "a/b/c", "a/..", "a/b?token=x"] {
        assert!(validate_repo(repo).is_err());
    }
    assert_eq!(
        note_id("review:9223372036854775800").unwrap(),
        ("pulls", 9223372036854775800)
    );
    assert!(note_id("123").is_err());
}
#[test]
fn multi_line_comments_use_new_api_coordinates_and_preserve_side() {
    let position = json!({"old_path":"a.md","new_path":"b.md","new_line":8,"line_range":{"start":{"new_line":4},"end":{"new_line":8}}});
    assert_eq!(
        github_position(&position).unwrap(),
        ("b.md".into(), 8, "RIGHT", Some(4))
    );
    assert_eq!(
        github_position(&json!({"old_path":"gone.md","new_path":"gone.md","old_line":3})).unwrap(),
        ("gone.md".into(), 3, "LEFT", None)
    );
    assert!(github_position(
        &json!({"new_path":"x","new_line":2,"line_range":{"start":{"new_line":9}}})
    )
    .is_err());
}
#[test]
fn pull_request_normalization_keeps_fork_repository_identity_and_states() {
    let value = json!({"id":123,"number":7,"title":"PR","state":"open","draft":false,"head":{"sha":"a".repeat(40),"ref":"topic","repo":{"full_name":"fork/repo"}},"base":{"sha":"b".repeat(40),"ref":"main","repo":{"full_name":"upstream/repo"}},"user":{"id":1,"login":"author"},"assignees":[],"requested_reviewers":[],"labels":[]});
    let request = map_request("site", "upstream/repo", &value).unwrap();
    assert_eq!(request.project_id, "upstream/repo");
    assert_eq!(request.source_project_id.as_deref(), Some("fork/repo"));
    assert_eq!(request.state, "opened");
    assert_eq!(request.sha.as_deref(), Some("a".repeat(40).as_str()));
}
#[tokio::test]
async fn authenticated_conditional_get_reuses_payload_and_never_follows_redirects() {
    let server = Server::new(|_, request| {
        if request.to_lowercase().contains("if-none-match: \"same\"") {
            (304, vec![], Value::Null)
        } else {
            assert!(request
                .to_lowercase()
                .contains("authorization: bearer fixture-access"));
            assert!(request.contains("2026-03-10"));
            (
                200,
                vec![("ETag".into(), "\"same\"".into())],
                json!({"login":"fixture"}),
            )
        }
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    assert_eq!(api.user("site").await.unwrap()["login"], "fixture");
    assert_eq!(api.user("site").await.unwrap()["login"], "fixture");
    assert_eq!(server.requests.lock().len(), 2);
    assert!(api
        .request("site", Method::GET, "https://evil.test/user", None)
        .await
        .is_err());
}
#[tokio::test]
async fn rate_limited_requests_wait_without_repeating_writes() {
    let server = Server::new(|_, _| {
        (
            429,
            vec![("Retry-After".into(), "60".into())],
            json!({"message":"limit"}),
        )
    });
    let db = Database::in_memory().unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    assert!(api
        .request(
            "site",
            Method::POST,
            "repos/a/b/issues/1/comments",
            Some(json!({"body":"one"}))
        )
        .await
        .is_err());
    assert!(api.user("site").await.is_err());
    assert_eq!(server.requests.lock().len(), 1);
}
#[tokio::test]
async fn secondary_limit_without_retry_after_stops_queued_requests() {
    let server = Server::new(|_, _| {
        (
            403,
            vec![
                ("X-RateLimit-Remaining".into(), "15".into()),
                (
                    "X-RateLimit-Reset".into(),
                    (chrono::Utc::now().timestamp() + 3600).to_string(),
                ),
            ],
            json!({"message":"You have exceeded a secondary rate limit."}),
        )
    });
    let db = Database::in_memory().unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let (initial, queued) = tokio::join!(api.user("site"), api.user("site"));
    assert!(initial
        .unwrap_err()
        .to_string()
        .contains("retry in 60 seconds"));
    assert!(queued
        .unwrap_err()
        .to_string()
        .contains("GitHub rate limit reached"));
    assert_eq!(server.requests.lock().len(), 1);
}

#[tokio::test]
async fn graphql_rate_limit_with_http_success_blocks_queued_rest_requests() {
    let server = Server::new(|_, request| {
        assert!(request.starts_with("POST /graphql "));
        let message = if request.contains("permission") {
            "Resource not accessible"
        } else {
            "You have exceeded a secondary rate limit."
        };
        (200, vec![], json!({"errors":[{"message":message}]}))
    });
    let api = github_at(&server);
    assert!(matches!(
        api.graphql("site", "query permission { viewer { login } }", json!({}))
            .await,
        Err(AppError::InvalidInput(_))
    ));
    let (limited, queued) = tokio::join!(
        api.graphql("site", "query { viewer { login } }", json!({})),
        api.user("site")
    );
    assert!(matches!(
        limited,
        Err(AppError::GitHubRateLimit {
            retry_in_seconds: 60,
            request_rejected: true,
        })
    ));
    assert!(matches!(
        queued,
        Err(AppError::GitHubRateLimit {
            request_rejected: true,
            ..
        })
    ));
    assert_eq!(server.requests.lock().len(), 2);
}
#[test]
fn current_and_outdated_threads_keep_distinct_coordinates() {
    let comment = json!({"id":"opaque-node","fullDatabaseId":"999999999999","body":"text","author":{"login":"author"},"commit":{"oid":"head"},"originalCommit":{"oid":"old"}});
    let thread = json!({"id":"thread","isOutdated":true,"originalLine":7,"line":9,"path":"guide.md","diffSide":"LEFT","isResolved":false});
    let note = normalize_review_comment(&thread, &comment);
    assert_eq!(note["id"], "review:999999999999");
    assert_eq!(note["position"]["old_line"], 7);
    assert_eq!(note["position"]["original_head_sha"], "old");
    assert_eq!(note["outdated"], true);
}
#[test]
fn multiline_thread_coordinates_preserve_current_and_original_ranges_and_permissions() {
    let comment =
        json!({"fullDatabaseId":"12","commit":{"oid":"new"},"originalCommit":{"oid":"old"}});
    let mut thread = json!({"id":"thread","path":"guide.md","line":10,"startLine":8,"originalLine":7,"originalStartLine":4,"diffSide":"LEFT","startDiffSide":"LEFT","viewerCanResolve":false,"viewerCanUnresolve":false});
    let current = normalize_review_comment(&thread, &comment);
    assert_eq!(current["position"]["line_range"]["start"]["old_line"], 8);
    assert_eq!(current["position"]["line_range"]["end"]["old_line"], 10);
    assert_eq!(current["resolvable"], false);
    thread["isOutdated"] = json!(true);
    let outdated = normalize_review_comment(&thread, &comment);
    assert_eq!(outdated["position"]["line_range"]["start"]["old_line"], 4);
    assert_eq!(outdated["position"]["line_range"]["end"]["old_line"], 7);
    assert_eq!(outdated["position"]["original_head_sha"], "old");
}
fn pull_fixture(head: &str) -> Value {
    json!({"id":1,"node_id":"PR_node","number":7,"title":"Review","state":"open","head":{"sha":head,"ref":"topic","repo":{"full_name":"a/b"}},"base":{"sha":"b".repeat(40),"ref":"main"},"user":{"id":2,"login":"author"},"assignees":[],"requested_reviewers":[],"labels":[]})
}

fn comment_input() -> ReviewCommentInput {
    ReviewCommentInput {
        connection_id: "site".into(),
        project_id: "a/b".into(),
        merge_request_iid: "7".into(),
        parent_discussion_id: None,
        body: "Check this".into(),
        position: None,
        draft: None,
        anchor: None,
        commit_sha: None,
    }
}

#[tokio::test]
async fn rate_limited_comment_can_be_retried_after_cooldown() {
    let first_post = std::sync::atomic::AtomicBool::new(true);
    let server = Server::new(move |_, request| {
        if request.starts_with("GET /repos/a/b/pulls/7 ") {
            return (200, vec![], pull_fixture(&"a".repeat(40)));
        }
        assert!(request.starts_with("POST /repos/a/b/issues/7/comments "));
        if first_post.swap(false, std::sync::atomic::Ordering::Relaxed) {
            return (
                403,
                vec![],
                json!({"message":"You have exceeded a secondary rate limit."}),
            );
        }
        (201, vec![], json!({"id":123}))
    });
    let api = github_at(&server);
    assert!(matches!(
        api.create_comment(comment_input()).await,
        Err(AppError::GitHubRateLimit {
            request_rejected: true,
            ..
        })
    ));
    assert!(api.db.review_outbox("site", "a/b", "7").unwrap().is_empty());
    assert!(api.create_comment(comment_input()).await.is_err());
    assert_eq!(server.requests.lock().len(), 2);
    api.limits.lock().clear();
    assert_eq!(
        api.create_comment(comment_input()).await.unwrap().id,
        "issue:123"
    );
    let items = api.db.review_outbox("site", "a/b", "7").unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].state, "synced");
    assert_eq!(server.requests.lock().len(), 4);
}

#[tokio::test]
async fn rate_limit_after_inline_post_retains_confirmed_outbox_entry() {
    let server = Server::new(|_, request| {
        if request.starts_with("GET /repos/a/b/pulls/7 ") {
            return (200, vec![], pull_fixture(&"a".repeat(40)));
        }
        if request.starts_with("POST /repos/a/b/pulls/7/comments ") {
            return (201, vec![], json!({"id":123}));
        }
        assert!(request.starts_with("POST /graphql "));
        (200, vec![], json!({"errors":[{"type":"RATE_LIMITED"}]}))
    });
    let api = github_at(&server);
    let input = ReviewCommentInput {
        position: Some(json!({"head_sha":"a".repeat(40),"new_path":"file.rs","new_line":9})),
        ..comment_input()
    };
    let error = api.create_comment(input.clone()).await.unwrap_err();
    assert!(error.to_string().contains("Comment was posted"));
    let items = api.db.review_outbox("site", "a/b", "7").unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].state, "synced");
    assert_eq!(items[0].remote_note_id.as_deref(), Some("review:123"));
    api.limits.lock().clear();
    let error = api.create_comment(input).await.unwrap_err();
    assert!(error
        .to_string()
        .contains("already queued or may have been sent"));
    assert_eq!(server.requests.lock().len(), 4);
}

#[tokio::test]
async fn graphql_comment_with_rate_limit_and_partial_result_remains_ambiguous() {
    let server = Server::new(|_, request| {
        if request.starts_with("GET /repos/a/b/pulls/7 ") {
            return (200, vec![], pull_fixture(&"a".repeat(40)));
        }
        assert!(request.starts_with("POST /graphql "));
        (
            200,
            vec![],
            json!({
                "data":{"addPullRequestReviewThreadReply":{"comment":{"id":"created"}}},
                "errors":[{"type":"RATE_LIMITED","path":["addPullRequestReviewThreadReply","comment","author"]}]
            }),
        )
    });
    let api = github_at(&server);
    let input = ReviewCommentInput {
        parent_discussion_id: Some("thread".into()),
        ..comment_input()
    };
    assert!(matches!(
        api.create_comment(input.clone()).await,
        Err(AppError::GitHubRateLimit {
            request_rejected: false,
            ..
        })
    ));
    let items = api.db.review_outbox("site", "a/b", "7").unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].state, "ambiguous");
    api.limits.lock().clear();
    assert!(api.create_comment(input).await.is_err());
    assert_eq!(server.requests.lock().len(), 3);
}
#[tokio::test]
async fn fork_refs_and_snapshots_track_force_pushes_and_target_branch_advances() {
    let state = Arc::new(Mutex::new(("a".repeat(40), "b".repeat(40))));
    let remote = state.clone();
    let server = Server::new(move |_, request| {
        let (head, target) = remote.lock().clone();
        let value = if request.starts_with("GET /repos/a/b/pulls/7 ") {
            let mut value = pull_fixture(&head);
            value["base"]["sha"] = json!(target);
            value["head"]["repo"]["full_name"] = json!("fork/b");
            value
        } else if request.starts_with("GET /repos/a/b/compare/") {
            assert!(request.contains(&format!("{target}...{head}")));
            json!({"merge_base_commit":{"sha":"c".repeat(40)}})
        } else if request.starts_with("GET /repos/a/b ") {
            json!({"full_name":"a/b","clone_url":"https://github.com/a/b.git","html_url":"https://github.com/a/b","default_branch":"main"})
        } else {
            panic!("Unexpected request: {}", request.lines().next().unwrap());
        };
        (200, vec![], value)
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let (request, first) = api.diff_spec("site", "a/b", "7").await.unwrap();
    assert_eq!(request.source_project_id.as_deref(), Some("fork/b"));
    assert_eq!(first.head_ref, "refs/pull/7/head");
    assert_eq!(first.repository.id, "a/b");
    assert_eq!(first.refs.base_sha, "c".repeat(40));
    state.lock().0 = "d".repeat(40);
    let (_, pushed) = api.diff_spec("site", "a/b", "7").await.unwrap();
    assert_eq!(pushed.refs.head_sha, "d".repeat(40));
    assert_ne!(
        crate::forge::snapshot_id(&first.refs),
        crate::forge::snapshot_id(&pushed.refs)
    );
    state.lock().1 = "e".repeat(40);
    let (_, advanced) = api.diff_spec("site", "a/b", "7").await.unwrap();
    assert_eq!(advanced.refs.head_sha, pushed.refs.head_sha);
    assert_eq!(advanced.refs.start_sha, "e".repeat(40));
    assert_ne!(
        crate::forge::snapshot_id(&pushed.refs),
        crate::forge::snapshot_id(&advanced.refs)
    );
}
#[tokio::test]
async fn related_search_aggregates_favorites_splits_capped_windows_and_deduplicates() {
    let server = Server::new(|_, request| {
        let path = request.split_whitespace().nth(1).unwrap();
        let url = Url::parse(&format!("http://fixture{path}")).unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        let q = &params["q"];
        assert!(
            q.contains("author:fixture")
                || q.contains("assignee:fixture")
                || q.contains("review-requested:fixture")
                || q.contains("repo:starred/repo")
        );
        let capped = q.contains("2026-01-01T00:00:00Z..2026-01-01T00:00:10Z");
        let mut item = pull_fixture(&"a".repeat(40));
        item["repository_url"] = json!("https://api.github.com/repos/a/b");
        item["updated_at"] = json!("2026-01-01T00:00:05Z");
        item["draft"] = json!(true);
        (
            200,
            vec![],
            json!({"total_count":if capped {1001} else {1},"incomplete_results":false,"items":if capped {vec![]} else {vec![item]}}),
        )
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    db.review_favorite_set("site", "starred/repo", "Favorite", true)
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let page = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                scope: Some("all".into()),
                statuses: Some(vec![
                    ReviewMergeRequestListStatus::Draft,
                    ReviewMergeRequestListStatus::Merged,
                ]),
                updated_after: Some("2026-01-01T00:00:00Z".into()),
                updated_before: Some("2026-01-01T00:00:10Z".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.page_info.total, Some(1));
    assert_eq!(page.items[0].project_id, "a/b");
    assert_eq!(server.requests.lock().len(), 12);
}
#[tokio::test]
async fn newest_search_reads_only_needed_pages_even_when_github_caps_the_range() {
    let server = Server::new(|_, request| {
        let path = request.split_whitespace().nth(1).unwrap();
        let url = Url::parse(&format!("http://fixture{path}")).unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(params["sort"], "created");
        assert_eq!(params["order"], "desc");
        assert!(params["q"].contains("updated:2026-01-01T00:00:00Z.."));
        assert!(params["q"].contains("created:1970-01-01T00:00:00Z.."));
        let start = match params.get("page").map(|value| value.as_ref()) {
            None => 101,
            Some("2") => 1,
            _ => panic!("Unexpected search page"),
        };
        let items: Vec<_> = (start..start + 100)
            .rev()
            .map(|number| {
                json!({
                    "id": number, "number": number, "title": "Review", "state": "open",
                    "repository_url": "https://api.github.com/repos/a/b",
                    "created_at": timestamp(1767225600 + number),
                    "updated_at": "2026-01-02T00:00:00Z",
                })
            })
            .collect();
        (200, vec![], json!({"total_count": 1200, "items": items}))
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let query = ReviewMergeRequestQuery {
        scope: Some("created_by_me".into()),
        order_by: Some("created_at".into()),
        updated_after: Some("2026-01-01T00:00:00Z".into()),
        ..Default::default()
    };
    let page = api.list("site", query.clone()).await.unwrap();
    assert_eq!(page.items.len(), 50);
    assert_eq!(page.items[0].iid, "200");
    assert_eq!(page.items[49].iid, "151");
    assert_eq!(page.page_info.next_page, Some(2));
    assert_eq!(page.page_info.total, None);
    assert_eq!(server.requests.lock().len(), 1);

    let page = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                page: Some(2),
                ..query
            },
        )
        .await
        .unwrap();
    assert_eq!(page.items[0].iid, "150");
    assert_eq!(page.items[49].iid, "101");
    assert_eq!(page.page_info.next_page, Some(3));
    assert_eq!(server.requests.lock().len(), 3);
}

#[tokio::test]
async fn selected_scopes_merge_before_paginating_and_keep_timestamp_ties() {
    let server = Server::new(|_, request| {
        let path = request.split_whitespace().nth(1).unwrap();
        let url = Url::parse(&format!("http://fixture{path}")).unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        let authored = params["q"].contains("author:fixture");
        assert!(authored || params["q"].contains("assignee:fixture"));
        let page = params.get("page").map_or(1, |value| value.parse().unwrap());
        let numbers = match (authored, page) {
            (true, 1) => (100..200).rev().collect::<Vec<_>>(),
            (true, 2) => (1..100).rev().collect(),
            (false, 1) => (150..250).rev().collect(),
            (false, 2) => (50..150).rev().collect(),
            _ => panic!("Unexpected search page"),
        };
        let items: Vec<_> = numbers
            .into_iter()
            .map(|number| {
                let updated = if (98..=100).contains(&number) {
                    100
                } else {
                    number
                };
                json!({
                    "id": number, "number": number, "title": "Review", "state": "open",
                    "repository_url": "https://api.github.com/repos/a/b",
                    "updated_at": timestamp(1767225600 + updated),
                })
            })
            .collect();
        let count = if authored { 199 } else { 200 };
        (200, vec![], json!({"total_count": count, "items": items}))
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let query = ReviewMergeRequestQuery {
        scopes: Some(vec!["created_by_me".into(), "assigned_to_me".into()]),
        ..Default::default()
    };
    let first = api.list("site", query.clone()).await.unwrap();
    assert_eq!(first.items.len(), 50);
    assert_eq!(first.items[0].iid, "249");
    assert_eq!(first.items[49].iid, "200");
    assert_eq!(first.page_info.next_page, Some(2));
    assert_eq!(server.requests.lock().len(), 2);

    let second = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                page: Some(2),
                ..query.clone()
            },
        )
        .await
        .unwrap();
    assert_eq!(second.items.len(), 50);
    assert_eq!(second.items[0].iid, "199");
    assert_eq!(second.items[49].iid, "150");
    assert_eq!(server.requests.lock().len(), 6);

    let third = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                page: Some(3),
                ..query
            },
        )
        .await
        .unwrap();
    assert_eq!(third.items[0].iid, "149");
    assert_eq!(third.items[49].iid, "100");
    assert_eq!(third.page_info.next_page, Some(4));
}

#[tokio::test]
async fn mixed_status_search_counts_only_matches_even_after_a_full_excluded_page() {
    let server = Server::new(|_, request| {
        let path = request.split_whitespace().nth(1).unwrap();
        let url = Url::parse(&format!("http://fixture{path}")).unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        let numbers = match params.get("page").map(|value| value.as_ref()) {
            None => (5..=104).rev().collect::<Vec<_>>(),
            Some("2") => vec![4, 3, 2, 1],
            _ => panic!("Unexpected search page"),
        };
        let items: Vec<_> = numbers
            .into_iter()
            .map(|number| {
                json!({
                    "id": number,
                    "number": number,
                    "title": "Review",
                    "state": if number == 1 || number == 3 { "open" } else { "closed" },
                    "draft": number == 3,
                    "pull_request": {"merged_at": (number == 4 || number == 2).then_some("2026-01-01T00:00:00Z")},
                    "repository_url": "https://api.github.com/repos/a/b",
                    "updated_at": timestamp(1767225600 + number),
                })
            })
            .collect();
        (200, vec![], json!({"total_count":104,"items":items}))
    });
    let api = github_at(&server);
    let query = ReviewMergeRequestQuery {
        scope: Some("created_by_me".into()),
        statuses: Some(vec![
            ReviewMergeRequestListStatus::Opened,
            ReviewMergeRequestListStatus::Merged,
        ]),
        per_page: Some(2),
        ..Default::default()
    };
    let first = api.list("site", query.clone()).await.unwrap();
    assert_eq!(
        first
            .items
            .iter()
            .map(|item| item.iid.as_str())
            .collect::<Vec<_>>(),
        ["4", "2"]
    );
    assert_eq!(first.page_info.next_page, Some(2));
    assert_eq!(first.page_info.total, Some(3));
    let second = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                page: Some(2),
                ..query
            },
        )
        .await
        .unwrap();
    assert_eq!(second.items.len(), 1);
    assert_eq!(second.items[0].iid, "1");
    assert_eq!(second.page_info.next_page, None);
    assert_eq!(second.page_info.total_pages, Some(2));
    assert_eq!(server.requests.lock().len(), 4);
}

#[tokio::test]
async fn empty_status_selection_skips_search_and_allows_direct_pr_lookup() {
    let server = Server::new(|_, request| {
        assert!(request.starts_with("GET /repos/a/b/pulls/7 "));
        (200, vec![], pull_fixture(&"a".repeat(40)))
    });
    let api = github_at(&server);
    let query = ReviewMergeRequestQuery {
        statuses: Some(vec![]),
        ..Default::default()
    };
    let empty = api.list("site", query.clone()).await.unwrap();
    assert!(empty.items.is_empty());
    assert_eq!(empty.page_info.total, Some(0));
    assert!(server.requests.lock().is_empty());

    let direct = api
        .list(
            "site",
            ReviewMergeRequestQuery {
                search: Some("https://github.com/a/b/pull/7".into()),
                ..query
            },
        )
        .await
        .unwrap();
    assert_eq!(direct.items[0].iid, "7");
    assert_eq!(server.requests.lock().len(), 1);
}

#[tokio::test]
async fn reuses_existing_pending_review_and_rejects_submission_after_head_changes() {
    let head = "a".repeat(40);
    let current = head.clone();
    let server = Server::new(move |_, request| {
        let value = if request.starts_with("GET /repos/a/b/pulls/7/reviews/42 ") {
            json!({"node_id":"existing-review"})
        } else if request.starts_with("GET /repos/a/b/pulls/7/reviews?") {
            json!([{"id":42,"state":"PENDING","commit_id":current,"user":{"id":1}}])
        } else {
            pull_fixture(&current)
        };
        (200, vec![], value)
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    assert_eq!(
        api.pending_node("site", "a/b", "7", &head).await.unwrap(),
        "existing-review"
    );
    let result = api
        .submit(SubmitReview {
            connection_id: "site".into(),
            project_id: "a/b".into(),
            merge_request_iid: "7".into(),
            expected_head_sha: "b".repeat(40),
            event: ReviewEvent::Approve,
            body: String::new(),
        })
        .await;
    assert!(result.is_err());
    assert!(server
        .requests
        .lock()
        .iter()
        .all(|request| request.starts_with("GET ")));
}
#[tokio::test]
async fn stale_pending_review_rejects_new_drafts_before_writes_or_outbox_allocation() {
    let head = "a".repeat(40);
    let current = head.clone();
    let server = Server::new(move |_, request| {
        assert!(request.starts_with("GET "));
        let value = if request.starts_with("GET /repos/a/b/pulls/7/reviews?") {
            json!([{"id":42,"state":"PENDING","commit_id":"b".repeat(40),"user":{"id":1}}])
        } else {
            pull_fixture(&current)
        };
        (200, vec![], value)
    });
    let db = Database::in_memory().unwrap();
    db.forge_connection_save(&connection("site", ForgeKind::Github, "https://github.com"))
        .unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db.clone(), oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    assert!(api.pending_node("site", "a/b", "7", &head).await.is_err());
    for parent in [None, Some("thread-node".to_owned())] {
        let result = api
            .create_comment(ReviewCommentInput {
                anchor: None,
                connection_id: "site".into(),
                project_id: "a/b".into(),
                merge_request_iid: "7".into(),
                body: "Keep this draft".into(),
                parent_discussion_id: parent,
                position: Some(json!({"head_sha":head,"new_path":"guide.md","new_line":2})),
                commit_sha: None,
                draft: Some(true),
            })
            .await;
        assert!(result.is_err_and(|error| error.to_string().contains("older commit")));
    }
    assert!(db.review_outbox("site", "a/b", "7").unwrap().is_empty());
    assert!(server
        .requests
        .lock()
        .iter()
        .all(|request| request.starts_with("GET ")));
}
#[tokio::test]
async fn merge_uses_the_reviewed_sha_and_does_not_retry_or_delete_on_conflict() {
    let server = Server::new(|_, request| {
        if request.starts_with("GET /repos/a/b ") {
            (
                200,
                vec![],
                json!({"full_name":"a/b","default_branch":"main","clone_url":"https://github.com/a/b.git","html_url":"https://github.com/a/b","permissions":{"push":true},"allow_rebase_merge":true}),
            )
        } else if request.starts_with("PUT /repos/a/b/pulls/7/merge ") {
            let body = request.split("\r\n\r\n").nth(1).unwrap();
            let value: Value = serde_json::from_str(body).unwrap();
            assert_eq!(value["sha"], "a".repeat(40));
            assert_eq!(value["merge_method"], "rebase");
            (409, vec![], json!({"message":"Head changed"}))
        } else {
            panic!(
                "Unexpected request: {}",
                request.lines().next().unwrap_or_default()
            )
        }
    });
    let db = Database::in_memory().unwrap();
    let (_, oauth) = auth(&db, "site");
    let mut api = GitHub::new(db, oauth).unwrap();
    api.api = Url::parse(&format!("{}/", server.url)).unwrap();
    let input = ReviewMergeRequestOperationInput {
        connection_id: "site".into(),
        project_id: "a/b".into(),
        merge_request_iid: "7".into(),
        operation: "merge".into(),
        merge_method: Some("rebase".into()),
        remove_source_branch: Some(true),
        ..Default::default()
    };
    assert!(api.operate(input, Some(&"a".repeat(40))).await.is_err());
    assert_eq!(server.requests.lock().len(), 2);
}

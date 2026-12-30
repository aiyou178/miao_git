use super::*;
use crate::crypto::MemorySecretStore;
use crate::review::image::media_type as supported_image_media_type;
use tokio::net::TcpListener;

fn repository_commit_fixture() -> (GitLabService, tempfile::TempDir, Connection) {
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let directory = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, directory.path()).unwrap();
    let connection = service
        .save_connection(ConnectionInput {
            id: Some("commit-history".into()),
            display_name: "History".into(),
            base_url: "https://gitlab.example.test/root".into(),
            token: Some("fixture-token".into()),
            use_web_session: false,
            enabled: Some(true),
        })
        .unwrap();
    (service, directory, connection)
}

#[test]
fn repository_commit_routes_preserve_instance_boundaries_and_fallback_identity() {
    let (_service, _directory, connection) = repository_commit_fixture();
    let address = "https://gitlab.example.test/root/nested/team/app/-/commit/abcdef1234567";
    let target = Url::parse(address).unwrap();
    assert_eq!(
        parse_commit_url(&connection, &target).unwrap(),
        ("nested/team/app".into(), "abcdef1234567".into())
    );
    assert!(local_diff_request(&connection.id, "main", &connection, &target).is_some());
    let bypass = Mutex::new(HashMap::from([(
        "panel".into(),
        WebPanelNavigationBypass {
            route_key: local_diff_route_key(&connection, &target).unwrap(),
        },
    )]));
    let changed_view = Url::parse(&format!("{address}/?view=parallel#file")).unwrap();
    assert!(take_web_panel_navigation_bypass(
        &bypass,
        "panel",
        &changed_view
    ));
    let canonical =
        Url::parse(&address.replace("abcdef1234567", &format!("abcdef1234567{}", "a".repeat(27))))
            .unwrap();
    assert!(take_web_panel_navigation_bypass(
        &bypass, "panel", &canonical
    ));
    reconcile_committed_web_panel_navigation(
        &bypass,
        &Mutex::new(HashMap::new()),
        "panel",
        local_diff_route_key(&connection, &canonical).as_deref(),
    );
    assert!(take_web_panel_navigation_bypass(
        &bypass, "panel", &canonical
    ));
    let other_commit = Url::parse(&address.replace("abcdef1234567", "bbbbbbb")).unwrap();
    assert!(!take_web_panel_navigation_bypass(
        &bypass,
        "panel",
        &other_commit
    ));
    for invalid in [
        "https://evil.example/root/team/app/-/commit/abcdef1",
        "https://gitlab.example.test/rooted/team/app/-/commit/abcdef1",
        "https://user:secret@gitlab.example.test/root/team/app/-/commit/abcdef1",
        "https://gitlab.example.test/root/team/app/-/commit/HEAD",
        "https://gitlab.example.test/root/team/app/-/commit/abcdef1/notes",
        "https://gitlab.example.test/root/team/app/-/commits/main",
    ] {
        assert!(
            parse_commit_url(&connection, &Url::parse(invalid).unwrap()).is_err(),
            "{invalid}"
        );
        assert!(local_diff_request(
            &connection.id,
            "main",
            &connection,
            &Url::parse(invalid).unwrap()
        )
        .is_none());
    }
}

#[test]
fn repository_commit_parent_uses_first_parent_and_ignores_the_message() {
    let parent = "a".repeat(40);
    let second = "b".repeat(40);
    assert_eq!(
        first_commit_parent(
            format!("tree {parent}\nparent {parent}\nparent {second}\n\nmessage").as_bytes()
        )
        .unwrap(),
        Some(parent.clone())
    );
    assert_eq!(
        first_commit_parent(format!("tree {parent}\n\nparent {second}").as_bytes()).unwrap(),
        None
    );
    assert!(first_commit_parent(b"tree test\nparent --unsafe\n\nmessage").is_err());
}

#[tokio::test]
async fn repository_commit_local_diff_supports_root_merge_context_and_images() {
    let (service, _directory, connection) = repository_commit_fixture();
    let cache = service.cache_path(&connection.id, 42);
    std::fs::create_dir_all(&cache).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(&cache)
            .args([
                "-c",
                "user.name=History fixture",
                "-c",
                "user.email=history@example.test",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init"]);
    std::fs::write(cache.join("history.txt"), "old\n").unwrap();
    std::fs::write(cache.join("image.png"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
    git(&["add", "."]);
    git(&["commit", "-m", "Root"]);
    let root = git(&["rev-parse", "HEAD"]);
    let refs = service
        .local_commit_refs(&connection, 42, &root)
        .await
        .unwrap();
    assert_eq!(refs.base_sha, "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
    let files = service
        .local_diff_files(&connection, 42, &refs, false)
        .await
        .unwrap();
    assert_eq!(files.len(), 2);
    assert!(files.iter().all(|file| file.change_kind == "added"));
    let image = service
        .commit_file_blob(&connection.id, 42, &root, "image.png", "new")
        .await
        .unwrap();
    assert_eq!(image.media_type, "image/png");
    std::fs::write(cache.join("history.txt"), "new\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "-m", "Second"]);
    let second = git(&["rev-parse", "HEAD"]);
    let tree = git(&["rev-parse", "HEAD^{tree}"]);
    let merge = git(&[
        "commit-tree",
        &tree,
        "-p",
        &root,
        "-p",
        &second,
        "-m",
        "Merge",
    ]);
    let refs = service
        .local_commit_refs(&connection, 42, &merge)
        .await
        .unwrap();
    assert_eq!(refs.base_sha, root);
    let patch = service
        .commit_file_patch(
            &connection.id,
            42,
            &merge,
            "history.txt",
            "history.txt",
            Some(23),
            false,
        )
        .await
        .unwrap();
    assert!(patch.contains("-old\n+new"));
    assert!(service
        .commit_file_patch(
            &connection.id,
            42,
            &merge,
            "../secret",
            "history.txt",
            None,
            false
        )
        .await
        .is_err());
    assert!(service
        .commit_file_patch(
            &connection.id,
            42,
            "--unsafe",
            "history.txt",
            "history.txt",
            None,
            false
        )
        .await
        .is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn webview_native_url_handles_unloaded_and_loaded_pages() {
    use objc2_foundation::{NSString, NSURL};

    // A newly created or failed WKWebView can return nil. Hiding it must
    // skip URL persistence, not panic inside the native event loop.
    assert!(parse_webview_native_url(None).is_err());

    let address =
        "https://gitlab.example.com/group/project/-/merge_requests/7?view=parallel#note_42";
    let native = NSURL::URLWithString(&NSString::from_str(address)).unwrap();
    assert_eq!(
        parse_webview_native_url(Some(&native)).unwrap().as_str(),
        address
    );
}

#[tokio::test]
async fn retries_one_failed_gitlab_get_transport() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for attempt in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 4096];
            let size = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..size]);
            assert!(request.starts_with("GET /api/v4/projects/2/merge_requests/848/commits "));
            assert!(request
                .to_ascii_lowercase()
                .contains("private-token: test-token"));
            if attempt == 0 {
                // Close before response headers to simulate the transport
                // failure seen while opening a local diff.
                continue;
            }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]").await.unwrap();
        }
    });
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    service
        .secrets
        .set(&token_account("retry-test"), "test-token")
        .unwrap();
    let connection = Connection {
        id: "retry-test".into(),
        display_name: "Retry test".into(),
        base_url: format!("http://{address}/"),
        api_base_url: format!("http://{address}/api/v4/"),
        normalized_origin: format!("http://{address}"),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: true,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let response = service
        .request(
            &connection,
            Method::GET,
            "projects/2/merge_requests/848/commits",
            None,
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.json::<Vec<Value>>().await.unwrap(),
        Vec::<Value>::new()
    );
    timeout(Duration::from_secs(5), server)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn git_fetch_recovers_from_network_failures_but_bounds_retries_and_rejects_bad_auth() {
    for (failure, attempts, recovers) in [
        (None, 2, true),
        (Some("503 Service Unavailable"), 2, true),
        (Some("503 Service Unavailable"), 3, false),
        (Some("403 Forbidden"), 1, false),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .secrets
            .set(&token_account("git-retry"), "test-token")
            .unwrap();
        let connection = Connection {
            id: "git-retry".into(),
            display_name: "Git retry".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        service
            .git_output(cache.path(), &connection, ["init", "--bare"])
            .await
            .unwrap();
        // Let real Git generate the empty repository advertisement. The
        // fixture only controls HTTP availability, not the fetch result.
        let mut advertisement = b"001e# service=git-upload-pack\n0000".to_vec();
        advertisement.extend(
            service
                .git_output(
                    cache.path(),
                    &connection,
                    ["upload-pack", "--stateless-rpc", "--advertise-refs", "."],
                )
                .await
                .unwrap(),
        );
        let server = tokio::spawn(async move {
            for attempt in 0..attempts {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut chunk = [0_u8; 4096];
                    let size = stream.read(&mut chunk).await.unwrap();
                    assert!(size > 0);
                    request.extend_from_slice(&chunk[..size]);
                    assert!(request.len() <= 16 * 1024);
                }
                let request = String::from_utf8(request).unwrap();
                assert!(
                    request.starts_with("GET /repository.git/info/refs?service=git-upload-pack ")
                );
                let authorization = request
                    .lines()
                    .find_map(|line| {
                        line.split_once(':')
                            .filter(|(name, _)| name.eq_ignore_ascii_case("authorization"))
                    })
                    .unwrap()
                    .1
                    .trim()
                    .strip_prefix("Basic ")
                    .unwrap();
                assert_eq!(
                    STANDARD.decode(authorization).unwrap(),
                    b"oauth2:test-token"
                );
                if !recovers || attempt + 1 < attempts {
                    if let Some(status) = failure {
                        stream
                            .write_all(
                                format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                    .as_bytes(),
                            )
                            .await
                            .unwrap();
                    }
                    continue;
                }
                stream
                    .write_all(
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-git-upload-pack-advertisement\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", advertisement.len())
                            .as_bytes(),
                    )
                    .await
                    .unwrap();
                stream.write_all(&advertisement).await.unwrap();
            }
        });
        let repository_url = format!("http://{address}/repository.git");
        let result = timeout(
            Duration::from_secs(10),
            service.git_output(
                cache.path(),
                &connection,
                ["fetch", &repository_url, "+refs/heads/*:refs/miaogit/*"],
            ),
        )
        .await
        .unwrap();
        if recovers {
            assert!(result.is_ok(), "{result:?}");
        } else {
            let message = result.unwrap_err().to_string();
            if failure == Some("403 Forbidden") {
                assert!(message.contains("read_repository"), "{message}");
            } else {
                assert!(message.contains("HTTPS connection"), "{message}");
                assert!(!message.contains("read_repository"), "{message}");
            }
            assert!(!message.contains("test-token"));
        }
        timeout(Duration::from_secs(2), server)
            .await
            .unwrap()
            .unwrap();
    }
}

#[tokio::test]
async fn selected_commit_comments_and_drafts_keep_parent_refs() {
    for draft in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                loop {
                    let mut chunk = [0u8; 8192];
                    let n = stream.read(&mut chunk).await.unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&bytes);
                    if let Some((headers, body)) = text.split_once("\r\n\r\n") {
                        let length = headers
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length: ")
                                    .and_then(|v| v.parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break;
                        }
                    }
                }
                let request = String::from_utf8(bytes).unwrap();
                let body = if request.starts_with("POST ") {
                    assert!(request.starts_with(&format!("POST /api/v4/projects/52/merge_requests/1/{} ", if draft { "draft_notes" } else { "discussions" })));
                    let payload: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
                    assert_eq!(payload["commit_id"], "b".repeat(40));
                    assert_eq!(payload["position"]["base_sha"], "a".repeat(40));
                    assert_eq!(payload["position"]["start_sha"], "a".repeat(40));
                    assert_eq!(payload["position"]["head_sha"], "b".repeat(40));
                    assert_eq!(payload["position"]["new_line"], 2);
                    assert!(payload["position"].get("old_line").is_none());
                    json!({"id":"discussion-1","notes":[{"id":1,"body":"commit feedback","position":payload["position"]}]})
                } else if request.contains("/versions?") {
                    json!([{"id":1,"base_commit_sha":"c".repeat(40),"start_commit_sha":"c".repeat(40),"head_commit_sha":"d".repeat(40)}])
                } else if request.contains("/commits?") {
                    json!([{"id":"b".repeat(40),"short_id":"bbbbbbbb","parent_ids":["a".repeat(40)],"title":"Selected commit","author_name":"test","author_email":"test@example.test","authored_date":"","committer_name":"test","committer_email":"test@example.test","committed_date":""}])

                } else {
                    assert!(request.starts_with("GET /api/v4/projects/52/merge_requests/1 HTTP/"));
                    json!({"id":1,"iid":1,"target_project_id":52,"title":"MR","state":"opened","source_branch":"feature","target_branch":"main","author":{},"web_url":"http://example.test/mr/1","created_at":"2026-09-14T00:00:00Z","updated_at":"2026-09-14T00:00:00Z","diff_refs":{"base_sha":"c".repeat(40),"start_sha":"c".repeat(40),"head_sha":"d".repeat(40)}})
                }.to_string();
                stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            }
        });
        let db = Database::in_memory().unwrap();
        let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
        let cache = tempfile::tempdir().unwrap();
        let service = GitLabService::new(db, secrets, cache.path()).unwrap();
        service
            .db
            .gitlab_connection_upsert(&Connection {
                id: "commit-test".into(),
                display_name: "Commit test".into(),
                base_url: format!("http://{address}/"),
                api_base_url: format!("http://{address}/api/v4/"),
                normalized_origin: format!("http://{address}"),
                remote_user_id: None,
                remote_username: None,
                auth_state: "ready".into(),
                enabled: true,
                has_token: true,
                last_tested_at: None,
                last_success_at: None,
                last_error_code: None,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();
        service
            .secrets
            .set(&token_account("commit-test"), "test-token")
            .unwrap();
        service.create_comment(ReviewCommentInput { anchor: None,
            connection_id: "commit-test".into(), project_id: "52".into(), merge_request_iid: "1".into(), body: "commit feedback".into(),
            parent_discussion_id: None, commit_sha: Some("b".repeat(40)), draft: Some(draft),
            position: Some(json!({"position_type":"text","base_sha":"a".repeat(40),"start_sha":"a".repeat(40),"head_sha":"b".repeat(40),"old_path":"file.rs","new_path":"file.rs","old_line":null,"new_line":2})),
        }).await.unwrap();
        server.await.unwrap();
    }
}

#[tokio::test]
async fn deletes_merge_request_through_the_documented_endpoint() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = vec![0_u8; 4096];
        let size = stream.read(&mut request).await.unwrap();
        let request = String::from_utf8_lossy(&request[..size]);
        assert!(request.starts_with("DELETE /api/v4/projects/52/merge_requests/9 "));
        assert!(request
            .to_ascii_lowercase()
            .contains("private-token: test-token"));
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
    });
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    service
        .db
        .gitlab_connection_upsert(&Connection {
            id: "delete-test".into(),
            display_name: "Delete test".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        })
        .unwrap();
    service
        .secrets
        .set(&token_account("delete-test"), "test-token")
        .unwrap();

    service
        .delete_merge_request("delete-test", 52, 9)
        .await
        .unwrap();
    server.await.unwrap();
}

#[tokio::test]
async fn creates_merge_request_approval_rule_with_documented_payload() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for step in 0..4 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = vec![0_u8; 8192];
            let size = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..size]);
            let (status, body) = match step {
                0 => {
                    assert!(request
                        .starts_with("POST /api/v4/projects/52/merge_requests/1/approval_rules "));
                    assert!(request.contains("\"name\":\"Parity rule\""));
                    assert!(request.contains("\"approvals_required\":2"));
                    assert!(request.contains("\"user_ids\":[14]"));
                    (
                        "201 Created",
                        r#"{"id":91,"name":"Parity rule","rule_type":"regular","approvals_required":2}"#,
                    )
                }
                1 => {
                    assert!(request.starts_with("GET /api/v4/user "));
                    (
                        "200 OK",
                        r#"{"id":14,"name":"Review User","username":"reviewer","state":"active","avatar_url":null,"web_url":"http://gitlab.test/reviewer"}"#,
                    )
                }
                2 => {
                    assert!(
                        request.starts_with("GET /api/v4/projects/52/merge_requests/1/approvals ")
                    );
                    (
                        "200 OK",
                        r#"{"approved":false,"approvals_required":2,"approvals_left":2,"approved_by":[]}"#,
                    )
                }
                _ => {
                    assert!(request
                        .starts_with("GET /api/v4/projects/52/merge_requests/1/approval_state "));
                    (
                        "200 OK",
                        r#"{"rules":[{"id":91,"name":"Parity rule","rule_type":"regular","approvals_required":2,"users":[],"groups":[]}]}"#,
                    )
                }
            };
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        }
    });
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    service
        .db
        .gitlab_connection_upsert(&Connection {
            id: "approval-rule-test".into(),
            display_name: "Approval rule test".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: Some("14".into()),
            remote_username: Some("reviewer".into()),
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        })
        .unwrap();
    service
        .secrets
        .set(&token_account("approval-rule-test"), "test-token")
        .unwrap();

    let state = service
        .create_approval_rule(&ReviewApprovalRuleInput {
            connection_id: "approval-rule-test".into(),
            project_id: "52".into(),
            merge_request_iid: "1".into(),
            rule_id: None,
            name: "Parity rule".into(),
            approvals_required: 2,
            user_ids: vec!["14".into()],
            group_ids: vec![],
            remove_hidden_groups: None,
        })
        .await
        .unwrap();
    assert!(state.rules_supported);
    assert_eq!(state.rules.as_array().unwrap().len(), 1);
    server.await.unwrap();
}

#[tokio::test]
async fn downloads_job_artifacts_to_the_authorized_destination() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = vec![0_u8; 4096];
        let size = stream.read(&mut request).await.unwrap();
        let request = String::from_utf8_lossy(&request[..size]);
        assert!(request.starts_with("GET /api/v4/projects/52/jobs/9/artifacts "));
        assert!(request
            .to_ascii_lowercase()
            .contains("private-token: test-token"));
        let body = b"PK\x03\x04test-artifact";
        stream
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        stream.write_all(body).await.unwrap();
    });
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    service
        .db
        .gitlab_connection_upsert(&Connection {
            id: "artifact-test".into(),
            display_name: "Artifact test".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: None,
            remote_username: None,
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        })
        .unwrap();
    service
        .secrets
        .set(&token_account("artifact-test"), "test-token")
        .unwrap();
    let destination = cache.path().join("artifacts.zip");
    service
        .download_job_artifacts(ReviewArtifactDownloadInput {
            connection_id: "artifact-test".into(),
            project_id: "52".into(),
            job_id: "9".into(),
            destination: destination.to_string_lossy().into_owned(),
        })
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(
        std::fs::read(destination).unwrap(),
        b"PK\x03\x04test-artifact"
    );
}

#[test]
fn web_panel_accepts_saved_connections_without_exporting_api_tokens() {
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets.clone(), cache.path()).unwrap();
    for (id, token) in [
        ("web-preview", None),
        ("token-preview", Some("native-token".to_owned())),
    ] {
        let saved = service
            .save_connection(ConnectionInput {
                id: Some(id.into()),
                display_name: "GitLab".into(),
                base_url: "https://gitlab.example.com".into(),
                use_web_session: token.is_none(),
                token,
                enabled: Some(true),
            })
            .unwrap();
        let connection = service.web_panel_connection(&saved.id).unwrap();
        assert_eq!(connection.auth_state, "unverified");
        assert_eq!(connection.has_token, id == "token-preview");
    }
    assert_eq!(
        secrets
            .get(&token_account("token-preview"))
            .unwrap()
            .as_ref()
            .map(|value| value.as_str()),
        Some("native-token")
    );
}

#[tokio::test]
async fn browser_navigation_does_not_require_the_api_keychain() {
    struct NoKeychain;
    impl SecretStore for NoKeychain {
        fn get(&self, _: &str) -> AppResult<Option<zeroize::Zeroizing<String>>> {
            Err(AppError::Keyring(keyring::Error::NoStorageAccess(
                Box::new(std::io::Error::other("no keychain")),
            )))
        }
        fn set(&self, _: &str, _: &str) -> AppResult<()> {
            panic!("website navigation must not write credentials")
        }
        fn delete(&self, _: &str) -> AppResult<()> {
            panic!("website navigation must not delete credentials")
        }
    }
    let (mut service, _directory, saved) = repository_commit_fixture();
    service.secrets = Arc::new(NoKeychain);
    let browser = service.web_panel_connection(&saved.id).unwrap();
    assert_eq!(browser.base_url, saved.base_url);
    assert!(matches!(
        service.web_panel_connection("missing"),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        service.get_connection(&saved.id),
        Err(AppError::Keyring(_))
    ));
    assert!(matches!(
        service.start_web_login(&saved.id).await,
        Err(AppError::Keyring(_))
    ));
}

#[test]
fn switching_to_web_login_removes_the_access_token() {
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets.clone(), cache.path()).unwrap();
    let connection = service
        .save_connection(ConnectionInput {
            id: Some("web-login-test".into()),
            display_name: "Web login test".into(),
            base_url: "https://gitlab.example.com".into(),
            token: Some("test-token".into()),
            use_web_session: false,
            enabled: Some(true),
        })
        .unwrap();
    assert!(connection.has_token);

    let connection = service
        .save_connection(ConnectionInput {
            id: Some("web-login-test".into()),
            display_name: "Web login test".into(),
            base_url: "https://gitlab.example.com".into(),
            token: None,
            use_web_session: true,
            enabled: Some(true),
        })
        .unwrap();

    assert!(!connection.has_token);
    assert_eq!(connection.auth_state, "unverified");
    assert!(secrets
        .get(&token_account("web-login-test"))
        .unwrap()
        .is_none());
}

fn watch_rule(scope_kind: &str, remote_scope_id: Option<&str>) -> ReviewWatchRule {
    ReviewWatchRule {
        id: format!("test:{scope_kind}"),
        connection_id: "test".into(),
        scope_kind: scope_kind.into(),
        remote_scope_id: remote_scope_id.map(str::to_owned),
        scope_label: None,
        enabled: true,
        baseline_state: "active".into(),
        created_at: String::new(),
        updated_at: String::new(),
    }
}

#[test]
fn builds_all_accessible_and_project_notification_queries() {
    assert_eq!(
        notification_poll_path(&watch_rule("all_accessible", None), 2, None).unwrap(),
        "merge_requests?scope=all&state=opened&order_by=updated_at&sort=desc&per_page=100&page=2"
    );
    assert_eq!(
        notification_poll_path(&watch_rule("project", Some("42")), 3, None).unwrap(),
        "projects/42/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=100&page=3"
    );
    assert!(notification_poll_path(&watch_rule("project", None), 1, None).is_err());
}

#[test]
fn builds_incremental_all_state_merge_request_query() {
    assert_eq!(
        merge_request_list_path(1, Some("2026-08-26T08:30:00+08:00")),
        "merge_requests?scope=all&state=all&updated_after=2026-08-26T08%3A30%3A00%2B08%3A00&order_by=updated_at&sort=asc&per_page=100&page=1"
    );
    assert_eq!(
        normalize_gitlab_timestamp("2026-08-26 08:30:00"),
        "2026-08-26T08:29:58Z"
    );
    assert_eq!(
        normalize_gitlab_timestamp("2026-08-26T08:30:00+08:00"),
        "2026-08-26T08:29:58+08:00"
    );
    assert_eq!(
        recent_merge_request_sync_floor(
            DateTime::parse_from_rfc3339("2026-08-26T08:30:00Z")
                .unwrap()
                .with_timezone(&Utc)
        ),
        "2026-08-12T08:30:00Z"
    );
}

#[test]
fn builds_explicit_filtered_merge_request_query_without_an_internal_page_cap() {
    let query = ReviewMergeRequestQuery {
        state: Some("opened".into()),
        draft: Some(false),
        scope: Some("reviews_for_me".into()),
        search: Some("runtime".into()),
        search_in: Some(vec!["title".into(), "description".into()]),
        author_username: Some("reviewer".into()),
        labels: Some(vec!["backend".into(), "priority::high".into()]),
        target_branch: Some("master".into()),
        order_by: Some("updated_at".into()),
        sort: Some("desc".into()),
        page: Some(27),
        per_page: Some(100),
        ..Default::default()
    };
    let path = explicit_merge_request_list_path(&query).unwrap();
    assert!(path.starts_with("merge_requests?"));
    assert!(path.contains("state=opened"));
    assert!(path.contains("draft=false"));
    assert!(path.contains("scope=reviews_for_me"));
    assert!(path.contains("search=runtime"));
    assert!(path.contains("in=title%2Cdescription"));
    assert!(path.contains("author_username=reviewer"));
    assert!(path.contains("labels=backend%2Cpriority%3A%3Ahigh"));
    assert!(path.contains("target_branch=master"));
    assert!(path.contains("page=27"));
    assert!(path.contains("per_page=100"));
}

#[test]
fn extracts_only_valid_outbox_markers() {
    let id = Uuid::now_v7().to_string();
    assert_eq!(
        outbox_marker_id(&format!("comment\n\n<!-- miaogit-comment:{id} -->")),
        Some(id)
    );
    assert_eq!(
        outbox_marker_id("<!-- miaogit-comment:not-a-uuid -->"),
        None
    );
    assert_eq!(outbox_marker_id("ordinary comment"), None);
}

#[test]
fn normalizes_instance_paths_without_credentials() {
    let (base, api, origin) = normalize_instance_url("https://gitlab.example.test/root/").unwrap();
    assert_eq!(base, "https://gitlab.example.test/root");
    assert_eq!(api, "https://gitlab.example.test/root/api/v4/");
    assert_eq!(origin, "https://gitlab.example.test");
    assert!(normalize_instance_url("http://gitlab.example.test").is_err());
    assert!(normalize_instance_url("https://token@gitlab.example.test").is_err());
}

#[test]
fn parses_nul_delimited_renames() {
    let files = parse_name_status(b"M\0src/main.rs\0R100\0old.rs\0new.rs\0").unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(files[1].old_path, "old.rs");
    assert_eq!(files[1].new_path, "new.rs");
}

#[test]
fn raw_metadata_review_identity_follows_gitlab_file_content() {
    let key = |old_mode: &str, new_mode: &str, old: char, new: char, status: &str, paths: &str| {
        let raw = format!(
            ":{old_mode} {new_mode} {} {} {status}\0{paths}\0",
            old.to_string().repeat(40),
            new.to_string().repeat(40)
        );
        parse_name_status(raw.as_bytes())
            .unwrap()
            .remove(0)
            .review_key
            .unwrap()
    };
    let before = key("100644", "100644", 'a', 'b', "M", "a");
    assert_eq!(
        before,
        key("100644", "100755", 'c', 'b', "M", "a"),
        "baseline and mode changes preserve GitLab's content identity"
    );
    assert_ne!(before, key("100644", "100644", 'a', 'c', "M", "a"));
    assert_ne!(before, key("100644", "100644", 'a', 'b', "R100", "old\0a"));
    assert_ne!(before, key("000000", "100644", '0', 'b', "A", "a"));
    assert_ne!(
        key("100644", "000000", 'a', '0', "D", "a"),
        key("100644", "000000", 'b', '0', "D", "a"),
        "deletions follow the deleted content"
    );
}

#[test]
fn applies_numstat_counts_for_regular_renamed_and_binary_files() {
    let mut files =
        parse_name_status(b"M\0src/main.rs\0R100\0old.rs\0new.rs\0M\0assets/photo.png\0").unwrap();
    apply_numstat(
        &mut files,
        b"8\t27\tsrc/main.rs\0\
          55\t36\t\0old.rs\0new.rs\0\
          -\t-\tassets/photo.png\0",
    )
    .unwrap();

    assert_eq!(
        (files[0].additions, files[0].deletions),
        (Some(8), Some(27))
    );
    assert_eq!(
        (files[1].additions, files[1].deletions),
        (Some(55), Some(36))
    );
    assert!(files[2].binary);
    assert_eq!((files[2].additions, files[2].deletions), (None, None));
}

#[test]
fn detects_only_supported_raster_preview_formats() {
    assert_eq!(
        supported_image_media_type(b"\x89PNG\r\n\x1a\nrest"),
        Some("image/png")
    );
    assert_eq!(
        supported_image_media_type(b"\xff\xd8\xffrest"),
        Some("image/jpeg")
    );
    assert_eq!(supported_image_media_type(b"GIF89arest"), Some("image/gif"));
    assert_eq!(
        supported_image_media_type(b"RIFF\x00\x00\x00\x00WEBPrest"),
        Some("image/webp")
    );
    assert_eq!(supported_image_media_type(b"<svg onload='alert(1)'>"), None);
    assert_eq!(supported_image_media_type(b"plain text"), None);
}

#[test]
fn rejects_inline_comments_pinned_to_an_old_version() {
    let current = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    let mut stale = serde_json::json!({
        "position_type": "text",
        "base_sha": "a".repeat(40), "start_sha": "a".repeat(40),
        "head_sha": "c".repeat(40), "old_path": "src/main.rs",
        "new_path": "src/main.rs", "new_line": 10
    });
    assert!(prepare_comment_position(&mut stale, Some(&current)).is_err());
}

#[test]
fn accepts_inline_comments_on_unchanged_lines_with_both_coordinates() {
    let current = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    let mut position = serde_json::json!({
        "position_type": "text",
        "base_sha": current.base_sha,
        "start_sha": current.start_sha,
        "head_sha": current.head_sha,
        "old_path": "doc/role_related_permissions.md",
        "new_path": "doc/role_related_permissions.md",
        "old_line": 37,
        "new_line": 33
    });

    assert!(prepare_comment_position(&mut position, Some(&current)).is_ok());
}

#[test]
fn prepares_old_side_and_multiline_comment_positions() {
    let current = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    let mut old = serde_json::json!({
        "position_type": "text",
        "base_sha": current.base_sha,
        "start_sha": current.start_sha,
        "head_sha": current.head_sha,
        "old_path": "src/main.rs",
        "new_path": "src/main.rs",
        "old_line": 8
    });
    assert!(prepare_comment_position(&mut old, Some(&current)).is_ok());

    let mut range = serde_json::json!({
        "position_type": "text",
        "base_sha": current.base_sha,
        "start_sha": current.start_sha,
        "head_sha": current.head_sha,
        "old_path": "src/main.rs",
        "new_path": "src/main.rs",
        "new_line": 12,
        "line_range": {
            "start": { "type": "new", "new_line": 10 },
            "end": { "type": "new", "new_line": 12 }
        }
    });
    prepare_comment_position(&mut range, Some(&current)).unwrap();
    assert_eq!(
        range["line_range"]["start"]["line_code"],
        Value::String(diff_line_code("src/main.rs", None, Some(10)))
    );
    assert_eq!(
        range["line_range"]["end"]["line_code"],
        Value::String(diff_line_code("src/main.rs", None, Some(12)))
    );
}

#[test]
fn normalizes_legacy_null_comment_coordinates_for_both_sides_and_ranges() {
    let refs = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    for side in ["old", "new"] {
        for multiline in [false, true] {
            let coordinate = format!("{side}_line");
            let absent = if side == "old" {
                "new_line"
            } else {
                "old_line"
            };
            let point = |line| {
                let mut value = json!({"type":side, "old_line":null, "new_line":null});
                value[&coordinate] = json!(line);
                value
            };
            let mut position = json!({
                "position_type":"text", "base_sha":refs.base_sha, "start_sha":refs.start_sha,
                "head_sha":refs.head_sha, "old_path":"docker/pg-redis-async.yml",
                "new_path":"docker/pg-redis-async.yml", "old_line":null, "new_line":null,
            });
            position[&coordinate] = json!(3);
            if multiline {
                position["line_range"] = json!({"start":point(2), "end":point(3)});
            }
            prepare_comment_position(&mut position, Some(&refs)).unwrap();
            assert_eq!(position[&coordinate], 3);
            assert!(position.get(absent).is_none());
            if multiline {
                for (boundary, line) in [("start", 2), ("end", 3)] {
                    let point = &position["line_range"][boundary];
                    assert!(point.get(absent).is_none());
                    assert_eq!(point[&coordinate], line);
                    assert_eq!(
                        point["line_code"],
                        diff_line_code(
                            "docker/pg-redis-async.yml",
                            (side == "old").then_some(line),
                            (side == "new").then_some(line),
                        )
                    );
                }
            }
        }
    }
}

#[test]
fn null_normalization_does_not_accept_missing_or_invalid_comment_lines() {
    let refs = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    let template = json!({
        "position_type":"text", "base_sha":refs.base_sha, "start_sha":refs.start_sha,
        "head_sha":refs.head_sha, "old_path":"file.rs", "new_path":"file.rs",
        "old_line":null, "new_line":null,
    });
    assert!(prepare_comment_position(&mut template.clone(), Some(&refs)).is_err());
    for invalid in [json!(0), json!(-1), json!(1.5), json!("3"), json!(true)] {
        let mut position = template.clone();
        position["new_line"] = invalid.clone();
        assert!(prepare_comment_position(&mut position, Some(&refs)).is_err());
        let mut range = template.clone();
        range["new_line"] = json!(3);
        range["line_range"] = json!({
            "start":{"type":"new","old_line":null,"new_line":invalid},
            "end":{"type":"new","old_line":null,"new_line":3},
        });
        assert!(prepare_comment_position(&mut range, Some(&refs)).is_err());
    }
}

#[test]
fn validates_requested_diff_context() {
    assert_eq!(validate_diff_context_lines(None).unwrap(), 3);
    assert_eq!(validate_diff_context_lines(Some(23)).unwrap(), 23);
    assert!(validate_diff_context_lines(Some(MAX_DIFF_CONTEXT_LINES + 1)).is_err());
}

#[test]
fn validates_and_deduplicates_assignee_ids() {
    assert_eq!(validated_assignee_ids(&[]).unwrap(), Vec::<i64>::new());
    assert_eq!(
        validated_assignee_ids(&["2".into(), "14".into(), "2".into()]).unwrap(),
        vec![2, 14]
    );
    assert!(validated_assignee_ids(&["0".into()]).is_err());
    assert!(validated_assignee_ids(&["not-an-id".into()]).is_err());
    assert!(validated_assignee_ids(&vec!["1".into(); 101]).is_err());
}

#[test]
fn restricts_avatar_fetches_to_the_instance_and_gravatar() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test".into(),
        api_base_url: "https://gitlab.example.test/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: true,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let (_, authenticated) = validated_avatar_url(
        &connection,
        "https://gitlab.example.test/uploads/avatar.png",
    )
    .unwrap();
    assert!(authenticated);
    let (_, authenticated) = validated_avatar_url(
        &connection,
        "https://secure.gravatar.com/avatar/digest?s=80",
    )
    .unwrap();
    assert!(!authenticated);
    assert!(validated_avatar_url(&connection, "http://gitlab.example.test/avatar.png").is_err());
    assert!(validated_avatar_url(&connection, "https://127.0.0.1/avatar.png").is_err());
    assert!(
        validated_avatar_url(&connection, "https://gitlab.example.test.evil/avatar.png").is_err()
    );
}

#[test]
fn comment_digest_covers_context_and_canonicalizes_position_keys() {
    let refs = DiffRefs {
        base_sha: "a".repeat(40),
        start_sha: "a".repeat(40),
        head_sha: "b".repeat(40),
    };
    let first_position: Value =
        serde_json::from_str(r#"{"new_path":"src/main.rs","new_line":28,"position_type":"text"}"#)
            .unwrap();
    let reordered_position: Value =
        serde_json::from_str(r#"{"position_type":"text","new_line":28,"new_path":"src/main.rs"}"#)
            .unwrap();
    let first = comment_content_digest(
        "connection-1",
        42,
        7,
        None,
        "Please update this call.",
        Some(&first_position),
        Some(&refs),
    )
    .unwrap();
    let reordered = comment_content_digest(
        "connection-1",
        42,
        7,
        None,
        "Please update this call.",
        Some(&reordered_position),
        Some(&refs),
    )
    .unwrap();
    let reply = comment_content_digest(
        "connection-1",
        42,
        7,
        Some("discussion-1"),
        "Please update this call.",
        Some(&first_position),
        Some(&refs),
    )
    .unwrap();

    assert_eq!(first, reordered);
    assert_ne!(first, reply);
}

#[test]
fn gitlab_status_errors_include_redacted_remote_detail() {
    let detail = redact_gitlab_error_detail(
        r#"{"message":"token glpat-secret cannot comment"}"#,
        "glpat-secret",
    );
    let error = status_error(StatusCode::FORBIDDEN, Some(&detail)).to_string();
    assert!(error.contains("GitLab token lacks the required permission (403)"));
    assert!(error.contains("[REDACTED] cannot comment"));
    assert!(!error.contains("glpat-secret"));
}

#[test]
fn web_session_auth_failures_refresh_without_misclassifying_missing_resources() {
    assert!(web_session_status_may_need_refresh(
        StatusCode::UNAUTHORIZED
    ));
    assert!(web_session_status_may_need_refresh(StatusCode::FORBIDDEN));
    assert!(!web_session_status_may_need_refresh(StatusCode::NOT_FOUND));

    let forbidden = status_error_for_auth(
        StatusCode::FORBIDDEN,
        Some(r#"{"message":"insufficient access"}"#),
        true,
    )
    .to_string();
    assert!(forbidden.contains("web session lacks permission"));
    assert!(!forbidden.contains("expired"));

    let missing = status_error_for_auth(
        StatusCode::NOT_FOUND,
        Some(r#"{"message":"404 Project Not Found"}"#),
        true,
    )
    .to_string();
    assert!(missing.contains("resource was not found or is not visible"));
    assert!(!missing.contains("expired"));
}

#[test]
fn web_session_writes_use_csrf_tokens_from_gitlab_pages() {
    assert!(!request_method_requires_csrf(&Method::GET));
    assert!(!request_method_requires_csrf(&Method::HEAD));
    assert!(request_method_requires_csrf(&Method::POST));
    assert!(request_method_requires_csrf(&Method::PUT));
    assert!(request_method_requires_csrf(&Method::DELETE));

    assert_eq!(
        gitlab_csrf_token_from_html(
            r#"<html><head><meta name="csrf-token" content="masked/token+="></head></html>"#,
        ),
        Some("masked/token+=".into())
    );
    assert_eq!(
        gitlab_csrf_token_from_html(
            r#"<meta CONTENT='second-token' data-extra='x' NAME='csrf-token'>"#,
        ),
        Some("second-token".into())
    );
    assert_eq!(
        gitlab_csrf_token_from_html(r#"<meta name="description" content="csrf-token">"#),
        None
    );
}

#[test]
fn repository_authentication_and_fetch_errors() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test/root".into(),
        api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: false,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let web = GitLabAuthentication::WebSession(Zeroizing::new("session-secret".into()));
    let token = GitLabAuthentication::Token(Zeroizing::new("token-secret".into()));

    assert_eq!(
        web.git_repository_transport(),
        GitRepositoryTransport::SystemSsh
    );
    assert!(web.git_http_extra_header().is_none());
    assert_eq!(
        token.git_repository_transport(),
        GitRepositoryTransport::TokenHttps
    );
    assert!(token
        .git_http_extra_header()
        .is_some_and(|header| header.starts_with("Authorization: Basic ")));
    assert!(
        validate_ssh_repository_url(&connection, "git@gitlab.example.test:team/miaogit.git")
            .is_ok()
    );
    assert!(validate_ssh_repository_url(
        &connection,
        "ssh://git@gitlab.example.test:2222/team/miaogit.git"
    )
    .is_ok());
    assert!(
        validate_ssh_repository_url(&connection, "git@evil.example.test:team/miaogit.git").is_err()
    );

    let error = git_operation_error(
        &connection,
        GitRepositoryTransport::SystemSsh,
        &["fetch"],
        128,
        b"Permission denied (publickey): session-secret",
        "session-secret",
    )
    .to_string();
    assert!(error.contains("Configure an SSH key for git@gitlab.example.test"));
    assert!(error.contains("token-authenticated GitLab connection"));
    assert!(error.contains("read_repository"));
    assert!(error.contains("Permission denied (publickey): [REDACTED]"));
    assert!(!error.contains("session-secret"));

    for (stderr, expected, permission_error) in [
        (
            "fatal: unable to access 'https://gitlab.example.test/team/miaogit.git/': LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to gitlab.example.test:443",
            "HTTPS connection",
            false,
        ),
        (
            "fatal: unable to access repository: SSL_connect: certificate verify failed",
            "could not verify the HTTPS certificate",
            false,
        ),
        (
            "remote: HTTP Basic: Access denied\nfatal: Authentication failed",
            "read_repository",
            true,
        ),
        (
            "fatal: couldn't find remote ref refs/merge-requests/7/head",
            "Git could not fetch this repository over HTTPS",
            false,
        ),
    ] {
        let error = git_operation_error(
            &connection,
            GitRepositoryTransport::TokenHttps,
            &["fetch"],
            128,
            format!("{stderr}: token-secret").as_bytes(),
            "token-secret",
        )
        .to_string();
        assert!(error.contains(expected), "{error}");
        assert_eq!(error.contains("read_repository"), permission_error, "{error}");
        assert!(error.contains("[REDACTED]"));
        assert!(!error.contains("token-secret"));
    }
}

#[test]
fn approval_state_identifies_the_authenticated_user() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test".into(),
        api_base_url: "https://gitlab.example.test/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: Some("9".into()),
        remote_username: Some("reviewer".into()),
        auth_state: "ready".into(),
        enabled: true,
        has_token: true,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let state = approval_state_from_value(
        &connection,
        &json!({
            "approved": true,
            "approvals_required": 1,
            "approvals_left": 0,
            "approved_by": [{"approved_at":"2026-08-25T10:00:00Z","user":{"id":9,"name":"Review User","username":"reviewer","avatar_url":"https://gitlab.example/avatar.png"}}]
        }),
    );

    assert!(state.approved);
    assert!(state.user_has_approved);
    assert_eq!(state.approved_by[0].id, "9");
    assert_eq!(state.approved_by[0].username, "reviewer");
}

#[test]
fn parses_same_instance_merge_request_references() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test/root".into(),
        api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: true,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    assert_eq!(
        parse_merge_request_reference(&connection, "team/miaogit!42").unwrap(),
        ("team/miaogit".into(), 42)
    );
    assert_eq!(
        parse_merge_request_reference(
            &connection,
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7"
        )
        .unwrap(),
        ("team/miaogit".into(), 7)
    );
    assert_eq!(
        parse_merge_request_reference(
            &connection,
            "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=19#file"
        )
        .unwrap(),
        ("team/miaogit".into(), 7)
    );
    assert!(parse_merge_request_reference(
        &connection,
        "https://evil.example/team/miaogit/-/merge_requests/7"
    )
    .is_err());
}

#[test]
fn isolates_and_validates_embedded_gitlab_page_labels() {
    assert_eq!(
        web_panel_label("connection-1", "page-2"),
        "gitlab-panel-connection-1--page-2"
    );
    assert!(validate_web_page_id("main").is_ok());
    assert!(validate_web_page_id("page-019f_test").is_ok());
    assert!(validate_web_page_id("").is_err());
    assert!(validate_web_page_id("../main").is_err());
    assert!(validate_web_page_id(&"a".repeat(97)).is_err());
}

#[test]
fn embedded_gitlab_script_opens_shift_clicks_in_new_pages() {
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("event.shiftKey"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window.open(url.href, '_blank')"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window.location.assign(url.href)"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("event.metaKey || event.ctrlKey"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("__miaogit_gitlab_page_shortcut="));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("window !== window.top"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("current.origin !== base.origin"));
    assert!(GITLAB_DIFF_NAVIGATION_SCRIPT.contains("current.pathname.startsWith(`${basePath}/`)"));
}

#[test]
fn recognizes_only_numbered_gitlab_page_shortcuts() {
    let first =
        Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=1")
            .unwrap();
    assert_eq!(gitlab_web_page_shortcut(&first), Some(1));
    let ninth =
        Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=9")
            .unwrap();
    assert_eq!(gitlab_web_page_shortcut(&ninth), Some(9));
    let zero =
        Url::parse("https://gitlab.example.test/team/miaogit#__miaogit_gitlab_page_shortcut=0")
            .unwrap();
    assert_eq!(gitlab_web_page_shortcut(&zero), None);
    let ordinary = Url::parse("https://gitlab.example.test/team/miaogit#notes").unwrap();
    assert_eq!(gitlab_web_page_shortcut(&ordinary), None);
}

#[test]
fn accepts_http_web_panel_reports_only_for_the_current_top_level_page() {
    let report = |location: &str| {
        let mut target = Url::parse(location)
            .unwrap_or_else(|_| Url::parse("https://gitlab.example.test/root/").unwrap());
        let encoded = url::form_urlencoded::byte_serialize(location.as_bytes()).collect::<String>();
        target.set_fragment(Some(&format!("__miaogit_gitlab_location={encoded}")));
        target
    };
    for location in [
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44&search=%E4%B8%AD+en#file-2",
        "https://docs.example.test/guide?page=2#usage",
        "http://localhost:8080/app/route?q=test#section",
        "https://gitlab.example.test/outside-saved-base/",
    ] {
        let current = Url::parse(location).unwrap();
        let marker = report(location);
        assert!(is_web_panel_location_report(&marker));
        assert_eq!(web_panel_reported_location(&marker, &current), Some(current));
        assert!(!valid_web_panel_location(&marker));
    }
    let current = Url::parse("https://docs.example.test/guide?page=2#usage").unwrap();
    let marker = report(current.as_str());
    for invalid in [
        "https://user:secret@gitlab.example.test/root/",
        "http://tauri.localhost/",
        "https://ipc.localhost/",
        "javascript:alert(1)",
        "data:text/html,hello",
        "file:///tmp/test.html",
        "not a url",
    ] {
        assert!(web_panel_reported_location(&report(invalid), &current).is_none());
    }
    let mut outside = marker.clone();
    outside.set_host(Some("evil.example")).unwrap();
    assert!(web_panel_reported_location(&outside, &current).is_none());
    assert!(web_panel_reported_location(
        &marker,
        &Url::parse("https://gitlab.example.test/root/").unwrap(),
    )
    .is_none());
    let mut forged_hash = current.clone();
    forged_hash.set_fragment(Some("forged"));
    assert!(web_panel_reported_location(&report(forged_hash.as_str()), &current).is_none());
    let mut ambiguous = marker;
    ambiguous.set_fragment(Some("__miaogit_gitlab_location=https%3A%2F%2Fdocs.example.test%2Fguide%3Fpage%3D2%23usage&extra=1"));
    assert!(web_panel_reported_location(&ambiguous, &current).is_none());
}

#[test]
fn gitlab_detection_reports_require_exact_native_page_and_same_origin_https_base() {
    let current =
        Url::parse("https://code.example.test/gitlab/group/project/-/merge_requests/8#note_1")
            .unwrap();
    let carrier = |page: &Url, url: &str, base: &str| {
        let mut target = page.clone();
        let payload = json!({ "url": url, "baseUrl": base }).to_string();
        let fragment = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("__miaogit_gitlab_detected", &payload)
            .finish();
        target.set_fragment(Some(&fragment));
        target
    };
    let valid = carrier(
        &current,
        current.as_str(),
        "https://code.example.test/gitlab/",
    );
    assert_eq!(
        validated_gitlab_detection(&valid, &current)
            .unwrap()
            .as_str(),
        "https://code.example.test/gitlab/"
    );
    assert!(!valid_web_panel_location(&valid));
    for base in [
        "http://code.example.test/gitlab/",
        "https://other.example.test/gitlab/",
        "https://user:private@code.example.test/gitlab/",
        "https://code.example.test/not-gitlab/",
        "https://code.example.test/gitlab/?extra=1",
        "https://code.example.test/gitlab/#fragment",
    ] {
        assert!(
            validated_gitlab_detection(&carrier(&current, current.as_str(), base), &current)
                .is_none(),
            "{base}"
        );
    }
    let other = Url::parse("https://code.example.test/gitlab/another").unwrap();
    assert!(validated_gitlab_detection(&valid, &other).is_none());
    assert!(validated_gitlab_detection(
        &carrier(
            &other,
            current.as_str(),
            "https://code.example.test/gitlab/"
        ),
        &current
    )
    .is_none());
    let sibling_prefix = Url::parse("https://code.example.test/gitlab-other/project").unwrap();
    assert!(validated_gitlab_detection(
        &carrier(
            &sibling_prefix,
            sibling_prefix.as_str(),
            "https://code.example.test/gitlab"
        ),
        &sibling_prefix
    )
    .is_none());
    let reserved = Url::parse("https://tauri.localhost/").unwrap();
    assert!(validated_gitlab_detection(
        &carrier(&reserved, reserved.as_str(), reserved.as_str()),
        &reserved
    )
    .is_none());
}

#[test]
fn discovered_gitlab_sites_preserve_browser_profiles_existing_auth_and_cache_isolation() {
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db.clone(), secrets.clone(), cache.path()).unwrap();
    let site_a_lock = service.web_session_load_lock("browser-a");
    let site_b_lock = service.web_session_load_lock("browser-b");
    let _site_a_loading = site_a_lock.try_lock().unwrap();
    assert!(
        site_b_lock.try_lock().is_ok(),
        "credential refresh must not serialize unrelated sites"
    );
    for (id, base, token) in [
        ("browser-a", "https://original.example.test", None),
        ("browser-b", "https://second.example.test", None),
        (
            "saved-token",
            "https://token.example.test",
            Some("synthetic-native-token"),
        ),
    ] {
        service
            .save_connection(ConnectionInput {
                id: Some(id.into()),
                display_name: id.into(),
                base_url: base.into(),
                use_web_session: token.is_none(),
                token: token.map(str::to_owned),
                enabled: Some(true),
            })
            .unwrap();
    }
    db.gitlab_web_panel_url_set("browser-a", "main", "https://code.example.test/gitlab/")
        .unwrap();
    service.web_session_auth_cache.lock().insert(
        "browser-a".into(),
        Zeroizing::new("synthetic-cookie".into()),
    );
    service
        .web_session_csrf_cache
        .lock()
        .insert("browser-a".into(), Zeroizing::new("synthetic-csrf".into()));
    let base = Url::parse("https://code.example.test/gitlab/").unwrap();
    let site = service
        .confirm_detected_site(&base, "browser-a", "browser-a")
        .unwrap();
    assert_eq!(
        site.id,
        discovered_gitlab_site_id("https://code.example.test/gitlab")
    );
    assert!(!site.enabled);
    assert!(!site.has_token);
    assert!(web_session_source_signed_out(
        &site,
        &Url::parse("https://code.example.test/gitlab/users/sign_in").unwrap()
    ));
    assert!(!web_session_source_signed_out(
        &site,
        &Url::parse("https://original.example.test/users/sign_in").unwrap()
    ));
    assert_eq!(
        db.gitlab_web_session_store_id(&site.id).unwrap(),
        "browser-a"
    );
    assert_eq!(
        db.gitlab_web_panel_url("browser-a", "main")
            .unwrap()
            .as_deref(),
        Some("https://code.example.test/gitlab/")
    );
    let duplicate = service
        .confirm_detected_site(&base, "browser-b", "browser-b")
        .unwrap();
    assert_eq!(site.id, duplicate.id);
    assert_eq!(
        db.gitlab_web_session_store_id(&site.id).unwrap(),
        "browser-a",
        "anonymous discovery in another profile must not replace existing auth"
    );
    let token_site = service
        .confirm_detected_site(
            &Url::parse("https://token.example.test/").unwrap(),
            "browser-a",
            "browser-a",
        )
        .unwrap();
    assert_eq!(token_site.id, "saved-token");
    assert_eq!(
        db.gitlab_web_session_store_id("saved-token").unwrap(),
        "saved-token"
    );
    assert!(service.get_connection("saved-token").unwrap().has_token);
    assert!(service
        .web_session_auth_cache
        .lock()
        .contains_key("browser-a"));
    assert!(service
        .web_session_csrf_cache
        .lock()
        .contains_key("browser-a"));
    assert!(!service.web_session_auth_cache.lock().contains_key(&site.id));
}

#[test]
fn chooses_longest_gitlab_base_path_without_cross_site_diff_bypasses() {
    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    for (id, base) in [
        ("root-site", "https://code.example.test"),
        ("nested-site", "https://code.example.test/gitlab"),
    ] {
        service
            .save_connection(ConnectionInput {
                id: Some(id.into()),
                display_name: id.into(),
                base_url: base.into(),
                use_web_session: true,
                token: None,
                enabled: Some(true),
            })
            .unwrap();
    }
    let nested =
        Url::parse("https://code.example.test/gitlab/team/app/-/merge_requests/7/diffs").unwrap();
    assert_eq!(service.site_for_url(&nested).unwrap().id, "nested-site");
    let other_prefix =
        Url::parse("https://code.example.test/gitlab-other/team/app/-/merge_requests/7/diffs")
            .unwrap();
    assert_eq!(service.site_for_url(&other_prefix).unwrap().id, "root-site");
    let foreign =
        Url::parse("https://other.example.test/gitlab/team/app/-/merge_requests/7/diffs").unwrap();
    assert!(service.site_for_url(&foreign).is_none());
    let site = service.site_for_url(&nested).unwrap();
    let bypass = Mutex::new(HashMap::from([(
        "panel".into(),
        WebPanelNavigationBypass {
            route_key: local_diff_route_key(&site, &nested).unwrap(),
        },
    )]));
    assert!(!take_web_panel_navigation_bypass(
        &bypass, "panel", &foreign
    ));
    let intercepted = Mutex::new(HashMap::new());
    assert!(begin_web_panel_diff_interception(
        &intercepted,
        "panel",
        &nested
    ));
    assert!(begin_web_panel_diff_interception(
        &intercepted,
        "panel",
        &foreign
    ));
}

#[test]
fn host_only_gitlab_cookies_are_not_shared_with_sibling_or_child_instances() {
    let mut cookie = WebSessionCookie {
        name: "_gitlab_session".into(),
        value: "synthetic".into(),
        domain: "gitlab.example.test".into(),
        path: "/gitlab".into(),
        secure: true,
    };
    let own = Url::parse("https://gitlab.example.test/gitlab/api/v4/user").unwrap();
    let child = Url::parse("https://child.gitlab.example.test/gitlab/api/v4/user").unwrap();
    assert!(web_session_cookie_matches(&cookie, &own));
    assert!(!web_session_cookie_matches(&cookie, &child));
    cookie.domain = ".gitlab.example.test".into();
    assert!(web_session_cookie_matches(&cookie, &child));
    cookie.domain.clear();
    assert!(!web_session_cookie_matches(&cookie, &own));
    assert!(!web_session_cookie_matches(&cookie, &child));
}

#[test]
fn embedded_browser_accepts_arbitrary_http_sites_but_not_local_app_origins_or_credentials() {
    for allowed in [
        "https://example.com/",
        "http://example.com:8080/site?q=test#section",
        "http://localhost:3000/",
        "http://127.0.0.1:8080/",
        "http://[::1]:8080/",
    ] {
        assert!(
            valid_web_panel_location(&Url::parse(allowed).unwrap()),
            "{allowed}"
        );
    }
    for blocked in [
        "https://user@example.com/",
        "https://user:password@example.com/",
        "http://tauri.localhost/",
        "https://tauri.localhost./",
        "http://ipc.localhost/",
        "https://asset.localhost:9999/",
        "javascript:alert(1)",
        "data:text/html,hello",
        "file:///tmp/test.html",
        "mailto:test@example.com",
        "tauri://localhost/",
        "https://example.com/#__miaogit_gitlab_location=spoofed",
    ] {
        assert!(
            !valid_web_panel_location(&Url::parse(blocked).unwrap()),
            "{blocked}"
        );
    }
}

#[test]
fn identifies_same_instance_local_diff_navigation() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test/root".into(),
        api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: false,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let current =
        Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs#file")
            .unwrap();
    let current = local_diff_request("test", "main", &connection, &current).unwrap();
    assert_eq!(current.connection_id, "test");
    assert_eq!(current.page_id, "main");
    assert_eq!(current.version_id, None);

    let historical = Url::parse(
        "https://gitlab.example.test/root/nested/team/miaogit/-/merge_requests/9/changes?diff_id=44&start_sha=abc",
    )
    .unwrap();
    assert_eq!(
        local_diff_request("test", "main", &connection, &historical)
            .unwrap()
            .version_id,
        Some("44".into())
    );

    let overview =
        Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/7").unwrap();
    assert!(local_diff_request("test", "main", &connection, &overview).is_none());
    let outside =
        Url::parse("https://gitlab.example.test/other/team/miaogit/-/merge_requests/7/diffs")
            .unwrap();
    assert!(!same_gitlab_instance(&connection, &outside));
    assert!(local_diff_request("test", "main", &connection, &outside).is_none());
    let hostile =
        Url::parse("https://evil.example/root/team/miaogit/-/merge_requests/7/diffs").unwrap();
    assert!(local_diff_request("test", "main", &connection, &hostile).is_none());
    assert!(valid_web_panel_location(&hostile));
    assert!(!native_local_diff_navigation_allowed(
        &connection,
        Some(&hostile),
        false
    ));
    assert!(!native_local_diff_navigation_allowed(
        &connection,
        Some(&outside),
        false
    ));
    assert!(!native_local_diff_navigation_allowed(
        &connection,
        None,
        false
    ));
    assert!(native_local_diff_navigation_allowed(
        &connection,
        Some(&hostile),
        true
    ));
    assert!(native_local_diff_navigation_allowed(
        &connection,
        Some(&overview),
        false
    ));
    let credentialed = Url::parse(
        "https://user:secret@gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs",
    )
    .unwrap();
    assert!(local_diff_request("test", "main", &connection, &credentialed).is_none());

    let current =
        Url::parse("https://gitlab.example.test/root/team/miaogit/-/issues/3#note_1").unwrap();
    let mut shortcut = current.clone();
    shortcut.set_fragment(Some("__miaogit_gitlab_page_shortcut=1"));
    assert!(gitlab_web_page_action_allowed(
        &connection,
        &current,
        &shortcut
    ));
    assert!(!gitlab_web_page_action_allowed(
        &connection,
        &hostile,
        &shortcut
    ));
    assert!(!gitlab_web_page_action_allowed(
        &connection,
        &current,
        &hostile
    ));
    assert!(!gitlab_web_page_action_allowed(
        &connection,
        &current,
        &outside
    ));
    let mut different_route = shortcut;
    different_route.set_path("/root/team/miaogit/-/issues/4");
    assert!(!gitlab_web_page_action_allowed(
        &connection,
        &current,
        &different_route
    ));

    let script = gitlab_diff_navigation_script(&connection, "test-key");
    assert!(script.contains("new URL(\"https://gitlab.example.test/root\")"));
    assert!(!script.contains("__MIAOGIT_GITLAB_BASE_URL__"));
}

#[test]
fn keeps_web_fallback_on_the_same_diff_route_during_redirects() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test/root".into(),
        api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: false,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let original = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/changes?diff_id=44",
    )
    .unwrap();
    let redirected = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44&view=parallel",
    )
    .unwrap();
    let other =
        Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/8/diffs")
            .unwrap();
    let bypass = Mutex::new(HashMap::from([(
        "panel".to_owned(),
        WebPanelNavigationBypass {
            route_key: local_diff_route_key(&connection, &original).unwrap(),
        },
    )]));

    assert!(take_web_panel_navigation_bypass(
        &bypass,
        "panel",
        &redirected
    ));
    assert!(!take_web_panel_navigation_bypass(&bypass, "panel", &other));
    assert!(bypass.lock().get("panel").is_none());
}

#[test]
fn explicit_native_diff_navigation_is_exact_short_lived_and_single_use() {
    let target = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=44",
    )
    .unwrap();
    let other = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?diff_id=45",
    )
    .unwrap();
    let requests = Mutex::new(HashMap::from([(
        "panel".to_owned(),
        WebPanelDiffNavigationRequest {
            url: target.to_string(),
            expires_at: Instant::now() + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
        },
    )]));
    assert!(!take_web_panel_diff_navigation_request(
        &requests,
        "other-panel",
        &target
    ));
    assert!(!take_web_panel_diff_navigation_request(
        &requests, "panel", &other
    ));
    assert!(take_web_panel_diff_navigation_request(
        &requests, "panel", &target
    ));
    assert!(!take_web_panel_diff_navigation_request(
        &requests, "panel", &target
    ));
    requests.lock().insert(
        "panel".into(),
        WebPanelDiffNavigationRequest {
            url: target.to_string(),
            expires_at: Instant::now() - Duration::from_secs(1),
        },
    );
    assert!(!take_web_panel_diff_navigation_request(
        &requests, "panel", &target
    ));
    assert!(requests.lock().is_empty());
}

#[test]
fn reconciles_web_fallback_only_after_a_top_level_page_commits() {
    let route_key = "/root/team/miaogit/-/merge_requests/7";
    let bypass = Mutex::new(HashMap::from([(
        "panel".to_owned(),
        WebPanelNavigationBypass {
            route_key: route_key.into(),
        },
    )]));
    let interceptions = Mutex::new(HashMap::from([(
        "panel".to_owned(),
        WebPanelDiffInterception {
            route_key: route_key.into(),
            expires_at: Instant::now() + GITLAB_WEB_PANEL_INTERCEPTION_DURATION,
        },
    )]));
    reconcile_committed_web_panel_navigation(&bypass, &interceptions, "panel", Some(route_key));
    assert!(bypass.lock().contains_key("panel"));
    assert!(interceptions.lock().is_empty());
    reconcile_committed_web_panel_navigation(&bypass, &interceptions, "other-panel", None);
    assert!(bypass.lock().contains_key("panel"));
    reconcile_committed_web_panel_navigation(&bypass, &interceptions, "panel", None);
    assert!(bypass.lock().is_empty());
}

#[test]
fn suppresses_repeated_local_diff_callbacks_while_switching_surfaces() {
    let current = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/diffs?view=parallel",
    )
    .unwrap();
    let repeated = Url::parse(
        "https://gitlab.example.test/root/team/miaogit/-/merge_requests/7/changes?diff_id=44",
    )
    .unwrap();
    let other =
        Url::parse("https://gitlab.example.test/root/team/miaogit/-/merge_requests/8/diffs")
            .unwrap();
    let interceptions = Mutex::new(HashMap::new());

    assert!(begin_web_panel_diff_interception(
        &interceptions,
        "panel",
        &current,
    ));
    assert!(!begin_web_panel_diff_interception(
        &interceptions,
        "panel",
        &repeated,
    ));
    assert!(begin_web_panel_diff_interception(
        &interceptions,
        "panel",
        &other,
    ));
}

#[test]
fn keeps_each_web_connection_in_a_stable_isolated_data_store() {
    assert_eq!(
        web_data_store_identifier("connection-a"),
        web_data_store_identifier("connection-a")
    );
    assert_ne!(
        web_data_store_identifier("connection-a"),
        web_data_store_identifier("connection-b")
    );
}

#[test]
fn restores_saved_http_urls_from_any_website_without_expanding_gitlab_identity() {
    let connection = Connection {
        id: "test".into(),
        display_name: "Test".into(),
        base_url: "https://gitlab.example.test/root".into(),
        api_base_url: "https://gitlab.example.test/root/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: false,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let saved = "https://gitlab.example.test/root/team/miaogit/-/merge_requests/11";

    assert_eq!(
        validated_web_panel_url(&connection, Some(saved), None)
            .unwrap()
            .as_str(),
        saved,
    );
    assert_eq!(
        validated_web_panel_url(
            &connection,
            Some("https://gitlab.example.test/other/team/miaogit"),
            None,
        )
        .unwrap()
        .as_str(),
        "https://gitlab.example.test/other/team/miaogit",
    );
    assert_eq!(
        validated_web_panel_url(&connection, Some("https://evil.example/root"), None)
            .unwrap()
            .as_str(),
        "https://evil.example/root",
    );
    for invalid in [
        "file:///tmp/page.html",
        "javascript:alert(1)",
        "https://user:secret@example.com/",
        "https://tauri.localhost/",
        "not a url",
    ] {
        assert_eq!(
            validated_web_panel_url(&connection, Some(invalid), None)
                .unwrap()
                .as_str(),
            connection.base_url,
        );
    }
}

#[test]
fn stores_the_last_web_panel_url_per_page() {
    let db = Database::in_memory().unwrap();
    db.gitlab_connection_upsert(&Connection {
        id: "gitlab-web".into(),
        display_name: "GitLab web".into(),
        base_url: "https://gitlab.example.test".into(),
        api_base_url: "https://gitlab.example.test/api/v4/".into(),
        normalized_origin: "https://gitlab.example.test".into(),
        remote_user_id: None,
        remote_username: None,
        auth_state: "ready".into(),
        enabled: true,
        has_token: false,
        last_tested_at: None,
        last_success_at: None,
        last_error_code: None,
        created_at: String::new(),
        updated_at: String::new(),
    })
    .unwrap();
    assert_eq!(db.gitlab_web_panel_url("gitlab-web", "main").unwrap(), None,);

    let url = "https://gitlab.example.test/team/miaogit/-/merge_requests/11";
    let issue_url = "https://gitlab.example.test/team/miaogit/-/issues/3";
    db.gitlab_web_panel_url_set("gitlab-web", "main", url)
        .unwrap();
    db.gitlab_web_panel_url_set("gitlab-web", "page-2", issue_url)
        .unwrap();

    assert_eq!(
        db.gitlab_web_panel_url("gitlab-web", "main")
            .unwrap()
            .as_deref(),
        Some(url),
    );
    assert_eq!(
        db.gitlab_web_panel_url("gitlab-web", "page-2")
            .unwrap()
            .as_deref(),
        Some(issue_url),
    );
}

#[test]
fn recognizes_gitlab_sign_in_routes_with_instance_prefixes() {
    assert!(is_gitlab_sign_in_url(
        &Url::parse("https://gitlab.example.test/users/sign_in").unwrap()
    ));
    assert!(is_gitlab_sign_in_url(
        &Url::parse("https://gitlab.example.test/root/users/sign_in/").unwrap()
    ));
    assert!(!is_gitlab_sign_in_url(
        &Url::parse("https://gitlab.example.test/root/dashboard/projects").unwrap()
    ));
}

#[test]
fn recognizes_only_gitlab_remember_login_cookies() {
    assert!(is_gitlab_remember_cookie("remember_user_token"));
    assert!(is_gitlab_remember_cookie("remember_user_token_gitlab"));
    assert!(!is_gitlab_remember_cookie("_gitlab_session"));
    assert!(!is_gitlab_remember_cookie("preferred_language"));
}

#[test]
fn filters_web_session_cookies_by_origin_path_and_transport() {
    let cookie = WebSessionCookie {
        name: "_gitlab_session".into(),
        value: "secret".into(),
        domain: ".example.test".into(),
        path: "/gitlab".into(),
        secure: true,
    };

    assert!(web_session_cookie_matches(
        &cookie,
        &Url::parse("https://gitlab.example.test/gitlab/api/v4/user").unwrap()
    ));
    assert!(!web_session_cookie_matches(
        &cookie,
        &Url::parse("http://gitlab.example.test/gitlab/api/v4/user").unwrap()
    ));
    assert!(!web_session_cookie_matches(
        &cookie,
        &Url::parse("https://gitlab.example.test/gitlab-other").unwrap()
    ));
    assert!(!web_session_cookie_matches(
        &cookie,
        &Url::parse("https://example.invalid/gitlab/api/v4/user").unwrap()
    ));
}

#[test]
fn offsets_child_panel_below_the_native_window_decoration() {
    let bounds = ReviewWebPanelBounds {
        x: 0.0,
        y: 56.0,
        width: 1200.0,
        height: 744.0,
    };
    assert_eq!(
        translated_web_panel_position(&bounds, 0.0, 28.0),
        LogicalPosition::new(0.0, 84.0)
    );
    assert_eq!(
        translated_web_panel_position(&bounds, -4.0, -8.0),
        LogicalPosition::new(0.0, 56.0)
    );
}

#[test]
fn sign_out_and_connection_removal_preserve_sibling_host_sessions_in_shared_store() {
    let db = Database::in_memory().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let dir = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db.clone(), secrets, dir.path()).unwrap();
    let primary = service
        .save_connection(ConnectionInput {
            id: Some("store-owner".into()),
            display_name: "Primary".into(),
            base_url: "https://gitlab.aiyou178.com".into(),
            token: None,
            enabled: Some(true),
            use_web_session: true,
        })
        .unwrap();
    let sibling = service
        .confirm_detected_site(
            &Url::parse("https://gitlab.idatatlas.com").unwrap(),
            &primary.id,
            &primary.id,
        )
        .unwrap();

    save_persisted_session_cookies(
        &service.web_sessions_root,
        &primary.id,
        &[
            PersistedSessionCookie {
                name: "_gitlab_session".into(),
                value: "primary-session".into(),
                domain: "gitlab.aiyou178.com".into(),
                path: "/".into(),
                secure: true,
                http_only: true,
                same_site: Some("Lax".into()),
            },
            PersistedSessionCookie {
                name: "_gitlab_session".into(),
                value: "sibling-session".into(),
                domain: "gitlab.idatatlas.com".into(),
                path: "/".into(),
                secure: true,
                http_only: true,
                same_site: Some("Lax".into()),
            },
        ],
    )
    .unwrap();

    service.record_web_session_page_load(
        &primary.id,
        &Url::parse("https://gitlab.aiyou178.com/users/sign_in").unwrap(),
    );
    let remaining = load_persisted_session_cookies(&service.web_sessions_root, &primary.id);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].domain, "gitlab.idatatlas.com");

    service.delete_connection(&primary.id).unwrap();
    let still_preserved = load_persisted_session_cookies(&service.web_sessions_root, &primary.id);
    assert_eq!(still_preserved.len(), 1);
    assert_eq!(still_preserved[0].domain, "gitlab.idatatlas.com");

    service.delete_connection(&sibling.id).unwrap();
    assert!(load_persisted_session_cookies(&service.web_sessions_root, &primary.id).is_empty());
}
#[test]
fn oauth_authentication_preserves_native_api_and_git_capabilities_without_cookie_csrf() {
    let client = reqwest::Client::new();
    let authentication = GitLabAuthentication::OAuth(Zeroizing::new("fixture-oauth".into()));
    let request = authentication
        .apply(
            client.post("https://gitlab.example.test/api/v4/projects/1/merge_requests/1/approve"),
        )
        .unwrap();
    let request = authentication
        .apply_csrf_token(request, Some("ignored-cookie-csrf"))
        .unwrap()
        .build()
        .unwrap();
    assert_eq!(request.headers()["authorization"], "Bearer fixture-oauth");
    assert!(!request.headers().contains_key("private-token"));
    assert!(!request.headers().contains_key("cookie"));
    assert!(!request.headers().contains_key("x-csrf-token"));
    assert_eq!(
        authentication.git_repository_transport(),
        GitRepositoryTransport::TokenHttps
    );
    let encoded = authentication.git_http_extra_header().unwrap();
    assert_eq!(
        String::from_utf8(
            STANDARD
                .decode(encoded.strip_prefix("Authorization: Basic ").unwrap())
                .unwrap()
        )
        .unwrap(),
        "oauth2:fixture-oauth"
    );
}

#[test]
fn restores_the_native_diff_destination_before_the_previous_website_location() {
    let connection =
        crate::test_support::connection("site", ForgeKind::Gitlab, "https://gitlab.aiyou178.com")
            .connection;
    let website = "https://gitlab.aiyou178.com/mdt/datamap_v2/-/merge_requests/251";
    for suffix in [
        "/diffs",
        "/diffs?diff_id=44",
        "/diffs?commit_id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ] {
        let native = format!("{website}{suffix}");
        let url = validated_web_panel_url(&connection, Some(website), Some(&native)).unwrap();
        let request = local_diff_request("site", "main", &connection, &url).unwrap();
        assert_eq!(request.url, native);
        assert_eq!(
            request.version_id.as_deref(),
            suffix.contains("diff_id").then_some("44")
        );
        assert!(!request.commit);
        assert!(website::supported_selection(&url, false, request.commit));
        let bypass = Mutex::new(HashMap::new());
        assert!(!take_web_panel_navigation_bypass(&bypass, "panel", &url));
        bypass.lock().insert(
            "panel".into(),
            WebPanelNavigationBypass {
                route_key: local_diff_route_key(&connection, &url).unwrap(),
            },
        );
        assert!(
            take_web_panel_navigation_bypass(&bypass, "panel", &url),
            "an explicit View on website still bypasses native review"
        );
    }
}

#[test]
fn web_panel_label_parsing_and_hibernation_selection_preserve_active_and_store_owners() {
    assert_eq!(
        parse_web_panel_label("gitlab-panel-site-1--page-2"),
        Some(("site-1", "page-2"))
    );
    assert_eq!(parse_web_panel_label("other-site--page"), None);
    assert_eq!(parse_web_panel_label("gitlab-panel-missingsep"), None);
    assert_eq!(parse_web_panel_label("gitlab-panel---page"), None);
    assert_eq!(parse_web_panel_label("gitlab-panel-site--"), None);

    let now = Instant::now();
    let panels = vec![
        WebPanelSnapshot {
            label: "gitlab-panel-a--active".into(),
            last_used: now - Duration::from_secs(900),
            store_owner: Some("store-a".into()),
            active: true,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-a--warm1".into(),
            last_used: now - Duration::from_secs(30),
            store_owner: Some("store-a".into()),
            active: false,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-a--warm2".into(),
            last_used: now - Duration::from_secs(60),
            store_owner: Some("store-a".into()),
            active: false,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-a--excess".into(),
            last_used: now - Duration::from_secs(120),
            store_owner: Some("store-a".into()),
            active: false,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-a--idle".into(),
            last_used: now - Duration::from_secs(700),
            store_owner: Some("store-a".into()),
            active: false,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-b--pinned".into(),
            last_used: now - Duration::from_secs(1200),
            store_owner: Some("store-b".into()),
            active: false,
        },
        WebPanelSnapshot {
            label: "gitlab-panel-c--idle".into(),
            last_used: now - Duration::from_secs(800),
            store_owner: Some("store-c".into()),
            active: false,
        },
    ];
    let stores_with_login_host = HashSet::from(["store-c".to_owned()]);
    let selected = select_web_panels_to_hibernate(
        &panels,
        &stores_with_login_host,
        now,
        2,
        Duration::from_secs(600),
    );
    assert_eq!(
        selected,
        vec![
            "gitlab-panel-c--idle",
            "gitlab-panel-a--idle",
            "gitlab-panel-a--excess",
        ]
    );
}

#[tokio::test]
async fn list_commits_coalesces_caches_and_invalidates_on_head_change() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let commit_fetches = Arc::new(AtomicUsize::new(0));
    let head_phase = Arc::new(AtomicUsize::new(0));
    let server_fetches = commit_fetches.clone();
    let server_phase = head_phase.clone();
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let fetches = server_fetches.clone();
            let phase = server_phase.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let Ok(n) = stream.read(&mut buf).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                let request = String::from_utf8_lossy(&buf[..n]);
                let current_phase = phase.load(Ordering::SeqCst);
                let head = if current_phase == 0 {
                    "1".repeat(40)
                } else {
                    "2".repeat(40)
                };
                let (status, body) = if request.contains("/commits?per_page=100&page=1") {
                    fetches.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    (
                        "200 OK",
                        json!([{
                            "id": head,
                            "short_id": &head[..8],
                            "parent_ids": ["0".repeat(40)],
                            "title": format!("Commit phase {current_phase}"),
                            "author_name": "test",
                            "author_email": "test@example.test",
                            "authored_date": "2026-12-27T00:00:00Z",
                            "committer_name": "test",
                            "committer_email": "test@example.test",
                            "committed_date": "2026-12-27T00:00:00Z"
                        }])
                        .to_string(),
                    )
                } else if request.contains("/participants") || request.contains("/reviewers") {
                    ("200 OK", "[]".to_string())
                } else if request.contains("/merge_requests/1?") {
                    (
                        "200 OK",
                        json!({
                            "id": 1,
                            "iid": 1,
                            "target_project_id": 52,
                            "title": "MR",
                            "state": "opened",
                            "source_branch": "feature",
                            "target_branch": "main",
                            "author": {},
                            "web_url": format!("http://{address}/group/repo/-/merge_requests/1"),
                            "created_at": "2026-12-27T00:00:00Z",
                            "updated_at": "2026-12-27T00:00:00Z",
                            "diff_refs": {
                                "base_sha": "0".repeat(40),
                                "start_sha": "0".repeat(40),
                                "head_sha": head
                            }
                        })
                        .to_string(),
                    )
                } else {
                    ("404 Not Found", "{}".to_string())
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });

    let db = Database::in_memory().unwrap();
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let cache = tempfile::tempdir().unwrap();
    let service = GitLabService::new(db, secrets, cache.path()).unwrap();
    service
        .db
        .gitlab_connection_upsert(&Connection {
            id: "commit-cache".into(),
            display_name: "Commit cache".into(),
            base_url: format!("http://{address}/"),
            api_base_url: format!("http://{address}/api/v4/"),
            normalized_origin: format!("http://{address}"),
            remote_user_id: Some("7".into()),
            remote_username: Some("tester".into()),
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        })
        .unwrap();
    service
        .secrets
        .set(&token_account("commit-cache"), "test-token")
        .unwrap();

    let (first, second) = tokio::try_join!(
        service.list_commits("commit-cache", 52, 1),
        service.list_commits("commit-cache", 52, 1),
    )
    .unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].id, "1".repeat(40));
    assert_eq!(second[0].id, "1".repeat(40));
    assert_eq!(commit_fetches.load(Ordering::SeqCst), 1);

    let cached = service.list_commits("commit-cache", 52, 1).await.unwrap();
    assert_eq!(cached[0].id, "1".repeat(40));
    assert_eq!(commit_fetches.load(Ordering::SeqCst), 1);
    service
        .get_merge_request("commit-cache", 52, 1)
        .await
        .unwrap();
    let still_cached = service.list_commits("commit-cache", 52, 1).await.unwrap();
    assert_eq!(still_cached[0].id, "1".repeat(40));
    assert_eq!(commit_fetches.load(Ordering::SeqCst), 1);

    head_phase.store(1, Ordering::SeqCst);
    service
        .get_merge_request("commit-cache", 52, 1)
        .await
        .unwrap();
    let refreshed = service.list_commits("commit-cache", 52, 1).await.unwrap();
    assert_eq!(refreshed[0].id, "2".repeat(40));
    assert_eq!(commit_fetches.load(Ordering::SeqCst), 2);

    service.invalidate_mr_handoff("commit-cache", 52, 1);
    let after_invalidate = service.list_commits("commit-cache", 52, 1).await.unwrap();
    assert_eq!(after_invalidate[0].id, "2".repeat(40));
    assert_eq!(commit_fetches.load(Ordering::SeqCst), 3);

    server.abort();
}

#[test]
fn skips_redundant_initial_navigation_only_for_matching_fresh_panel() {
    let created_at = Instant::now();
    let target = Url::parse("https://gitlab.example.test/team/repo/-/issues/17").unwrap();
    let other = Url::parse("https://gitlab.example.test/team/repo/-/issues/18").unwrap();
    let entry = (target.clone(), created_at);

    assert!(should_skip_redundant_initial_navigation(
        Some(&entry),
        &target,
        false,
        false,
        created_at + Duration::from_secs(1),
    ));
    assert!(should_skip_redundant_initial_navigation(
        Some(&entry),
        &target,
        false,
        false,
        created_at + WEB_PANEL_INITIAL_NAV_DEDUP_WINDOW,
    ));
    assert!(!should_skip_redundant_initial_navigation(
        Some(&entry),
        &target,
        false,
        false,
        created_at + WEB_PANEL_INITIAL_NAV_DEDUP_WINDOW + Duration::from_millis(1),
    ));
    assert!(!should_skip_redundant_initial_navigation(
        Some(&entry),
        &other,
        false,
        false,
        created_at + Duration::from_millis(100),
    ));
    assert!(!should_skip_redundant_initial_navigation(
        Some(&entry),
        &target,
        true,
        false,
        created_at + Duration::from_millis(100),
    ));
    assert!(!should_skip_redundant_initial_navigation(
        Some(&entry),
        &target,
        false,
        true,
        created_at + Duration::from_millis(100),
    ));
    assert!(!should_skip_redundant_initial_navigation(
        None, &target, false, false, created_at,
    ));
}

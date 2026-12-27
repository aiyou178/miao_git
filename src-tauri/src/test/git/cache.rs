use super::*;
use crate::crypto::MemorySecretStore;
use tokio::net::TcpListener;

pub(super) fn git(directory: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .current_dir(directory)
        .args([
            "-c",
            "user.name=Cache fixture",
            "-c",
            "user.email=cache@example.test",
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
}

pub(super) fn fixture() -> (
    GitLabService,
    tempfile::TempDir,
    Connection,
    PathBuf,
    DiffRefs,
) {
    let directory = tempfile::tempdir().unwrap();
    let service = GitLabService::new(
        Database::in_memory().unwrap(),
        Arc::new(MemorySecretStore::default()),
        directory.path(),
    )
    .unwrap();
    let connection = service
        .save_connection(ConnectionInput {
            id: Some("cache-fixture".into()),
            display_name: "Cache".into(),
            base_url: "https://gitlab.example.test".into(),
            token: Some("test-token".into()),
            use_web_session: false,
            enabled: Some(true),
        })
        .unwrap();
    let source = directory.path().join("source");
    std::fs::create_dir_all(&source).unwrap();
    git(&source, &["init", "-b", "main"]);
    std::fs::write(source.join("file.txt"), "context\nbefore\ntrailing\n").unwrap();
    std::fs::write(source.join("image.png"), b"\x89PNG\r\n\x1a\nimage").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Base"]);
    let base = git(&source, &["rev-parse", "HEAD"]);
    std::fs::write(source.join("file.txt"), "context\nafter\ntrailing\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Change"]);
    let head = git(&source, &["rev-parse", "HEAD"]);
    let repository = service.cache_path(&connection.id, 42);
    std::fs::create_dir_all(repository.parent().unwrap()).unwrap();
    git(
        directory.path(),
        &[
            "clone",
            "--bare",
            source.to_str().unwrap(),
            repository.to_str().unwrap(),
        ],
    );
    let refs = DiffRefs {
        base_sha: base.clone(),
        start_sha: base,
        head_sha: head,
    };
    (service, directory, connection, source, refs)
}

struct RemoteState {
    refs: DiffRefs,
    denied: bool,
    inconsistent: bool,
    paths: Vec<String>,
}

#[tokio::test]
async fn local_catalog_and_pinned_file_reads_do_not_require_a_live_login() {
    let (service, _directory, connection, _source, refs) = fixture();
    service
        .secrets
        .delete(&token_account(&connection.id))
        .unwrap();
    let (files, pending) = service
        .local_diff_catalog(&connection, 42, &refs, false)
        .await
        .unwrap();
    assert!(pending);
    assert_eq!(files.len(), 1);
    assert!(files[0].additions.is_none());
    let patch = service
        .file_patch(
            &connection.id,
            42,
            7,
            "file.txt",
            "file.txt",
            Some(3),
            None,
            Some(refs.clone()),
        )
        .await
        .unwrap();
    assert!(patch.contains("+after"));
    let stats = service
        .diff_statistics(&connection.id, 42, 7, None, refs.clone())
        .await
        .unwrap();
    assert_eq!(stats[0].additions, Some(1));
    assert_eq!(stats[0].deletions, Some(1));
    let (warm, pending) = service
        .local_diff_catalog(&connection, 42, &refs, false)
        .await
        .unwrap();
    assert!(!pending);
    assert_eq!(warm, stats);
    let mut invalid = refs;
    invalid.head_sha = "--unsafe".into();
    assert!(service
        .diff_statistics(&connection.id, 42, 7, None, invalid)
        .await
        .is_err());
}

#[tokio::test]
async fn revalidates_remote_refs_concurrently_but_reads_files_from_the_displayed_snapshot() {
    let (service, _directory, mut connection, source, initial_refs) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    connection.base_url = format!("http://{address}");
    connection.normalized_origin = connection.base_url.clone();
    connection.api_base_url = format!("http://{address}/api/v4/");
    service.db.gitlab_connection_upsert(&connection).unwrap();
    let state = Arc::new(Mutex::new(RemoteState {
        refs: initial_refs.clone(),
        denied: false,
        inconsistent: false,
        paths: Vec::new(),
    }));
    let remote = state.clone();
    let server = tokio::spawn(async move {
        loop {
            let (first, _) = listener.accept().await.unwrap();
            let (second, _) = timeout(Duration::from_secs(5), listener.accept())
                .await
                .expect("MR and latest version requests must arrive before either response")
                .unwrap();
            for mut stream in [first, second] {
                let mut request = Vec::new();
                while !request.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                    let mut bytes = [0_u8; 4096];
                    let count = stream.read(&mut bytes).await.unwrap();
                    if count == 0 {
                        break;
                    }
                    request.extend_from_slice(&bytes[..count]);
                }
                let request = String::from_utf8(request).unwrap();
                assert!(request.to_lowercase().contains("private-token: test-token"));
                let path = request.split_whitespace().nth(1).unwrap();
                let (status, body) = {
                    let mut state = remote.lock();
                    state.paths.push(path.to_owned());
                    let refs = &state.refs;
                    if state.denied {
                        ("403 Forbidden", json!({"message":"denied"}).to_string())
                    } else if path.ends_with("/versions?per_page=1") {
                        ("200 OK", json!([{
                        "id":1, "base_commit_sha":refs.base_sha, "start_commit_sha":refs.start_sha,
                        "head_commit_sha":if state.inconsistent { "f".repeat(40) } else { refs.head_sha.clone() },
                    }]).to_string())
                    } else {
                        assert_eq!(path, "/api/v4/projects/42/merge_requests/7");
                        ("200 OK", json!({
                        "id":7,"iid":7,"target_project_id":42,"title":"Cache MR","state":"opened",
                        "source_branch":"feature","target_branch":"main","author":{},
                        "web_url":"http://example.test/mr/7","created_at":"2026-11-14T00:00:00Z",
                        "updated_at":"2026-11-14T00:00:00Z",
                        "diff_refs":{"base_sha":refs.base_sha,"start_sha":refs.start_sha,"head_sha":refs.head_sha},
                    }).to_string())
                    }
                };
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            }
        }
    });
    let first = service.diff(&connection.id, 42, 7, None).await.unwrap();
    assert_eq!(state.lock().paths.len(), 2);
    let patch = service
        .file_patch(
            &connection.id,
            42,
            7,
            "file.txt",
            "file.txt",
            Some(3),
            Some(first.selection.clone()),
            Some(first.refs.clone()),
        )
        .await
        .unwrap();
    assert!(patch.contains("-before\n+after"));
    let mut invalid_refs = first.refs.clone();
    invalid_refs.head_sha = "--unsafe".into();
    assert!(service
        .file_patch(
            &connection.id,
            42,
            7,
            "file.txt",
            "file.txt",
            Some(3),
            Some(first.selection.clone()),
            Some(invalid_refs)
        )
        .await
        .is_err());
    let image = service
        .file_blob(
            &connection.id,
            42,
            7,
            "image.png",
            "new",
            Some(first.selection.clone()),
            Some(first.refs.clone()),
        )
        .await
        .unwrap();
    assert_eq!(image.media_type, "image/png");
    assert_eq!(
        state.lock().paths.len(),
        2,
        "file reads must not request MR metadata"
    );
    assert_eq!(
        service.diff(&connection.id, 42, 7, None).await.unwrap(),
        first
    );
    assert_eq!(
        state.lock().paths.len(),
        4,
        "opening or refreshing must revalidate mutable refs"
    );

    std::fs::write(source.join("file.txt"), "context\nnewest\ntrailing\n").unwrap();
    std::fs::write(source.join("added.txt"), "new file\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "New remote content"]);
    let new_head = git(&source, &["rev-parse", "HEAD"]);
    git(
        &service.cache_path(&connection.id, 42),
        &["fetch", source.to_str().unwrap(), "main"],
    );
    state.lock().refs.head_sha = new_head;
    let latest = service.diff(&connection.id, 42, 7, None).await.unwrap();
    assert_ne!(latest.refs, first.refs);
    assert!(latest.files.iter().any(|file| file.new_path == "added.txt"));
    let old = service
        .file_patch(
            &connection.id,
            42,
            7,
            "file.txt",
            "file.txt",
            Some(3),
            Some(first.selection.clone()),
            Some(first.refs.clone()),
        )
        .await
        .unwrap();
    assert_eq!(
        old, patch,
        "an open review must not mix a newer snapshot into its files"
    );
    let fresh = service
        .file_patch(
            &connection.id,
            42,
            7,
            "file.txt",
            "file.txt",
            Some(3),
            Some(latest.selection.clone()),
            Some(latest.refs.clone()),
        )
        .await
        .unwrap();
    assert!(fresh.contains("+newest"));
    assert_eq!(state.lock().paths.len(), 6);
    state.lock().inconsistent = true;
    assert!(service
        .diff(&connection.id, 42, 7, None)
        .await
        .unwrap_err()
        .to_string()
        .contains("changed while preparing"));
    state.lock().denied = true;
    assert!(
        service.diff(&connection.id, 42, 7, None).await.is_err(),
        "cached diffs must not hide a failed remote validation"
    );
    server.abort();
}

#[tokio::test]
async fn persists_diff_results_and_separates_context_whitespace_origin_and_project() {
    let (service, directory, connection, source, refs) = fixture();
    let files = service
        .local_diff_files(&connection, 42, &refs, false)
        .await
        .unwrap();
    let patch = service
        .cached_file_patch(
            &connection,
            42,
            &refs,
            "file.txt",
            "file.txt",
            Some(3),
            false,
        )
        .await
        .unwrap();
    let compact = service
        .cached_file_patch(
            &connection,
            42,
            &refs,
            "file.txt",
            "file.txt",
            Some(0),
            false,
        )
        .await
        .unwrap();
    assert_ne!(compact, patch);
    assert!(patch.lines().any(|line| line == " context"));
    assert!(!compact.lines().any(|line| line == " context"));
    std::fs::write(source.join("file.txt"), "context\nbefore   \ntrailing\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Whitespace only"]);
    let whitespace = DiffRefs {
        head_sha: git(&source, &["rev-parse", "HEAD"]),
        ..refs.clone()
    };
    git(
        &service.cache_path(&connection.id, 42),
        &["fetch", source.to_str().unwrap(), "main"],
    );
    assert!(!service
        .cached_file_patch(
            &connection,
            42,
            &whitespace,
            "file.txt",
            "file.txt",
            None,
            false
        )
        .await
        .unwrap()
        .is_empty());
    assert!(service
        .cached_file_patch(
            &connection,
            42,
            &whitespace,
            "file.txt",
            "file.txt",
            None,
            true
        )
        .await
        .unwrap()
        .is_empty());

    let restarted = GitLabService::new(
        service.db.clone(),
        service.secrets.clone(),
        directory.path(),
    )
    .unwrap();
    let repository = service.cache_path(&connection.id, 42);
    let objects = repository.join("objects");
    let hidden = repository.join("objects-offline");
    std::fs::rename(&objects, &hidden).unwrap();
    assert_eq!(
        restarted
            .local_diff_files(&connection, 42, &refs, false)
            .await
            .unwrap(),
        files
    );
    assert_eq!(
        restarted
            .file_patch(
                &connection.id,
                42,
                7,
                "file.txt",
                "file.txt",
                Some(3),
                None,
                Some(refs.clone()),
            )
            .await
            .unwrap(),
        patch
    );
    let mut other_origin = connection.clone();
    other_origin.base_url = "https://another.example.test".into();
    assert!(restarted
        .cached_file_patch(
            &other_origin,
            42,
            &refs,
            "file.txt",
            "file.txt",
            Some(3),
            false
        )
        .await
        .is_err());
    assert!(restarted
        .cached_file_patch(
            &connection,
            43,
            &refs,
            "file.txt",
            "file.txt",
            Some(3),
            false
        )
        .await
        .is_err());
    std::fs::rename(hidden, objects).unwrap();

    service
        .save_connection(ConnectionInput {
            id: Some(connection.id.clone()),
            display_name: "Changed origin".into(),
            base_url: other_origin.base_url,
            token: None,
            use_web_session: false,
            enabled: Some(true),
        })
        .unwrap();
    assert!(
        !repository.exists(),
        "changing the origin must discard its repository cache"
    );
}

#[tokio::test]
async fn version_selection_reuses_summaries_without_fetching_full_diffs_or_expanded_mr_details() {
    let (service, _directory, mut connection, _source, refs) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    connection.base_url = format!("http://{}", listener.local_addr().unwrap());
    connection.api_base_url = format!("{}/api/v4/", connection.base_url);
    service.db.gitlab_connection_upsert(&connection).unwrap();
    let current = refs.clone();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
            let mut bytes = [0_u8; 4096];
            let count = stream.read(&mut bytes).await.unwrap();
            assert!(count > 0);
            request.extend_from_slice(&bytes[..count]);
        }
        let request = String::from_utf8(request).unwrap();
        assert_eq!(
            request.split_whitespace().nth(1).unwrap(),
            "/api/v4/projects/42/merge_requests/7/versions?per_page=100&page=1"
        );
        let body = json!([
            {"id":2,"base_commit_sha":current.base_sha,"start_commit_sha":current.start_sha,"head_commit_sha":current.head_sha},
            {"id":1,"base_commit_sha":current.base_sha,"start_commit_sha":current.start_sha,"head_commit_sha":"c".repeat(40)}
        ]).to_string();
        stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
    });
    let mr = serde_json::from_value::<RemoteMergeRequest>(json!({
        "id":7,"iid":7,"target_project_id":42,"title":"MR","state":"opened",
        "source_branch":"feature","target_branch":"main","author":{},
        "web_url":"http://example.test/mr/7","created_at":"2026-11-14T00:00:00Z","updated_at":"2026-11-14T00:00:00Z",
        "diff_refs":{"base_sha":refs.base_sha,"start_sha":refs.start_sha,"head_sha":refs.head_sha},
    })).unwrap().into_dto(&connection.id, &[]);
    let selection = Some(ReviewDiffSelection {
        mode: "version".into(),
        version_id: Some("1".into()),
        ..Default::default()
    });
    // The selector and cold historical route share a single summary request.
    // Neither downloads /versions/:id patches or expanded MR details.
    let (versions, selected) = tokio::join!(
        service.diff_versions(&connection.id, 42, 7),
        service.resolve_diff_selection(&connection, &mr, refs.clone(), 42, 7, selection.clone()),
    );
    assert_eq!(versions.unwrap().len(), 2);
    let (_, old_refs, commentable) = selected.unwrap();
    assert_eq!(old_refs.head_sha, "c".repeat(40));
    assert!(!commentable);
    server.await.unwrap();
    // With the server gone, the already observed immutable version is still resolvable locally.
    let (_, warm_refs, _) = service
        .resolve_diff_selection(&connection, &mr, refs, 42, 7, selection)
        .await
        .unwrap();
    assert_eq!(warm_refs, old_refs);
    let versions = service
        .db
        .review_snapshots(&connection.id, "42", "7")
        .unwrap();
    assert!(
        versions
            .iter()
            .find(|version| version.id == "2")
            .unwrap()
            .current
    );
    assert!(
        !versions
            .iter()
            .find(|version| version.id == "1")
            .unwrap()
            .current
    );
}

#[tokio::test]
async fn a_cold_route_discovers_the_repository_while_validating_refs_and_ignores_stale_hints() {
    let (service, _directory, mut connection, _source, refs) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    connection.base_url = format!("http://{}", listener.local_addr().unwrap());
    connection.api_base_url = format!("{}/api/v4/", connection.base_url);
    service.db.gitlab_connection_upsert(&connection).unwrap();
    let mr = json!({
        "id":7,"iid":7,"target_project_id":42,"title":"MR","state":"opened",
        "source_branch":"feature","target_branch":"main","author":{},
        "web_url":"http://example.test/mr/7","created_at":"2026-11-14T00:00:00Z","updated_at":"2026-11-14T00:00:00Z",
        "diff_refs":{"base_sha":refs.base_sha,"start_sha":refs.start_sha,"head_sha":refs.head_sha},
    });
    let mut hint = serde_json::from_value::<RemoteMergeRequest>(mr.clone())
        .unwrap()
        .into_dto(&connection.id, &[]);
    hint.diff_refs.as_mut().unwrap().head_sha = "f".repeat(40);
    service.db.gitlab_merge_request_upsert(&hint).unwrap();
    let versions = json!([{"id":1, "base_commit_sha":refs.base_sha, "start_commit_sha":refs.start_sha, "head_commit_sha":refs.head_sha}]);
    let server = tokio::spawn(async move {
        // No reply until all three requests arrive. A serial waterfall deadlocks here.
        let mut streams = Vec::new();
        for _ in 0..3 {
            streams.push(listener.accept().await.unwrap().0);
        }
        let mut paths = HashSet::new();
        for mut stream in streams {
            let mut request = Vec::new();
            while !request.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                let mut bytes = [0_u8; 4096];
                let count = stream.read(&mut bytes).await.unwrap();
                assert!(count > 0);
                request.extend_from_slice(&bytes[..count]);
            }
            let request = String::from_utf8(request).unwrap();
            let path = request.split_whitespace().nth(1).unwrap();
            assert!(paths.insert(path.to_string()));
            let (status, body) = match path {
                "/api/v4/projects/42/merge_requests/7" => ("200 OK", mr.to_string()),
                "/api/v4/projects/42/merge_requests/7/versions?per_page=1" => {
                    ("200 OK", versions.to_string())
                }
                "/api/v4/projects/42" => ("403 Forbidden", "{}".to_string()),
                other => panic!("unexpected {other}"),
            };
            let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
        }
    });
    let result = timeout(
        Duration::from_secs(5),
        service.diff_catalog(&connection.id, 42, 7, None),
    )
    .await
    .expect("project lookup and both validators must overlap")
    .unwrap();
    assert_eq!(result.refs, refs);
    assert_eq!(result.files[0].new_path, "file.txt");
    server.await.unwrap();
}

#[tokio::test]
async fn diff_project_caches_successes_without_caching_errors() {
    let (service, _directory, mut connection, _source, _refs) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    connection.base_url = format!("http://{}", listener.local_addr().unwrap());
    connection.api_base_url = format!("{}/api/v4/", connection.base_url);
    service.db.gitlab_connection_upsert(&connection).unwrap();
    let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = Arc::clone(&requests);
    let server = tokio::spawn(async move {
        for attempt in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            while !buf.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                let mut chunk = [0_u8; 4096];
                let n = stream.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                buf.extend_from_slice(&chunk[..n]);
            }
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let (status, body) = if attempt == 0 {
                ("500 Internal Server Error", "{}".to_string())
            } else {
                (
                    "200 OK",
                    json!({
                        "http_url_to_repo": "https://gitlab.example.test/team/repo.git",
                        "ssh_url_to_repo": "git@gitlab.example.test:team/repo.git"
                    })
                    .to_string(),
                )
            };
            let _ = stream
                .write_all(
                    format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await;
        }
    });

    assert!(service.diff_project(&connection, 42).await.is_err());
    let first = service.diff_project(&connection, 42).await.unwrap();
    assert_eq!(
        first.http_url_to_repo,
        "https://gitlab.example.test/team/repo.git"
    );
    let second = service.diff_project(&connection, 42).await.unwrap();
    assert_eq!(second.http_url_to_repo, first.http_url_to_repo);
    assert_eq!(requests.load(std::sync::atomic::Ordering::SeqCst), 2);
    server.await.unwrap();

    service.invalidate_connection_caches(&connection.id);
    assert!(service.recent_projects.lock().is_empty());
}

#[tokio::test]
async fn file_patches_batches_same_path_files_and_populates_local_cache() {
    let (service, _directory, connection, _source, refs) = fixture();
    let results = service
        .file_patches(
            &connection.id,
            42,
            7,
            &[DiffFilePatchRequest {
                old_path: "file.txt".into(),
                new_path: "file.txt".into(),
            }],
            Some(3),
            None,
            Some(refs.clone()),
        )
        .await
        .unwrap();
    assert_eq!(results.len(), 1);
    assert!(results[0].error.is_none());
    assert!(results[0].patch.as_deref().unwrap().contains("+after"));
}

#[tokio::test]
async fn resolved_mr_handoff_skips_duplicate_mr_fetch_once_and_falls_back_on_stale_head() {
    let (service, _directory, mut connection, _source, refs) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    connection.base_url = format!("http://{}", listener.local_addr().unwrap());
    connection.api_base_url = format!("{}/api/v4/", connection.base_url);
    service.db.gitlab_connection_upsert(&connection).unwrap();
    let mr_json = json!({
        "id": 7, "iid": 7, "target_project_id": 42, "title": "MR", "state": "opened",
        "source_branch": "feature", "target_branch": "main", "author": {},
        "web_url": "http://example.test/mr/7", "created_at": "2026-11-14T00:00:00Z", "updated_at": "2026-11-14T00:00:00Z",
        "diff_refs": {"base_sha": refs.base_sha, "start_sha": refs.start_sha, "head_sha": refs.head_sha},
    });
    let handoff_mr = serde_json::from_value::<RemoteMergeRequest>(mr_json.clone())
        .unwrap()
        .into_dto(&connection.id, &[]);
    let mut stale_mr = handoff_mr.clone();
    stale_mr.diff_refs.as_mut().unwrap().head_sha = "f".repeat(40);
    let versions = json!([{"id": 1, "base_commit_sha": refs.base_sha, "start_commit_sha": refs.start_sha, "head_commit_sha": refs.head_sha}]);
    let seen_paths = Arc::new(Mutex::new(Vec::<String>::new()));
    let recorded_paths = Arc::clone(&seen_paths);
    let server = tokio::spawn(async move {
        for _ in 0..3 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                let mut bytes = [0_u8; 4096];
                let count = stream.read(&mut bytes).await.unwrap();
                assert!(count > 0);
                request.extend_from_slice(&bytes[..count]);
            }
            let request = String::from_utf8(request).unwrap();
            let path = request.split_whitespace().nth(1).unwrap().to_owned();
            recorded_paths.lock().push(path.clone());
            let body = match path.as_str() {
                "/api/v4/projects/42/merge_requests/7/versions?per_page=1" => versions.to_string(),
                "/api/v4/projects/42/merge_requests/7" => mr_json.to_string(),
                other => panic!("unexpected {other}"),
            };
            let _ = stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await;
        }
    });

    service
        .resolved_mr_handoff
        .lock()
        .insert((connection.id.clone(), 42, 7), (Instant::now(), handoff_mr));
    let first = service
        .diff_catalog(&connection.id, 42, 7, None)
        .await
        .unwrap();
    assert_eq!(first.refs, refs);
    assert!(service.resolved_mr_handoff.lock().is_empty());

    service
        .resolved_mr_handoff
        .lock()
        .insert((connection.id.clone(), 42, 7), (Instant::now(), stale_mr));
    let second = service
        .diff_catalog(&connection.id, 42, 7, None)
        .await
        .unwrap();
    assert_eq!(second.refs, refs);
    server.await.unwrap();
    let paths = seen_paths.lock().clone();
    assert_eq!(
        paths,
        vec![
            "/api/v4/projects/42/merge_requests/7/versions?per_page=1",
            "/api/v4/projects/42/merge_requests/7/versions?per_page=1",
            "/api/v4/projects/42/merge_requests/7",
        ]
    );
}

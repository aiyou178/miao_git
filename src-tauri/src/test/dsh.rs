use super::*;

#[test]
fn origins_not_wildcards_or_credential_forwarding() {
    let generation = Uuid::new_v4().to_string();
    let scope = Sites::new(
        generation.clone(),
        [
            "https://gitlab.example.test",
            "http://localhost:8080",
            "http://[::1]:8080",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
    );
    let wire: serde_json::Value =
        serde_json::from_slice(&scope.wire_frame[..scope.wire_frame.len() - 1]).unwrap();
    assert_eq!(scope.wire_frame.last(), Some(&b'\n'));
    assert_eq!(wire["type"], "sites");
    assert_eq!(wire["version"], 1);
    assert_eq!(wire["generation"], generation);
    assert_eq!(
        wire["origins"],
        serde_json::json!([
            "http://[::1]:8080",
            "http://localhost:8080",
            "https://gitlab.example.test"
        ])
    );
    for accepted in [
        "https://gitlab.example.test/org/project/-/merge_requests/13/diffs?diff_id=2#L1",
        "https://gitlab.example.test/org/project/-/issues?label_name[]=bug&sort=updated_desc",
        "http://localhost:8080/team/repo",
        "http://[::1]:8080/team/repo",
    ] {
        assert_eq!(destination(accepted, &scope).as_deref(), Some(accepted));
    }
    for rejected in [
        "https://gitlab.example.test",
        "https://gitlab.example.test.evil.test/",
        "https://x.gitlab.example.test/",
        "http://gitlab.example.test/",
        "https://gitlab.example.test:8443/",
        "https://gitlab.example.test:443/",
        "http://localhost:8081/",
        "https://u:p@gitlab.example.test/",
        "https://gitlab.example.test/a?private_token=x",
        "https://gitlab.example.test/a?API_KEY=x",
        "https://gitlab.example.test/a?%74oken=x",
        "https://gitlab.example.test/%6Cogin",
        "https://gitlab.example.test/a%5Clogin",
        "https://gitlab.example.test/x%2Foauth%2Fauthorize",
        "https://gitlab.example.test/users/sign_out",
        "https://gitlab.example.test/saml/callback",
        "https://gitlab.example.test/#/return?code=x",
        "https://gitlab.example.test/#/return?ToKeN=x",
        "https://gitlab.example.test/#__miaogit_secret",
        "https://gitlab.example.test/#access_token=x",
        "https://gitlab.example.test/?sTate=q",
        "file:///etc/passwd",
        "miaogit://oauth",
        "javascript:void(0)",
    ] {
        assert!(destination(rejected, &scope).is_none(), "{rejected}");
    }
    assert!(destination(
        &format!("https://gitlab.example.test/{}", "a".repeat(MAX_URL)),
        &scope
    )
    .is_none());

    let many = Sites::new(
        Uuid::new_v4().to_string(),
        (0..MAX_TABS)
            .map(|i| format!("https://site-{i}.example.test"))
            .collect(),
    );
    let last = "https://site-31.example.test/group/project/-/merge_requests/9";
    assert_eq!(destination(last, &many), Some(last));
    assert!(destination("https://site-32.example.test/group/project", &many).is_none());
}

#[cfg(unix)]
#[test]
fn socket_only_replaces_a_stale_owned_socket_in_a_private_directory() {
    use std::io::{Read, Write};
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::os::unix::net::UnixStream;
    let root = tempfile::Builder::new()
        .prefix("mgd")
        .tempdir_in("/tmp")
        .unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let socket = root.path().join("dsh-v1.sock");
    let temp = root.path().join(".dsh.sock");
    let (listener, identity) = local::bind(root.path()).unwrap();
    assert!(
        !temp.exists(),
        "temporary socket must be renamed atomically"
    );
    assert_eq!(
        std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let mut client = UnixStream::connect(&socket).unwrap();
    client.write_all(b"ping\n").unwrap();
    listener.set_nonblocking(false).unwrap();
    let (mut server, _) = listener.accept().unwrap();
    let mut received = [0u8; 5];
    server.read_exact(&mut received).unwrap();
    assert_eq!(&received, b"ping\n");
    drop(client);
    drop(server);

    assert!(local::bind(root.path()).is_err());
    drop(listener);
    let (reopened, reopened_id) = local::bind(root.path()).unwrap();
    // Stale identity from the previous socket must not unlink the newer socket.
    local::cleanup_socket(&identity);
    assert!(socket.exists());
    let bridge = Bridge::new();
    *bridge.socket.lock() = Some(reopened_id);
    drop(reopened);
    bridge.stop();
    assert!(!socket.exists());
    assert!(*bridge.shutdown.borrow());

    std::fs::write(&socket, b"do not clobber").unwrap();
    assert!(local::bind(root.path()).is_err());
    assert_eq!(std::fs::read(&socket).unwrap(), b"do not clobber");
    std::fs::remove_file(&socket).unwrap();
    symlink(root.path(), &socket).unwrap();
    assert!(local::bind(root.path()).is_err());
    assert!(socket.is_symlink());
    std::fs::remove_file(&socket).unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o770)).unwrap();
    assert!(local::bind(root.path()).is_err());
}

use super::*;

#[test]
fn origins_not_wildcards_or_credential_forwarding() {
    let scope = Sites {
        generation: Uuid::new_v4().to_string(),
        origins: ["https://gitlab.example.test", "http://localhost:8080"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
    };
    for accepted in [
        "https://gitlab.example.test/org/project/-/merge_requests/13/diffs?diff_id=2#L1",
        "http://localhost:8080/team/repo",
    ] {
        assert_eq!(destination(accepted, &scope).as_deref(), Some(accepted));
    }
    for rejected in [
        "https://gitlab.example.test.evil.test/",
        "https://x.gitlab.example.test/",
        "http://gitlab.example.test/",
        "https://gitlab.example.test:8443/",
        "http://localhost:8081/",
        "https://u:p@gitlab.example.test/",
        "https://gitlab.example.test/a?private_token=x",
        "https://gitlab.example.test/%6Cogin",
        "https://gitlab.example.test/x%2Foauth%2Fauthorize",
        "https://gitlab.example.test/#/return?code=x",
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
}

#[cfg(unix)]
#[test]
fn socket_only_replaces_a_stale_owned_socket_in_a_private_directory() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = tempfile::Builder::new()
        .prefix("mgd")
        .tempdir_in("/tmp")
        .unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let socket = root.path().join("dsh-v1.sock");
    let (listener, _) = local::bind(root.path()).unwrap();
    assert_eq!(
        std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(local::bind(root.path()).is_err());
    drop(listener);
    let (reopened, _) = local::bind(root.path()).unwrap();
    drop(reopened);
    std::fs::remove_file(&socket).unwrap();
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

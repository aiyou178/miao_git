use super::*;
use std::{cell::Cell, os::unix::fs::symlink};

const HOST: &str = "gitlab.aiyou178.com";
const NOW: i64 = 1_795_996_800_000_000;
// Independent OpenSSL CBC vectors with Chromium's public mock_password
// known-answer key. They contain no real browser or account data.
const HOST_CIPHER: &str = "7631304af1d59cab4cc5eca56b4afd7860913e1a83a94a2aeee12b6bb5843bf35b64718677fab20e82571ff69a905816264e0e64b2a589a16b9f9662f304979d42e31b";
const DOMAIN_CIPHER: &str = "763130b2792959da9878424a6c2e4bcc3e48e0cb541c4f8bfb23069acc1cdb497b6a423df023f00055848b7fea6b2f43fe7103baf5c51c2a03fed332980bef2117db58";
const V23_CIPHER: &str = "76313053f60a579954899fd76900bef857faf98186c3d3515c26f25aefa62d760c90b8";

fn bytes(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn password() -> AppResult<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(b"mock_password".to_vec()))
}

fn database() -> (tempfile::TempDir, PathBuf, Connection) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("Cookies");
    let connection = Connection::open(&path).unwrap();
    connection.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY,value LONGVARCHAR);
         INSERT INTO meta VALUES('version','24');
         CREATE TABLE cookies(host_key TEXT,name TEXT,value TEXT,encrypted_value BLOB,path TEXT,
         expires_utc INTEGER,is_secure INTEGER,is_httponly INTEGER,has_expires INTEGER,
         is_persistent INTEGER,samesite INTEGER,top_frame_site_key TEXT,has_cross_site_ancestor INTEGER);"
    ).unwrap();
    (directory, path, connection)
}

fn insert(connection: &Connection, host: &str, name: &str, value: &str, encrypted: &[u8]) {
    connection
        .execute(
            "INSERT INTO cookies VALUES(?1,?2,?3,?4,'/',0,1,1,0,0,1,'',1)",
            rusqlite::params![host, name, value, encrypted],
        )
        .unwrap();
}

#[test]
fn chrome_key_derivation_matches_the_upstream_known_answer() {
    assert_eq!(
        derive_key(b"mock_password").unwrap().as_slice(),
        bytes("af0f762aaf6d7d11581b7aa8ce7218de")
    );
    assert!(derive_key(b"").is_err());
}

#[test]
fn independently_encrypted_cookie_vectors_support_v23_and_verify_v24_host_prefixes() {
    let key = derive_key(b"mock_password").unwrap();
    assert_eq!(
        decrypt_value(&bytes(HOST_CIPHER), &key, HOST, 24)
            .unwrap()
            .as_str(),
        "SYNTHETIC_ONLY_host_cookie"
    );
    assert_eq!(
        decrypt_value(&bytes(DOMAIN_CIPHER), &key, &format!(".{HOST}"), 24)
            .unwrap()
            .as_str(),
        "SYNTHETIC_ONLY_session_123"
    );
    assert_eq!(
        decrypt_value(&bytes(V23_CIPHER), &key, HOST, 23)
            .unwrap()
            .as_str(),
        "SYNTHETIC_ONLY_legacy_23"
    );
    assert!(decrypt_value(&bytes(DOMAIN_CIPHER), &key, HOST, 24).is_err());
    let wrong = derive_key(b"synthetic-wrong-password").unwrap();
    assert!(decrypt_value(&bytes(HOST_CIPHER), &wrong, HOST, 24).is_err());
}

#[test]
fn snapshot_reads_only_the_exact_site_session_and_remember_cookies() {
    let (_directory, path, connection) = database();
    insert(
        &connection,
        HOST,
        "_gitlab_session",
        "",
        &bytes(HOST_CIPHER),
    );
    insert(
        &connection,
        &format!(".{HOST}"),
        "remember_user_token",
        "SYNTHETIC_ONLY_remember",
        b"",
    );
    for host in [
        "github.com",
        "gitlab.aiyou178.com.evil.test",
        ".aiyou178.com",
    ] {
        insert(
            &connection,
            host,
            "_gitlab_session",
            "SYNTHETIC_ONLY_other_site",
            b"",
        );
    }
    insert(
        &connection,
        HOST,
        "unrelated_cookie",
        "SYNTHETIC_ONLY_unrelated",
        b"",
    );
    // Even another app's sign-in cookie on this same hostname must not be
    // selected/decrypted. The unsupported prefix proves this row is omitted.
    insert(&connection, HOST, "_gitlab_session", "", b"v20other-app");
    connection
        .execute(
            "UPDATE cookies SET path='/other-app' WHERE encrypted_value=?1",
            [b"v20other-app".as_slice()],
        )
        .unwrap();
    let calls = Cell::new(0);
    let cookies = read_database(&path, HOST, NOW, || {
        calls.set(calls.get() + 1);
        password()
    })
    .unwrap();
    assert_eq!(calls.get(), 1);
    assert_eq!(cookies.len(), 2);
    let session = cookies
        .iter()
        .find(|cookie| cookie.name == "_gitlab_session")
        .unwrap();
    assert!(session.host_only && session.secure && session.http_only);
    assert_eq!(session.same_site.as_deref(), Some("Lax"));
    assert_eq!(session.expires_unix, None);
    assert_eq!(session.value.as_str(), "SYNTHETIC_ONLY_host_cookie");
    let remember = cookies
        .iter()
        .find(|cookie| cookie.name == "remember_user_token")
        .unwrap();
    assert!(!remember.host_only);
    // Chromium Serialize(nullopt) sets the ancestor flag to true. An empty
    // top_frame_site_key still represents an unpartitioned cookie.
    assert_eq!(remember.value.as_str(), "SYNTHETIC_ONLY_remember");
    assert!(!format!("{session:?}").contains("SYNTHETIC_ONLY_host_cookie"));
}

#[test]
fn keychain_lookup_occurs_after_the_consistent_snapshot_is_closed() {
    let (_directory, path, connection) = database();
    insert(
        &connection,
        HOST,
        "_gitlab_session",
        "",
        &bytes(HOST_CIPHER),
    );
    let cookies = read_database(&path, HOST, NOW, || {
        // This writer runs at the point where a real Keychain prompt might
        // block. The returned snapshot must remain the original selected row.
        connection
            .execute(
                "UPDATE cookies SET value='SYNTHETIC_ONLY_changed',encrypted_value=x''",
                [],
            )
            .unwrap();
        password()
    })
    .unwrap();
    assert_eq!(cookies[0].value.as_str(), "SYNTHETIC_ONLY_host_cookie");
    assert_eq!(
        connection
            .query_row("SELECT value FROM cookies", [], |row| row
                .get::<_, String>(0))
            .unwrap(),
        "SYNTHETIC_ONLY_changed"
    );
}

#[test]
fn expiration_is_checked_before_keychain_and_preserves_the_1601_epoch() {
    let (_directory, path, connection) = database();
    insert(
        &connection,
        HOST,
        "_gitlab_session",
        "SYNTHETIC_ONLY_persistent",
        b"",
    );
    let unix_expiry = 1_893_456_000_i64;
    connection
        .execute(
            "UPDATE cookies SET has_expires=1,is_persistent=1,expires_utc=?1",
            [CHROME_EPOCH_MICROS + unix_expiry * 1_000_000],
        )
        .unwrap();
    let cookies = read_database(&path, HOST, NOW, || {
        panic!("plaintext cookie must not read Keychain")
    })
    .unwrap();
    assert_eq!(cookies[0].expires_unix, Some(unix_expiry as f64));
    connection
        .execute("UPDATE cookies SET expires_utc=1", [])
        .unwrap();
    assert!(read_database(&path, HOST, NOW, || panic!(
        "expired cookie must not read Keychain"
    ))
    .is_err());
}

#[test]
fn unsupported_version_and_ambiguous_or_unknown_encryption_fail_before_keychain() {
    for mode in [
        "version",
        "prefix",
        "ambiguous",
        "padding",
        "partition",
        "same_site",
        "same_site_none",
    ] {
        let (_directory, path, connection) = database();
        insert(
            &connection,
            HOST,
            "_gitlab_session",
            "",
            &bytes(HOST_CIPHER),
        );
        match mode {
            "version" => {
                connection
                    .execute("UPDATE meta SET value='25'", [])
                    .unwrap();
            }
            "prefix" => {
                connection
                    .execute(
                        "UPDATE cookies SET encrypted_value=?1",
                        [b"v20unsupported".as_slice()],
                    )
                    .unwrap();
            }
            "ambiguous" => {
                connection
                    .execute("UPDATE cookies SET value='SYNTHETIC_ONLY_ambiguous'", [])
                    .unwrap();
            }
            "padding" => {
                connection
                    .execute(
                        "UPDATE cookies SET encrypted_value=?1",
                        [b"v10short".as_slice()],
                    )
                    .unwrap();
            }
            "partition" => {
                connection
                    .execute(
                        "UPDATE cookies SET top_frame_site_key='https://other.test'",
                        [],
                    )
                    .unwrap();
            }
            "same_site" => {
                connection
                    .execute("UPDATE cookies SET samesite=-1", [])
                    .unwrap();
            }
            "same_site_none" => {
                connection
                    .execute("UPDATE cookies SET samesite=0,is_secure=0", [])
                    .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(
            read_database(&path, HOST, NOW, || panic!(
                "invalid row must not read Keychain"
            ))
            .is_err(),
            "{mode}"
        );
    }
}

#[test]
fn valid_same_site_policies_are_preserved_and_the_cookie_cap_is_bounded() {
    let (_directory, path, connection) = database();
    insert(
        &connection,
        HOST,
        "_gitlab_session",
        "SYNTHETIC_ONLY_value",
        b"",
    );
    for (number, expected) in [(0, "None"), (1, "Lax"), (2, "Strict")] {
        connection
            .execute("UPDATE cookies SET samesite=?1", [number])
            .unwrap();
        let cookies = read_database(&path, HOST, NOW, || {
            panic!("plaintext cookie must not read Keychain")
        })
        .unwrap();
        assert_eq!(cookies[0].same_site.as_deref(), Some(expected));
    }
    for _ in 0..16 {
        insert(
            &connection,
            HOST,
            "_gitlab_session",
            "SYNTHETIC_ONLY_value",
            b"",
        );
    }
    assert!(read_database(&path, HOST, NOW, || panic!(
        "too many cookies must not read Keychain"
    ))
    .is_err());
}

#[test]
fn keychain_denial_returns_no_partial_imported_cookie_list() {
    let (_directory, path, connection) = database();
    insert(
        &connection,
        HOST,
        "_gitlab_session",
        "",
        &bytes(HOST_CIPHER),
    );
    insert(
        &connection,
        HOST,
        "remember_user_token",
        "SYNTHETIC_ONLY_plain",
        b"",
    );
    let result = read_database(&path, HOST, NOW, || {
        Err(AppError::Runtime("synthetic keychain denial".into()))
    });
    assert!(result.is_err());
}

#[test]
fn profile_discovery_is_metadata_only_and_rejects_traversal_or_external_symlinks() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("Chrome");
    fs::create_dir(&root).unwrap();
    for id in [
        "Default",
        "Profile 2",
        "Profile 10",
        "Guest Profile",
        "System Profile",
        "Profile invalid",
    ] {
        fs::create_dir(root.join(id)).unwrap();
    }
    let outside = directory.path().join("outside");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, root.join("Profile 3")).unwrap();
    let (profiles, access_required) = discover_profiles_at(&root).unwrap();
    assert!(!access_required);
    assert_eq!(
        profiles.into_iter().map(|p| p.id).collect::<Vec<_>>(),
        ["Default", "Profile 10", "Profile 2"]
    );
    for id in [
        "../outside",
        "Default/../outside",
        "/tmp",
        "Profile 3",
        "Profile -1",
        "Profile 1/../../outside",
    ] {
        assert!(profile_path(&root, id).is_err());
    }
    fs::write(outside.join("Cookies"), b"synthetic not a database").unwrap();
    symlink(outside.join("Cookies"), root.join("Default/Cookies")).unwrap();
    assert!(cookie_database(&root, "Default").is_err());
}

#[test]
fn permission_denial_returns_the_fixed_default_candidate_without_an_error() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("Chrome");
    fs::create_dir_all(root.join("Default")).unwrap();
    for error in [
        std::io::Error::from_raw_os_error(1),
        std::io::Error::from_raw_os_error(13),
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "/private/SYNTHETIC_PRIVATE_PATH",
        ),
    ] {
        let (profiles, access_required) = directory_read_failure(&root, &error).unwrap();
        assert!(access_required);
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, "Default");
        assert_eq!(profiles[0].name, "Default");
        assert_eq!(root.join(&profiles[0].id), root.join("Default"));
    }
    // Root metadata may succeed while TCC also blocks Default's metadata.
    let (profiles, access_required) =
        access_catalog(Err(std::io::Error::from_raw_os_error(1))).unwrap();
    assert!(access_required);
    assert_eq!(profiles[0].id, "Default");
}

#[test]
fn missing_chrome_is_not_misreported_as_a_permission_request() {
    let directory = tempfile::tempdir().unwrap();
    let (profiles, access_required) =
        discover_profiles_at(&directory.path().join("not-installed")).unwrap();
    assert!(profiles.is_empty());
    assert!(!access_required);
    let (profiles, access_required) = discover_profiles_at(directory.path()).unwrap();
    assert!(profiles.is_empty());
    assert!(!access_required);
}

#[test]
fn reopening_after_an_explicit_profile_grant_does_not_require_parent_enumeration() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("Chrome");
    fs::create_dir_all(root.join("Default")).unwrap();
    fs::create_dir(root.join("Profile 7")).unwrap();
    let denied = std::io::Error::from_raw_os_error(1);
    let mut selected = BTreeSet::new();
    let (candidate, access_required) = catalog_after_denial(&root, &denied, &selected).unwrap();
    assert!(access_required);
    assert_eq!(candidate[0].id, "Default");
    // Knowing the conventional Default location never records a grant.
    assert!(selected.is_empty());
    selected.insert("Profile 7".into());
    let (profiles, access_required) = catalog_after_denial(&root, &denied, &selected).unwrap();
    assert!(!access_required);
    assert_eq!(
        profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["Profile 7"]
    );
    selected.insert("Default".into());
    let (profiles, access_required) = catalog_after_denial(&root, &denied, &selected).unwrap();
    assert!(!access_required);
    assert_eq!(
        profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["Default", "Profile 7"]
    );
}

#[test]
fn selected_id_cache_still_rejects_invalid_missing_or_escaped_profile_paths() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("Chrome");
    fs::create_dir_all(root.join("Default")).unwrap();
    let outside = directory.path().join("Profile 5");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, root.join("Profile 5")).unwrap();
    let selected = BTreeSet::from([
        "../Profile 5".into(),
        "Profile 5".into(),
        "Profile missing".into(),
        "Profile 8".into(),
    ]);
    let (profiles, access_required) =
        catalog_after_denial(&root, &std::io::Error::from_raw_os_error(13), &selected).unwrap();
    assert!(access_required);
    assert_eq!(profiles.len(), 1);
    assert_eq!(profiles[0].id, "Default");
    let unexpected = std::io::Error::new(std::io::ErrorKind::Other, "synthetic unexpected IO");
    assert!(catalog_after_denial(&root, &unexpected, &BTreeSet::from(["Default".into()])).is_err());
}

#[test]
fn unexpected_discovery_errors_are_static_and_do_not_expose_errno_or_paths() {
    let directory = tempfile::tempdir().unwrap();
    let not_a_directory = directory.path().join("SYNTHETIC_NOT_A_DIRECTORY");
    fs::write(&not_a_directory, b"synthetic metadata only").unwrap();
    let supplied =
        std::io::Error::new(std::io::ErrorKind::Other, "/private/SYNTHETIC_PRIVATE_PATH");
    for error in [
        discover_profiles_at(&not_a_directory).unwrap_err(),
        directory_read_failure(directory.path(), &supplied).unwrap_err(),
        access_catalog(Err(supplied)).unwrap_err(),
    ] {
        assert_eq!(
            error.to_string(),
            "invalid input: Chrome profile discovery could not be completed"
        );
    }
}

#[test]
fn folder_selection_accepts_only_fixed_chrome_profile_directories() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("Chrome");
    fs::create_dir(&root).unwrap();
    for id in ["Default", "Profile 4", "System Profile", "Profile invalid"] {
        fs::create_dir(root.join(id)).unwrap();
    }
    assert_eq!(
        selected_profile(&root, &root.join("Default")).unwrap().id,
        "Default"
    );
    assert_eq!(
        selected_profile(&root, &root.join("Profile 4")).unwrap().id,
        "Profile 4"
    );
    let outside = directory.path().join("Default");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, root.join("Profile 8")).unwrap();
    let file = root.join("Profile 9");
    fs::write(&file, b"synthetic metadata only").unwrap();
    for selected in [
        &root,
        &outside,
        &root.join("Profile 8"),
        &file,
        &root.join("System Profile"),
        &root.join("Profile invalid"),
    ] {
        assert!(selected_profile(&root, selected).is_err());
    }
}

#[test]
fn selected_directory_scope_is_balanced_on_replacement_and_invalid_selection() {
    use std::rc::Rc;
    fn release(counter: &Rc<Cell<usize>>) {
        counter.set(counter.get() + 1);
    }
    let stops = Rc::new(Cell::new(0));
    let mut registry = HashMap::new();
    registry.insert(
        "Default",
        DirectoryAccess::new(stops.clone(), true, release),
    );
    registry.insert(
        "Default",
        DirectoryAccess::new(stops.clone(), true, release),
    );
    assert_eq!(stops.get(), 1);
    drop(registry);
    assert_eq!(stops.get(), 2);
    let directory = tempfile::tempdir().unwrap();
    fs::create_dir(directory.path().join("Default")).unwrap();
    {
        let _scope = DirectoryAccess::new(stops.clone(), true, release);
        assert!(selected_profile(directory.path(), &directory.path().join("missing")).is_err());
    }
    assert_eq!(stops.get(), 3);
    {
        // A false explicit start may be a plain URL already authorized by the
        // native panel; it is not grounds to reject a valid selected folder.
        let _scope = DirectoryAccess::new(stops.clone(), false, release);
        assert_eq!(
            selected_profile(directory.path(), &directory.path().join("Default"))
                .unwrap()
                .id,
            "Default"
        );
    }
    assert_eq!(stops.get(), 3);
}

#[test]
fn chrome_import_requires_https_and_is_limited_to_an_origin_root() {
    assert_eq!(
        target_host(&Url::parse("https://gitlab.aiyou178.com/").unwrap()).unwrap(),
        HOST
    );
    for url in [
        "http://gitlab.aiyou178.com",
        "https://user:pass@gitlab.aiyou178.com",
        "https://gitlab.aiyou178.com/?q=1",
        "https://gitlab.aiyou178.com/#fragment",
        "https://gitlab.aiyou178.com/gitlab",
        "https://gitlab.aiyou178.com/gitlab/",
    ] {
        assert!(target_host(&Url::parse(url).unwrap()).is_err());
    }
}

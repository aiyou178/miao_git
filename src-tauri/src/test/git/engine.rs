use super::*;
use crate::db::Database;
use crate::test_support::{auth, connection};
async fn reject_lfs(_: crate::review::image::LfsPointer) -> AppResult<Vec<u8>> {
    panic!("ordinary image or cached LFS preview must not fetch LFS")
}
fn git(path: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .current_dir(path)
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().into()
}
#[tokio::test]
async fn common_engine_handles_markdown_renames_deletions_images_and_cached_reads() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source");
    std::fs::create_dir(&source).unwrap();
    git(&source, &["init", "--initial-branch=main"]);
    std::fs::write(source.join("guide.md"), "# Guide\n\nBefore\n").unwrap();
    let preview = include_bytes!("../fixtures/images/preview.svg");
    let png = include_bytes!("../fixtures/images/preview.png");
    std::fs::write(source.join("preview.svg"), preview).unwrap();
    std::fs::write(source.join("deleted.png"), png).unwrap();
    let pointer = format!(
        "version https://git-lfs.github.com/spec/v1\noid sha256:{:x}\nsize {}\n",
        Sha256::digest(png),
        png.len()
    );
    std::fs::write(source.join("lfs.png"), pointer).unwrap();
    std::fs::write(source.join("gone.txt"), "gone\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "before"]);
    let before = git(&source, &["rev-parse", "HEAD"]);
    std::fs::rename(source.join("guide.md"), source.join("README.md")).unwrap();
    std::fs::write(source.join("README.md"), "# Guide\n\nAfter\n").unwrap();
    std::fs::remove_file(source.join("gone.txt")).unwrap();
    std::fs::remove_file(source.join("deleted.png")).unwrap();
    std::fs::write(
        source.join("preview.svg"),
        String::from_utf8_lossy(preview).replace("#2496ed", "#e63946"),
    )
    .unwrap();
    std::fs::write(source.join("image.png"), STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7ZrWsAAAAASUVORK5CYII=").unwrap()).unwrap();
    git(&source, &["add", "-A"]);
    git(&source, &["commit", "-m", "after"]);
    let after = git(&source, &["rev-parse", "HEAD"]);
    let db = Database::in_memory().unwrap();
    let (secrets, oauth) = auth(&db, "site");
    let engine = GitEngine::new(dir.path().join("cache"), secrets, oauth);
    let connection = connection("site", ForgeKind::Github, "https://github.com");
    let cache = engine.path(&connection, "owner/repo");
    std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
    git(
        dir.path(),
        &[
            "clone",
            "--bare",
            source.to_str().unwrap(),
            cache.to_str().unwrap(),
        ],
    );
    let refs = DiffRefs {
        base_sha: before.clone(),
        start_sha: before,
        head_sha: after,
    };
    let gap = crate::review::context::Gap {
        old_start: 2,
        new_start: 2,
        length: None,
        direction: crate::review::context::Direction::After,
    };
    let page = engine
        .context(&cache, &refs, "README.md", gap)
        .await
        .unwrap();
    assert_eq!(page.lines, ["", "After"]);
    assert_eq!(page.total_lines, 3);
    assert!(engine
        .context(&cache, &refs, "guide.md", gap)
        .await
        .is_err());
    assert!(engine
        .context(&cache, &refs, "../README.md", gap)
        .await
        .is_err());
    let mut old = refs.clone();
    old.head_sha = refs.base_sha.clone();
    let page = engine.context(&cache, &old, "guide.md", gap).await.unwrap();
    assert_eq!(page.lines, ["", "Before"]);
    old.head_sha = "HEAD".into();
    assert!(engine
        .context(&cache, &old, "README.md", gap)
        .await
        .is_err());
    let shallow = dir.path().join("shallow.git");
    git(
        dir.path(),
        &[
            "clone",
            "--bare",
            "--depth=1",
            url::Url::from_directory_path(&source).unwrap().as_str(),
            shallow.to_str().unwrap(),
        ],
    );
    assert_eq!(
        engine
            .commit_refs(&shallow, &refs.head_sha)
            .await
            .unwrap()
            .base_sha,
        refs.base_sha,
        "depth-one fetches must not turn a parent diff into an entire-repository diff"
    );
    let (catalog, pending) = engine.file_catalog(&cache, &refs, false).await.unwrap();
    assert!(pending);
    assert!(catalog
        .iter()
        .all(|file| file.additions.is_none() && file.patch.is_none()));
    let timings = std::fs::read_to_string(cache.join("miaogit-diffs-v1/timings.jsonl")).unwrap();
    assert!(timings.contains("\"stage\":\"catalog\""));
    assert!(!timings.contains("\"stage\":\"statistics\""));
    let first = engine
        .patch(&cache, &refs, "guide.md", "README.md", Some(3), false)
        .await
        .unwrap();
    assert!(
        first.contains("After"),
        "a file is readable before whole-diff statistics"
    );
    let files = engine.files(&cache, &refs, false).await.unwrap();
    let (warm, pending) = engine.file_catalog(&cache, &refs, false).await.unwrap();
    assert!(!pending);
    assert_eq!(warm, files);
    assert!(files
        .iter()
        .any(|f| f.new_path == "gone.txt" && f.change_kind == "deleted"));
    assert!(files.iter().any(|f| f.new_path == "image.png" && f.binary));
    let patch = engine
        .patch(&cache, &refs, "guide.md", "README.md", Some(3), false)
        .await
        .unwrap();
    assert!(patch.contains("After"));
    let md = engine
        .markdown(&cache, &refs, "guide.md", "README.md")
        .await
        .unwrap();
    assert!(md.blocks.iter().any(|b| b.source.contains("Before")));
    assert!(md.blocks.iter().any(|b| b.source.contains("After")));
    assert_eq!(
        engine
            .image(&cache, &refs, "image.png", "new", reject_lfs)
            .await
            .unwrap()
            .media_type,
        "image/png"
    );
    let old = engine
        .image(&cache, &refs, "preview.svg", "old", reject_lfs)
        .await
        .unwrap();
    let new = engine
        .image(&cache, &refs, "preview.svg", "new", reject_lfs)
        .await
        .unwrap();
    assert_eq!(new.media_type, "image/svg+xml");
    assert_ne!(old.data_url, new.data_url);
    assert_eq!(
        STANDARD
            .decode(old.data_url.split_once(',').unwrap().1)
            .unwrap(),
        preview
    );
    assert!(engine
        .image(&cache, &refs, "deleted.png", "old", reject_lfs)
        .await
        .is_ok());
    assert!(engine
        .image(&cache, &refs, "deleted.png", "new", reject_lfs)
        .await
        .is_err());
    assert!(engine
        .image(&cache, &refs, "lfs.png", "old", |_| async {
            Ok(b"wrong".to_vec())
        })
        .await
        .is_err());
    let lfs = engine
        .image(&cache, &refs, "lfs.png", "old", |pointer| async move {
            assert_eq!(pointer.oid, format!("{:x}", Sha256::digest(png)));
            assert_eq!(pointer.size, png.len() as u64);
            Ok(png.to_vec())
        })
        .await
        .unwrap();
    assert_eq!(lfs.media_type, "image/png");
    assert_eq!(lfs.size, png.len() as u64);
    assert_eq!(
        engine
            .image(&cache, &refs, "lfs.png", "old", reject_lfs)
            .await
            .unwrap(),
        lfs
    );
    let count = std::fs::read_dir(cache.join("miaogit-diffs-v1"))
        .unwrap()
        .count();
    let restarted = engine.clone();
    assert_eq!(restarted.files(&cache, &refs, false).await.unwrap(), files);
    assert_eq!(
        std::fs::read_dir(cache.join("miaogit-diffs-v1"))
            .unwrap()
            .count(),
        count
    );
}
#[test]
fn path_and_sha_validation_rejects_option_injection_and_traversal() {
    for path in ["../secret", "/etc/passwd", "a\\b", ""] {
        assert!(validate_path(path).is_err());
    }
    for sha in ["--help", "abcd", ""] {
        assert!(validate_sha(sha).is_err());
    }
    assert!(validate_sha(&"a".repeat(40)).is_ok());
}

#[tokio::test]
async fn viewed_files_keep_unchanged_content_across_commits() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::in_memory().unwrap();
    let (secrets, oauth) = auth(&db, "site");
    let engine = GitEngine::new(dir.path().join("cache"), secrets, oauth);
    let repository = dir.path().join("repository");
    std::fs::create_dir(&repository).unwrap();
    git(&repository, &["init", "--initial-branch=main"]);
    for path in ["a", "b", "gone", "rename"] {
        std::fs::write(repository.join(path), format!("{path}\nbefore\n")).unwrap();
    }
    git(&repository, &["add", "."]);
    git(&repository, &["commit", "-m", "base"]);
    let base = git(&repository, &["rev-parse", "HEAD"]);
    for path in ["a", "b"] {
        std::fs::write(repository.join(path), format!("{path}\nafter\n")).unwrap();
    }
    std::fs::remove_file(repository.join("gone")).unwrap();
    std::fs::rename(repository.join("rename"), repository.join("renamed")).unwrap();
    git(&repository, &["add", "-A"]);
    git(&repository, &["commit", "-m", "first review"]);
    let mut refs = DiffRefs {
        base_sha: base.clone(),
        start_sha: base,
        head_sha: git(&repository, &["rev-parse", "HEAD"]),
    };
    let first = engine
        .file_catalog(&repository, &refs, false)
        .await
        .unwrap()
        .0;
    for file in &first {
        db.review_viewed_set(
            "site",
            "42",
            "7",
            file.review_key.as_ref().unwrap(),
            &file.new_path,
            true,
        )
        .unwrap();
    }
    std::fs::write(repository.join("b"), "b\nupdated again\n").unwrap();
    std::fs::write(repository.join("new"), "new file\n").unwrap();
    git(&repository, &["add", "."]);
    git(&repository, &["commit", "-m", "second review"]);
    refs.head_sha = git(&repository, &["rev-parse", "HEAD"]);
    let fresh = engine
        .file_catalog(&repository, &refs, false)
        .await
        .unwrap()
        .0;
    let files: Vec<_> = fresh
        .iter()
        .map(|file| ReviewFileIdentity {
            path: file.new_path.clone(),
            key: file.review_key.clone().unwrap(),
        })
        .collect();
    assert_eq!(
        db.review_viewed_for_files("site", "42", "7", &files)
            .unwrap(),
        vec!["a", "gone", "renamed"]
    );
    for (site, repo, number) in [
        ("other", "42", "7"),
        ("site", "43", "7"),
        ("site", "42", "8"),
    ] {
        assert!(db
            .review_viewed_for_files(site, repo, number, &files)
            .unwrap()
            .is_empty());
    }
    let a = files.iter().find(|file| file.path == "a").unwrap();
    db.review_viewed_set("site", "42", "7", &a.key, "a", false)
        .unwrap();
    assert_eq!(
        db.review_viewed_for_files("site", "42", "7", &files)
            .unwrap(),
        vec!["gone", "renamed"]
    );
    let ignored = engine
        .file_catalog(&repository, &refs, true)
        .await
        .unwrap()
        .0;
    assert_eq!(
        fresh
            .iter()
            .map(|file| &file.review_key)
            .collect::<Vec<_>>(),
        ignored
            .iter()
            .map(|file| &file.review_key)
            .collect::<Vec<_>>()
    );
    git(&repository, &["update-index", "--chmod=+x", "a"]);
    git(&repository, &["commit", "-m", "mode only"]);
    refs.head_sha = git(&repository, &["rev-parse", "HEAD"]);
    let mode = engine
        .file_catalog(&repository, &refs, false)
        .await
        .unwrap()
        .0;
    assert_eq!(
        mode.iter()
            .find(|file| file.new_path == "a")
            .unwrap()
            .review_key
            .as_ref(),
        Some(&a.key)
    );
}

#[test]
fn split_multi_file_patch_handles_spaces_c_quoted_utf8_renames_and_oversize() {
    let payload = concat!(
        "diff --git a/src/a.rs b/src/a.rs\n",
        "index 1111111..2222222 100644\n",
        "--- a/src/a.rs\n",
        "+++ b/src/a.rs\n",
        "@@ -1 +1 @@\n",
        "-old\n",
        "+new\n",
        "diff --git a/docs/my file.md b/docs/my file.md\n",
        "index 1111111..2222222 100644\n",
        "--- a/docs/my file.md\n",
        "+++ b/docs/my file.md\n",
        "@@ -1 +1 @@\n",
        "-before\n",
        "+after\n",
        "diff --git \"a/\\344\\270\\255\\346\\226\\207/\\347\\254\\224\\350\\256\\260.md\" \"b/\\344\\270\\255\\346\\226\\207/\\347\\254\\224\\350\\256\\260.md\"\n",
        "index 1111111..2222222 100644\n",
        "--- \"a/\\344\\270\\255\\346\\226\\207/\\347\\254\\224\\350\\256\\260.md\"\n",
        "+++ \"b/\\344\\270\\255\\346\\226\\207/\\347\\254\\224\\350\\256\\260.md\"\n",
        "@@ -1 +1 @@\n",
        "-旧\n",
        "+新\n",
        "diff --git a/old.txt b/new.txt\n",
        "rename from old.txt\n",
        "rename to new.txt\n",
        "@@ -1 +1 @@\n",
        "-x\n",
        "+y\n",
        "diff --git a/huge.txt b/huge.txt\n",
        "@@ -1 +1 @@\n",
        "+",
    )
    .to_owned()
        + &"z".repeat(400)
        + "\n";

    let sections = split_multi_file_patch(payload.as_bytes(), 300);
    assert!(sections.contains_key("src/a.rs"));
    assert!(sections.contains_key("docs/my file.md"));
    assert!(sections.contains_key("中文/笔记.md"));
    assert!(!sections.contains_key("old.txt"));
    assert!(!sections.contains_key("new.txt"));
    assert!(!sections.contains_key("huge.txt"));
    assert!(sections["docs/my file.md"].contains("+after"));
    assert!(sections["中文/笔记.md"].contains("+新"));
}

#[tokio::test]
async fn batched_patches_and_commit_cache_handle_spaces_renames_and_invalidation() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source");
    std::fs::create_dir(&source).unwrap();
    git(&source, &["init", "--initial-branch=main"]);
    std::fs::create_dir_all(source.join("dir")).unwrap();
    std::fs::write(source.join("alpha.txt"), "one\n").unwrap();
    std::fs::write(source.join("dir/space name.txt"), "before space\n").unwrap();
    std::fs::write(source.join("old.txt"), "move me\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "base"]);
    let base = git(&source, &["rev-parse", "HEAD"]);
    std::fs::write(source.join("alpha.txt"), "two\n").unwrap();
    std::fs::write(source.join("dir/space name.txt"), "after space\n").unwrap();
    std::fs::rename(source.join("old.txt"), source.join("renamed.txt")).unwrap();
    std::fs::write(source.join("renamed.txt"), "moved and edited\n").unwrap();
    git(&source, &["add", "-A"]);
    git(&source, &["commit", "-m", "head"]);
    let head = git(&source, &["rev-parse", "HEAD"]);

    let db = Database::in_memory().unwrap();
    let (secrets, oauth) = auth(&db, "site");
    let engine = GitEngine::new(dir.path().join("cache"), secrets, oauth);
    let connection = connection("site", ForgeKind::Github, "https://github.com");
    let cache = engine.path(&connection, "owner/repo");
    std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
    git(
        dir.path(),
        &[
            "clone",
            "--bare",
            source.to_str().unwrap(),
            cache.to_str().unwrap(),
        ],
    );
    let refs = DiffRefs {
        base_sha: base.clone(),
        start_sha: base.clone(),
        head_sha: head.clone(),
    };

    assert!(process::contains_commits(&cache, &[base.as_str(), head.as_str()]).await);
    assert!(process::contains_commits(&cache, &[base.as_str(), head.as_str()]).await);
    assert!(!process::contains_commits(&cache, &["0".repeat(40).as_str()]).await);
    process::invalidate_known_commits(&cache);
    assert!(process::contains_commits(&cache, &[base.as_str(), head.as_str()]).await);

    let requests = vec![
        DiffFilePatchRequest {
            old_path: "alpha.txt".into(),
            new_path: "alpha.txt".into(),
        },
        DiffFilePatchRequest {
            old_path: "dir/space name.txt".into(),
            new_path: "dir/space name.txt".into(),
        },
        DiffFilePatchRequest {
            old_path: "old.txt".into(),
            new_path: "renamed.txt".into(),
        },
    ];
    let batch = engine
        .patches(&cache, &refs, &requests, Some(3), false)
        .await
        .unwrap();
    assert_eq!(batch.len(), 3);
    assert!(batch[0].patch.as_deref().unwrap().contains("+two"));
    assert!(batch[1].patch.as_deref().unwrap().contains("+after space"));
    assert!(batch[2]
        .patch
        .as_deref()
        .unwrap()
        .contains("+moved and edited"));

    let objects = cache.join("objects");
    let hidden = cache.join("objects-hidden");
    std::fs::rename(&objects, &hidden).unwrap();
    let warm = engine
        .patches(&cache, &refs, &requests, Some(3), false)
        .await
        .unwrap();
    assert_eq!(warm[0].patch, batch[0].patch);
    assert_eq!(warm[1].patch, batch[1].patch);
    assert_eq!(warm[2].patch, batch[2].patch);
    std::fs::rename(&hidden, &objects).unwrap();
}

use super::*;
use crate::gitlab::cache_tests::{fixture, git};

#[tokio::test]
async fn markdown_reads_complete_pinned_blobs_and_reuses_native_cache() {
    let (service, directory, connection, source, _) = fixture();
    let mut old = "# Guide\n\n".to_owned();
    old.push_str(&"\n".repeat(11_000));
    old.push_str("First line\nbefore\n\nTrailing paragraph\n");
    std::fs::write(source.join("old.md"), &old).unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Long document"]);
    let base = git(&source, &["rev-parse", "HEAD"]);
    git(&source, &["mv", "old.md", "new.md"]);
    let new = old.replace("before", "after");
    std::fs::write(source.join("new.md"), &new).unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Rename and change document"]);
    let head = git(&source, &["rev-parse", "HEAD"]);
    let repository = service.cache_path(&connection.id, 42);
    git(&repository, &["fetch", source.to_str().unwrap(), "main"]);
    let refs = DiffRefs {
        base_sha: base.clone(),
        start_sha: base,
        head_sha: head,
    };
    let load = || {
        service.file_markdown(
            &connection.id,
            42,
            7,
            "old.md",
            "new.md",
            None,
            Some(refs.clone()),
        )
    };
    let (first, concurrent) = tokio::join!(load(), load());
    let first = first.unwrap();
    assert_eq!(first, concurrent.unwrap());
    assert_eq!(first.blocks[0].source, "# Guide");
    let changed = first
        .blocks
        .iter()
        .find(|block| block.kind == "added")
        .unwrap();
    assert_eq!(changed.anchor.as_ref().unwrap().new_line, Some(11_004));
    assert_eq!(changed.new_range.as_ref().unwrap().start_line, 11_003);
    assert_eq!(first.blocks.last().unwrap().source, "Trailing paragraph");
    std::fs::rename(
        repository.join("objects"),
        directory.path().join("hidden-objects"),
    )
    .unwrap();
    assert_eq!(load().await.unwrap(), first);
}

#[tokio::test]
async fn markdown_handles_added_deleted_and_unchanged_renamed_files() {
    let (service, _directory, connection, source, refs) = fixture();
    std::fs::write(source.join("added.md"), "# Added\n\nBody\n").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Add Markdown"]);
    let added_sha = git(&source, &["rev-parse", "HEAD"]);
    let repository = service.cache_path(&connection.id, 42);
    git(&repository, &["fetch", source.to_str().unwrap(), "main"]);
    let added = service
        .commit_file_markdown(&connection.id, 42, &added_sha, "added.md", "added.md")
        .await
        .unwrap();
    assert!(added.blocks.iter().all(|block| block.kind == "added"));
    assert_eq!(added.blocks[0].anchor.as_ref().unwrap().new_line, Some(1));
    assert_eq!(added.blocks[0].anchor.as_ref().unwrap().old_line, None);
    git(&source, &["mv", "added.md", "renamed.md"]);
    git(&source, &["commit", "-m", "Rename Markdown"]);
    let renamed_sha = git(&source, &["rev-parse", "HEAD"]);
    git(&repository, &["fetch", source.to_str().unwrap(), "main"]);
    let renamed = service
        .commit_file_markdown(&connection.id, 42, &renamed_sha, "added.md", "renamed.md")
        .await
        .unwrap();
    assert!(renamed.blocks.iter().all(|block| block.kind == "same"));
    assert_eq!(renamed.blocks[0].anchor.as_ref().unwrap().old_line, Some(1));
    git(&source, &["rm", "renamed.md"]);
    git(&source, &["commit", "-m", "Delete Markdown"]);
    let deleted_sha = git(&source, &["rev-parse", "HEAD"]);
    git(&repository, &["fetch", source.to_str().unwrap(), "main"]);
    let deleted = service
        .commit_file_markdown(&connection.id, 42, &deleted_sha, "renamed.md", "renamed.md")
        .await
        .unwrap();
    assert!(deleted.blocks.iter().all(|block| block.kind == "removed"));
    assert_eq!(deleted.blocks[0].anchor.as_ref().unwrap().old_line, Some(1));
    assert!(service
        .file_markdown(
            &connection.id,
            42,
            7,
            "../private.md",
            "added.md",
            None,
            Some(refs)
        )
        .await
        .is_err());
}

#[tokio::test]
async fn markdown_rejects_oversized_and_binary_sources_before_parsing() {
    let (service, _directory, connection, source, _) = fixture();
    std::fs::write(source.join("large.md"), vec![b'a'; MAX_SOURCE_BYTES + 1]).unwrap();
    std::fs::write(source.join("binary.md"), b"a\0b").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "Invalid Markdown"]);
    let sha = git(&source, &["rev-parse", "HEAD"]);
    let repository = service.cache_path(&connection.id, 42);
    git(&repository, &["fetch", source.to_str().unwrap(), "main"]);
    let large = service
        .commit_file_markdown(&connection.id, 42, &sha, "large.md", "large.md")
        .await
        .unwrap_err();
    assert!(large.to_string().contains("1 MiB"));
    let binary = service
        .commit_file_markdown(&connection.id, 42, &sha, "binary.md", "binary.md")
        .await
        .unwrap_err();
    assert!(binary.to_string().contains("binary data"));
}

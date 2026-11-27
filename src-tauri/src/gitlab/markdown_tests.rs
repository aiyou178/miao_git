use super::*;
use crate::gitlab::cache_tests::{fixture, git};

#[test]
fn changed_blocks_anchor_at_changed_lines_and_context_has_both_coordinates() {
    let old = "# Guide\n\nFirst line\nold detail\n\nLast paragraph\n";
    let new = "# Guide\n\nInserted paragraph\n\nFirst line\nnew detail\n\nLast paragraph\n";
    let patch = "@@ -2,0 +3,2 @@\n+Inserted paragraph\n+\n@@ -4 +6 @@\n-old detail\n+new detail\n";
    let model = prepare_markdown(old, new, patch).unwrap();
    let removed = model
        .blocks
        .iter()
        .find(|block| block.kind == "removed")
        .unwrap();
    assert_eq!(removed.old_range.as_ref().unwrap().start_line, 3);
    assert_eq!(removed.anchor.as_ref().unwrap().old_line, Some(4));
    assert_eq!(removed.anchor.as_ref().unwrap().new_line, None);
    let added = model
        .blocks
        .iter()
        .find(|block| block.source.contains("new detail"))
        .unwrap();
    assert_eq!(added.new_range.as_ref().unwrap().start_line, 5);
    assert_eq!(added.anchor.as_ref().unwrap().new_line, Some(6));
    assert_eq!(added.anchor.as_ref().unwrap().old_line, None);
    let last = model.blocks.last().unwrap();
    assert_eq!(last.kind, "same");
    assert_eq!(last.old_range.as_ref().unwrap().start_line, 6);
    assert_eq!(last.new_range.as_ref().unwrap().start_line, 8);
    assert_eq!(last.anchor.as_ref().unwrap().old_line, Some(6));
    assert_eq!(last.anchor.as_ref().unwrap().new_line, Some(8));
}

#[test]
fn preserves_crlf_unicode_code_whitespace_and_ordered_list_numbers() {
    let blocks = source_blocks("# 中文\r\n\r\nFirst  \r\nSecond\r\n\r\n10. one\r\n1. two\r\n   - nested\r\n\r\n```txt\r\nspace  \r\n```\r\n").unwrap();
    assert_eq!(blocks.len(), 5);
    assert_eq!(blocks[1].range.start_line, 3);
    assert_eq!(blocks[1].range.end_line, 4);
    assert!(blocks[1].source.contains("First  \r\nSecond"));
    assert!(blocks[2].source.starts_with("10. one"));
    assert!(blocks[3].source.starts_with("11. two"));
    assert!(blocks[3].source.contains("- nested"));
    assert!(blocks[4].source.contains("space  \r\n"));
    let whitespace_change = prepare_markdown(
        "Text  \nNext\n",
        "Text\nNext\n",
        "@@ -1 +1 @@\n-Text  \n+Text\n",
    )
    .unwrap();
    assert_eq!(whitespace_change.blocks.len(), 2);
    assert_eq!(whitespace_change.blocks[0].kind, "removed");
}

#[test]
fn resolves_only_used_references_and_marks_definition_changes() {
    let old = "# Guide\n\nSee [docs][d].\n\nUnrelated paragraph.\n\n[d]: https://a.example\n[unused]: https://unused.example\n";
    let new = old.replace("https://a.example", "https://b.example");
    let model = prepare_markdown(
        old,
        &new,
        "@@ -7 +7 @@\n-[d]: https://a.example\n+[d]: https://b.example\n",
    )
    .unwrap();
    assert_eq!(
        model
            .blocks
            .iter()
            .map(|block| block.kind.as_str())
            .collect::<Vec<_>>(),
        ["same", "removed", "added", "same"]
    );
    assert!(model.blocks[1].source.contains("[d]: https://a.example"));
    assert!(model.blocks[2].source.contains("[d]: https://b.example"));
    assert!(!model
        .blocks
        .iter()
        .any(|block| block.source.contains("unused.example")));
    assert_eq!(model.blocks[3].source, "Unrelated paragraph.");
}

#[test]
fn retains_metadata_footnotes_tables_and_mermaid_as_renderable_fragments() {
    let source = "---\ntitle: Guide\n---\n\nSee note[^n].\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```mermaid\ngraph LR\nA --> B\n```\n\n[^n]: Read [docs][d].\n\n[d]: https://docs.example\n";
    let blocks = source_blocks(source).unwrap();
    assert_eq!(blocks.len(), 4);
    assert!(blocks[0].source.starts_with("```yaml\n"));
    assert_eq!(blocks[0].range.start_line, 1);
    assert_eq!(blocks[0].range.end_line, 3);
    assert!(blocks[1].source.contains("[^n]: Read [docs][d]."));
    assert!(blocks[1].source.contains("[d]: https://docs.example"));
    assert_eq!(blocks[1].range.start_line, 5);
    assert!(blocks[2].source.contains("| 1 | 2 |"));
    assert_eq!(blocks[3].range.start_line, 11);
    assert!(blocks[3].source.starts_with("```mermaid"));
}

#[test]
fn rejects_excessive_blocks_and_inconsistent_comment_positions() {
    let source = (0..MAX_BLOCKS + 1)
        .map(|index| format!("Paragraph {index}.\n\n"))
        .collect::<String>();
    assert!(source_blocks(&source).is_err());
    assert!(prepare_markdown("old\n", "new\n", "@@ -40 +80 @@\n-old\n+new\n").is_err());
}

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
    let refs = GitLabDiffRefsDto {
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

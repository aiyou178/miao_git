use super::*;
#[test]
fn snapshot_identity_changes_when_a_force_push_preserves_the_patch() {
    let mut source = source(PATCH);
    source.commits = vec!["a".repeat(40), "b".repeat(40)];
    let before = snapshot_id("https://github.com/a/b/pull/1/changes", &source).unwrap();
    assert_eq!(
        snapshot_id("https://github.com/a/b/pull/1/changes", &source).unwrap(),
        before
    );
    source.commits[1] = "c".repeat(40);
    assert_ne!(
        snapshot_id("https://github.com/a/b/pull/1/changes", &source).unwrap(),
        before
    );
}

#[test]
fn per_file_review_identity_survives_other_file_and_baseline_changes() {
    let patch = PATCH.replace("--- a/a", "index aaaaaaa..bbbbbbb 100644\n--- a/a");
    let original = parse(source(&patch)).unwrap();
    let baseline = parse(source(&patch.replace("aaaaaaa..", "ccccccc.."))).unwrap();
    assert_eq!(original[0].diff.review_key, baseline[0].diff.review_key);
    let updated = parse(source(&patch.replace("..bbbbbbb", "..ddddddd"))).unwrap();
    assert_ne!(original[0].diff.review_key, updated[0].diff.review_key);
    assert_eq!(original[1].diff.review_key, updated[1].diff.review_key);
}

#[test]
fn complete_lfs_pointer_sides_are_reconstructed_and_git_verified() {
    use crate::review::web_sources::*;
    use sha1::{Digest, Sha1};
    let old = format!(
        "version https://git-lfs.github.com/spec/v1\noid sha256:{}\nsize 20\n",
        "a".repeat(64)
    );
    let new = old
        .replace(&"a".repeat(64), &"b".repeat(64))
        .replace("20", "25");
    let oid = |s: &str| {
        let mut h = Sha1::new();
        h.update(format!("blob {}\0", s.len()));
        h.update(s);
        format!("{:x}", h.finalize())
    };
    let patch = format!("diff --git a/a.png b/a.png\n@@ -1,3 +1,3 @@\n version https://git-lfs.github.com/spec/v1\n-oid sha256:{}\n-size 20\n+oid sha256:{}\n+size 25\n", "a".repeat(64), "b".repeat(64));
    assert_eq!(
        complete_blob(&patch, &oid(&old), true).unwrap(),
        old.as_bytes()
    );
    assert_eq!(
        complete_blob(&patch, &oid(&new), false).unwrap(),
        new.as_bytes()
    );
    assert!(complete_blob(&patch, &oid(&old), false).is_none());
    assert!(complete_blob(
        &patch.replace(" version https://git-lfs.github.com/spec/v1\n", ""),
        &oid(&new),
        false
    )
    .is_none());
    let added = "@@ -0,0 +1,1 @@\n+hello\n\\ No newline at end of file\n";
    assert_eq!(
        complete_blob(added, &oid("hello"), false).unwrap(),
        b"hello"
    );
}
#[test]
fn website_downloads_allow_only_exact_files_on_github_storage() {
    use crate::review::web_sources::allows_download;
    let route = "/owner/repo/raw/abc/images/a.png";
    for url in [
        "https://github.com/owner/repo/raw/abc/images/a.png",
        "https://raw.githubusercontent.com/owner/repo/abc/images/a.png",
        "https://media.githubusercontent.com/media/owner/repo/abc/images/a.png?token=fixture",
        "https://media.githubusercontent.com/media/owner/repo/refs/heads/abc/images/a.png",
    ] {
        assert!(
            allows_download(route, &url::Url::parse(url).unwrap()),
            "{url}"
        );
    }
    for url in [
        "https://evil.test/media/owner/repo/abc/images/a.png",
        "http://media.githubusercontent.com/media/owner/repo/abc/images/a.png",
        "https://media.githubusercontent.com/media/other/repo/abc/images/a.png",
        "https://media.githubusercontent.com/media/owner/repo/def/images/a.png",
        "https://media.githubusercontent.com/media/owner/repo/abc/images/secret.png",
        "https://user@media.githubusercontent.com/media/owner/repo/abc/images/a.png",
        "https://media.githubusercontent.com:444/media/owner/repo/abc/images/a.png",
    ] {
        assert!(
            !allows_download(route, &url::Url::parse(url).unwrap()),
            "{url}"
        );
    }
}
const PATCH:&str="diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/b b/b\nnew file mode 100644\nindex 0000000..e69de29\n";
fn source(patch: &str) -> Source {
    Source {
        trees: vec![],
        commits: vec![],
        commentable: false,
        count: 2,
        added: 1,
        removed: 1,
        patch: patch.into(),
    }
}
#[test]
fn validates_hunks_and_independent_totals() {
    let files = parse(source(PATCH)).unwrap();
    assert_eq!(files[1].diff.new_path, "b");
    assert!(parse(source(&PATCH.replace("+new\n", ""))).is_none());
    assert!(parse(Source {
        count: 1,
        ..source(PATCH)
    })
    .is_none());
    assert!(parse(Source {
        added: 0,
        ..source(PATCH)
    })
    .is_none());
    assert!(parse(source(
        &PATCH.replace("new file mode 100644", "Unrecognized binary marker")
    ))
    .is_none());
}

#[test]
fn reconstruct_verified_sources_preserve_context_and_final_newline() {
    use crate::review::web_sources::*;
    let patch="diff --git a/f b/f\nindex 1111111..2222222 100644\n@@ -3,2 +3,2 @@\n before\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n";
    let file = parse(Source {
        count: 1,
        patch: patch.into(),
        ..source(patch)
    })
    .unwrap()
    .remove(0);
    let new = "one\ntwo\nbefore\nnew";
    let old = reverse(new, patch).unwrap();
    assert_eq!(old, "one\ntwo\nbefore\nold");
    assert!(reverse("one\ntwo\nwrong\nnew", patch).is_none());
    assert!(expanded(&file, &old, new, 23, false)
        .unwrap()
        .contains("@@ -1,4 +1,4 @@\n one\n two\n before"));
    assert!(matches_blob(b"", "e69de29"));
    assert!(!matches_blob(b"oops", "e69de29"));
    let mut file = file;
    file.diff.patch = Some(patch.replace("+new", "+o ld"));
    assert!(without_whitespace(&file).is_none());
}

use super::*;
const PATCH:&str="diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/b b/b\nnew file mode 100644\nindex 0000000..e69de29\n";
fn source(patch: &str) -> Source {
    Source {
        trees: vec![],
        commits: vec![],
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

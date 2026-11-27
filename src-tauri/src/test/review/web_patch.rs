use super::*;
const PATCH:&str="diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/b b/b\nnew file mode 100644\nindex 0000000..e69de29\n";
fn source(patch: &str) -> Source {
    Source {
        count: 2,
        added: 1,
        removed: 1,
        patch: patch.into(),
    }
}
#[test]
fn validates_hunks_and_independent_totals() {
    let files = parse(source(PATCH)).unwrap();
    assert_eq!(files[1].path, "b");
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
        &PATCH.replace("new file mode 100644", "Binary files a/b and b/b differ")
    ))
    .is_none());
}

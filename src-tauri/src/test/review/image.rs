use super::*;
#[test]
fn lfs_images_are_bounded_and_bound_to_the_pointer_digest_and_size() {
    let body = include_bytes!("../fixtures/images/preview.png");
    let pointer = format!(
        "version https://git-lfs.github.com/spec/v1\noid sha256:{:x}\nsize {}\n",
        Sha256::digest(body),
        body.len()
    );
    let parsed = LfsPointer::parse(pointer.as_bytes()).unwrap().unwrap();
    parsed.verify(body).unwrap();
    let mut corrupt = body.to_vec();
    corrupt[100] ^= 1;
    assert!(parsed.verify(&corrupt).is_err());
    assert!(parsed.verify(&body[..body.len() - 1]).is_err());
    assert!(LfsPointer::parse(body).unwrap().is_none());
    for bad in [
        pointer.replace("spec/v1", "spec/v2"),
        pointer.replace("sha256:", "sha1:"),
        pointer.replace(&parsed.oid, "ab"),
        pointer.replace(&parsed.oid, &"z".repeat(64)),
        pointer.replace(&format!("size {}", body.len()), "size -1"),
        pointer.replace(&format!("size {}", body.len()), "size 8388609"),
        format!("{pointer}size 1\n"),
    ] {
        assert!(LfsPointer::parse(bad.as_bytes()).is_err());
    }
}
#[test]
fn identifies_common_image_formats_and_encodes_without_inserting_html() {
    for (bytes, mime) in [
        (b"\x89PNG\r\n\x1a\n".as_slice(), "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF89a", "image/gif"),
        (b"RIFF\0\0\0\0WEBP", "image/webp"),
        (b"BMrest", "image/bmp"),
        (b"\0\0\x01\0rest", "image/x-icon"),
        (b"\0\0\0\x18ftypavif", "image/avif"),
    ] {
        let blob = preview(bytes, "picture", "new").unwrap();
        assert_eq!(blob.media_type, mime);
        assert!(blob.data_url.starts_with(&format!("data:{mime};base64,")));
    }
    let svg=br##"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><defs><linearGradient id="x"/></defs><path fill="url(#x)" d="M0 0h16v16H0z"/></svg>"##;
    assert_eq!(media_type(svg), Some("image/svg+xml"));
    for body in [
        b"<html>login</html>".as_slice(),
        b"<svg><script>alert(1)</script></svg>",
        b"<svg onload='x'/>",
        b"<!DOCTYPE svg><svg/>",
        b"<svg><image href='https://example.test/x'/></svg>",
        b"<svg><foreignObject/></svg>",
        b"<svg><g></svg>",
        br##"<svg><g fill="url(#x) url(https://example.test/a)"/></svg>"##,
    ] {
        assert_eq!(media_type(body), None, "{}", String::from_utf8_lossy(body));
    }
    assert!(preview(&vec![0; 8 * 1024 * 1024 + 1], "large.png", "new").is_err());
    assert!(preview(b"GIF89a", "file.gif", "invalid").is_err());
}

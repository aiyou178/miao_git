use super::*;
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

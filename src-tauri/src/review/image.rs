//! Image bodies stay in an image element, never in the application's DOM.
use crate::{
    error::{AppError, AppResult},
    models::ReviewDiffBlob,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use quick_xml::{events::Event, Reader};
use sha2::{Digest, Sha256};

pub(crate) const LIMIT: usize = 8 * 1024 * 1024;
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LfsPointer {
    pub oid: String,
    pub size: u64,
}
impl LfsPointer {
    pub fn parse(bytes: &[u8]) -> AppResult<Option<Self>> {
        if !bytes.starts_with(b"version https://git-lfs.github.com/spec/") {
            return Ok(None);
        }
        let invalid = || AppError::InvalidInput("Invalid Git LFS image pointer".into());
        if bytes.len() > 1024 {
            return Err(invalid());
        }
        let text = std::str::from_utf8(bytes).map_err(|_| invalid())?;
        let mut lines = text.lines();
        if lines.next() != Some("version https://git-lfs.github.com/spec/v1") {
            return Err(invalid());
        }
        let oid = lines
            .next()
            .and_then(|v| v.strip_prefix("oid sha256:"))
            .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(invalid)?;
        let size = lines
            .next()
            .and_then(|v| v.strip_prefix("size "))
            .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or_else(invalid)?;
        if lines.next().is_some() {
            return Err(invalid());
        }
        if size > LIMIT as u64 {
            return Err(AppError::InvalidInput(
                "Image exceeds the 8 MiB preview limit".into(),
            ));
        }
        Ok(Some(Self {
            oid: oid.to_ascii_lowercase(),
            size,
        }))
    }
    pub fn verify(&self, bytes: &[u8]) -> AppResult<()> {
        if bytes.len() as u64 != self.size || format!("{:x}", Sha256::digest(bytes)) != self.oid {
            return Err(AppError::InvalidInput(
                "Git LFS image does not match the reviewed revision".into(),
            ));
        }
        Ok(())
    }
}

pub(crate) async fn read_body(response: reqwest::Response, limit: usize) -> AppResult<Vec<u8>> {
    use futures_util::StreamExt;
    if !response.status().is_success() {
        return Err(AppError::Runtime(format!(
            "Image download failed ({})",
            response.status()
        )));
    }
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(AppError::InvalidInput(
            "Image download exceeds the size limit".into(),
        ));
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::Runtime("Image download interrupted".into()))?;
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(AppError::InvalidInput(
                "Image download exceeds the size limit".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(crate) fn media_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.starts_with(b"\0\0\x01\0") {
        Some("image/x-icon")
    } else if bytes.get(4..8) == Some(b"ftyp")
        && bytes
            .get(8..12)
            .is_some_and(|b| b == b"avif" || b == b"avis")
    {
        Some("image/avif")
    } else if static_svg(bytes) {
        Some("image/svg+xml")
    } else {
        None
    }
}
fn static_svg(bytes: &[u8]) -> bool {
    if bytes.len() > 8 * 1024 * 1024 || std::str::from_utf8(bytes).is_err() {
        return false;
    }
    let mut reader = Reader::from_reader(bytes);
    let (mut depth, mut root) = (0usize, false);
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag) | Event::Empty(tag)) => {
                if depth == 0 {
                    if root || tag.name().as_ref() != "svg" {
                        return false;
                    }
                    root = true;
                }
                let name = tag.local_name().as_ref().to_ascii_lowercase();
                if matches!(
                    name.as_str(),
                    "script"
                        | "foreignobject"
                        | "iframe"
                        | "object"
                        | "embed"
                        | "animate"
                        | "animatemotion"
                        | "animatetransform"
                        | "set"
                ) {
                    return false;
                }
                for attr in tag.attributes() {
                    let Ok(attr) = attr else {
                        return false;
                    };
                    let key = attr.key.local_name().as_ref().to_ascii_lowercase();
                    let Ok(value) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    else {
                        return false;
                    };
                    if key.starts_with("on")
                        || ((key == "href" || key == "src") && !value.starts_with('#'))
                    {
                        return false;
                    }
                    // Paint servers may reference a local gradient or mask.
                    let v = value.to_ascii_lowercase();
                    let compact: String = v.chars().filter(|c| !c.is_whitespace()).collect();
                    if compact.contains("@import")
                        || compact
                            .split("url(")
                            .skip(1)
                            .any(|part| !part.starts_with('#'))
                    {
                        return false;
                    }
                }
                // Empty tags do not alter depth.
                let end = reader.buffer_position() as usize;
                if !bytes.get(..end).is_some_and(|b| b.ends_with(b"/>")) {
                    depth += 1;
                }
            }
            Ok(Event::End(_)) => {
                if depth == 0 {
                    return false;
                }
                depth -= 1;
            }
            Ok(Event::DocType(_) | Event::PI(_) | Event::CData(_)) => return false,
            // CSS can contain remote resources; plain SVG geometry is sufficient
            // for previews. The original file remains available as source.
            Ok(Event::Text(text)) => {
                let text = text.as_ref();
                let t = text.to_ascii_lowercase();
                if t.contains("@import") || t.contains("url(") {
                    return false;
                }
                if depth == 0 && !text.trim().is_empty() {
                    return false;
                }
            }
            Ok(Event::Eof) => return root && depth == 0,
            Err(_) => return false,
            _ => {}
        }
    }
}
pub(crate) fn preview(bytes: &[u8], path: &str, side: &str) -> AppResult<ReviewDiffBlob> {
    if !matches!(side, "old" | "new") {
        return Err(AppError::InvalidInput("Invalid image side".into()));
    }
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(AppError::InvalidInput(
            "Image exceeds the 8 MiB preview limit".into(),
        ));
    }
    let media = media_type(bytes)
        .ok_or_else(|| AppError::InvalidInput("Unsupported image format".into()))?;
    Ok(ReviewDiffBlob {
        side: side.into(),
        path: path.into(),
        media_type: media.into(),
        size: bytes.len() as u64,
        data_url: format!("data:{media};base64,{}", STANDARD.encode(bytes)),
    })
}
#[cfg(test)]
#[path = "../test/review/image.rs"]
mod tests;

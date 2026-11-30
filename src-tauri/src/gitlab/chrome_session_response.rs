use crate::{
    error::{AppError, AppResult},
    forge::chrome_session_import::ImportedCookie,
};
use cookie::{Cookie, SameSite};
use reqwest::{
    header::{HeaderMap, HeaderValue, SET_COOKIE},
    Url,
};
use zeroize::Zeroizing;

const MAX_COOKIES: usize = 16;
const MAX_VALUE_BYTES: usize = 16 * 1024;
const MAX_AUTH_HEADER_BYTES: usize = 20 * 1024;
const MAX_EXPIRATION: f64 = 253_402_300_799.0;

fn unsupported_cookie() -> AppError {
    AppError::Security("GitLab returned a login cookie whose attributes cannot be imported".into())
}

fn auth_name(name: &[u8]) -> bool {
    matches!(name, b"_gitlab_session" | b"remember_user_token")
}

fn auth_header(header: &HeaderValue) -> bool {
    let first = header
        .as_bytes()
        .split(|byte| *byte == b';')
        .next()
        .unwrap_or_default();
    let name = first.split(|byte| *byte == b'=').next().unwrap_or_default();
    let start = name
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(name.len());
    let end = name
        .iter()
        .rposition(|byte| !byte.is_ascii_whitespace())
        .map_or(start, |index| index + 1);
    auth_name(&name[start..end])
}

// The cookie crate deliberately ignores malformed known attributes. That is
// suitable for a general browser parser, but cannot establish that a native
// import preserved the authentication cookie's scope and lifetime.
fn validate_attributes(raw: &str) -> AppResult<()> {
    let mut seen = std::collections::HashSet::new();
    for attribute in raw.split(';').skip(1) {
        let (key, value) = attribute
            .split_once('=')
            .map_or((attribute.trim(), None), |(key, value)| {
                (key.trim(), Some(value.trim()))
            });
        let key = key.to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "domain" | "path" | "max-age" | "expires" | "samesite"
        ) {
            if !seen.insert(key.clone()) || value.is_none_or(str::is_empty) {
                return Err(unsupported_cookie());
            }
        }
        if key == "max-age" {
            let value = value.unwrap_or_default();
            let digits = value.strip_prefix('-').unwrap_or(value);
            if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(unsupported_cookie());
            }
        }
    }
    Ok(())
}

/// Apply the authenticated, same-origin response's Cookie replacements before
/// importing them into WebKit. Values remain entirely inside the native layer.
pub(super) fn merge_response_cookies(
    mut cookies: Vec<ImportedCookie>,
    headers: &HeaderMap,
    site: &Url,
    now: f64,
) -> AppResult<Vec<ImportedCookie>> {
    if site.scheme() != "https"
        || !site.username().is_empty()
        || site.password().is_some()
        || site.query().is_some()
        || site.fragment().is_some()
        || site.path() != "/"
    {
        return Err(AppError::Security(
            "GitLab login response has an invalid import origin".into(),
        ));
    }
    let host = site.host_str().ok_or_else(|| {
        AppError::Security("GitLab login response has an invalid import origin".into())
    })?;
    if !now.is_finite() || now < 0.0 || now >= MAX_EXPIRATION {
        return Err(AppError::Runtime(
            "GitLab login response has an invalid verification time".into(),
        ));
    }
    if cookies.len() > MAX_COOKIES {
        return Err(unsupported_cookie());
    }
    // A Cookie may have expired while the system authorization prompt was open.
    cookies.retain(|cookie| cookie.expires_unix.is_none_or(|expiry| expiry > now));
    let mut auth_headers = 0;
    for header in headers.get_all(SET_COOKIE).iter() {
        // An unrelated malformed Cookie must neither abort the login import nor
        // leak its contents through a parser error.
        if !auth_header(header) {
            continue;
        }
        auth_headers += 1;
        if auth_headers > MAX_COOKIES || header.as_bytes().len() > MAX_AUTH_HEADER_BYTES {
            return Err(unsupported_cookie());
        }
        let raw = header.to_str().map_err(|_| unsupported_cookie())?;
        if raw.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
            return Err(unsupported_cookie());
        }
        validate_attributes(raw)?;
        let parsed = Cookie::parse(raw).map_err(|_| unsupported_cookie())?;
        if !auth_name(parsed.name().as_bytes())
            || parsed.partitioned().is_some()
            || parsed.path() != Some("/")
        {
            return Err(unsupported_cookie());
        }
        let (domain, host_only) = match parsed.domain() {
            None => (host.to_owned(), true),
            Some(domain) if domain.eq_ignore_ascii_case(host) => (format!(".{host}"), false),
            _ => return Err(unsupported_cookie()),
        };
        let has_expires = raw.split(';').skip(1).any(|attribute| {
            attribute
                .split_once('=')
                .is_some_and(|(key, _)| key.trim().eq_ignore_ascii_case("expires"))
        });
        let expires_unix = if let Some(max_age) = parsed.max_age() {
            // Max-Age takes precedence even if Expires says the opposite.
            Some(if max_age.is_zero() || max_age.is_negative() {
                now
            } else {
                now + max_age.whole_seconds() as f64
            })
        } else if let Some(expires) = parsed.expires_datetime() {
            Some(expires.unix_timestamp() as f64)
        } else if has_expires {
            return Err(unsupported_cookie());
        } else {
            None
        };
        if expires_unix.is_some_and(|expiry| !expiry.is_finite() || expiry > MAX_EXPIRATION) {
            return Err(unsupported_cookie());
        }
        let same_key = |cookie: &ImportedCookie| {
            cookie.name == parsed.name() && cookie.domain == domain && cookie.path == "/"
        };
        if expires_unix.is_some_and(|expiry| expiry <= now) {
            // Deletions introduce no live cookie, so policy flags need not be
            // present. Domain, path and partition scope still must be valid.
            cookies.retain(|cookie| !same_key(cookie));
            continue;
        }
        if parsed.secure() != Some(true)
            || parsed.value().is_empty()
            || parsed.value().len() > MAX_VALUE_BYTES
            || parsed.value().bytes().any(|byte| {
                !(0x21..=0x7e).contains(&byte) || matches!(byte, b'"' | b',' | b';' | b'\\')
            })
        {
            return Err(unsupported_cookie());
        }
        let same_site = match parsed.same_site() {
            Some(SameSite::Lax) => "Lax",
            Some(SameSite::Strict) => "Strict",
            Some(SameSite::None) => "None",
            None => return Err(unsupported_cookie()),
        };
        let existing = cookies.iter().position(same_key);
        let replacement = ImportedCookie {
            name: parsed.name().to_owned(),
            value: Zeroizing::new(parsed.value().to_owned()),
            domain,
            host_only,
            path: "/".into(),
            secure: true,
            http_only: parsed.http_only().unwrap_or(false),
            same_site: Some(same_site.into()),
            expires_unix,
        };
        if let Some(index) = existing {
            cookies[index] = replacement;
        } else {
            cookies.push(replacement);
        }
        if cookies.len() > MAX_COOKIES {
            return Err(unsupported_cookie());
        }
    }
    Ok(cookies)
}

#[cfg(test)]
#[path = "../test/forge/chrome_session_response.rs"]
mod tests;

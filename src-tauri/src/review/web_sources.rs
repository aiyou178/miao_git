//! Work only on the validated patch and verified Git blobs. Repository filenames
//! never become local filesystem paths or Git arguments.
use super::web_patch::File;
use sha1::{Digest, Sha1};
use similar::{capture_diff_slices_deadline, Algorithm, DiffTag};
use std::{
    fmt::Write,
    time::{Duration, Instant},
};

pub fn matches_blob(bytes: &[u8], oid: &str) -> bool {
    let mut hash = Sha1::new();
    hash.update(format!("blob {}\0", bytes.len()));
    hash.update(bytes);
    format!("{:x}", hash.finalize()).starts_with(oid)
}
// Reconstruct the other side without applying an untrusted patch to the filesystem.
pub fn reverse(new: &str, patch: &str) -> Option<String> {
    let lines: Vec<_> = new.split_inclusive('\n').collect();
    let mut at = 0;
    let mut old = String::new();
    let mut parts = patch.split_inclusive('\n').peekable();
    let mut started = false;
    while let Some(line) = parts.next() {
        if line.starts_with("@@ ") {
            let pos = line.split_whitespace().nth(2)?.strip_prefix('+')?;
            let (start, n) = pos.split_once(',').unwrap_or((pos, "1"));
            let start = start.parse::<usize>().ok()?;
            let index = if n == "0" {
                start
            } else {
                start.checked_sub(1)?
            };
            for s in lines.get(at..index)? {
                old.push_str(s);
            }
            at = index;
            started = true;
            continue;
        }
        if !started {
            continue;
        }
        let (tag, mut body) = line.split_at_checked(1)?;
        if parts
            .peek()
            .is_some_and(|l| l.starts_with("\\ No newline at end of file"))
        {
            body = body.strip_suffix('\n')?;
            parts.next();
        }
        if tag != "-" {
            if *lines.get(at)? != body {
                return None;
            }
            at += 1;
        }
        if tag != "+" {
            old.push_str(body);
        }
    }
    for line in lines.get(at..)? {
        old.push_str(line);
    }
    Some(old)
}
pub fn created_text(patch: &str) -> String {
    let mut text = String::new();
    for line in patch
        .split_inclusive('\n')
        .skip_while(|s| !s.starts_with("@@ "))
    {
        if let Some(body) = line.strip_prefix('+') {
            text.push_str(body)
        } else if line.starts_with("\\ No newline") {
            text.pop();
        }
    }
    text
}
// Re-diff within each source hunk using whitespace-insensitive line keys. Preserve
// both starting coordinates and original payload for the text that is displayed.
pub fn without_whitespace(f: &File) -> Option<crate::models::DiffFile> {
    let mut file = f.diff.clone();
    if file.binary {
        return Some(file);
    }
    let patch = file.patch.as_deref()?;
    let mut output = String::new();
    let (mut adds, mut dels) = (0, 0);
    let mut lines = patch.lines().peekable();
    while lines.peek().is_some_and(|l| !l.starts_with("@@ ")) {
        writeln!(output, "{}", lines.next()?).ok()?;
    }
    while let Some(header) = lines.next() {
        let (mut a, mut b) = (vec![], vec![]);
        while let Some(l) = lines.next_if(|l| !l.starts_with("@@ ")) {
            let Some(body) = l.get(1..) else { continue };
            match l.as_bytes()[0] {
                b' ' => {
                    a.push(body);
                    b.push(body)
                }
                b'-' => a.push(body),
                b'+' => b.push(body),
                _ => {}
            }
        }
        let keys = |v: &Vec<&str>| {
            v.iter()
                .map(|s| {
                    s.chars()
                        .filter(|c| !c.is_ascii_whitespace())
                        .collect::<String>()
                })
                .collect::<Vec<_>>()
        };
        let (ak, bk) = (keys(&a), keys(&b));
        if ak == bk {
            continue;
        }
        writeln!(output, "{header}").ok()?;
        for op in capture_diff_slices_deadline(
            Algorithm::Patience,
            &ak,
            &bk,
            Some(Instant::now() + Duration::from_millis(30)),
        ) {
            if op.tag() == DiffTag::Equal {
                for l in &b[op.new_range()] {
                    writeln!(output, " {l}").ok()?;
                }
            } else {
                for l in &a[op.old_range()] {
                    dels += 1;
                    writeln!(output, "-{l}").ok()?;
                }
                for l in &b[op.new_range()] {
                    adds += 1;
                    writeln!(output, "+{l}").ok()?;
                }
            }
        }
    }
    if adds + dels == 0 && file.change_kind == "modified" && !output.contains("\nold mode ") {
        return None;
    }
    file.patch = Some(output);
    file.additions = Some(adds);
    file.deletions = Some(dels);
    Some(file)
}

pub fn expanded(file: &File, old: &str, new: &str, context: usize, ignore: bool) -> Option<String> {
    let patch = file.diff.patch.as_deref()?;
    let mut iter = patch.split_inclusive('\n').peekable();
    let mut result = String::new();
    while let Some(line) = iter.next_if(|s| !s.starts_with("@@ ")) {
        result.push_str(line);
    }
    let a = old.split_inclusive('\n').collect::<Vec<_>>();
    let b = new.split_inclusive('\n').collect::<Vec<_>>();
    let mut hunks = vec![];
    while let Some(header) = iter.next() {
        let mut fields = header.split_whitespace().skip(1);
        let range = |s: &str| {
            let (i, n) = s.get(1..)?.split_once(',').unwrap_or((s.get(1..)?, "1"));
            let n = n.parse::<usize>().ok()?;
            let i = i.parse::<usize>().ok()?;
            Some((if n == 0 { i } else { i.checked_sub(1)? }, n))
        };
        let (i, n) = range(fields.next()?)?;
        let (j, m) = range(fields.next()?)?;
        let mut body = String::new();
        while let Some(l) = iter.next_if(|s| !s.starts_with("@@ ")) {
            body.push_str(l);
        }
        hunks.push((i, n, j, m, body));
    }
    let mut end = 0;
    for (k, (i, n, j, m, body)) in hunks.iter().enumerate() {
        let before = (*i)
            .checked_sub(end)?
            .min(*j)
            .min(context.saturating_sub(3));
        let ai = i.checked_add(*n)?;
        let bj = j.checked_add(*m)?;
        let after = hunks
            .get(k + 1)
            .map(|h| h.0)
            .unwrap_or(a.len())
            .checked_sub(ai)?
            .min(b.len().checked_sub(bj)?)
            .min(context.saturating_sub(3));
        let emit = |s: &mut String, line: &str| {
            s.push(' ');
            s.push_str(line);
            if !line.ends_with('\n') {
                s.push_str("\n\\ No newline at end of file\n");
            }
        };
        let an = n + before + after;
        let bn = m + before + after;
        writeln!(
            result,
            "@@ -{},{} +{},{} @@",
            i - before + usize::from(an > 0),
            an,
            j - before + usize::from(bn > 0),
            bn
        )
        .ok()?;
        for line in a.get(i - before..*i)? {
            emit(&mut result, line);
        }
        result.push_str(body);
        for line in a.get(ai..ai + after)? {
            emit(&mut result, line);
        }
        end = ai + after;
    }
    if ignore {
        let mut f = file.clone();
        f.diff.patch = Some(result);
        Some(
            without_whitespace(&f)
                .and_then(|v| v.patch)
                .unwrap_or_default(),
        )
    } else {
        Some(result)
    }
}

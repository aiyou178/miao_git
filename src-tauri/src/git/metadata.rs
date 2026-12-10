use crate::{
    error::{AppError, AppResult},
    models::DiffFile,
};
use std::collections::HashMap;
pub(crate) fn parse_name_status(output: &[u8]) -> AppResult<Vec<DiffFile>> {
    let parts = output
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    let mut files = Vec::new();
    let mut index = 0;
    while index < parts.len() {
        let header = std::str::from_utf8(parts[index])
            .map_err(|_| AppError::Runtime("Git diff metadata is not UTF-8".into()))?;
        let raw = if header.starts_with(':') {
            let fields: Vec<_> = header.split_whitespace().collect();
            if fields.len() != 5 {
                return Err(AppError::Runtime("Git raw metadata is invalid".into()));
            }
            Some(fields)
        } else {
            None
        };
        let status = raw.as_ref().map_or(header, |fields| fields[4]);
        index += 1;
        if index >= parts.len() {
            return Err(AppError::Runtime("Git diff metadata is truncated".into()));
        }
        let first = std::str::from_utf8(parts[index])
            .map_err(|_| AppError::Runtime("Git path is not UTF-8".into()))?
            .to_owned();
        index += 1;
        let (old_path, new_path) = if status.starts_with('R') || status.starts_with('C') {
            if index >= parts.len() {
                return Err(AppError::Runtime("Git rename metadata is truncated".into()));
            }
            let second = std::str::from_utf8(parts[index])
                .map_err(|_| AppError::Runtime("Git path is not UTF-8".into()))?
                .to_owned();
            index += 1;
            (first, second)
        } else {
            (first.clone(), first)
        };
        let change_kind = match status.as_bytes().first().copied() {
            Some(b'A') => "added",
            Some(b'D') => "deleted",
            Some(b'R') => "renamed",
            Some(b'C') => "copied",
            _ => "modified",
        };
        let review_key = raw.as_ref().map(|fields| {
            let blob = if change_kind == "deleted" {
                fields[2]
            } else {
                fields[3]
            };
            crate::review::viewed::file_key(&new_path, change_kind, blob)
        });
        files.push(DiffFile {
            old_path,
            new_path,
            change_kind: change_kind.into(),
            additions: None,
            deletions: None,
            binary: false,
            too_large: false,
            patch: None,
            review_key,
        });
    }
    Ok(files)
}

pub(crate) fn apply_numstat(files: &mut [DiffFile], output: &[u8]) -> AppResult<()> {
    let file_indexes = files
        .iter()
        .enumerate()
        .flat_map(|(index, file)| {
            [
                (file.new_path.clone(), index),
                (file.old_path.clone(), index),
            ]
        })
        .collect::<HashMap<_, _>>();
    let mut records = output.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(3, |byte| *byte == b'\t');
        let additions = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat additions are missing".into()))?;
        let deletions = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat deletions are missing".into()))?;
        let inline_path = fields
            .next()
            .ok_or_else(|| AppError::Runtime("Git numstat path is missing".into()))?;
        let path = if inline_path.is_empty() {
            records
                .next()
                .ok_or_else(|| AppError::Runtime("Git rename source path is missing".into()))?;
            records
                .next()
                .ok_or_else(|| AppError::Runtime("Git rename target path is missing".into()))?
        } else {
            inline_path
        };
        let path = std::str::from_utf8(path)
            .map_err(|_| AppError::Runtime("Git numstat path is not UTF-8".into()))?;
        if let Some(index) = file_indexes.get(path).copied() {
            let binary = additions == b"-" || deletions == b"-";
            files[index].binary = binary;
            files[index].additions = parse_numstat_count(additions)?;
            files[index].deletions = parse_numstat_count(deletions)?;
        }
    }
    // Whitespace-only or mode-only changes can have no numstat record.
    for file in files {
        if !file.binary {
            file.additions.get_or_insert(0);
            file.deletions.get_or_insert(0);
        }
    }
    Ok(())
}

fn parse_numstat_count(value: &[u8]) -> AppResult<Option<i64>> {
    if value == b"-" {
        return Ok(None);
    }
    std::str::from_utf8(value)
        .map_err(|_| AppError::Runtime("Git numstat count is not UTF-8".into()))?
        .parse::<i64>()
        .map(Some)
        .map_err(|_| AppError::Runtime("Git numstat count is invalid".into()))
}

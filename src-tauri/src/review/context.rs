//! A gap is half-open and one-based on each side. Only an unbounded tail can
//! end at EOF. The patch supplies the two cursors, including insertion offsets.
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};

const STEP: usize = 20;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Before,
    After,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub old_start: usize,
    pub new_start: usize,
    pub length: Option<usize>,
    pub direction: Direction,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub old_start: usize,
    pub new_start: usize,
    pub lines: Vec<String>,
    pub total_lines: usize,
}

impl Gap {
    pub(crate) fn read(self, bytes: &[u8]) -> AppResult<Page> {
        let invalid = || AppError::InvalidInput("Invalid diff context range".into());
        if self.old_start == 0 || self.new_start == 0 || self.length == Some(0) {
            return Err(invalid());
        }
        let text = std::str::from_utf8(bytes)
            .ok()
            .filter(|s| !s.contains('\0'))
            .ok_or_else(|| AppError::InvalidInput("File is not UTF-8 text".into()))?;
        let total_lines = text.lines().count();
        let remaining = total_lines
            .checked_sub(self.new_start - 1)
            .ok_or_else(invalid)?;
        let length = self.length.unwrap_or(remaining);
        if length > remaining || self.old_start.checked_add(length).is_none() {
            return Err(invalid());
        }
        let offset = match self.direction {
            Direction::Before => length.saturating_sub(STEP),
            Direction::After => 0,
        };
        let new_start = self.new_start + offset;
        let mut lines = Vec::new();
        let mut size = 0;
        for line in text.lines().skip(new_start - 1).take(length.min(STEP)) {
            size += line.len();
            if size > 2 * 1024 * 1024 {
                return Err(AppError::InvalidInput(
                    "Context exceeds the 2 MiB preview limit".into(),
                ));
            }
            lines.push(line.to_owned());
        }
        Ok(Page {
            old_start: self.old_start + offset,
            new_start,
            lines,
            total_lines,
        })
    }
}

#[cfg(test)]
#[path = "../test/review/context.rs"]
mod tests;

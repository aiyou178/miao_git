use std::{collections::BTreeMap, ops::Range, sync::Arc, time::Duration};

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};
use similar::{capture_diff_slices_deadline, Algorithm, DiffTag};

use super::{validate_diff_path, GitLabService};
use crate::{
    error::{AppError, AppResult},
    models::{
        GitLabConnectionDto, GitLabDiffLinePointDto, GitLabDiffRefsDto, GitLabDiffSelectionDto,
        GitLabMarkdownBlockDto, GitLabMarkdownDiffDto, GitLabMarkdownRangeDto,
    },
};

const MAX_SOURCE_BYTES: usize = 1024 * 1024;
const MAX_RENDER_BYTES: usize = 4 * 1024 * 1024;
const MAX_BLOCKS: usize = 4096;
static WORKERS: std::sync::LazyLock<Arc<tokio::sync::Semaphore>> =
    std::sync::LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(2)));

impl GitLabService {
    pub async fn file_markdown(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        old_path: &str,
        new_path: &str,
        selection: Option<GitLabDiffSelectionDto>,
        refs: Option<GitLabDiffRefsDto>,
    ) -> AppResult<GitLabMarkdownDiffDto> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let connection = self.get_connection(connection_id)?;
        let (refs, _) = self
            .file_snapshot(&connection, project_id, iid, selection, refs)
            .await?;
        let result = self
            .cached_markdown(&connection, project_id, &refs, old_path, new_path)
            .await;
        if result.is_err()
            && self
                .restore_file_objects(&connection, project_id, iid, &refs)
                .await?
        {
            return self
                .cached_markdown(&connection, project_id, &refs, old_path, new_path)
                .await;
        }
        result
    }

    pub async fn commit_file_markdown(
        &self,
        connection_id: &str,
        project_id: i64,
        commit_sha: &str,
        old_path: &str,
        new_path: &str,
    ) -> AppResult<GitLabMarkdownDiffDto> {
        validate_diff_path(old_path)?;
        validate_diff_path(new_path)?;
        let connection = self.get_connection(connection_id)?;
        let refs = self
            .local_commit_refs(&connection, project_id, commit_sha)
            .await?;
        self.cached_markdown(&connection, project_id, &refs, old_path, new_path)
            .await
    }

    async fn cached_markdown(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        refs: &GitLabDiffRefsDto,
        old_path: &str,
        new_path: &str,
    ) -> AppResult<GitLabMarkdownDiffDto> {
        let repository = self.cache_path(&connection.id, project_id);
        self.diff_cache
            .get_or_try_init(
                &repository,
                serde_json::json!([
                    "markdown-v1",
                    connection.base_url,
                    refs.base_sha,
                    refs.head_sha,
                    old_path,
                    new_path,
                ]),
                || async {
                    let ((old_text, old_object), (new_text, new_object)) = tokio::try_join!(
                        self.markdown_source(connection, project_id, &refs.base_sha, old_path),
                        self.markdown_source(connection, project_id, &refs.head_sha, new_path),
                    )?;
                    if old_object.is_none() && new_object.is_none() {
                        return Err(AppError::NotFound("Markdown file is unavailable".into()));
                    }
                    let empty = if old_object.is_none() || new_object.is_none() {
                        String::from_utf8(
                            self.git_output(
                                &repository,
                                connection,
                                ["hash-object", "-w", "--stdin"],
                            )
                            .await?,
                        )
                        .map_err(|_| AppError::Runtime("Invalid Git object id".into()))?
                    } else {
                        String::new()
                    };
                    let patch = self
                        .git_output(
                            &repository,
                            connection,
                            [
                                "diff",
                                "--no-ext-diff",
                                "--no-textconv",
                                "--unified=0",
                                old_object.as_deref().unwrap_or(empty.trim()),
                                new_object.as_deref().unwrap_or(empty.trim()),
                                "--",
                            ],
                        )
                        .await?;
                    let patch = String::from_utf8(patch)
                        .map_err(|_| AppError::Runtime("Diff is not valid UTF-8".into()))?;
                    let permit =
                        WORKERS.clone().acquire_owned().await.map_err(|_| {
                            AppError::Runtime("Markdown worker is unavailable".into())
                        })?;
                    tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        prepare_markdown(&old_text, &new_text, &patch)
                    })
                    .await
                    .map_err(|error| AppError::Runtime(error.to_string()))?
                },
            )
            .await
    }

    async fn markdown_source(
        &self,
        connection: &GitLabConnectionDto,
        project_id: i64,
        sha: &str,
        path: &str,
    ) -> AppResult<(String, Option<String>)> {
        let repository = self.cache_path(&connection.id, project_id);
        let literal_path = format!(":(literal){path}");
        let entry = self
            .git_output(
                &repository,
                connection,
                ["ls-tree", "--full-tree", "-z", sha, "--", &literal_path],
            )
            .await?;
        if entry.is_empty() {
            return Ok((String::new(), None));
        }
        let header = entry
            .split(|byte| *byte == b'\t')
            .next()
            .unwrap_or_default();
        let header = std::str::from_utf8(header)
            .map_err(|_| AppError::Runtime("Invalid Git tree entry".into()))?;
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 3 || !matches!(fields[0], "100644" | "100755") || fields[1] != "blob" {
            return Err(AppError::InvalidInput(
                "Markdown preview requires a regular text file".into(),
            ));
        }
        let object = fields[2];
        let size = self
            .git_output(&repository, connection, ["cat-file", "-s", object])
            .await?;
        let size = std::str::from_utf8(&size)
            .ok()
            .and_then(|value| value.trim().parse::<usize>().ok())
            .ok_or_else(|| AppError::Runtime("Invalid Git blob size".into()))?;
        if size > MAX_SOURCE_BYTES {
            return Err(AppError::InvalidInput(
                "Markdown file exceeds the 1 MiB rendering limit".into(),
            ));
        }
        let bytes = self
            .git_output(&repository, connection, ["cat-file", "blob", object])
            .await?;
        let text = String::from_utf8(bytes)
            .map_err(|_| AppError::InvalidInput("Markdown is not valid UTF-8".into()))?;
        if text.contains('\0') {
            return Err(AppError::InvalidInput(
                "Markdown contains binary data".into(),
            ));
        }
        Ok((text, Some(object.to_owned())))
    }
}

struct SourceBlock {
    source: String,
    key: String,
    range: GitLabMarkdownRangeDto,
}

#[derive(Default)]
struct RawBlock {
    span: Range<usize>,
    depth: usize,
    references: BTreeMap<usize, Range<usize>>,
    footnotes: Vec<String>,
    footnote_id: Option<String>,
    ordinal: Option<u64>,
    metadata: bool,
}

struct LineIndex(Vec<usize>);

impl LineIndex {
    fn new(text: &str) -> Self {
        Self(
            std::iter::once(0)
                .chain(text.match_indices('\n').map(|(offset, _)| offset + 1))
                .collect(),
        )
    }

    fn line(&self, offset: usize) -> u32 {
        self.0.partition_point(|start| *start <= offset) as u32
    }
}

fn source_blocks(text: &str) -> AppResult<Vec<SourceBlock>> {
    let lines = LineIndex::new(text);
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    let parser = Parser::new_ext(text, options);
    let mut blocks = Vec::new();
    let mut footnotes = BTreeMap::new();
    let mut current: Option<RawBlock> = None;
    let mut depth = 0;
    let mut root_list = false;
    let mut ordinal = None;
    let mut events = parser.into_offset_iter();
    while let Some((event, span)) = events.next() {
        match &event {
            Event::Start(Tag::List(start)) if depth == 0 => {
                root_list = true;
                ordinal = *start;
            }
            Event::Start(tag)
                if depth == 0 || (depth == 1 && root_list && matches!(tag, Tag::Item)) =>
            {
                current = Some(RawBlock {
                    span,
                    depth,
                    ordinal: if root_list { ordinal } else { None },
                    metadata: matches!(tag, Tag::MetadataBlock(_)),
                    footnote_id: match tag {
                        Tag::FootnoteDefinition(id) => Some(id.to_string()),
                        _ => None,
                    },
                    ..Default::default()
                });
                if root_list {
                    ordinal = ordinal.map(|value| value + 1);
                }
            }
            Event::Start(Tag::Link { id, link_type, .. } | Tag::Image { id, link_type, .. }) => {
                if matches!(
                    link_type,
                    LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
                ) {
                    if let (Some(block), Some(definition)) =
                        (current.as_mut(), events.reference_definitions().get(id))
                    {
                        block
                            .references
                            .insert(definition.span.start, definition.span.clone());
                    }
                }
            }
            Event::FootnoteReference(id) => {
                if let Some(block) = current.as_mut() {
                    block.footnotes.push(id.to_string());
                }
            }
            Event::Rule if depth == 0 => blocks.push(RawBlock {
                span,
                ..Default::default()
            }),
            _ => {}
        }
        match event {
            Event::Start(_) => depth += 1,
            Event::End(end) => {
                depth = depth.saturating_sub(1);
                if current.as_ref().is_some_and(|block| block.depth == depth) {
                    let block = current.take().unwrap();
                    if let Some(id) = &block.footnote_id {
                        footnotes.insert(id.clone(), block);
                    } else {
                        blocks.push(block);
                    }
                }
                if depth == 0 && matches!(end, TagEnd::List(_)) {
                    root_list = false;
                    ordinal = None;
                }
            }
            _ => {}
        }
        if blocks.len() > MAX_BLOCKS || footnotes.len() > MAX_BLOCKS {
            return Err(AppError::InvalidInput(
                "Markdown contains too many blocks to render".into(),
            ));
        }
    }
    let mut result = Vec::with_capacity(blocks.len());
    let mut output_bytes = 0;
    for block in blocks {
        let end = text[..block.span.end].trim_end_matches(['\r', '\n']).len();
        if end <= block.span.start {
            continue;
        }
        let original = &text[block.span.start..end];
        let mut key = original.replace("\r\n", "\n");
        let mut source = if block.metadata {
            let content = original.lines().skip(1).collect::<Vec<_>>();
            let content = content[..content.len().saturating_sub(1)].join("\n");
            let fence = "`".repeat(
                content
                    .split(|value| value != '`')
                    .map(str::len)
                    .max()
                    .unwrap_or(0)
                    .max(2)
                    + 1,
            );
            format!("{fence}yaml\n{content}\n{fence}")
        } else if let Some(ordinal) = block.ordinal {
            let digits = original.bytes().take_while(u8::is_ascii_digit).count();
            format!("{ordinal}{}", &original[digits..])
        } else {
            original.to_owned()
        };
        let mut dependencies = block.references;
        let mut pending = block.footnotes;
        let mut visited = std::collections::HashSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id.clone()) {
                continue;
            }
            if let Some(note) = footnotes.get(&id) {
                dependencies.insert(note.span.start, note.span.clone());
                dependencies.extend(note.references.clone());
                pending.extend(note.footnotes.iter().cloned());
            }
        }
        for span in dependencies.into_values() {
            let definition = text[span].trim_end_matches(['\r', '\n']);
            source.push_str("\n\n");
            source.push_str(definition);
            key.push_str("\n\n");
            key.push_str(definition);
        }
        output_bytes += source.len();
        if output_bytes > MAX_RENDER_BYTES {
            return Err(AppError::InvalidInput(
                "Markdown references exceed the rendering limit".into(),
            ));
        }
        result.push(SourceBlock {
            source,
            key,
            range: GitLabMarkdownRangeDto {
                start_line: lines.line(block.span.start),
                end_line: lines.line(end - 1),
            },
        });
    }
    Ok(result)
}

struct Coordinates {
    old_to_new: Vec<Option<u32>>,
    new_to_old: Vec<Option<u32>>,
    old_changed: Vec<bool>,
    new_changed: Vec<bool>,
}

impl Coordinates {
    fn from_patch(old_text: &str, new_text: &str, patch: &str) -> AppResult<Self> {
        let mut result = Self {
            old_to_new: vec![None; old_text.lines().count() + 1],
            new_to_old: vec![None; new_text.lines().count() + 1],
            old_changed: vec![false; old_text.lines().count() + 1],
            new_changed: vec![false; new_text.lines().count() + 1],
        };
        let (mut old, mut new) = (1, 1);
        let mut in_hunk = false;
        for line in patch.lines() {
            if line.starts_with("@@ ") {
                let fields: Vec<_> = line.split_whitespace().collect();
                let target = |value: &str| -> AppResult<usize> {
                    let (start, count) = value[1..].split_once(',').unwrap_or((&value[1..], "1"));
                    let start = start.parse::<usize>().map_err(|_| position_error())?;
                    Ok(start + usize::from(count == "0"))
                };
                let target_old = target(fields.get(1).ok_or_else(position_error)?)?;
                let target_new = target(fields.get(2).ok_or_else(position_error)?)?;
                result.pair_until(&mut old, &mut new, target_old, target_new)?;
                in_hunk = true;
            } else if in_hunk {
                match line.as_bytes().first() {
                    Some(b'-') if old < result.old_changed.len() => {
                        result.old_changed[old] = true;
                        old += 1;
                    }
                    Some(b'+') if new < result.new_changed.len() => {
                        result.new_changed[new] = true;
                        new += 1;
                    }
                    Some(b' ') => {
                        let target_old = old + 1;
                        let target_new = new + 1;
                        result.pair_until(&mut old, &mut new, target_old, target_new)?;
                    }
                    Some(b'\\') => {}
                    _ => return Err(position_error()),
                }
            }
        }
        let old_end = result.old_to_new.len();
        let new_end = result.new_to_old.len();
        result.pair_until(&mut old, &mut new, old_end, new_end)?;
        Ok(result)
    }

    fn pair_until(
        &mut self,
        old: &mut usize,
        new: &mut usize,
        target_old: usize,
        target_new: usize,
    ) -> AppResult<()> {
        if target_old < *old
            || target_new < *new
            || target_old > self.old_to_new.len()
            || target_new > self.new_to_old.len()
            || target_old - *old != target_new - *new
        {
            return Err(position_error());
        }
        while *old < target_old {
            self.old_to_new[*old] = Some(*new as u32);
            self.new_to_old[*new] = Some(*old as u32);
            *old += 1;
            *new += 1;
        }
        Ok(())
    }

    fn anchor(&self, range: &GitLabMarkdownRangeDto, side: &str) -> Option<GitLabDiffLinePointDto> {
        let (changed, paired) = if side == "old" {
            (&self.old_changed, &self.old_to_new)
        } else {
            (&self.new_changed, &self.new_to_old)
        };
        let line = (range.start_line..=range.end_line)
            .find(|line| changed.get(*line as usize) == Some(&true))
            .unwrap_or(range.start_line);
        let other = *paired.get(line as usize)?;
        Some(GitLabDiffLinePointDto {
            side: side.into(),
            old_line: if side == "old" { Some(line) } else { other },
            new_line: if side == "new" { Some(line) } else { other },
        })
    }
}

fn position_error() -> AppError {
    AppError::Runtime("Markdown source and diff coordinates are inconsistent".into())
}

fn prepare_markdown(
    old_text: &str,
    new_text: &str,
    patch: &str,
) -> AppResult<GitLabMarkdownDiffDto> {
    let coordinates = Coordinates::from_patch(old_text, new_text, patch)?;
    let old = source_blocks(old_text)?;
    let new = source_blocks(new_text)?;
    let old_keys: Vec<_> = old.iter().map(|block| &block.key).collect();
    let new_keys: Vec<_> = new.iter().map(|block| &block.key).collect();
    let operations = capture_diff_slices_deadline(
        Algorithm::Patience,
        &old_keys,
        &new_keys,
        Some(std::time::Instant::now() + Duration::from_millis(100)),
    );
    let mut blocks = Vec::new();
    for operation in operations {
        let old_range = operation.old_range();
        let new_range = operation.new_range();
        if operation.tag() == DiffTag::Equal {
            for (before, after) in old[old_range].iter().zip(&new[new_range]) {
                blocks.push(GitLabMarkdownBlockDto {
                    kind: "same".into(),
                    side: "new".into(),
                    source: after.source.clone(),
                    old_range: Some(before.range.clone()),
                    new_range: Some(after.range.clone()),
                    anchor: coordinates.anchor(&after.range, "new"),
                });
            }
        } else {
            for block in &old[old_range] {
                blocks.push(GitLabMarkdownBlockDto {
                    kind: "removed".into(),
                    side: "old".into(),
                    source: block.source.clone(),
                    old_range: Some(block.range.clone()),
                    new_range: None,
                    anchor: coordinates.anchor(&block.range, "old"),
                });
            }
            for block in &new[new_range] {
                blocks.push(GitLabMarkdownBlockDto {
                    kind: "added".into(),
                    side: "new".into(),
                    source: block.source.clone(),
                    old_range: None,
                    new_range: Some(block.range.clone()),
                    anchor: coordinates.anchor(&block.range, "new"),
                });
            }
        }
    }
    if blocks.len() > MAX_BLOCKS
        || blocks.iter().map(|block| block.source.len()).sum::<usize>() > MAX_RENDER_BYTES
    {
        return Err(AppError::InvalidInput(
            "Markdown diff exceeds the rendering limit".into(),
        ));
    }
    Ok(GitLabMarkdownDiffDto { blocks })
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;

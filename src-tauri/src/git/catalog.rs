use super::{diff_cache::DiffCache, metadata, process};
use crate::{
    error::AppResult,
    models::{DiffFile, DiffRefs},
};
use std::path::Path;

pub(crate) async fn files(
    cache: &DiffCache,
    repository: &Path,
    refs: &DiffRefs,
    ignore: bool,
) -> AppResult<Vec<DiffFile>> {
    cache
        .get_or_try_init(
            repository,
            serde_json::json!(["catalog-v2", refs.base_sha, refs.head_sha, ignore]),
            || async {
                let mut args = vec![
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--find-renames",
                    "--raw",
                    "--no-abbrev",
                    "-z",
                ];
                if ignore {
                    args.push("--ignore-all-space");
                }
                args.extend([refs.base_sha.as_str(), refs.head_sha.as_str(), "--"]);
                metadata::parse_name_status(&process::output(repository, &args, None).await?)
            },
        )
        .await
}

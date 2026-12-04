use crate::{error::command_error, gitlab::GitLabService, models::*};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
pub struct AppState {
    pub forge: crate::forge::ForgeService,
    pub db: crate::db::Database,
    pub gitlab: GitLabService,
}

#[tauri::command]
pub fn gitlab_connection_list(state: State<'_, Arc<AppState>>) -> Result<Vec<Connection>, String> {
    state.gitlab.list_connections().map_err(command_error)
}

#[tauri::command]
pub fn gitlab_connection_save(
    state: State<'_, Arc<AppState>>,
    input: ConnectionInput,
) -> Result<Connection, String> {
    state.gitlab.save_connection(input).map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_web_login_start(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<(), String> {
    state
        .gitlab
        .start_web_login(&connection_id)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_web_panel_show(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
    bounds: ReviewWebPanelBounds,
    initial_url: Option<String>,
) -> Result<(), String> {
    state
        .gitlab
        .show_web_panel(&connection_id, &page_id, bounds, initial_url.as_deref())
        .await
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_web_panel_hide(
    state: State<'_, Arc<AppState>>,
    connection_id: Option<String>,
    page_id: Option<String>,
) -> Result<(), String> {
    state
        .gitlab
        .hide_web_panel(connection_id.as_deref(), page_id.as_deref())
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_web_panel_resize(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
    bounds: ReviewWebPanelBounds,
) -> Result<(), String> {
    state
        .gitlab
        .resize_web_panel(&connection_id, &page_id, bounds)
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_web_panel_navigate(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
    url: String,
    allow_diff_navigation: bool,
    return_from_diff: Option<bool>,
) -> Result<(), String> {
    state
        .gitlab
        .navigate_web_panel(
            &connection_id,
            &page_id,
            &url,
            allow_diff_navigation,
            return_from_diff.unwrap_or(false),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_web_panel_reload(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
) -> Result<(), String> {
    state
        .gitlab
        .reload_website(&connection_id, &page_id)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_web_panel_history(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
    go_back: bool,
) -> Result<bool, String> {
    state
        .gitlab
        .web_panel_history(&connection_id, &page_id, go_back)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_web_panel_close(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    page_id: String,
) -> Result<(), String> {
    state
        .gitlab
        .close_web_page(&connection_id, &page_id)
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_connection_test(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<ReviewTestResult, String> {
    state
        .gitlab
        .test_connection(&connection_id)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_connection_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<(), String> {
    state
        .gitlab
        .delete_connection(&connection_id)
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<ReviewRequest>, String> {
    state
        .gitlab
        .list_merge_requests(&connection_id)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_page(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    query: ReviewMergeRequestQuery,
) -> Result<ReviewMergeRequestPage, String> {
    state
        .gitlab
        .merge_request_page(&connection_id, query)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_merge_request_cached_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<ReviewRequest>, String> {
    state
        .gitlab
        .cached_merge_requests(&connection_id)
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .get_merge_request(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_resolve(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    reference: String,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .resolve_merge_request(&connection_id, &reference)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_reference_search(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    kind: String,
    search: String,
) -> Result<Vec<ReviewReferenceSuggestion>, String> {
    state
        .gitlab
        .reference_search(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &kind,
            &search,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_todo_state(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<ReviewTodoState, String> {
    state
        .gitlab
        .todo_state(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_todo_action(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    action: String,
) -> Result<ReviewTodoState, String> {
    state
        .gitlab
        .todo_action(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &action,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_diff_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    selection: Option<ReviewDiffSelection>,
) -> Result<DiffSnapshot, String> {
    state
        .gitlab
        .diff(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            selection,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_diff_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    url: String,
    ignore_whitespace: Option<bool>,
) -> Result<crate::models::ReviewCommitDiff, String> {
    state
        .gitlab
        .commit_diff(&connection_id, &url, ignore_whitespace.unwrap_or(false))
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_file_patch(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    commit_sha: String,
    old_path: String,
    new_path: String,
    context_lines: Option<u32>,
    ignore_whitespace: Option<bool>,
) -> Result<String, String> {
    state
        .gitlab
        .commit_file_patch(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &commit_sha,
            &old_path,
            &new_path,
            context_lines,
            ignore_whitespace.unwrap_or(false),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_file_blob(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    commit_sha: String,
    path: String,
    side: String,
) -> Result<ReviewDiffBlob, String> {
    state
        .gitlab
        .commit_file_blob(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &commit_sha,
            &path,
            &side,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_diff_file_patch(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    old_path: String,
    new_path: String,
    context_lines: Option<u32>,
    selection: Option<ReviewDiffSelection>,
    refs: Option<DiffRefs>,
) -> Result<String, String> {
    state
        .gitlab
        .file_patch(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &old_path,
            &new_path,
            context_lines,
            selection,
            refs,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_diff_file_markdown(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    old_path: String,
    new_path: String,
    selection: Option<ReviewDiffSelection>,
    refs: Option<DiffRefs>,
) -> Result<MarkdownDiff, String> {
    state
        .gitlab
        .file_markdown(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &old_path,
            &new_path,
            selection,
            refs,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_file_markdown(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    commit_sha: String,
    old_path: String,
    new_path: String,
) -> Result<MarkdownDiff, String> {
    state
        .gitlab
        .commit_file_markdown(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &commit_sha,
            &old_path,
            &new_path,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_diff_file_blob(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    path: String,
    side: String,
    selection: Option<ReviewDiffSelection>,
    refs: Option<DiffRefs>,
) -> Result<ReviewDiffBlob, String> {
    state
        .gitlab
        .file_blob(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &path,
            &side,
            selection,
            refs,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Vec<ReviewCommit>, String> {
    state
        .gitlab
        .list_commits(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_context_commit_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Option<Vec<ReviewCommit>>, String> {
    state
        .gitlab
        .context_commits(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_context_commit_update(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    commits: Vec<String>,
    add: bool,
) -> Result<Vec<ReviewCommit>, String> {
    state
        .gitlab
        .update_context_commits(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            commits,
            add,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_diff_version_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Vec<ReviewDiffVersionSummary>, String> {
    state
        .gitlab
        .diff_versions(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_project_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    search: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<ReviewProjectPage, String> {
    state
        .gitlab
        .project_page(
            &connection_id,
            search.as_deref(),
            page.unwrap_or(1),
            per_page.unwrap_or(50),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_branch_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    search: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<ReviewBranchPage, String> {
    state
        .gitlab
        .branch_page(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            search.as_deref(),
            page.unwrap_or(1),
            per_page.unwrap_or(100),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_pipeline_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<ReviewPipelinePage, String> {
    state
        .gitlab
        .pipeline_page(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            page.unwrap_or(1),
            per_page.unwrap_or(50),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_pipeline_job_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    pipeline_id: String,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<ReviewJobPage, String> {
    state
        .gitlab
        .job_page(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&pipeline_id, "pipeline")?,
            page.unwrap_or(1),
            per_page.unwrap_or(50),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_pipeline_action(
    state: State<'_, Arc<AppState>>,
    input: ReviewCiActionInput,
) -> Result<CiRun, String> {
    state
        .gitlab
        .pipeline_action(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_pipeline_report(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    pipeline_id: String,
) -> Result<ReviewPipelineReport, String> {
    state
        .gitlab
        .pipeline_report(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&pipeline_id, "pipeline")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_pipeline_create(
    state: State<'_, Arc<AppState>>,
    input: ReviewPipelineCreateInput,
) -> Result<CiRun, String> {
    state
        .gitlab
        .create_pipeline(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_job_action(
    state: State<'_, Arc<AppState>>,
    input: ReviewCiActionInput,
) -> Result<ReviewJob, String> {
    state.gitlab.job_action(input).await.map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_job_artifacts_download(
    state: State<'_, Arc<AppState>>,
    input: ReviewArtifactDownloadInput,
) -> Result<(), String> {
    state
        .gitlab
        .download_job_artifacts(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_attachment_upload(
    state: State<'_, Arc<AppState>>,
    input: ReviewAttachmentUploadInput,
) -> Result<ReviewAttachment, String> {
    state
        .gitlab
        .upload_attachment(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_create(
    state: State<'_, Arc<AppState>>,
    input: ReviewMergeRequestCreateInput,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .create_merge_request(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_relationships(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<ReviewRelationshipSummary, String> {
    state
        .gitlab
        .relationship_summary(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_deployment_summary(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    sha: String,
) -> Result<ReviewDeploymentSummary, String> {
    state
        .gitlab
        .deployment_summary(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &sha,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_time_stats(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<ReviewTimeStats, String> {
    state
        .gitlab
        .time_stats(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_time_track(
    state: State<'_, Arc<AppState>>,
    input: ReviewTimeTrackingInput,
) -> Result<ReviewTimeStats, String> {
    state
        .gitlab
        .time_tracking(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_commit_revert(
    state: State<'_, Arc<AppState>>,
    input: ReviewCommitRevertInput,
) -> Result<Value, String> {
    state
        .gitlab
        .revert_commit(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_branch_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    branch: String,
) -> Result<(), String> {
    state
        .gitlab
        .delete_branch(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &branch,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_train_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Value, String> {
    state
        .gitlab
        .merge_trains(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_discussion_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Vec<ReviewThread>, String> {
    state
        .gitlab
        .discussions(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_note_update(
    state: State<'_, Arc<AppState>>,
    input: ReviewNoteUpdateInput,
) -> Result<ReviewThread, String> {
    state.gitlab.update_note(input).await.map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_note_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    discussion_id: String,
    note_id: String,
) -> Result<Vec<ReviewThread>, String> {
    state
        .gitlab
        .delete_note(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &discussion_id,
            parse_gitlab_id(&note_id, "note")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_award_emoji_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    note_id: Option<String>,
) -> Result<Vec<ReviewAwardEmoji>, String> {
    state
        .gitlab
        .award_emoji(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            note_id
                .as_deref()
                .map(|value| parse_gitlab_id(value, "note"))
                .transpose()?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_award_emoji_add(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    note_id: Option<String>,
    name: String,
) -> Result<ReviewAwardEmoji, String> {
    state
        .gitlab
        .add_award_emoji(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            note_id
                .as_deref()
                .map(|value| parse_gitlab_id(value, "note"))
                .transpose()?,
            &name,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_award_emoji_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    note_id: Option<String>,
    award_id: String,
) -> Result<(), String> {
    state
        .gitlab
        .delete_award_emoji(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            note_id
                .as_deref()
                .map(|value| parse_gitlab_id(value, "note"))
                .transpose()?,
            parse_gitlab_id(&award_id, "award emoji")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_draft_notes_publish(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Vec<ReviewThread>, String> {
    state
        .gitlab
        .publish_draft_notes(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_outbox_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<Vec<ReviewOutboxItem>, String> {
    state
        .gitlab
        .outbox(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_viewed_file_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    version_id: String,
) -> Result<Vec<String>, String> {
    state
        .db
        .gitlab_viewed_file_list(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &version_id,
        )
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_viewed_file_set(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    version_id: String,
    path: String,
    viewed: bool,
) -> Result<(), String> {
    if version_id.trim().is_empty() || path.trim().is_empty() {
        return Err("version and path are required".to_owned());
    }
    state
        .db
        .gitlab_viewed_file_set(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &version_id,
            &path,
            viewed,
        )
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_suggestion_apply(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    suggestion_id: String,
    commit_message: Option<String>,
) -> Result<Value, String> {
    state
        .gitlab
        .apply_suggestion(
            &connection_id,
            parse_gitlab_id(&suggestion_id, "suggestion")?,
            commit_message.as_deref(),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_approval_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<ReviewApprovalState, String> {
    state
        .gitlab
        .approval_state(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_approval_rule_create(
    state: State<'_, Arc<AppState>>,
    input: ReviewApprovalRuleInput,
) -> Result<ReviewApprovalState, String> {
    state
        .gitlab
        .create_approval_rule(&input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_approval_rule_update(
    state: State<'_, Arc<AppState>>,
    input: ReviewApprovalRuleInput,
) -> Result<ReviewApprovalState, String> {
    state
        .gitlab
        .update_approval_rule(&input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_approval_rule_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    rule_id: String,
) -> Result<ReviewApprovalState, String> {
    state
        .gitlab
        .delete_approval_rule(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            parse_gitlab_id(&rule_id, "approval rule")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_project_user_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    search: Option<String>,
) -> Result<Vec<ReviewUser>, String> {
    state
        .gitlab
        .project_users(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            search.as_deref(),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_project_label_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    search: Option<String>,
) -> Result<Vec<ReviewLabel>, String> {
    state
        .gitlab
        .project_labels(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            search.as_deref(),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_project_milestone_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    search: Option<String>,
) -> Result<Vec<ReviewMilestone>, String> {
    state
        .gitlab
        .project_milestones(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            search.as_deref(),
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_user_avatar_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    avatar_url: String,
) -> Result<String, String> {
    state
        .gitlab
        .user_avatar(&connection_id, &avatar_url)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_assign(
    state: State<'_, Arc<AppState>>,
    input: ReviewAssignmentInput,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .assign_merge_request(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_update(
    state: State<'_, Arc<AppState>>,
    input: ReviewMergeRequestUpdateInput,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .update_merge_request(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_discussion_resolve(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
    discussion_id: String,
    resolved: bool,
) -> Result<ReviewThread, String> {
    state
        .gitlab
        .resolve_discussion(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
            &discussion_id,
            resolved,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_comment_create(
    state: State<'_, Arc<AppState>>,
    input: ReviewCommentInput,
) -> Result<ReviewThread, String> {
    state
        .gitlab
        .create_comment(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_operate(
    state: State<'_, Arc<AppState>>,
    input: ReviewMergeRequestOperationInput,
) -> Result<ReviewRequest, String> {
    state
        .gitlab
        .operate_merge_request(input)
        .await
        .map_err(command_error)
}

#[tauri::command]
pub async fn gitlab_merge_request_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    merge_request_iid: String,
) -> Result<(), String> {
    state
        .gitlab
        .delete_merge_request(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            parse_gitlab_id(&merge_request_iid, "merge request")?,
        )
        .await
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_watch_rule_list(
    state: State<'_, Arc<AppState>>,
    connection_id: Option<String>,
) -> Result<Vec<ReviewWatchRule>, String> {
    state
        .gitlab
        .watch_rules(connection_id.as_deref())
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_project_watch_set(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    project_id: String,
    project_path: String,
    enabled: bool,
) -> Result<ReviewWatchRule, String> {
    state
        .gitlab
        .set_project_watch(
            &connection_id,
            parse_gitlab_id(&project_id, "project")?,
            &project_path,
            enabled,
        )
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_notification_preferences_get(
    state: State<'_, Arc<AppState>>,
) -> Result<ReviewNotificationPreferences, String> {
    state
        .gitlab
        .notification_preferences()
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_notification_preferences_set(
    state: State<'_, Arc<AppState>>,
    input: ReviewNotificationPreferences,
) -> Result<ReviewNotificationPreferences, String> {
    state
        .gitlab
        .set_notification_preferences(input)
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_unread_count(state: State<'_, Arc<AppState>>) -> Result<i64, String> {
    state.gitlab.unread_count().map_err(command_error)
}

#[tauri::command]
pub fn gitlab_notifications_mark_read(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state
        .gitlab
        .mark_notifications_read()
        .map_err(command_error)
}

#[tauri::command]
pub fn gitlab_open_external(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    url: String,
) -> Result<(), String> {
    let target = state
        .gitlab
        .validate_external_url(&connection_id, &url)
        .map_err(command_error)?;
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(command_error)
}

fn parse_gitlab_id(value: &str, label: &str) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or_else(|| format!("invalid GitLab {label} id"))
}

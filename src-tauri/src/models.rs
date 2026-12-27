use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub display_name: String,
    pub base_url: String,
    pub api_base_url: String,
    pub normalized_origin: String,
    pub remote_user_id: Option<String>,
    pub remote_username: Option<String>,
    pub auth_state: String,
    pub enabled: bool,
    pub has_token: bool,
    pub last_tested_at: Option<String>,
    pub last_success_at: Option<String>,
    pub last_error_code: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInput {
    pub id: Option<String>,
    pub display_name: String,
    pub base_url: String,
    pub token: Option<String>,
    #[serde(default)]
    pub use_web_session: bool,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWebPanelBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewLocalDiffRequest {
    pub request_id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_connection_id: Option<String>,
    pub page_id: String,
    pub url: String,
    pub version_id: Option<String>,
    pub commit: bool,
    pub committed_navigation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWebPageOpenRequest {
    pub request_id: String,
    pub connection_id: String,
    pub source_page_id: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWebPageShortcutRequest {
    pub connection_id: String,
    pub source_page_id: String,
    pub shortcut_number: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTestResult {
    pub ok: bool,
    pub username: Option<String>,
    pub server_version: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffRefs {
    pub base_sha: String,
    pub start_sha: String,
    pub head_sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommit {
    pub id: String,
    pub short_id: String,
    pub parent_ids: Vec<String>,
    pub title: String,
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    pub authored_date: String,
    pub committer_name: String,
    pub committer_email: String,
    pub committed_date: String,
    pub web_url: String,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDiffSelection {
    pub mode: String,
    pub commit_sha: Option<String>,
    pub version_id: Option<String>,
    #[serde(default)]
    pub ignore_whitespace: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommitDiff {
    pub project_id: String,
    pub project_path: String,
    pub commit: ReviewCommit,
    pub diff: DiffSnapshot,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMergeRequestQuery {
    pub state: Option<String>,
    pub statuses: Option<Vec<ReviewMergeRequestListStatus>>,
    pub draft: Option<bool>,
    pub scope: Option<String>,
    pub scopes: Option<Vec<String>>,
    pub search: Option<String>,
    pub search_in: Option<Vec<String>>,
    pub author_username: Option<String>,
    pub assignee_username: Option<String>,
    pub reviewer_username: Option<String>,
    pub labels: Option<Vec<String>>,
    pub milestone: Option<String>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub approved_by_ids: Option<Vec<String>>,
    pub updated_after: Option<String>,
    pub updated_before: Option<String>,
    pub order_by: Option<String>,
    pub sort: Option<String>,
    pub page: Option<u32>,
    pub per_page: Option<u32>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ReviewMergeRequestListStatus {
    Opened,
    Draft,
    Merged,
    Closed,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPageInfo {
    pub page: u32,
    pub per_page: u32,
    pub total: Option<u64>,
    pub total_pages: Option<u32>,
    pub next_page: Option<u32>,
    pub previous_page: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMergeRequestPage {
    pub items: Vec<ReviewRequest>,
    pub page_info: ReviewPageInfo,
    pub freshness: String,
    pub synced_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDiffVersionSummary {
    pub id: String,
    pub base_commit_sha: String,
    pub start_commit_sha: String,
    pub head_commit_sha: String,
    pub created_at: Option<String>,
    pub state: Option<String>,
    pub real_size: Option<String>,
    pub patch_id_sha: Option<String>,
    pub commit_count: Option<u64>,
    pub current: bool,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    pub connection_id: String,
    pub project_id: String,
    pub project_path: String,
    pub iid: String,
    pub remote_id: String,
    pub title: String,
    pub description: Option<String>,
    pub state: String,
    pub draft: bool,
    pub source_branch: String,
    pub target_branch: String,
    pub author: Value,
    pub assignees: Vec<ReviewUser>,
    pub participants: Vec<ReviewUser>,
    pub reviewers: Value,
    pub labels: Value,
    pub pipeline: Option<Value>,
    pub detailed_merge_status: Option<String>,
    pub has_conflicts: bool,
    pub blocking_discussions_resolved: bool,
    pub discussion_locked: bool,
    pub subscribed: bool,
    pub squash: bool,
    pub remove_source_branch: bool,
    pub source_project_id: Option<String>,
    pub target_project_id: Option<String>,
    pub milestone: Option<Value>,
    pub merge_user: Option<Value>,
    pub closed_by: Option<Value>,
    pub merged_at: Option<String>,
    pub closed_at: Option<String>,
    pub prepared_at: Option<String>,
    pub merge_after: Option<String>,
    pub merge_time: Option<String>,
    pub changes_count: Option<String>,
    pub task_completion_status: Option<Value>,
    pub time_stats: Option<Value>,
    pub upvotes: i64,
    pub downvotes: i64,
    pub squash_on_merge: bool,
    pub allow_collaboration: bool,
    pub rebase_in_progress: bool,
    pub diverged_commits_count: Option<i64>,
    pub merge_error: Option<String>,
    pub sha: Option<String>,
    pub merge_commit_sha: Option<String>,
    pub squash_commit_sha: Option<String>,
    pub auto_merge_enabled: bool,
    pub user_notes_count: i64,
    pub web_url: String,
    pub diff_refs: Option<DiffRefs>,
    pub created_at: String,
    pub updated_at: String,
    pub unread: bool,
    pub watched: bool,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewUser {
    pub id: String,
    pub name: String,
    pub username: String,
    pub state: String,
    pub avatar_url: Option<String>,
    pub web_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewLabel {
    pub id: String,
    pub name: String,
    pub color: String,
    pub text_color: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMilestone {
    pub id: String,
    pub iid: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub state: String,
    pub due_date: Option<String>,
    pub web_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffFile {
    pub old_path: String,
    pub new_path: String,
    pub change_kind: String,
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub binary: bool,
    pub too_large: bool,
    pub patch: Option<String>,
    #[serde(default)]
    pub review_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffFilePatchRequest {
    pub old_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFilePatchResult {
    pub old_path: String,
    pub new_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFileIdentity {
    pub path: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffSnapshot {
    pub source: String,
    pub completeness: String,
    pub refs: DiffRefs,
    pub files: Vec<DiffFile>,
    pub selection: ReviewDiffSelection,
    pub commentable: bool,
    #[serde(default)]
    pub stats_pending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDiffBlob {
    pub side: String,
    pub path: String,
    pub media_type: String,
    pub size: u64,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLinePoint {
    pub side: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownRange {
    pub start_line: u32,
    pub end_line: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownBlock {
    pub kind: String,
    pub side: String,
    pub source: String,
    pub old_range: Option<MarkdownRange>,
    pub new_range: Option<MarkdownRange>,
    pub anchor: Option<DiffLinePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownDiff {
    pub blocks: Vec<MarkdownBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewReferenceSuggestion {
    pub kind: String,
    pub iid: String,
    pub title: String,
    pub reference: String,
    pub web_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTodoState {
    pub pending: bool,
    pub todo_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    pub id: String,
    pub individual_note: bool,
    pub notes: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAwardEmoji {
    pub id: String,
    pub name: String,
    pub user: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewApprovalUser {
    pub id: String,
    pub name: String,
    pub username: String,
    pub avatar_url: Option<String>,
    pub approved_at: Option<String>,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewApprovalState {
    pub approved: bool,
    pub user_has_approved: bool,
    pub approvals_required: i64,
    pub approvals_left: i64,
    pub approved_by: Vec<ReviewApprovalUser>,
    pub rules_supported: bool,
    pub rules: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewApprovalRuleInput {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub rule_id: Option<String>,
    pub name: String,
    pub approvals_required: i64,
    #[serde(default)]
    pub user_ids: Vec<String>,
    #[serde(default)]
    pub group_ids: Vec<String>,
    pub remove_hidden_groups: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiRun {
    pub id: String,
    pub iid: Option<String>,
    pub project_id: Option<String>,
    pub sha: String,
    pub r#ref: String,
    pub status: String,
    pub source: Option<String>,
    pub web_url: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub duration: Option<f64>,
    pub queued_duration: Option<f64>,
    pub coverage: Option<String>,
    pub user: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPipelineReport {
    pub pipeline: CiRun,
    pub test_report_supported: bool,
    pub test_report_summary: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewJob {
    pub id: String,
    pub name: String,
    pub stage: String,
    pub status: String,
    pub web_url: String,
    pub created_at: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub duration: Option<f64>,
    pub queued_duration: Option<f64>,
    pub allow_failure: bool,
    pub artifacts: Value,
    pub user: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPipelinePage {
    pub items: Vec<CiRun>,
    pub page_info: ReviewPageInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewJobPage {
    pub items: Vec<ReviewJob>,
    pub page_info: ReviewPageInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommentInput {
    #[serde(default)]
    pub anchor: Option<crate::forge::types::DiffAnchor>,
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub body: String,
    pub parent_discussion_id: Option<String>,
    pub position: Option<Value>,
    pub commit_sha: Option<String>,
    pub draft: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewNoteUpdateInput {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub discussion_id: String,
    pub note_id: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOutboxItem {
    pub id: String,
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub parent_discussion_id: Option<String>,
    pub body: String,
    pub position: Option<Value>,
    pub state: String,
    pub attempt_count: i64,
    pub remote_discussion_id: Option<String>,
    pub remote_note_id: Option<String>,
    pub last_error_code: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMergeRequestOperationInput {
    pub expected_head_sha: Option<String>,
    pub merge_method: Option<String>,
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub operation: String,
    pub skip_ci: Option<bool>,
    pub squash: Option<bool>,
    pub remove_source_branch: Option<bool>,
    pub merge_commit_message: Option<String>,
    pub squash_commit_message: Option<String>,
    pub merge_after: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAssignmentInput {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub assignee_ids: Vec<String>,
    pub reviewer_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMergeRequestUpdateInput {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub target_branch: Option<String>,
    pub assignee_ids: Option<Vec<String>>,
    pub reviewer_ids: Option<Vec<String>>,
    pub add_labels: Option<Vec<String>>,
    pub remove_labels: Option<Vec<String>>,
    pub milestone_id: Option<String>,
    pub squash: Option<bool>,
    pub remove_source_branch: Option<bool>,
    pub allow_collaboration: Option<bool>,
    pub discussion_locked: Option<bool>,
    pub merge_after: Option<String>,
    pub clear_merge_after: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMergeRequestCreateInput {
    pub connection_id: String,
    pub project_id: String,
    pub source_branch: String,
    pub target_branch: String,
    pub title: String,
    pub draft: Option<bool>,
    pub description: Option<String>,
    pub assignee_ids: Option<Vec<String>>,
    pub reviewer_ids: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub milestone_id: Option<String>,
    pub squash: Option<bool>,
    pub remove_source_branch: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCiActionInput {
    pub connection_id: String,
    pub project_id: String,
    pub target_id: String,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTimeStats {
    #[serde(alias = "time_estimate")]
    pub time_estimate: i64,
    #[serde(alias = "total_time_spent")]
    pub total_time_spent: i64,
    #[serde(alias = "human_time_estimate")]
    pub human_time_estimate: Option<String>,
    #[serde(alias = "human_total_time_spent")]
    pub human_total_time_spent: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTimeTrackingInput {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub action: String,
    pub duration: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRelationshipSummary {
    pub blocks: Value,
    pub blockees: Value,
    pub closes_issues: Value,
    pub unavailable: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDeploymentSummary {
    pub deployments: Value,
    pub environments: Value,
    pub unavailable: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommitRevertInput {
    pub connection_id: String,
    pub project_id: String,
    pub commit_sha: String,
    pub branch: String,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewProject {
    pub id: String,
    pub name: String,
    pub path_with_namespace: String,
    pub default_branch: Option<String>,
    pub web_url: String,
    pub archived: bool,
    pub empty_repo: bool,
    pub can_create_merge_request_in: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewBranch {
    pub name: String,
    pub merged: bool,
    pub protected: bool,
    pub default: bool,
    pub can_push: bool,
    pub web_url: String,
    pub commit_sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewProjectPage {
    pub items: Vec<ReviewProject>,
    pub page_info: ReviewPageInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewBranchPage {
    pub items: Vec<ReviewBranch>,
    pub page_info: ReviewPageInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPipelineCreateInput {
    pub connection_id: String,
    pub project_id: String,
    pub r#ref: String,
    pub variables: Option<Value>,
    pub inputs: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewArtifactDownloadInput {
    pub connection_id: String,
    pub project_id: String,
    pub job_id: String,
    pub destination: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAttachmentUploadInput {
    pub connection_id: String,
    pub project_id: String,
    pub source_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAttachment {
    pub alt: String,
    pub url: String,
    pub full_path: Option<String>,
    pub markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWatchRule {
    pub id: String,
    pub connection_id: String,
    pub scope_kind: String,
    pub remote_scope_id: Option<String>,
    pub scope_label: Option<String>,
    pub enabled: bool,
    pub baseline_state: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewNotificationPreferences {
    pub native_enabled: bool,
    pub show_private_details: bool,
    pub suppress_while_focused: bool,
    pub poll_interval_seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPollEvent {
    pub event_kind: String,
    pub merge_request: ReviewRequest,
}

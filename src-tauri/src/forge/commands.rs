use super::{types::*, ForgeService};
use crate::{
    commands::AppState,
    error::{command_error, AppResult},
    models::*,
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "operation",
    content = "args",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ReviewOperation {
    ConnectionList,
    ConnectionSave {
        input: ForgeConnectionInput,
    },
    ChromeSessionSupported,
    ChromeSessionProfiles,
    ChromeSessionSelectProfile,
    ChromeSessionImport {
        connection_id: String,
        profile_id: String,
        browser_connection_id: Option<String>,
        page_id: Option<String>,
    },
    WebLoginStart {
        connection_id: String,
    },
    GithubWebsiteResource {
        connection_id: String,
        page_id: String,
        version: String,
        request: crate::gitlab::web_patch::Resource,
    },
    GithubWebsitePatch {
        connection_id: String,
        page_id: String,
        url: String,
    },
    WebPanelShow {
        connection_id: String,
        page_id: String,
        bounds: ReviewWebPanelBounds,
        initial_url: Option<String>,
    },
    WebPanelHide {
        connection_id: Option<String>,
        page_id: Option<String>,
    },
    WebPanelResize {
        connection_id: String,
        page_id: String,
        bounds: ReviewWebPanelBounds,
    },
    WebPanelNavigate {
        connection_id: String,
        page_id: String,
        url: String,
        allow_diff_navigation: bool,
        return_from_diff: Option<bool>,
    },
    WebPanelReload {
        connection_id: String,
        page_id: String,
    },
    WebPanelHistory {
        connection_id: String,
        page_id: String,
        go_back: bool,
    },
    WebPanelClose {
        connection_id: String,
        page_id: String,
    },
    ConnectionTest {
        connection_id: String,
    },
    ConnectionDelete {
        connection_id: String,
    },
    MergeRequestList {
        connection_id: String,
    },
    MergeRequestPage {
        connection_id: String,
        query: ReviewMergeRequestQuery,
    },
    MergeRequestCachedList {
        connection_id: String,
    },
    MergeRequestGet {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    MergeRequestResolve {
        connection_id: String,
        reference: String,
    },
    ReferenceSearch {
        connection_id: String,
        project_id: String,
        kind: String,
        search: String,
    },
    TodoState {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    TodoAction {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        action: String,
    },
    DiffGet {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        selection: Option<ReviewDiffSelection>,
        metadata_only: Option<bool>,
    },
    CommitDiffGet {
        connection_id: String,
        url: String,
        ignore_whitespace: Option<bool>,
        metadata_only: Option<bool>,
    },
    DiffStatisticsGet {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        selection: Option<ReviewDiffSelection>,
        refs: DiffRefs,
    },
    CommitDiffStatisticsGet {
        connection_id: String,
        project_id: String,
        commit_sha: String,
        ignore_whitespace: Option<bool>,
    },
    CommitFilePatch {
        connection_id: String,
        project_id: String,
        commit_sha: String,
        old_path: String,
        new_path: String,
        context_lines: Option<u32>,
        ignore_whitespace: Option<bool>,
    },
    CommitFilePatches {
        connection_id: String,
        project_id: String,
        commit_sha: String,
        files: Vec<DiffFilePatchRequest>,
        context_lines: Option<u32>,
        ignore_whitespace: Option<bool>,
    },
    CommitFileBlob {
        connection_id: String,
        project_id: String,
        commit_sha: String,
        path: String,
        side: String,
    },
    DiffFileContext {
        connection_id: String,
        project_id: String,
        refs: DiffRefs,
        path: String,
        gap: crate::review::context::Gap,
    },
    DiffFilePatch {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        old_path: String,
        new_path: String,
        context_lines: Option<u32>,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    },
    DiffFilePatches {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        files: Vec<DiffFilePatchRequest>,
        context_lines: Option<u32>,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    },
    DiffFileMarkdown {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        old_path: String,
        new_path: String,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    },
    CommitFileMarkdown {
        connection_id: String,
        project_id: String,
        commit_sha: String,
        old_path: String,
        new_path: String,
    },
    DiffFileBlob {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        path: String,
        side: String,
        selection: Option<ReviewDiffSelection>,
        refs: Option<DiffRefs>,
    },
    CommitList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    ContextCommitList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    ContextCommitUpdate {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        commits: Vec<String>,
        add: bool,
    },
    DiffVersionList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    ProjectList {
        connection_id: String,
        search: Option<String>,
        page: Option<u32>,
        per_page: Option<u32>,
    },
    BranchList {
        connection_id: String,
        project_id: String,
        search: Option<String>,
        page: Option<u32>,
        per_page: Option<u32>,
    },
    PipelineList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        page: Option<u32>,
        per_page: Option<u32>,
    },
    PipelineJobList {
        connection_id: String,
        project_id: String,
        pipeline_id: String,
        page: Option<u32>,
        per_page: Option<u32>,
    },
    PipelineAction {
        input: ReviewCiActionInput,
    },
    PipelineReport {
        connection_id: String,
        project_id: String,
        pipeline_id: String,
    },
    PipelineCreate {
        input: ReviewPipelineCreateInput,
    },
    JobAction {
        input: ReviewCiActionInput,
    },
    JobArtifactsDownload {
        input: ReviewArtifactDownloadInput,
    },
    AttachmentUpload {
        input: ReviewAttachmentUploadInput,
    },
    MergeRequestCreate {
        input: ReviewMergeRequestCreateInput,
    },
    MergeRequestRelationships {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    DeploymentSummary {
        connection_id: String,
        project_id: String,
        sha: String,
    },
    MergeRequestTimeStats {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    MergeRequestTimeTrack {
        input: ReviewTimeTrackingInput,
    },
    CommitRevert {
        input: ReviewCommitRevertInput,
    },
    BranchDelete {
        connection_id: String,
        project_id: String,
        branch: String,
    },
    MergeTrainList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    DiscussionList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    NoteUpdate {
        input: ReviewNoteUpdateInput,
    },
    NoteDelete {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        discussion_id: String,
        note_id: String,
    },
    AwardEmojiList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        note_id: Option<String>,
    },
    AwardEmojiAdd {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        note_id: Option<String>,
        name: String,
    },
    AwardEmojiDelete {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        note_id: Option<String>,
        award_id: String,
    },
    DraftNotesPublish {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    OutboxList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    ViewedFileList {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        version_id: String,
        #[serde(default)]
        files: Vec<ReviewFileIdentity>,
    },
    ViewedFileSet {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        version_id: String,
        path: String,
        viewed: bool,
    },
    SuggestionApply {
        connection_id: String,
        suggestion_id: String,
        commit_message: Option<String>,
    },
    MergeRequestApprovalGet {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    MergeRequestApprovalRuleCreate {
        input: ReviewApprovalRuleInput,
    },
    MergeRequestApprovalRuleUpdate {
        input: ReviewApprovalRuleInput,
    },
    MergeRequestApprovalRuleDelete {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        rule_id: String,
    },
    ProjectUserList {
        connection_id: String,
        project_id: String,
        search: Option<String>,
    },
    ProjectLabelList {
        connection_id: String,
        project_id: String,
        search: Option<String>,
    },
    ProjectMilestoneList {
        connection_id: String,
        project_id: String,
        search: Option<String>,
    },
    UserAvatarGet {
        connection_id: String,
        avatar_url: String,
    },
    MergeRequestAssign {
        input: ReviewAssignmentInput,
    },
    MergeRequestUpdate {
        input: ReviewMergeRequestUpdateInput,
    },
    DiscussionResolve {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
        discussion_id: String,
        resolved: bool,
    },
    CommentCreate {
        input: ReviewCommentInput,
    },
    MergeRequestOperate {
        input: ReviewMergeRequestOperationInput,
    },
    MergeRequestDelete {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    WatchRuleList {
        connection_id: Option<String>,
    },
    ProjectWatchSet {
        connection_id: String,
        project_id: String,
        project_path: String,
        enabled: bool,
    },
    NotificationPreferencesGet,
    NotificationPreferencesSet {
        input: ReviewNotificationPreferences,
    },
    UnreadCount,
    NotificationsMarkRead,
    OpenExternal {
        connection_id: String,
        url: String,
    },
    OauthStart {
        connection_id: String,
    },
    OauthStatus {
        id: String,
    },
    OauthCancel {
        id: String,
    },
    Capabilities {
        connection_id: String,
        project_id: Option<String>,
    },
    ReviewSubmit {
        input: SubmitReview,
    },
    PendingReview {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    FileLinks {
        connection_id: String,
        project_id: String,
        refs: DiffRefs,
    },
    PendingReviewDiscard {
        connection_id: String,
        project_id: String,
        merge_request_iid: String,
    },
    ResolveLocation {
        url: String,
        connection_id: Option<String>,
    },
    JobLogDownload {
        connection_id: String,
        project_id: String,
        job_id: String,
        destination: String,
    },
    ArtifactList {
        connection_id: String,
        project_id: String,
        run_id: String,
    },
    ArtifactDownload {
        connection_id: String,
        project_id: String,
        artifact_id: String,
        destination: String,
    },
}
fn encode<T: Serialize>(result: AppResult<T>) -> Result<Value, String> {
    serde_json::to_value(result.map_err(command_error)?).map_err(command_error)
}
async fn decorate(forge: &ForgeService, mut value: Value) -> AppResult<Value> {
    if let (Some(id), Some(repo)) = (
        value["connectionId"].as_str().map(str::to_owned),
        value["projectId"].as_str().map(str::to_owned),
    ) {
        let capabilities = forge.capabilities(&id, Some(&repo)).await?;
        let mut capabilities = capabilities;
        let connection = forge.db.forge_connection(&id)?;
        if connection.forge == ForgeKind::Github {
            let author = value["author"]["id"].as_str();
            let own = author.is_some() && author == connection.connection.remote_user_id.as_deref();
            capabilities.approve = !own;
            capabilities.request_changes = !own;
            capabilities.edit = capabilities.edit || own;
        }
        value["capabilities"] = serde_json::to_value(capabilities)?;
        value["forge"] = serde_json::to_value(forge.db.forge_connection(&id)?.forge)?;
    }
    Ok(value)
}
#[tauri::command]
pub async fn review_invoke(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    input: ReviewOperation,
) -> Result<Value, String> {
    let attempt = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|root| crate::diagnostics::Attempt::operation(&root, &input));
    let result = review_dispatch(app, state, input).await;
    if let Some(attempt) = attempt {
        attempt.finish(&result);
    }
    result
}
async fn review_dispatch(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    input: ReviewOperation,
) -> Result<Value, String> {
    use ReviewOperation::*;
    let forge = &state.forge;
    match &input {
        DiffFileContext {
            connection_id,
            project_id,
            refs,
            path,
            gap,
        } => {
            let connection = forge
                .db
                .forge_connection(connection_id)
                .map_err(command_error)?;
            if connection.forge == ForgeKind::Gitlab {
                super::gitlab_id(project_id).map_err(command_error)?;
            }
            let repository = forge.git.path(&connection, project_id);
            return encode(forge.git.context(&repository, refs, path, *gap).await);
        }
        GithubWebsiteResource {
            connection_id,
            page_id,
            version,
            request,
        } => {
            return crate::gitlab::web_patch::resource(
                &state.gitlab,
                connection_id,
                page_id,
                version,
                request,
            )
            .await
        }
        GithubWebsitePatch {
            connection_id,
            page_id,
            url,
        } => {
            return serde_json::to_value(
                crate::gitlab::web_patch::read(&state.gitlab, connection_id, page_id, url).await,
            )
            .map_err(command_error)
        }
        ResolveLocation { url, connection_id } => {
            let parsed = url::Url::parse(url).map_err(command_error)?;
            if parsed.scheme() != "https"
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err("Enter an HTTPS review or commit URL".into());
            }
            let connections = forge.connections().map_err(command_error)?;
            let matches = |c: &&ForgeConnection| {
                url::Url::parse(&c.connection.base_url).is_ok_and(|base| {
                    base.origin() == parsed.origin()
                        && (base.path().trim_end_matches('/').is_empty()
                            || parsed
                                .path()
                                .starts_with(&format!("{}/", base.path().trim_end_matches('/'))))
                })
            };
            let selected = connections
                .iter()
                .filter(matches)
                .find(|v| Some(v.connection.id.as_str()) == connection_id.as_deref())
                .or_else(|| {
                    connections
                        .iter()
                        .filter(matches)
                        .find(|v| v.connection.auth_state == "ready")
                })
                .or_else(|| connections.iter().filter(matches).next())
                .ok_or("Add a connection for this site first")?;
            let kind = if parsed.path().contains("/commit/") {
                "commit"
            } else {
                "review"
            };
            if selected.forge == ForgeKind::Github {
                if kind == "commit" {
                    super::github::parse_commit_url(url).map_err(command_error)?;
                } else {
                    super::github::parse_review_url(url).map_err(command_error)?;
                }
            }
            Ok::<_, String>(())?;
            return Ok(json!({"connection":selected,"kind":kind,"url":url}));
        }
        FileLinks {
            connection_id,
            project_id,
            refs,
        } => return encode(forge.file_links(connection_id, project_id, refs).await),
        UnreadCount => {
            return encode(
                forge
                    .gitlab
                    .unread_count()
                    .and_then(|n| Ok(n + forge.db.review_unread_count()?)),
            )
        }
        NotificationsMarkRead => {
            forge.db.review_mark_read().map_err(command_error)?;
            return encode(forge.gitlab.mark_notifications_read());
        }
        ConnectionList => return encode(forge.connections()),
        ConnectionSave { input } => return encode(forge.save_connection(input.clone())),
        ChromeSessionSupported => return encode(Ok(cfg!(target_os = "macos"))),
        ChromeSessionSelectProfile => {
            return encode(super::chrome_session_import::select_profile(app.clone()).await);
        }
        ChromeSessionProfiles => {
            let (profiles, access_required) = if cfg!(target_os = "macos") {
                tokio::task::spawn_blocking(super::chrome_session_import::discover_profiles)
                    .await
                    .map_err(|_| "Could not inspect Chrome profiles".to_owned())?
                    .map_err(command_error)?
            } else {
                (Vec::new(), false)
            };
            return encode(Ok(super::types::ChromeSessionProfiles {
                supported: cfg!(target_os = "macos"),
                profiles,
                access_required,
            }));
        }
        ChromeSessionImport {
            connection_id,
            profile_id,
            browser_connection_id,
            page_id,
        } => {
            return encode(
                forge
                    .gitlab
                    .import_chrome_session(
                        connection_id,
                        profile_id,
                        browser_connection_id.as_deref(),
                        page_id.as_deref(),
                    )
                    .await,
            );
        }
        ConnectionDelete { connection_id } => {
            return encode(forge.delete_connection(connection_id).await)
        }
        ConnectionTest { connection_id } => {
            return encode(forge.test_connection(connection_id).await)
        }
        OauthStart { connection_id } => return encode(forge.oauth.start(connection_id).await),
        OauthStatus { id } => return encode(forge.oauth.status(id)),
        OauthCancel { id } => {
            forge.oauth.cancel(id);
            return Ok(Value::Null);
        }
        Capabilities {
            connection_id,
            project_id,
        } => {
            return encode(
                forge
                    .capabilities(connection_id, project_id.as_deref())
                    .await,
            )
        }
        MergeRequestPage {
            connection_id,
            query,
        } => {
            let mut value = serde_json::to_value(
                forge
                    .list(connection_id, query.clone())
                    .await
                    .map_err(command_error)?,
            )
            .map_err(command_error)?;
            let kind = forge
                .db
                .forge_connection(connection_id)
                .map_err(command_error)?
                .forge;
            if let Some(items) = value["items"].as_array_mut() {
                for item in items {
                    item["forge"] = serde_json::to_value(kind).map_err(command_error)?;
                }
            }
            return Ok(value);
        }
        MergeRequestList { connection_id } => {
            return encode(
                forge
                    .list(connection_id, ReviewMergeRequestQuery::default())
                    .await
                    .map(|v| v.items),
            )
        }
        MergeRequestCachedList { connection_id } => {
            let mut values = serde_json::to_value(
                forge
                    .db
                    .review_cached(connection_id)
                    .map_err(command_error)?,
            )
            .map_err(command_error)?;
            let kind = forge
                .db
                .forge_connection(connection_id)
                .map_err(command_error)?
                .forge;
            for item in values.as_array_mut().into_iter().flatten() {
                item["forge"] = serde_json::to_value(kind).map_err(command_error)?;
            }
            return Ok(values);
        }
        MergeRequestGet {
            connection_id,
            project_id,
            merge_request_iid,
        } => {
            let value = serde_json::to_value(
                forge
                    .get(connection_id, project_id, merge_request_iid)
                    .await
                    .map_err(command_error)?,
            )
            .map_err(command_error)?;
            return encode(decorate(forge, value).await);
        }
        MergeRequestResolve {
            connection_id,
            reference,
        } => {
            let value = serde_json::to_value(
                forge
                    .resolve(connection_id, reference)
                    .await
                    .map_err(command_error)?,
            )
            .map_err(command_error)?;
            return encode(decorate(forge, value).await);
        }
        DiscussionList {
            connection_id,
            project_id,
            merge_request_iid,
        } => {
            return encode(
                forge
                    .threads(connection_id, project_id, merge_request_iid)
                    .await,
            )
        }
        OutboxList {
            connection_id,
            project_id,
            merge_request_iid,
        } => {
            return encode(
                forge
                    .db
                    .review_outbox(connection_id, project_id, merge_request_iid),
            )
        }
        CommentCreate { input } => return encode(forge.create_comment(input.clone()).await),
        ViewedFileList {
            connection_id,
            project_id,
            merge_request_iid,
            version_id,
            files,
        } => {
            return encode(if files.is_empty() {
                forge
                    .db
                    .review_viewed(connection_id, project_id, merge_request_iid, version_id)
            } else {
                forge.db.review_viewed_for_files(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    files,
                )
            })
        }
        ViewedFileSet {
            connection_id,
            project_id,
            merge_request_iid,
            version_id,
            path,
            viewed,
        } => {
            return encode(forge.db.review_viewed_set(
                connection_id,
                project_id,
                merge_request_iid,
                version_id,
                path,
                *viewed,
            ))
        }
        OpenExternal { connection_id, url } => {
            let _ = forge
                .db
                .forge_connection(connection_id)
                .map_err(command_error)?;
            let parsed = url::Url::parse(url).map_err(command_error)?;
            if parsed.scheme() != "https"
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err("Invalid external URL".into());
            }
            app.opener()
                .open_url(parsed.as_str(), None::<&str>)
                .map_err(command_error)?;
            return Ok(Value::Null);
        }
        ProjectWatchSet {
            connection_id,
            project_id,
            project_path,
            enabled,
        } => {
            forge
                .db
                .review_favorite_set(connection_id, project_id, project_path, *enabled)
                .map_err(command_error)?;
            if forge
                .db
                .forge_connection(connection_id)
                .map_err(command_error)?
                .forge
                == ForgeKind::Github
            {
                return Ok(Value::Null);
            }
        }
        _ => {}
    }
    let serialized = serde_json::to_value(&input).map_err(command_error)?;
    let connection_id = serialized["args"]["connectionId"]
        .as_str()
        .or_else(|| serialized["args"]["input"]["connectionId"].as_str());
    if let Some(id) = connection_id {
        let connection = forge.db.forge_connection(id).map_err(command_error)?;
        if connection.forge == ForgeKind::Github
            && !matches!(
                &input,
                WebPanelShow { .. }
                    | WebPanelHide { .. }
                    | WebPanelResize { .. }
                    | WebPanelNavigate { .. }
                    | WebPanelReload { .. }
                    | WebPanelHistory { .. }
                    | WebPanelClose { .. }
            )
        {
            let value = github_dispatch(forge, &input, id).await?;
            return if matches!(
                input,
                MergeRequestCreate { .. }
                    | MergeRequestUpdate { .. }
                    | MergeRequestAssign { .. }
                    | MergeRequestOperate { .. }
            ) {
                encode(decorate(forge, value).await)
            } else {
                Ok(value)
            };
        }
        if connection.auth_method == "oauth" {
            if let Some(result) = shared_diff(forge, &input).await {
                return result;
            }
        }
    }
    // Compatibility entrypoints are confined to the GitLab adapter while existing sessions migrate.
    match input {
        WebLoginStart { connection_id } => serde_json::to_value(
            crate::commands::gitlab_web_login_start(state, connection_id).await?,
        )
        .map_err(command_error),
        WebPanelShow {
            connection_id,
            page_id,
            bounds,
            initial_url,
        } => serde_json::to_value(
            crate::commands::gitlab_web_panel_show(
                state,
                connection_id,
                page_id,
                bounds,
                initial_url,
            )
            .await?,
        )
        .map_err(command_error),
        WebPanelHide {
            connection_id,
            page_id,
        } => serde_json::to_value(crate::commands::gitlab_web_panel_hide(
            state,
            connection_id,
            page_id,
        )?)
        .map_err(command_error),
        WebPanelResize {
            connection_id,
            page_id,
            bounds,
        } => serde_json::to_value(crate::commands::gitlab_web_panel_resize(
            state,
            connection_id,
            page_id,
            bounds,
        )?)
        .map_err(command_error),
        WebPanelNavigate {
            connection_id,
            page_id,
            url,
            allow_diff_navigation,
            return_from_diff,
        } => serde_json::to_value(
            crate::commands::gitlab_web_panel_navigate(
                state,
                connection_id,
                page_id,
                url,
                allow_diff_navigation,
                return_from_diff,
            )
            .await?,
        )
        .map_err(command_error),
        WebPanelReload {
            connection_id,
            page_id,
        } => serde_json::to_value(
            crate::commands::gitlab_web_panel_reload(state, connection_id, page_id).await?,
        )
        .map_err(command_error),
        WebPanelHistory {
            connection_id,
            page_id,
            go_back,
        } => serde_json::to_value(
            crate::commands::gitlab_web_panel_history(state, connection_id, page_id, go_back)
                .await?,
        )
        .map_err(command_error),
        WebPanelClose {
            connection_id,
            page_id,
        } => serde_json::to_value(crate::commands::gitlab_web_panel_close(
            state,
            connection_id,
            page_id,
        )?)
        .map_err(command_error),
        ReferenceSearch {
            connection_id,
            project_id,
            kind,
            search,
        } => serde_json::to_value(
            crate::commands::gitlab_reference_search(
                state,
                connection_id,
                project_id,
                kind,
                search,
            )
            .await?,
        )
        .map_err(command_error),
        TodoState {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_todo_state(state, connection_id, project_id, merge_request_iid)
                .await?,
        )
        .map_err(command_error),
        TodoAction {
            connection_id,
            project_id,
            merge_request_iid,
            action,
        } => serde_json::to_value(
            crate::commands::gitlab_todo_action(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                action,
            )
            .await?,
        )
        .map_err(command_error),
        DiffGet {
            connection_id,
            project_id,
            merge_request_iid,
            selection,
            metadata_only,
        } => {
            let project = super::gitlab_id(&project_id).map_err(command_error)?;
            let iid = super::gitlab_id(&merge_request_iid).map_err(command_error)?;
            encode(if metadata_only.unwrap_or(false) {
                forge
                    .gitlab
                    .diff_catalog(&connection_id, project, iid, selection)
                    .await
            } else {
                forge
                    .gitlab
                    .diff(&connection_id, project, iid, selection)
                    .await
            })
        }
        CommitDiffGet {
            connection_id,
            url,
            ignore_whitespace,
            metadata_only,
        } => encode(if metadata_only.unwrap_or(false) {
            forge
                .gitlab
                .commit_diff_catalog(&connection_id, &url, ignore_whitespace.unwrap_or(false))
                .await
        } else {
            forge
                .gitlab
                .commit_diff(&connection_id, &url, ignore_whitespace.unwrap_or(false))
                .await
        }),
        DiffStatisticsGet {
            connection_id,
            project_id,
            merge_request_iid,
            selection,
            refs,
        } => encode(
            forge
                .gitlab
                .diff_statistics(
                    &connection_id,
                    super::gitlab_id(&project_id).map_err(command_error)?,
                    super::gitlab_id(&merge_request_iid).map_err(command_error)?,
                    selection,
                    refs,
                )
                .await,
        ),
        CommitDiffStatisticsGet {
            connection_id,
            project_id,
            commit_sha,
            ignore_whitespace,
        } => encode(
            forge
                .gitlab
                .commit_diff_statistics(
                    &connection_id,
                    super::gitlab_id(&project_id).map_err(command_error)?,
                    &commit_sha,
                    ignore_whitespace.unwrap_or(false),
                )
                .await,
        ),
        CommitFilePatch {
            connection_id,
            project_id,
            commit_sha,
            old_path,
            new_path,
            context_lines,
            ignore_whitespace,
        } => serde_json::to_value(
            crate::commands::gitlab_commit_file_patch(
                state,
                connection_id,
                project_id,
                commit_sha,
                old_path,
                new_path,
                context_lines,
                ignore_whitespace,
            )
            .await?,
        )
        .map_err(command_error),
        CommitFilePatches {
            connection_id,
            project_id,
            commit_sha,
            files,
            context_lines,
            ignore_whitespace,
        } => encode(
            forge
                .gitlab
                .commit_file_patches(
                    &connection_id,
                    super::gitlab_id(&project_id).map_err(command_error)?,
                    &commit_sha,
                    &files,
                    context_lines,
                    ignore_whitespace.unwrap_or(false),
                )
                .await,
        ),
        CommitFileBlob {
            connection_id,
            project_id,
            commit_sha,
            path,
            side,
        } => serde_json::to_value(
            crate::commands::gitlab_commit_file_blob(
                state,
                connection_id,
                project_id,
                commit_sha,
                path,
                side,
            )
            .await?,
        )
        .map_err(command_error),
        DiffFilePatch {
            connection_id,
            project_id,
            merge_request_iid,
            old_path,
            new_path,
            context_lines,
            selection,
            refs,
        } => serde_json::to_value(
            crate::commands::gitlab_diff_file_patch(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                old_path,
                new_path,
                context_lines,
                selection,
                refs,
            )
            .await?,
        )
        .map_err(command_error),
        DiffFilePatches {
            connection_id,
            project_id,
            merge_request_iid,
            files,
            context_lines,
            selection,
            refs,
        } => encode(
            forge
                .gitlab
                .file_patches(
                    &connection_id,
                    super::gitlab_id(&project_id).map_err(command_error)?,
                    super::gitlab_id(&merge_request_iid).map_err(command_error)?,
                    &files,
                    context_lines,
                    selection,
                    refs,
                )
                .await,
        ),
        DiffFileMarkdown {
            connection_id,
            project_id,
            merge_request_iid,
            old_path,
            new_path,
            selection,
            refs,
        } => serde_json::to_value(
            crate::commands::gitlab_diff_file_markdown(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                old_path,
                new_path,
                selection,
                refs,
            )
            .await?,
        )
        .map_err(command_error),
        CommitFileMarkdown {
            connection_id,
            project_id,
            commit_sha,
            old_path,
            new_path,
        } => serde_json::to_value(
            crate::commands::gitlab_commit_file_markdown(
                state,
                connection_id,
                project_id,
                commit_sha,
                old_path,
                new_path,
            )
            .await?,
        )
        .map_err(command_error),
        DiffFileBlob {
            connection_id,
            project_id,
            merge_request_iid,
            path,
            side,
            selection,
            refs,
        } => serde_json::to_value(
            crate::commands::gitlab_diff_file_blob(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                path,
                side,
                selection,
                refs,
            )
            .await?,
        )
        .map_err(command_error),
        CommitList {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_commit_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        ContextCommitList {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_context_commit_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        ContextCommitUpdate {
            connection_id,
            project_id,
            merge_request_iid,
            commits,
            add,
        } => serde_json::to_value(
            crate::commands::gitlab_context_commit_update(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                commits,
                add,
            )
            .await?,
        )
        .map_err(command_error),
        DiffVersionList {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_diff_version_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        ProjectList {
            connection_id,
            search,
            page,
            per_page,
        } => serde_json::to_value(
            crate::commands::gitlab_project_list(state, connection_id, search, page, per_page)
                .await?,
        )
        .map_err(command_error),
        BranchList {
            connection_id,
            project_id,
            search,
            page,
            per_page,
        } => serde_json::to_value(
            crate::commands::gitlab_branch_list(
                state,
                connection_id,
                project_id,
                search,
                page,
                per_page,
            )
            .await?,
        )
        .map_err(command_error),
        PipelineList {
            connection_id,
            project_id,
            merge_request_iid,
            page,
            per_page,
        } => serde_json::to_value(
            crate::commands::gitlab_pipeline_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                page,
                per_page,
            )
            .await?,
        )
        .map_err(command_error),
        PipelineJobList {
            connection_id,
            project_id,
            pipeline_id,
            page,
            per_page,
        } => serde_json::to_value(
            crate::commands::gitlab_pipeline_job_list(
                state,
                connection_id,
                project_id,
                pipeline_id,
                page,
                per_page,
            )
            .await?,
        )
        .map_err(command_error),
        PipelineAction { input } => {
            serde_json::to_value(crate::commands::gitlab_pipeline_action(state, input).await?)
                .map_err(command_error)
        }
        PipelineReport {
            connection_id,
            project_id,
            pipeline_id,
        } => serde_json::to_value(
            crate::commands::gitlab_pipeline_report(state, connection_id, project_id, pipeline_id)
                .await?,
        )
        .map_err(command_error),
        PipelineCreate { input } => {
            serde_json::to_value(crate::commands::gitlab_pipeline_create(state, input).await?)
                .map_err(command_error)
        }
        JobAction { input } => {
            serde_json::to_value(crate::commands::gitlab_job_action(state, input).await?)
                .map_err(command_error)
        }
        JobArtifactsDownload { input } => serde_json::to_value(
            crate::commands::gitlab_job_artifacts_download(state, input).await?,
        )
        .map_err(command_error),
        AttachmentUpload { input } => {
            serde_json::to_value(crate::commands::gitlab_attachment_upload(state, input).await?)
                .map_err(command_error)
        }
        MergeRequestCreate { input } => {
            serde_json::to_value(crate::commands::gitlab_merge_request_create(state, input).await?)
                .map_err(command_error)
        }
        MergeRequestRelationships {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_request_relationships(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        DeploymentSummary {
            connection_id,
            project_id,
            sha,
        } => serde_json::to_value(
            crate::commands::gitlab_deployment_summary(state, connection_id, project_id, sha)
                .await?,
        )
        .map_err(command_error),
        MergeRequestTimeStats {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_request_time_stats(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        MergeRequestTimeTrack { input } => serde_json::to_value(
            crate::commands::gitlab_merge_request_time_track(state, input).await?,
        )
        .map_err(command_error),
        CommitRevert { input } => {
            serde_json::to_value(crate::commands::gitlab_commit_revert(state, input).await?)
                .map_err(command_error)
        }
        BranchDelete {
            connection_id,
            project_id,
            branch,
        } => serde_json::to_value(
            crate::commands::gitlab_branch_delete(state, connection_id, project_id, branch).await?,
        )
        .map_err(command_error),
        MergeTrainList {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_train_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        NoteUpdate { input } => {
            serde_json::to_value(crate::commands::gitlab_note_update(state, input).await?)
                .map_err(command_error)
        }
        NoteDelete {
            connection_id,
            project_id,
            merge_request_iid,
            discussion_id,
            note_id,
        } => serde_json::to_value(
            crate::commands::gitlab_note_delete(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                discussion_id,
                note_id,
            )
            .await?,
        )
        .map_err(command_error),
        AwardEmojiList {
            connection_id,
            project_id,
            merge_request_iid,
            note_id,
        } => serde_json::to_value(
            crate::commands::gitlab_award_emoji_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                note_id,
            )
            .await?,
        )
        .map_err(command_error),
        AwardEmojiAdd {
            connection_id,
            project_id,
            merge_request_iid,
            note_id,
            name,
        } => serde_json::to_value(
            crate::commands::gitlab_award_emoji_add(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                note_id,
                name,
            )
            .await?,
        )
        .map_err(command_error),
        AwardEmojiDelete {
            connection_id,
            project_id,
            merge_request_iid,
            note_id,
            award_id,
        } => serde_json::to_value(
            crate::commands::gitlab_award_emoji_delete(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                note_id,
                award_id,
            )
            .await?,
        )
        .map_err(command_error),
        DraftNotesPublish {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_draft_notes_publish(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        OutboxList {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_outbox_list(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        SuggestionApply {
            connection_id,
            suggestion_id,
            commit_message,
        } => serde_json::to_value(
            crate::commands::gitlab_suggestion_apply(
                state,
                connection_id,
                suggestion_id,
                commit_message,
            )
            .await?,
        )
        .map_err(command_error),
        MergeRequestApprovalGet {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_request_approval_get(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        MergeRequestApprovalRuleCreate { input } => serde_json::to_value(
            crate::commands::gitlab_merge_request_approval_rule_create(state, input).await?,
        )
        .map_err(command_error),
        MergeRequestApprovalRuleUpdate { input } => serde_json::to_value(
            crate::commands::gitlab_merge_request_approval_rule_update(state, input).await?,
        )
        .map_err(command_error),
        MergeRequestApprovalRuleDelete {
            connection_id,
            project_id,
            merge_request_iid,
            rule_id,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_request_approval_rule_delete(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                rule_id,
            )
            .await?,
        )
        .map_err(command_error),
        ProjectUserList {
            connection_id,
            project_id,
            search,
        } => serde_json::to_value(
            crate::commands::gitlab_project_user_list(state, connection_id, project_id, search)
                .await?,
        )
        .map_err(command_error),
        ProjectLabelList {
            connection_id,
            project_id,
            search,
        } => serde_json::to_value(
            crate::commands::gitlab_project_label_list(state, connection_id, project_id, search)
                .await?,
        )
        .map_err(command_error),
        ProjectMilestoneList {
            connection_id,
            project_id,
            search,
        } => serde_json::to_value(
            crate::commands::gitlab_project_milestone_list(
                state,
                connection_id,
                project_id,
                search,
            )
            .await?,
        )
        .map_err(command_error),
        UserAvatarGet {
            connection_id,
            avatar_url,
        } => serde_json::to_value(
            crate::commands::gitlab_user_avatar_get(state, connection_id, avatar_url).await?,
        )
        .map_err(command_error),
        MergeRequestAssign { input } => {
            serde_json::to_value(crate::commands::gitlab_merge_request_assign(state, input).await?)
                .map_err(command_error)
        }
        MergeRequestUpdate { input } => {
            serde_json::to_value(crate::commands::gitlab_merge_request_update(state, input).await?)
                .map_err(command_error)
        }
        DiscussionResolve {
            connection_id,
            project_id,
            merge_request_iid,
            discussion_id,
            resolved,
        } => serde_json::to_value(
            crate::commands::gitlab_discussion_resolve(
                state,
                connection_id,
                project_id,
                merge_request_iid,
                discussion_id,
                resolved,
            )
            .await?,
        )
        .map_err(command_error),
        MergeRequestOperate { input } => {
            serde_json::to_value(crate::commands::gitlab_merge_request_operate(state, input).await?)
                .map_err(command_error)
        }
        MergeRequestDelete {
            connection_id,
            project_id,
            merge_request_iid,
        } => serde_json::to_value(
            crate::commands::gitlab_merge_request_delete(
                state,
                connection_id,
                project_id,
                merge_request_iid,
            )
            .await?,
        )
        .map_err(command_error),
        WatchRuleList { connection_id } => serde_json::to_value(
            crate::commands::gitlab_watch_rule_list(state, connection_id)?,
        )
        .map_err(command_error),
        ProjectWatchSet {
            connection_id,
            project_id,
            project_path,
            enabled,
        } => serde_json::to_value(crate::commands::gitlab_project_watch_set(
            state,
            connection_id,
            project_id,
            project_path,
            enabled,
        )?)
        .map_err(command_error),
        NotificationPreferencesGet => {
            serde_json::to_value(crate::commands::gitlab_notification_preferences_get(state)?)
                .map_err(command_error)
        }
        NotificationPreferencesSet { input } => serde_json::to_value(
            crate::commands::gitlab_notification_preferences_set(state, input)?,
        )
        .map_err(command_error),
        UnreadCount => serde_json::to_value(crate::commands::gitlab_unread_count(state)?)
            .map_err(command_error),
        NotificationsMarkRead => {
            serde_json::to_value(crate::commands::gitlab_notifications_mark_read(state)?)
                .map_err(command_error)
        }
        _ => Err("Unsupported operation".into()),
    }
}
async fn shared_diff(
    forge: &ForgeService,
    input: &ReviewOperation,
) -> Option<Result<Value, String>> {
    use ReviewOperation::*;
    Some(match input {
        DiffGet {
            connection_id,
            project_id,
            merge_request_iid,
            selection,
            metadata_only,
        } => encode(if metadata_only.unwrap_or(false) {
            forge
                .diff_catalog(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                )
                .await
        } else {
            forge
                .diff(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                )
                .await
        }),
        DiffStatisticsGet {
            connection_id,
            project_id,
            merge_request_iid,
            selection,
            refs,
        } => {
            match forge
                .pinned(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                    Some(refs.clone()),
                )
                .await
            {
                Ok((path, refs, ignore)) => encode(forge.git.files(&path, &refs, ignore).await),
                Err(e) => Err(command_error(e)),
            }
        }
        CommitDiffStatisticsGet {
            connection_id,
            project_id,
            commit_sha,
            ignore_whitespace,
        } => {
            let connection = match forge.db.forge_connection(connection_id) {
                Ok(c) => c,
                Err(e) => return Some(Err(command_error(e))),
            };
            let path = forge.git.path(&connection, project_id);
            match forge.git.commit_refs(&path, commit_sha).await {
                Ok(refs) => encode(
                    forge
                        .git
                        .files(&path, &refs, ignore_whitespace.unwrap_or(false))
                        .await,
                ),
                Err(e) => Err(command_error(e)),
            }
        }
        DiffFilePatch {
            connection_id,
            project_id,
            merge_request_iid,
            old_path,
            new_path,
            context_lines,
            selection,
            refs,
        } => {
            match forge
                .pinned(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                    refs.clone(),
                )
                .await
            {
                Ok((path, refs, ignore)) => encode(
                    forge
                        .git
                        .patch(&path, &refs, old_path, new_path, *context_lines, ignore)
                        .await,
                ),
                Err(e) => Err(command_error(e)),
            }
        }
        DiffFilePatches {
            connection_id,
            project_id,
            merge_request_iid,
            files,
            context_lines,
            selection,
            refs,
        } => {
            match forge
                .pinned(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                    refs.clone(),
                )
                .await
            {
                Ok((path, refs, ignore)) => encode(
                    forge
                        .git
                        .patches(&path, &refs, files, *context_lines, ignore)
                        .await,
                ),
                Err(e) => Err(command_error(e)),
            }
        }
        DiffFileMarkdown {
            connection_id,
            project_id,
            merge_request_iid,
            old_path,
            new_path,
            selection,
            refs,
        } => {
            match forge
                .pinned(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                    refs.clone(),
                )
                .await
            {
                Ok((path, refs, _)) => {
                    encode(forge.git.markdown(&path, &refs, old_path, new_path).await)
                }
                Err(e) => Err(command_error(e)),
            }
        }
        DiffFileBlob {
            connection_id,
            project_id,
            merge_request_iid,
            path,
            side,
            selection,
            refs,
        } => {
            match forge
                .pinned(
                    connection_id,
                    project_id,
                    merge_request_iid,
                    selection.clone(),
                    refs.clone(),
                )
                .await
            {
                Ok((_, refs, _)) => encode(
                    forge
                        .image(connection_id, project_id, &refs, path, side)
                        .await,
                ),
                Err(e) => Err(command_error(e)),
            }
        }
        _ => return None,
    })
}
async fn github_dispatch(
    forge: &ForgeService,
    input: &ReviewOperation,
    id: &str,
) -> Result<Value, String> {
    use ReviewOperation::*;
    if let Some(result) = shared_diff(forge, input).await {
        return result;
    }
    let github = &forge.github;
    match input {
        CommitDiffGet {
            url,
            ignore_whitespace,
            metadata_only,
            ..
        } => encode(if metadata_only.unwrap_or(false) {
            forge
                .commit_diff_catalog(id, url, ignore_whitespace.unwrap_or(false))
                .await
        } else {
            forge
                .commit_diff(id, url, ignore_whitespace.unwrap_or(false))
                .await
        }),
        CommitFilePatch {
            project_id,
            commit_sha,
            old_path,
            new_path,
            context_lines,
            ignore_whitespace,
            ..
        } => {
            let connection = forge.db.forge_connection(id).map_err(command_error)?;
            let path = forge.git.path(&connection, project_id);
            let refs = forge
                .git
                .commit_refs(&path, commit_sha)
                .await
                .map_err(command_error)?;
            encode(
                forge
                    .git
                    .patch(
                        &path,
                        &refs,
                        old_path,
                        new_path,
                        *context_lines,
                        ignore_whitespace.unwrap_or(false),
                    )
                    .await,
            )
        }
        CommitFilePatches {
            project_id,
            commit_sha,
            files,
            context_lines,
            ignore_whitespace,
            ..
        } => {
            let connection = forge.db.forge_connection(id).map_err(command_error)?;
            let path = forge.git.path(&connection, project_id);
            let refs = forge
                .git
                .commit_refs(&path, commit_sha)
                .await
                .map_err(command_error)?;
            encode(
                forge
                    .git
                    .patches(
                        &path,
                        &refs,
                        files,
                        *context_lines,
                        ignore_whitespace.unwrap_or(false),
                    )
                    .await,
            )
        }
        CommitFileMarkdown {
            project_id,
            commit_sha,
            old_path,
            new_path,
            ..
        } => {
            let connection = forge.db.forge_connection(id).map_err(command_error)?;
            let path = forge.git.path(&connection, project_id);
            let refs = forge
                .git
                .commit_refs(&path, commit_sha)
                .await
                .map_err(command_error)?;
            encode(forge.git.markdown(&path, &refs, old_path, new_path).await)
        }
        CommitFileBlob {
            project_id,
            commit_sha,
            path,
            side,
            ..
        } => {
            let connection = forge.db.forge_connection(id).map_err(command_error)?;
            let repository = forge.git.path(&connection, project_id);
            let refs = forge
                .git
                .commit_refs(&repository, commit_sha)
                .await
                .map_err(command_error)?;
            encode(forge.image(id, project_id, &refs, path, side).await)
        }
        CommitList {
            project_id,
            merge_request_iid,
            ..
        }
        | ContextCommitList {
            project_id,
            merge_request_iid,
            ..
        } => encode(github.commits(id, project_id, merge_request_iid).await),
        DiffVersionList {
            project_id,
            merge_request_iid,
            ..
        } => encode(forge.db.review_snapshots(id, project_id, merge_request_iid)),
        ProjectList {
            search,
            page,
            per_page,
            ..
        } => encode(
            github
                .projects(
                    id,
                    search.as_deref(),
                    page.unwrap_or(1),
                    per_page.unwrap_or(50),
                )
                .await,
        ),
        BranchList {
            project_id,
            search,
            page,
            per_page,
            ..
        } => encode(
            github
                .branches(
                    id,
                    project_id,
                    search.as_deref(),
                    page.unwrap_or(1),
                    per_page.unwrap_or(100),
                )
                .await,
        ),
        PipelineList {
            project_id,
            merge_request_iid,
            page,
            per_page,
            ..
        } => encode(
            super::contracts::CiBackend::pipelines(
                github,
                id,
                project_id,
                merge_request_iid,
                page.unwrap_or(1),
                per_page.unwrap_or(50),
            )
            .await,
        ),
        PipelineJobList {
            project_id,
            pipeline_id,
            page,
            per_page,
            ..
        } => encode(
            github
                .jobs(
                    id,
                    project_id,
                    pipeline_id,
                    page.unwrap_or(1),
                    per_page.unwrap_or(50),
                )
                .await,
        ),
        PipelineAction { input } => encode(github.pipeline_action(input.clone()).await),
        PipelineReport {
            project_id,
            pipeline_id,
            ..
        } => {
            let value = github
                .request(
                    id,
                    Method::GET,
                    &format!("repos/{project_id}/actions/runs/{pipeline_id}"),
                    None,
                )
                .await
                .map_err(command_error)?;
            Ok(
                json!({"pipeline":super::github::map_run(&value),"testReportSupported":false,"testReportSummary":null}),
            )
        }
        JobAction { input } => {
            if input.action != "retry" {
                return Err("Only retry is available for an individual Actions job".into());
            }
            github
                .request(
                    id,
                    Method::POST,
                    &format!(
                        "repos/{}/actions/jobs/{}/rerun",
                        input.project_id, input.target_id
                    ),
                    Some(json!({})),
                )
                .await
                .map_err(command_error)?;
            let v = github
                .request(
                    id,
                    Method::GET,
                    &format!(
                        "repos/{}/actions/jobs/{}",
                        input.project_id, input.target_id
                    ),
                    None,
                )
                .await
                .map_err(command_error)?;
            Ok(
                json!({"id":input.target_id,"name":v["name"],"stage":"Actions","status":"pending","webUrl":v["html_url"],"artifacts":[]}),
            )
        }
        ArtifactList {
            project_id, run_id, ..
        } => encode(
            github
                .pages(
                    id,
                    &format!("repos/{project_id}/actions/runs/{run_id}/artifacts"),
                    Some("artifacts"),
                )
                .await,
        ),
        ArtifactDownload {
            project_id,
            artifact_id,
            destination,
            ..
        } => encode(
            github
                .download(
                    id,
                    &format!("repos/{project_id}/actions/artifacts/{artifact_id}/zip"),
                    destination,
                )
                .await,
        ),
        JobLogDownload {
            project_id,
            job_id,
            destination,
            ..
        } => encode(
            github
                .download(
                    id,
                    &format!("repos/{project_id}/actions/jobs/{job_id}/logs"),
                    destination,
                )
                .await,
        ),
        JobArtifactsDownload { .. } => Err("Choose an Actions run artifact to download".into()),
        MergeRequestCreate { input } => encode(github.create(input.clone()).await),
        MergeRequestUpdate { input } => encode(github.update(input.clone()).await),
        MergeRequestAssign { input } => {
            let update = ReviewMergeRequestUpdateInput {
                connection_id: input.connection_id.clone(),
                project_id: input.project_id.clone(),
                merge_request_iid: input.merge_request_iid.clone(),
                assignee_ids: Some(input.assignee_ids.clone()),
                reviewer_ids: input.reviewer_ids.clone(),
                title: None,
                description: None,
                target_branch: None,
                add_labels: None,
                remove_labels: None,
                milestone_id: None,
                squash: None,
                remove_source_branch: None,
                allow_collaboration: None,
                discussion_locked: None,
                merge_after: None,
                clear_merge_after: None,
            };
            encode(github.update(update).await)
        }
        MergeRequestOperate { input } => encode(
            github
                .operate(input.clone(), input.expected_head_sha.as_deref())
                .await,
        ),
        MergeRequestApprovalGet {
            project_id,
            merge_request_iid,
            ..
        } => encode(github.approval(id, project_id, merge_request_iid).await),
        NoteUpdate { input } => encode(github.edit_note(input.clone()).await),
        NoteDelete {
            project_id,
            merge_request_iid,
            note_id,
            ..
        } => encode(
            github
                .delete_note(id, project_id, merge_request_iid, note_id)
                .await,
        ),
        DiscussionResolve {
            project_id,
            merge_request_iid,
            discussion_id,
            resolved,
            ..
        } => encode(
            github
                .resolve(id, project_id, merge_request_iid, discussion_id, *resolved)
                .await,
        ),
        OutboxList {
            project_id,
            merge_request_iid,
            ..
        } => encode(forge.db.review_outbox(id, project_id, merge_request_iid)),
        DraftNotesPublish {
            project_id,
            merge_request_iid,
            ..
        } => {
            let request = forge
                .get(id, project_id, merge_request_iid)
                .await
                .map_err(command_error)?;
            github
                .submit(SubmitReview {
                    connection_id: id.into(),
                    project_id: project_id.clone(),
                    merge_request_iid: merge_request_iid.clone(),
                    expected_head_sha: request.sha.ok_or("PR head unavailable")?,
                    event: ReviewEvent::Comment,
                    body: String::new(),
                })
                .await
                .map_err(command_error)?;
            encode(forge.threads(id, project_id, merge_request_iid).await)
        }
        PendingReviewDiscard {
            project_id,
            merge_request_iid,
            ..
        } => {
            let pending = github
                .pending(id, project_id, merge_request_iid)
                .await
                .map_err(command_error)?
                .ok_or("No pending review")?;
            encode(
                github
                    .request(
                        id,
                        Method::DELETE,
                        &format!(
                            "repos/{project_id}/pulls/{merge_request_iid}/reviews/{}",
                            pending.id
                        ),
                        None,
                    )
                    .await,
            )
        }
        PendingReview {
            project_id,
            merge_request_iid,
            ..
        } => encode(github.pending(id, project_id, merge_request_iid).await),
        ReviewSubmit { input } => encode(github.submit(input.clone()).await),
        ProjectUserList {
            project_id, search, ..
        } => encode(github.users(id, project_id, search.as_deref()).await),
        ProjectLabelList { project_id, .. } => encode(github.labels(id, project_id).await),
        ProjectMilestoneList { project_id, .. } => encode(github.milestones(id, project_id).await),
        ReferenceSearch {
            project_id,
            kind,
            search,
            ..
        } => encode(github.references(id, project_id, kind, search).await),
        BranchDelete {
            project_id, branch, ..
        } => encode(github.delete_branch(id, project_id, branch).await),
        UserAvatarGet { avatar_url, .. } => {
            let url = url::Url::parse(avatar_url).map_err(command_error)?;
            if url.scheme() != "https"
                || url.host_str() != Some("avatars.githubusercontent.com")
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("Invalid avatar origin".into());
            }
            let response = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(command_error)?
                .get(url)
                .send()
                .await
                .map_err(command_error)?;
            let media = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .filter(|v| matches!(*v, "image/png" | "image/jpeg" | "image/webp" | "image/gif"))
                .ok_or("Unsupported avatar format")?
                .to_owned();
            let bytes = response.bytes().await.map_err(command_error)?;
            if bytes.len() > 2 * 1024 * 1024 {
                return Err("Avatar is too large".into());
            }
            use base64::Engine;
            Ok(json!(format!(
                "data:{media};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )))
        }
        AwardEmojiList {
            project_id,
            merge_request_iid,
            note_id,
            ..
        } => {
            let value = github
                .reactions(
                    id,
                    project_id,
                    merge_request_iid,
                    note_id.as_deref(),
                    Method::GET,
                    None,
                    None,
                )
                .await
                .map_err(command_error)?;
            Ok(json!(value.as_array().into_iter().flatten().map(|v|json!({"id":v["id"].to_string(),"name":v["content"],"user":super::github::map_user(&v["user"])})).collect::<Vec<_>>()))
        }
        AwardEmojiAdd {
            project_id,
            merge_request_iid,
            note_id,
            name,
            ..
        } => {
            let value = github
                .reactions(
                    id,
                    project_id,
                    merge_request_iid,
                    note_id.as_deref(),
                    Method::POST,
                    Some(name),
                    None,
                )
                .await
                .map_err(command_error)?;
            Ok(
                json!({"id":value["id"].to_string(),"name":value["content"],"user":super::github::map_user(&value["user"])}),
            )
        }
        AwardEmojiDelete {
            project_id,
            merge_request_iid,
            note_id,
            award_id,
            ..
        } => encode(
            github
                .reactions(
                    id,
                    project_id,
                    merge_request_iid,
                    note_id.as_deref(),
                    Method::DELETE,
                    None,
                    Some(award_id),
                )
                .await,
        ),
        WatchRuleList { .. } => encode(forge.db.review_favorites(id).map(|values| {
            values
                .into_iter()
                .map(|(repo, label)| ReviewWatchRule {
                    id: format!("{id}:{repo}"),
                    connection_id: id.into(),
                    scope_kind: "project".into(),
                    remote_scope_id: Some(repo),
                    scope_label: Some(label),
                    enabled: true,
                    baseline_state: "active".into(),
                    created_at: String::new(),
                    updated_at: String::new(),
                })
                .collect::<Vec<_>>()
        })),
        _ => Err("This operation is not available for GitHub".into()),
    }
}
#[cfg(test)]
#[path = "../test/forge/commands.rs"]
mod tests;

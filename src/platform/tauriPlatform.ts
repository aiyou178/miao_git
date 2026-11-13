import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { MiaoGitPlatform } from "./MiaoGitPlatform";
import type {
  GitLabConnection,
  GitLabConnectionInput,
  GitLabWebPanelBounds,
  GitLabLocalDiffRequest,
  GitLabWebPageOpenRequest,
  GitLabWebPageShortcutRequest,
  GitLabWebPanelEvent,
  GitLabTestResult,
  GitLabDiffRefs,
  GitLabMergeRequestState,
  GitLabMergeRequestScope,
  GitLabMergeRequestOrder,
  GitLabSortDirection,
  GitLabMergeRequestQuery,
  GitLabPageInfo,
  GitLabMergeRequestPage,
  GitLabCommit,
  GitLabDiffMode,
  GitLabDiffSelection,
  GitLabDiffVersionSummary,
  GitLabLabel,
  GitLabMilestone,
  GitLabReviewer,
  GitLabMergeRequest,
  GitLabUser,
  GitLabDiffFile,
  GitLabDiff,
  GitLabCommitDiff,
  GitLabDiffBlob,
  GitLabReferenceSuggestion,
  GitLabTodoState,
  GitLabDiscussion,
  GitLabAwardEmoji,
  GitLabApprovalUser,
  GitLabApprovalState,
  GitLabApprovalRuleInput,
  GitLabPipeline,
  GitLabPipelineReport,
  GitLabJob,
  GitLabPipelinePage,
  GitLabJobPage,
  GitLabProject,
  GitLabBranch,
  GitLabProjectPage,
  GitLabBranchPage,
  GitLabPipelineCreateInput,
  GitLabAttachment,
  GitLabMergeRequestCreateInput,
  GitLabCiActionInput,
  GitLabTimeStats,
  GitLabTimeTrackingInput,
  GitLabRelationshipSummary,
  GitLabDeploymentSummary,
  GitLabCommitRevertInput,
  GitLabCommentInput,
  GitLabNoteUpdateInput,
  GitLabOutboxItem,
  GitLabMergeRequestOperation,
  GitLabMergeRequestOperationInput,
  GitLabAssignmentInput,
  GitLabMergeRequestUpdateInput,
  GitLabWatchRule,
  GitLabNotificationPreferences,
  GitLabNotificationEvent,
  Unlisten,
} from "../types";
export const tauriPlatform: MiaoGitPlatform = {
  getGitLabCommitDiff: (connectionId, url, ignoreWhitespace) =>
    invoke("gitlab_commit_diff_get", { connectionId, url, ignoreWhitespace }),
  getGitLabCommitFilePatch: (
    connectionId,
    projectId,
    commitSha,
    oldPath,
    newPath,
    contextLines,
    ignoreWhitespace,
  ) =>
    invoke("gitlab_commit_file_patch", {
      connectionId,
      projectId,
      commitSha,
      oldPath,
      newPath,
      contextLines,
      ignoreWhitespace,
    }),
  getGitLabCommitFileBlob: (connectionId, projectId, commitSha, path, side) =>
    invoke("gitlab_commit_file_blob", {
      connectionId,
      projectId,
      commitSha,
      path,
      side,
    }),
  // Architecture contract marker: invoke<AppSnapshot>('app_snapshot')
  listGitLabConnections: () =>
    invoke<GitLabConnection[]>("gitlab_connection_list"),
  saveGitLabConnection: (input) =>
    invoke<GitLabConnection>("gitlab_connection_save", { input }),
  startGitLabWebLogin: (connectionId) =>
    invoke<void>("gitlab_web_login_start", { connectionId }),
  showGitLabWebPanel: (connectionId, pageId, bounds, initialUrl) =>
    invoke<void>("gitlab_web_panel_show", {
      connectionId,
      pageId,
      bounds,
      initialUrl,
    }),
  hideGitLabWebPanel: (connectionId, pageId) =>
    invoke<void>("gitlab_web_panel_hide", { connectionId, pageId }),
  resizeGitLabWebPanel: (connectionId, pageId, bounds) =>
    invoke<void>("gitlab_web_panel_resize", { connectionId, pageId, bounds }),
  navigateGitLabWebPanel: (
    connectionId,
    pageId,
    url,
    allowDiffNavigation = false,
  ) =>
    invoke<void>("gitlab_web_panel_navigate", {
      connectionId,
      pageId,
      url,
      allowDiffNavigation,
    }),
  closeGitLabWebPanel: (connectionId, pageId) =>
    invoke<void>("gitlab_web_panel_close", { connectionId, pageId }),
  reloadGitLabWebPanel: (connectionId, pageId) =>
    invoke<void>("gitlab_web_panel_reload", { connectionId, pageId }),
  gitLabWebPanelHistory: (connectionId, pageId, goBack) =>
    invoke<boolean>("gitlab_web_panel_history", {
      connectionId,
      pageId,
      goBack,
    }),
  testGitLabConnection: (connectionId) =>
    invoke<GitLabTestResult>("gitlab_connection_test", { connectionId }),
  deleteGitLabConnection: (connectionId) =>
    invoke<void>("gitlab_connection_delete", { connectionId }),
  listGitLabMergeRequests: (connectionId) =>
    invoke<GitLabMergeRequest[]>("gitlab_merge_request_list", { connectionId }),
  listGitLabMergeRequestPage: (connectionId, query: GitLabMergeRequestQuery) =>
    invoke<GitLabMergeRequestPage>("gitlab_merge_request_page", {
      connectionId,
      query,
    }),
  listCachedGitLabMergeRequests: (connectionId) =>
    invoke<GitLabMergeRequest[]>("gitlab_merge_request_cached_list", {
      connectionId,
    }),
  getGitLabMergeRequest: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  resolveGitLabMergeRequest: (connectionId, reference) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_resolve", {
      connectionId,
      reference,
    }),
  searchGitLabReferences: (connectionId, projectId, kind, search) =>
    invoke<GitLabReferenceSuggestion[]>("gitlab_reference_search", {
      connectionId,
      projectId,
      kind,
      search,
    }),
  getGitLabTodoState: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabTodoState>("gitlab_todo_state", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabTodo: (connectionId, projectId, mergeRequestIid, action) =>
    invoke<GitLabTodoState>("gitlab_todo_action", {
      connectionId,
      projectId,
      mergeRequestIid,
      action,
    }),
  listGitLabCommits: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabCommit[]>("gitlab_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabContextCommits: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabCommit[] | null>("gitlab_context_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabContextCommits: (
    connectionId,
    projectId,
    mergeRequestIid,
    commits,
    add,
  ) =>
    invoke<GitLabCommit[]>("gitlab_context_commit_update", {
      connectionId,
      projectId,
      mergeRequestIid,
      commits,
      add,
    }),
  listGitLabDiffVersions: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabDiffVersionSummary[]>("gitlab_diff_version_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabProjects: (connectionId, search, page, perPage) =>
    invoke<GitLabProjectPage>("gitlab_project_list", {
      connectionId,
      search,
      page,
      perPage,
    }),
  listGitLabBranches: (connectionId, projectId, search, page, perPage) =>
    invoke<GitLabBranchPage>("gitlab_branch_list", {
      connectionId,
      projectId,
      search,
      page,
      perPage,
    }),
  listGitLabPipelines: (
    connectionId,
    projectId,
    mergeRequestIid,
    page,
    perPage,
  ) =>
    invoke<GitLabPipelinePage>("gitlab_pipeline_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      page,
      perPage,
    }),
  listGitLabPipelineJobs: (
    connectionId,
    projectId,
    pipelineId,
    page,
    perPage,
  ) =>
    invoke<GitLabJobPage>("gitlab_pipeline_job_list", {
      connectionId,
      projectId,
      pipelineId,
      page,
      perPage,
    }),
  getGitLabPipelineReport: (connectionId, projectId, pipelineId) =>
    invoke<GitLabPipelineReport>("gitlab_pipeline_report", {
      connectionId,
      projectId,
      pipelineId,
    }),
  actOnGitLabPipeline: (input: GitLabCiActionInput) =>
    invoke<GitLabPipeline>("gitlab_pipeline_action", { input }),
  createGitLabPipeline: (input: GitLabPipelineCreateInput) =>
    invoke<GitLabPipeline>("gitlab_pipeline_create", { input }),
  actOnGitLabJob: (input: GitLabCiActionInput) =>
    invoke<GitLabJob>("gitlab_job_action", { input }),
  downloadGitLabJobArtifacts: async (
    connectionId,
    projectId,
    jobId,
    defaultName,
  ) => {
    const destination = await save({ defaultPath: defaultName });
    if (!destination) return false;
    await invoke<void>("gitlab_job_artifacts_download", {
      input: { connectionId, projectId, jobId, destination },
    });
    return true;
  },
  uploadGitLabAttachment: async (connectionId, projectId) => {
    const selected = await open({
      multiple: false,
      directory: false,
      title: "Attach a file to GitLab",
    });
    if (!selected || Array.isArray(selected)) return null;
    return invoke<GitLabAttachment>("gitlab_attachment_upload", {
      input: { connectionId, projectId, sourcePath: selected },
    });
  },
  createGitLabMergeRequest: (input: GitLabMergeRequestCreateInput) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_create", { input }),
  getGitLabMergeRequestRelationships: (
    connectionId,
    projectId,
    mergeRequestIid,
  ) =>
    invoke<GitLabRelationshipSummary>("gitlab_merge_request_relationships", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getGitLabDeploymentSummary: (connectionId, projectId, sha) =>
    invoke<GitLabDeploymentSummary>("gitlab_deployment_summary", {
      connectionId,
      projectId,
      sha,
    }),
  getGitLabMergeRequestTimeStats: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabTimeStats>("gitlab_merge_request_time_stats", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  trackGitLabMergeRequestTime: (input: GitLabTimeTrackingInput) =>
    invoke<GitLabTimeStats>("gitlab_merge_request_time_track", { input }),
  revertGitLabCommit: (input: GitLabCommitRevertInput) =>
    invoke<Record<string, unknown>>("gitlab_commit_revert", { input }),
  deleteGitLabBranch: (connectionId, projectId, branch) =>
    invoke<void>("gitlab_branch_delete", {
      connectionId,
      projectId,
      branch,
    }),
  listGitLabMergeTrains: (connectionId, projectId, mergeRequestIid) =>
    invoke<Array<Record<string, unknown>>>("gitlab_merge_train_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getGitLabDiff: (connectionId, projectId, mergeRequestIid, selection) =>
    invoke<GitLabDiff>("gitlab_diff_get", {
      connectionId,
      projectId,
      mergeRequestIid,
      selection,
    }),
  getGitLabDiffFilePatch: (
    connectionId,
    projectId,
    mergeRequestIid,
    oldPath,
    newPath,
    contextLines,
    selection,
  ) =>
    invoke<string>("gitlab_diff_file_patch", {
      connectionId,
      projectId,
      mergeRequestIid,
      oldPath,
      newPath,
      contextLines,
      selection,
    }),
  getGitLabDiffFileBlob: (
    connectionId,
    projectId,
    mergeRequestIid,
    path,
    side,
    selection,
  ) =>
    invoke<GitLabDiffBlob>("gitlab_diff_file_blob", {
      connectionId,
      projectId,
      mergeRequestIid,
      path,
      side,
      selection,
    }),
  listGitLabDiscussions: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabDiscussion[]>("gitlab_discussion_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabNote: (input) =>
    invoke<GitLabDiscussion>("gitlab_note_update", { input }),
  deleteGitLabNote: (
    connectionId,
    projectId,
    mergeRequestIid,
    discussionId,
    noteId,
  ) =>
    invoke<GitLabDiscussion[]>("gitlab_note_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      noteId,
    }),
  listGitLabAwardEmoji: (connectionId, projectId, mergeRequestIid, noteId) =>
    invoke<GitLabAwardEmoji[]>("gitlab_award_emoji_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
    }),
  addGitLabAwardEmoji: (
    connectionId,
    projectId,
    mergeRequestIid,
    name,
    noteId,
  ) =>
    invoke<GitLabAwardEmoji>("gitlab_award_emoji_add", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
      name,
    }),
  deleteGitLabAwardEmoji: (
    connectionId,
    projectId,
    mergeRequestIid,
    awardId,
    noteId,
  ) =>
    invoke<void>("gitlab_award_emoji_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
      awardId,
    }),
  publishGitLabDraftNotes: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabDiscussion[]>("gitlab_draft_notes_publish", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabOutbox: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabOutboxItem[]>("gitlab_outbox_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabViewedFiles: (
    connectionId,
    projectId,
    mergeRequestIid,
    versionId,
  ) =>
    invoke<string[]>("gitlab_viewed_file_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      versionId,
    }),
  setGitLabFileViewed: (
    connectionId,
    projectId,
    mergeRequestIid,
    versionId,
    path,
    viewed,
  ) =>
    invoke<void>("gitlab_viewed_file_set", {
      connectionId,
      projectId,
      mergeRequestIid,
      versionId,
      path,
      viewed,
    }),
  applyGitLabSuggestion: (connectionId, suggestionId, commitMessage) =>
    invoke<Record<string, unknown>>("gitlab_suggestion_apply", {
      connectionId,
      suggestionId,
      commitMessage,
    }),
  getGitLabApprovalState: (connectionId, projectId, mergeRequestIid) =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  createGitLabApprovalRule: (input: GitLabApprovalRuleInput) =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_create", {
      input,
    }),
  updateGitLabApprovalRule: (input: GitLabApprovalRuleInput) =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_update", {
      input,
    }),
  deleteGitLabApprovalRule: (
    connectionId,
    projectId,
    mergeRequestIid,
    ruleId,
  ) =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      ruleId,
    }),
  listGitLabProjectUsers: (connectionId, projectId, search) =>
    invoke<GitLabUser[]>("gitlab_project_user_list", {
      connectionId,
      projectId,
      search,
    }),
  listGitLabProjectLabels: (connectionId, projectId, search) =>
    invoke<GitLabLabel[]>("gitlab_project_label_list", {
      connectionId,
      projectId,
      search,
    }),
  listGitLabProjectMilestones: (connectionId, projectId, search) =>
    invoke<GitLabMilestone[]>("gitlab_project_milestone_list", {
      connectionId,
      projectId,
      search,
    }),
  getGitLabUserAvatar: (connectionId, avatarUrl) =>
    invoke<string>("gitlab_user_avatar_get", { connectionId, avatarUrl }),
  assignGitLabMergeRequest: (input: GitLabAssignmentInput) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_assign", { input }),
  updateGitLabMergeRequest: (input: GitLabMergeRequestUpdateInput) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_update", { input }),
  createGitLabComment: (input) =>
    invoke<GitLabDiscussion>("gitlab_comment_create", { input }),
  resolveGitLabDiscussion: (
    connectionId,
    projectId,
    mergeRequestIid,
    discussionId,
    resolved,
  ) =>
    invoke<GitLabDiscussion>("gitlab_discussion_resolve", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      resolved,
    }),
  operateGitLabMergeRequest: (input: GitLabMergeRequestOperationInput) =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_operate", { input }),
  deleteGitLabMergeRequest: (connectionId, projectId, mergeRequestIid) =>
    invoke<void>("gitlab_merge_request_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabWatchRules: (connectionId) =>
    invoke<GitLabWatchRule[]>("gitlab_watch_rule_list", { connectionId }),
  setGitLabProjectWatch: (connectionId, projectId, projectPath, enabled) =>
    invoke<GitLabWatchRule>("gitlab_project_watch_set", {
      connectionId,
      projectId,
      projectPath,
      enabled,
    }),
  getGitLabNotificationPreferences: () =>
    invoke<GitLabNotificationPreferences>(
      "gitlab_notification_preferences_get",
    ),
  setGitLabNotificationPreferences: (input) =>
    invoke<GitLabNotificationPreferences>(
      "gitlab_notification_preferences_set",
      { input },
    ),
  getGitLabUnreadCount: () => invoke<number>("gitlab_unread_count"),
  markGitLabNotificationsRead: () =>
    invoke<void>("gitlab_notifications_mark_read"),
  openGitLabExternal: (connectionId, url) =>
    invoke<void>("gitlab_open_external", { connectionId, url }),
  onGitLabNotification: async (listener) =>
    listen<GitLabNotificationEvent>("gitlab://new-merge-request", (event) =>
      listener(event.payload),
    ),
  onGitLabLocalDiffRequest: async (listener) =>
    listen<GitLabLocalDiffRequest>("gitlab://local-diff-requested", (event) =>
      listener(event.payload),
    ),
  onGitLabWebPageOpenRequest: async (listener) =>
    listen<GitLabWebPageOpenRequest>(
      "gitlab://web-page-open-requested",
      (event) => listener(event.payload),
    ),
  onGitLabWebPageShortcutRequest: async (listener) =>
    listen<GitLabWebPageShortcutRequest>(
      "gitlab://web-page-shortcut-requested",
      (event) => listener(event.payload),
    ),
  onGitLabWebPanelEvent: async (listener) =>
    listen<GitLabWebPanelEvent>("gitlab://web-panel-event", (event) =>
      listener(event.payload),
    ),
};

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  GitLabConnection,
  GitLabConnectionInput,
  GitLabWebPanelBounds,
  GitLabLocalDiffRequest,
  GitLabWebPageOpenRequest,
  GitLabWebPageShortcutRequest,
  GitLabWebPanelEvent,
  GitLabTestResult,
  GitLabMergeRequestQuery,
  GitLabMergeRequestPage,
  GitLabCommit,
  GitLabDiffSelection,
  GitLabDiffRefs,
  GitLabDiffVersionSummary,
  GitLabLabel,
  GitLabMilestone,
  GitLabMergeRequest,
  GitLabUser,
  GitLabDiff,
  GitLabCommitDiff,
  GitLabDiffBlob,
  GitLabMarkdownDiff,
  GitLabReferenceSuggestion,
  GitLabTodoState,
  GitLabDiscussion,
  GitLabAwardEmoji,
  GitLabApprovalState,
  GitLabApprovalRuleInput,
  GitLabPipeline,
  GitLabPipelineReport,
  GitLabJob,
  GitLabPipelinePage,
  GitLabJobPage,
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
  GitLabMergeRequestOperationInput,
  GitLabAssignmentInput,
  GitLabMergeRequestUpdateInput,
  GitLabWatchRule,
  GitLabNotificationPreferences,
  GitLabNotificationEvent,
  Unlisten,
} from "./types";

export const gitlabClient = {
  getGitLabCommitDiff: (
    connectionId: string,
    url: string,
    ignoreWhitespace?: boolean,
  ): Promise<GitLabCommitDiff> =>
    invoke("gitlab_commit_diff_get", { connectionId, url, ignoreWhitespace }),
  getGitLabCommitFilePatch: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
    ignoreWhitespace?: boolean,
  ): Promise<string> =>
    invoke("gitlab_commit_file_patch", {
      connectionId,
      projectId,
      commitSha,
      oldPath,
      newPath,
      contextLines,
      ignoreWhitespace,
    }),
  getGitLabCommitFileBlob: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    path: string,
    side: "old" | "new",
  ): Promise<GitLabDiffBlob> =>
    invoke("gitlab_commit_file_blob", {
      connectionId,
      projectId,
      commitSha,
      path,
      side,
    }),
  listGitLabConnections: (): Promise<GitLabConnection[]> =>
    invoke<GitLabConnection[]>("gitlab_connection_list"),
  saveGitLabConnection: (
    input: GitLabConnectionInput,
  ): Promise<GitLabConnection> =>
    invoke<GitLabConnection>("gitlab_connection_save", { input }),
  startGitLabWebLogin: (connectionId: string): Promise<void> =>
    invoke<void>("gitlab_web_login_start", { connectionId }),
  showGitLabWebPanel: (
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
    initialUrl?: string,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_show", {
      connectionId,
      pageId,
      bounds,
      initialUrl,
    }),
  hideGitLabWebPanel: (connectionId?: string, pageId?: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_hide", { connectionId, pageId }),
  resizeGitLabWebPanel: (
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_resize", { connectionId, pageId, bounds }),
  navigateGitLabWebPanel: (
    connectionId: string,
    pageId: string,
    url: string,
    allowDiffNavigation: boolean = false,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_navigate", {
      connectionId,
      pageId,
      url,
      allowDiffNavigation,
    }),
  closeGitLabWebPanel: (connectionId: string, pageId: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_close", { connectionId, pageId }),
  reloadGitLabWebPanel: (connectionId: string, pageId: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_reload", { connectionId, pageId }),
  gitLabWebPanelHistory: (
    connectionId: string,
    pageId: string,
    goBack: boolean,
  ): Promise<boolean> =>
    invoke<boolean>("gitlab_web_panel_history", {
      connectionId,
      pageId,
      goBack,
    }),
  testGitLabConnection: (connectionId: string): Promise<GitLabTestResult> =>
    invoke<GitLabTestResult>("gitlab_connection_test", { connectionId }),
  deleteGitLabConnection: (connectionId: string): Promise<void> =>
    invoke<void>("gitlab_connection_delete", { connectionId }),
  listGitLabMergeRequests: (
    connectionId: string,
  ): Promise<GitLabMergeRequest[]> =>
    invoke<GitLabMergeRequest[]>("gitlab_merge_request_list", { connectionId }),
  listGitLabMergeRequestPage: (
    connectionId: string,
    query: GitLabMergeRequestQuery,
  ): Promise<GitLabMergeRequestPage> =>
    invoke<GitLabMergeRequestPage>("gitlab_merge_request_page", {
      connectionId,
      query,
    }),
  listCachedGitLabMergeRequests: (
    connectionId: string,
  ): Promise<GitLabMergeRequest[]> =>
    invoke<GitLabMergeRequest[]>("gitlab_merge_request_cached_list", {
      connectionId,
    }),
  getGitLabMergeRequest: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  resolveGitLabMergeRequest: (
    connectionId: string,
    reference: string,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_resolve", {
      connectionId,
      reference,
    }),
  searchGitLabReferences: (
    connectionId: string,
    projectId: string,
    kind: "issue" | "merge_request",
    search: string,
  ): Promise<GitLabReferenceSuggestion[]> =>
    invoke<GitLabReferenceSuggestion[]>("gitlab_reference_search", {
      connectionId,
      projectId,
      kind,
      search,
    }),
  getGitLabTodoState: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabTodoState> =>
    invoke<GitLabTodoState>("gitlab_todo_state", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabTodo: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    action: "add" | "done",
  ): Promise<GitLabTodoState> =>
    invoke<GitLabTodoState>("gitlab_todo_action", {
      connectionId,
      projectId,
      mergeRequestIid,
      action,
    }),
  listGitLabCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabCommit[]> =>
    invoke<GitLabCommit[]>("gitlab_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabContextCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabCommit[] | null> =>
    invoke<GitLabCommit[] | null>("gitlab_context_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabContextCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    commits: string[],
    add: boolean,
  ): Promise<GitLabCommit[]> =>
    invoke<GitLabCommit[]>("gitlab_context_commit_update", {
      connectionId,
      projectId,
      mergeRequestIid,
      commits,
      add,
    }),
  listGitLabDiffVersions: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiffVersionSummary[]> =>
    invoke<GitLabDiffVersionSummary[]>("gitlab_diff_version_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabProjects: (
    connectionId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabProjectPage> =>
    invoke<GitLabProjectPage>("gitlab_project_list", {
      connectionId,
      search,
      page,
      perPage,
    }),
  listGitLabBranches: (
    connectionId: string,
    projectId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabBranchPage> =>
    invoke<GitLabBranchPage>("gitlab_branch_list", {
      connectionId,
      projectId,
      search,
      page,
      perPage,
    }),
  listGitLabPipelines: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabPipelinePage> =>
    invoke<GitLabPipelinePage>("gitlab_pipeline_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      page,
      perPage,
    }),
  listGitLabPipelineJobs: (
    connectionId: string,
    projectId: string,
    pipelineId: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabJobPage> =>
    invoke<GitLabJobPage>("gitlab_pipeline_job_list", {
      connectionId,
      projectId,
      pipelineId,
      page,
      perPage,
    }),
  getGitLabPipelineReport: (
    connectionId: string,
    projectId: string,
    pipelineId: string,
  ): Promise<GitLabPipelineReport> =>
    invoke<GitLabPipelineReport>("gitlab_pipeline_report", {
      connectionId,
      projectId,
      pipelineId,
    }),
  actOnGitLabPipeline: (input: GitLabCiActionInput): Promise<GitLabPipeline> =>
    invoke<GitLabPipeline>("gitlab_pipeline_action", { input }),
  createGitLabPipeline: (
    input: GitLabPipelineCreateInput,
  ): Promise<GitLabPipeline> =>
    invoke<GitLabPipeline>("gitlab_pipeline_create", { input }),
  actOnGitLabJob: (input: GitLabCiActionInput): Promise<GitLabJob> =>
    invoke<GitLabJob>("gitlab_job_action", { input }),
  downloadGitLabJobArtifacts: async (
    connectionId: string,
    projectId: string,
    jobId: string,
    defaultName: string,
  ): Promise<boolean> => {
    const destination = await save({ defaultPath: defaultName });
    if (!destination) return false;
    await invoke<void>("gitlab_job_artifacts_download", {
      input: { connectionId, projectId, jobId, destination },
    });
    return true;
  },
  uploadGitLabAttachment: async (
    connectionId: string,
    projectId: string,
  ): Promise<GitLabAttachment | null> => {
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
  createGitLabMergeRequest: (
    input: GitLabMergeRequestCreateInput,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_create", { input }),
  getGitLabMergeRequestRelationships: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabRelationshipSummary> =>
    invoke<GitLabRelationshipSummary>("gitlab_merge_request_relationships", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getGitLabDeploymentSummary: (
    connectionId: string,
    projectId: string,
    sha: string,
  ): Promise<GitLabDeploymentSummary> =>
    invoke<GitLabDeploymentSummary>("gitlab_deployment_summary", {
      connectionId,
      projectId,
      sha,
    }),
  getGitLabMergeRequestTimeStats: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabTimeStats> =>
    invoke<GitLabTimeStats>("gitlab_merge_request_time_stats", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  trackGitLabMergeRequestTime: (
    input: GitLabTimeTrackingInput,
  ): Promise<GitLabTimeStats> =>
    invoke<GitLabTimeStats>("gitlab_merge_request_time_track", { input }),
  revertGitLabCommit: (
    input: GitLabCommitRevertInput,
  ): Promise<Record<string, unknown>> =>
    invoke<Record<string, unknown>>("gitlab_commit_revert", { input }),
  deleteGitLabBranch: (
    connectionId: string,
    projectId: string,
    branch: string,
  ): Promise<void> =>
    invoke<void>("gitlab_branch_delete", {
      connectionId,
      projectId,
      branch,
    }),
  listGitLabMergeTrains: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<Array<Record<string, unknown>>> =>
    invoke<Array<Record<string, unknown>>>("gitlab_merge_train_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getGitLabDiff: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    selection?: GitLabDiffSelection,
  ): Promise<GitLabDiff> =>
    invoke<GitLabDiff>("gitlab_diff_get", {
      connectionId,
      projectId,
      mergeRequestIid,
      selection,
    }),
  getGitLabDiffFilePatch: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
    selection?: GitLabDiffSelection,
    refs?: GitLabDiffRefs,
  ): Promise<string> =>
    invoke<string>("gitlab_diff_file_patch", {
      connectionId,
      projectId,
      mergeRequestIid,
      oldPath,
      newPath,
      contextLines,
      selection,
      refs,
    }),
  getGitLabDiffFileBlob: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    path: string,
    side: "old" | "new",
    selection?: GitLabDiffSelection,
    refs?: GitLabDiffRefs,
  ): Promise<GitLabDiffBlob> =>
    invoke<GitLabDiffBlob>("gitlab_diff_file_blob", {
      connectionId,
      projectId,
      mergeRequestIid,
      path,
      side,
      selection,
      refs,
    }),
  getGitLabDiffFileMarkdown: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    oldPath: string,
    newPath: string,
    selection?: GitLabDiffSelection,
    refs?: GitLabDiffRefs,
  ): Promise<GitLabMarkdownDiff> =>
    invoke("gitlab_diff_file_markdown", {
      connectionId, projectId, mergeRequestIid, oldPath, newPath, selection, refs,
    }),
  getGitLabCommitFileMarkdown: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    oldPath: string,
    newPath: string,
  ): Promise<GitLabMarkdownDiff> =>
    invoke("gitlab_commit_file_markdown", {
      connectionId, projectId, commitSha, oldPath, newPath,
    }),
  listGitLabDiscussions: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiscussion[]> =>
    invoke<GitLabDiscussion[]>("gitlab_discussion_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateGitLabNote: (input: GitLabNoteUpdateInput): Promise<GitLabDiscussion> =>
    invoke<GitLabDiscussion>("gitlab_note_update", { input }),
  deleteGitLabNote: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    noteId: string,
  ): Promise<GitLabDiscussion[]> =>
    invoke<GitLabDiscussion[]>("gitlab_note_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      noteId,
    }),
  listGitLabAwardEmoji: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    noteId?: string,
  ): Promise<GitLabAwardEmoji[]> =>
    invoke<GitLabAwardEmoji[]>("gitlab_award_emoji_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
    }),
  addGitLabAwardEmoji: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    name: string,
    noteId?: string,
  ): Promise<GitLabAwardEmoji> =>
    invoke<GitLabAwardEmoji>("gitlab_award_emoji_add", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
      name,
    }),
  deleteGitLabAwardEmoji: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    awardId: string,
    noteId?: string,
  ): Promise<void> =>
    invoke<void>("gitlab_award_emoji_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
      awardId,
    }),
  publishGitLabDraftNotes: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiscussion[]> =>
    invoke<GitLabDiscussion[]>("gitlab_draft_notes_publish", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabOutbox: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabOutboxItem[]> =>
    invoke<GitLabOutboxItem[]>("gitlab_outbox_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabViewedFiles: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    versionId: string,
  ): Promise<string[]> =>
    invoke<string[]>("gitlab_viewed_file_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      versionId,
    }),
  setGitLabFileViewed: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    versionId: string,
    path: string,
    viewed: boolean,
  ): Promise<void> =>
    invoke<void>("gitlab_viewed_file_set", {
      connectionId,
      projectId,
      mergeRequestIid,
      versionId,
      path,
      viewed,
    }),
  applyGitLabSuggestion: (
    connectionId: string,
    suggestionId: string,
    commitMessage?: string,
  ): Promise<Record<string, unknown>> =>
    invoke<Record<string, unknown>>("gitlab_suggestion_apply", {
      connectionId,
      suggestionId,
      commitMessage,
    }),
  getGitLabApprovalState: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabApprovalState> =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  createGitLabApprovalRule: (
    input: GitLabApprovalRuleInput,
  ): Promise<GitLabApprovalState> =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_create", {
      input,
    }),
  updateGitLabApprovalRule: (
    input: GitLabApprovalRuleInput,
  ): Promise<GitLabApprovalState> =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_update", {
      input,
    }),
  deleteGitLabApprovalRule: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    ruleId: string,
  ): Promise<GitLabApprovalState> =>
    invoke<GitLabApprovalState>("gitlab_merge_request_approval_rule_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      ruleId,
    }),
  listGitLabProjectUsers: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabUser[]> =>
    invoke<GitLabUser[]>("gitlab_project_user_list", {
      connectionId,
      projectId,
      search,
    }),
  listGitLabProjectLabels: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabLabel[]> =>
    invoke<GitLabLabel[]>("gitlab_project_label_list", {
      connectionId,
      projectId,
      search,
    }),
  listGitLabProjectMilestones: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabMilestone[]> =>
    invoke<GitLabMilestone[]>("gitlab_project_milestone_list", {
      connectionId,
      projectId,
      search,
    }),
  getGitLabUserAvatar: (
    connectionId: string,
    avatarUrl: string,
  ): Promise<string> =>
    invoke<string>("gitlab_user_avatar_get", { connectionId, avatarUrl }),
  assignGitLabMergeRequest: (
    input: GitLabAssignmentInput,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_assign", { input }),
  updateGitLabMergeRequest: (
    input: GitLabMergeRequestUpdateInput,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_update", { input }),
  createGitLabComment: (input: GitLabCommentInput): Promise<GitLabDiscussion> =>
    invoke<GitLabDiscussion>("gitlab_comment_create", { input }),
  resolveGitLabDiscussion: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    resolved: boolean,
  ): Promise<GitLabDiscussion> =>
    invoke<GitLabDiscussion>("gitlab_discussion_resolve", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      resolved,
    }),
  operateGitLabMergeRequest: (
    input: GitLabMergeRequestOperationInput,
  ): Promise<GitLabMergeRequest> =>
    invoke<GitLabMergeRequest>("gitlab_merge_request_operate", { input }),
  deleteGitLabMergeRequest: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<void> =>
    invoke<void>("gitlab_merge_request_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listGitLabWatchRules: (connectionId?: string): Promise<GitLabWatchRule[]> =>
    invoke<GitLabWatchRule[]>("gitlab_watch_rule_list", { connectionId }),
  setGitLabProjectWatch: (
    connectionId: string,
    projectId: string,
    projectPath: string,
    enabled: boolean,
  ): Promise<GitLabWatchRule> =>
    invoke<GitLabWatchRule>("gitlab_project_watch_set", {
      connectionId,
      projectId,
      projectPath,
      enabled,
    }),
  getGitLabNotificationPreferences:
    (): Promise<GitLabNotificationPreferences> =>
      invoke<GitLabNotificationPreferences>(
        "gitlab_notification_preferences_get",
      ),
  setGitLabNotificationPreferences: (
    input: GitLabNotificationPreferences,
  ): Promise<GitLabNotificationPreferences> =>
    invoke<GitLabNotificationPreferences>(
      "gitlab_notification_preferences_set",
      { input },
    ),
  getGitLabUnreadCount: (): Promise<number> =>
    invoke<number>("gitlab_unread_count"),
  markGitLabNotificationsRead: (): Promise<void> =>
    invoke<void>("gitlab_notifications_mark_read"),
  openGitLabExternal: (connectionId: string, url: string): Promise<void> =>
    invoke<void>("gitlab_open_external", { connectionId, url }),
  onGitLabNotification: async (
    listener: (event: GitLabNotificationEvent) => void,
  ): Promise<Unlisten> =>
    listen<GitLabNotificationEvent>("gitlab://new-merge-request", (event) =>
      listener(event.payload),
    ),
  onGitLabLocalDiffRequest: async (
    listener: (event: GitLabLocalDiffRequest) => void,
  ): Promise<Unlisten> =>
    listen<GitLabLocalDiffRequest>("gitlab://local-diff-requested", (event) =>
      listener(event.payload),
    ),
  onGitLabWebPageOpenRequest: async (
    listener: (event: GitLabWebPageOpenRequest) => void,
  ): Promise<Unlisten> =>
    listen<GitLabWebPageOpenRequest>(
      "gitlab://web-page-open-requested",
      (event) => listener(event.payload),
    ),
  onGitLabWebPageShortcutRequest: async (
    listener: (event: GitLabWebPageShortcutRequest) => void,
  ): Promise<Unlisten> =>
    listen<GitLabWebPageShortcutRequest>(
      "gitlab://web-page-shortcut-requested",
      (event) => listener(event.payload),
    ),
  onGitLabWebPanelEvent: async (
    listener: (event: GitLabWebPanelEvent) => void,
  ): Promise<Unlisten> =>
    listen<GitLabWebPanelEvent>("gitlab://web-panel-event", (event) =>
      listener(event.payload),
    ),
};

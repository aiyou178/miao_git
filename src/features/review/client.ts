import { invoke as nativeInvoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  Connection,
  ConnectionInput,
  ChromeSessionProfiles,
  ChromeSessionProfile,
  ChromeSessionImportResult,
  ChromeSessionBrowserContext,
  ReviewWebPanelBounds,
  ReviewLocalDiffRequest,
  ReviewWebPageOpenRequest,
  ReviewWebPageShortcutRequest,
  ReviewWebPanelEvent,
  ReviewTestResult,
  ReviewMergeRequestQuery,
  ReviewMergeRequestPage,
  ReviewCommit,
  ReviewDiffSelection,
  DiffRefs,
  DiffContextGap,
  DiffContextPage,
  ReviewDiffVersionSummary,
  ReviewLabel,
  ReviewMilestone,
  ReviewRequest,
  ReviewUser,
  DiffSnapshot,
  DiffFile,
  DiffFilePatchRequest,
  ReviewFilePatchResult,
  ReviewCommitDiff,
  ReviewDiffBlob,
  MarkdownDiff,
  ReviewReferenceSuggestion,
  ReviewTodoState,
  ReviewThread,
  ReviewAwardEmoji,
  ReviewApprovalState,
  ReviewApprovalRuleInput,
  CiRun,
  ReviewPipelineReport,
  ReviewJob,
  ReviewPipelinePage,
  ReviewJobPage,
  ReviewProjectPage,
  ReviewBranchPage,
  ReviewPipelineCreateInput,
  ReviewAttachment,
  ReviewMergeRequestCreateInput,
  ReviewCiActionInput,
  ReviewTimeStats,
  ReviewTimeTrackingInput,
  ReviewRelationshipSummary,
  ReviewDeploymentSummary,
  ReviewCommitRevertInput,
  ReviewCommentInput,
  ReviewNoteUpdateInput,
  ReviewOutboxItem,
  ReviewMergeRequestOperationInput,
  ReviewAssignmentInput,
  ReviewMergeRequestUpdateInput,
  ReviewWatchRule,
  ReviewNotificationPreferences,
  ReviewNotificationEvent,
  Unlisten,
} from "./types";

function invoke<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return nativeInvoke<T>("review_invoke", {
    input: {
      operation: command.replace(/^gitlab_/, ""),
      ...(Object.keys(args).length ? { args } : {}),
    },
  });
}
export interface DshOpenRequest {
  ticket: string;
  generation: string;
  url: string;
}

export const reviewClient = {
  onDshOpen: (listener: (request: DshOpenRequest) => void): Promise<Unlisten> =>
    listen<DshOpenRequest>("miaogit://dsh-open", event => listener(event.payload),
      { target: { kind: "Webview", label: "main" } }),
  dshSites: (generation: string, origins: string[]) =>
    nativeInvoke<void>("dsh_sites", { generation, origins }),
  acknowledgeDsh: (ticket: string, opened: boolean) =>
    nativeInvoke<void>("dsh_ack", { ticket, opened }),
  getFileLinks: (
    connectionId: string,
    projectId: string,
    refs: DiffRefs,
  ): Promise<{ old: string; new: string }> =>
    invoke("file_links", { connectionId, projectId, refs }),
  discardPendingReview: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<void> =>
    invoke("pending_review_discard", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  startOAuth: (connectionId: string): Promise<import("./types").OAuthStatus> =>
    invoke("oauth_start", { connectionId }),
  oauthStatus: (id: string): Promise<import("./types").OAuthStatus> =>
    invoke("oauth_status", { id }),
  cancelOAuth: (id: string): Promise<void> => invoke("oauth_cancel", { id }),
  getCapabilities: (
    connectionId: string,
    projectId?: string,
  ): Promise<import("./types").Capabilities> =>
    invoke("capabilities", { connectionId, projectId }),
  getPendingReview: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<import("./types").PendingReview | null> =>
    invoke("pending_review", { connectionId, projectId, mergeRequestIid }),
  submitReview: (input: {
    connectionId: string;
    projectId: string;
    mergeRequestIid: string;
    expectedHeadSha: string;
    event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
    body: string;
  }): Promise<void> => invoke("review_submit", { input }),
  resolveLocation: (
    url: string,
    connectionId?: string,
  ): Promise<{
    connection: Connection;
    kind: "commit" | "review";
    url: string;
  }> => invoke("resolve_location", { url, connectionId }),
  listArtifacts: (
    connectionId: string,
    projectId: string,
    runId: string,
  ): Promise<
    Array<{ id: number; name: string; expired: boolean; size_in_bytes: number }>
  > => invoke("artifact_list", { connectionId, projectId, runId }),
  downloadArtifact: async (
    connectionId: string,
    projectId: string,
    artifactId: string,
    name: string,
  ): Promise<void> => {
    const destination = await save({ defaultPath: name + ".zip" });
    if (destination)
      await invoke("artifact_download", {
        connectionId,
        projectId,
        artifactId,
        destination,
      });
  },
  downloadJobLog: async (
    connectionId: string,
    projectId: string,
    jobId: string,
  ): Promise<void> => {
    const destination = await save({ defaultPath: "job-" + jobId + ".log" });
    if (destination)
      await invoke("job_log_download", {
        connectionId,
        projectId,
        jobId,
        destination,
      });
  },
  getReviewCommitDiff: (
    connectionId: string,
    url: string,
    ignoreWhitespace?: boolean,
  ): Promise<ReviewCommitDiff> =>
    invoke("gitlab_commit_diff_get", { connectionId, url, ignoreWhitespace, metadataOnly: true }),
  getReviewCommitFilePatch: (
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
  getReviewCommitFilePatches: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    files: DiffFilePatchRequest[],
    contextLines?: number,
    ignoreWhitespace?: boolean,
  ): Promise<ReviewFilePatchResult[]> =>
    invoke<ReviewFilePatchResult[]>("gitlab_commit_file_patches", {
      connectionId,
      projectId,
      commitSha,
      files,
      contextLines,
      ignoreWhitespace,
    }),
  getReviewCommitFileBlob: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    path: string,
    side: "old" | "new",
  ): Promise<ReviewDiffBlob> =>
    invoke("gitlab_commit_file_blob", {
      connectionId,
      projectId,
      commitSha,
      path,
      side,
    }),
  listReviewConnections: (): Promise<Connection[]> =>
    invoke<Connection[]>("gitlab_connection_list"),
  saveReviewConnection: (input: ConnectionInput): Promise<Connection> =>
    invoke<Connection>("gitlab_connection_save", { input }),
  chromeSessionSupported: (): Promise<boolean> =>
    invoke("chrome_session_supported"),
  chromeSessionProfiles: (): Promise<ChromeSessionProfiles> =>
    invoke("chrome_session_profiles"),
  selectChromeSessionProfile: (): Promise<ChromeSessionProfile | null> =>
    invoke("chrome_session_select_profile"),
  importChromeSession: (connectionId: string, profileId: string, browserContext?: ChromeSessionBrowserContext): Promise<ChromeSessionImportResult> =>
    invoke("chrome_session_import", { connectionId, profileId, ...browserContext }),
  websiteResource: <K extends keyof import("./types").WebsiteResources>(snapshot: import("./types").WebsiteSnapshot, kind: K, args: import("./types").WebsiteResources[K][0]) =>
    invoke<import("./types").WebsiteResources[K][1]>("github_website_resource", { ...snapshot, request: { kind, ...args } }),
  websitePatch: (connectionId: string, pageId: string, url: string) =>
    invoke<import("./types").WebsiteReview | null>("github_website_patch", { connectionId, pageId, url }),
  startReviewWebLogin: (connectionId: string): Promise<void> =>
    invoke<void>("gitlab_web_login_start", { connectionId }),
  showReviewWebPanel: (
    connectionId: string,
    pageId: string,
    bounds: ReviewWebPanelBounds,
    initialUrl?: string,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_show", {
      connectionId,
      pageId,
      bounds,
      initialUrl,
    }),
  hideReviewWebPanel: (connectionId?: string, pageId?: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_hide", { connectionId, pageId }),
  resizeReviewWebPanel: (
    connectionId: string,
    pageId: string,
    bounds: ReviewWebPanelBounds,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_resize", { connectionId, pageId, bounds }),
  navigateReviewWebPanel: (
    connectionId: string,
    pageId: string,
    url: string,
    allowDiffNavigation: boolean = false,
    returnFromDiff?: boolean,
  ): Promise<void> =>
    invoke<void>("gitlab_web_panel_navigate", {
      connectionId,
      pageId,
      url,
      allowDiffNavigation,
      returnFromDiff,
    }),
  closeReviewWebPanel: (connectionId: string, pageId: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_close", { connectionId, pageId }),
  reloadReviewWebPanel: (connectionId: string, pageId: string): Promise<void> =>
    invoke<void>("gitlab_web_panel_reload", { connectionId, pageId }),
  reviewWebPanelHistory: (
    connectionId: string,
    pageId: string,
    goBack: boolean,
  ): Promise<boolean> =>
    invoke<boolean>("gitlab_web_panel_history", {
      connectionId,
      pageId,
      goBack,
    }),
  testReviewConnection: (connectionId: string): Promise<ReviewTestResult> =>
    invoke<ReviewTestResult>("gitlab_connection_test", { connectionId }),
  deleteReviewConnection: (connectionId: string): Promise<void> =>
    invoke<void>("gitlab_connection_delete", { connectionId }),
  listReviewMergeRequests: (connectionId: string): Promise<ReviewRequest[]> =>
    invoke<ReviewRequest[]>("gitlab_merge_request_list", { connectionId }),
  listReviewMergeRequestPage: (
    connectionId: string,
    query: ReviewMergeRequestQuery,
  ): Promise<ReviewMergeRequestPage> =>
    invoke<ReviewMergeRequestPage>("gitlab_merge_request_page", {
      connectionId,
      query,
    }),
  listCachedReviewMergeRequests: (
    connectionId: string,
  ): Promise<ReviewRequest[]> =>
    invoke<ReviewRequest[]>("gitlab_merge_request_cached_list", {
      connectionId,
    }),
  getReviewMergeRequest: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  resolveReviewMergeRequest: (
    connectionId: string,
    reference: string,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_resolve", {
      connectionId,
      reference,
    }),
  searchReviewReferences: (
    connectionId: string,
    projectId: string,
    kind: "issue" | "merge_request",
    search: string,
  ): Promise<ReviewReferenceSuggestion[]> =>
    invoke<ReviewReferenceSuggestion[]>("gitlab_reference_search", {
      connectionId,
      projectId,
      kind,
      search,
    }),
  getReviewTodoState: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewTodoState> =>
    invoke<ReviewTodoState>("gitlab_todo_state", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateReviewTodo: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    action: "add" | "done",
  ): Promise<ReviewTodoState> =>
    invoke<ReviewTodoState>("gitlab_todo_action", {
      connectionId,
      projectId,
      mergeRequestIid,
      action,
    }),
  listReviewCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewCommit[]> =>
    invoke<ReviewCommit[]>("gitlab_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listReviewContextCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewCommit[] | null> =>
    invoke<ReviewCommit[] | null>("gitlab_context_commit_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateReviewContextCommits: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    commits: string[],
    add: boolean,
  ): Promise<ReviewCommit[]> =>
    invoke<ReviewCommit[]>("gitlab_context_commit_update", {
      connectionId,
      projectId,
      mergeRequestIid,
      commits,
      add,
    }),
  listReviewDiffVersions: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewDiffVersionSummary[]> =>
    invoke<ReviewDiffVersionSummary[]>("gitlab_diff_version_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listReviewProjects: (
    connectionId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<ReviewProjectPage> =>
    invoke<ReviewProjectPage>("gitlab_project_list", {
      connectionId,
      search,
      page,
      perPage,
    }),
  listReviewBranches: (
    connectionId: string,
    projectId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<ReviewBranchPage> =>
    invoke<ReviewBranchPage>("gitlab_branch_list", {
      connectionId,
      projectId,
      search,
      page,
      perPage,
    }),
  listReviewPipelines: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    page?: number,
    perPage?: number,
  ): Promise<ReviewPipelinePage> =>
    invoke<ReviewPipelinePage>("gitlab_pipeline_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      page,
      perPage,
    }),
  listReviewPipelineJobs: (
    connectionId: string,
    projectId: string,
    pipelineId: string,
    page?: number,
    perPage?: number,
  ): Promise<ReviewJobPage> =>
    invoke<ReviewJobPage>("gitlab_pipeline_job_list", {
      connectionId,
      projectId,
      pipelineId,
      page,
      perPage,
    }),
  getReviewPipelineReport: (
    connectionId: string,
    projectId: string,
    pipelineId: string,
  ): Promise<ReviewPipelineReport> =>
    invoke<ReviewPipelineReport>("gitlab_pipeline_report", {
      connectionId,
      projectId,
      pipelineId,
    }),
  actOnReviewPipeline: (input: ReviewCiActionInput): Promise<CiRun> =>
    invoke<CiRun>("gitlab_pipeline_action", { input }),
  createReviewPipeline: (input: ReviewPipelineCreateInput): Promise<CiRun> =>
    invoke<CiRun>("gitlab_pipeline_create", { input }),
  actOnReviewJob: (input: ReviewCiActionInput): Promise<ReviewJob> =>
    invoke<ReviewJob>("gitlab_job_action", { input }),
  downloadReviewJobArtifacts: async (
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
  uploadReviewAttachment: async (
    connectionId: string,
    projectId: string,
  ): Promise<ReviewAttachment | null> => {
    const selected = await open({
      multiple: false,
      directory: false,
      title: "Attach a file to Review",
    });
    if (!selected || Array.isArray(selected)) return null;
    return invoke<ReviewAttachment>("gitlab_attachment_upload", {
      input: { connectionId, projectId, sourcePath: selected },
    });
  },
  createReviewMergeRequest: (
    input: ReviewMergeRequestCreateInput,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_create", { input }),
  getReviewMergeRequestRelationships: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewRelationshipSummary> =>
    invoke<ReviewRelationshipSummary>("gitlab_merge_request_relationships", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getReviewDeploymentSummary: (
    connectionId: string,
    projectId: string,
    sha: string,
  ): Promise<ReviewDeploymentSummary> =>
    invoke<ReviewDeploymentSummary>("gitlab_deployment_summary", {
      connectionId,
      projectId,
      sha,
    }),
  getReviewMergeRequestTimeStats: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewTimeStats> =>
    invoke<ReviewTimeStats>("gitlab_merge_request_time_stats", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  trackReviewMergeRequestTime: (
    input: ReviewTimeTrackingInput,
  ): Promise<ReviewTimeStats> =>
    invoke<ReviewTimeStats>("gitlab_merge_request_time_track", { input }),
  revertReviewCommit: (
    input: ReviewCommitRevertInput,
  ): Promise<Record<string, unknown>> =>
    invoke<Record<string, unknown>>("gitlab_commit_revert", { input }),
  deleteReviewBranch: (
    connectionId: string,
    projectId: string,
    branch: string,
  ): Promise<void> =>
    invoke<void>("gitlab_branch_delete", {
      connectionId,
      projectId,
      branch,
    }),
  listReviewMergeTrains: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<Array<Record<string, unknown>>> =>
    invoke<Array<Record<string, unknown>>>("gitlab_merge_train_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  getReviewDiff: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    selection?: ReviewDiffSelection,
  ): Promise<DiffSnapshot> =>
    invoke<DiffSnapshot>("gitlab_diff_get", {
      connectionId,
      projectId,
      mergeRequestIid,
      selection,
      metadataOnly: true,
    }),
  getReviewDiffStatistics: (
    connectionId: string, projectId: string, mergeRequestIid: string,
    selection: ReviewDiffSelection, refs: DiffRefs,
  ): Promise<DiffFile[]> => invoke("diff_statistics_get", {
    connectionId, projectId, mergeRequestIid, selection, refs,
  }),
  getReviewCommitDiffStatistics: (
    connectionId: string, projectId: string, commitSha: string, ignoreWhitespace: boolean,
  ): Promise<DiffFile[]> => invoke("commit_diff_statistics_get", {
    connectionId, projectId, commitSha, ignoreWhitespace,
  }),
  getReviewDiffFileContext: (
    connectionId: string, projectId: string, refs: DiffRefs, path: string, gap: DiffContextGap,
  ): Promise<DiffContextPage> => invoke("diff_file_context", { connectionId, projectId, refs, path, gap }),
  getReviewDiffFilePatch: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
    selection?: ReviewDiffSelection,
    refs?: DiffRefs,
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
  getReviewDiffFilePatches: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    files: DiffFilePatchRequest[],
    contextLines?: number,
    selection?: ReviewDiffSelection,
    refs?: DiffRefs,
  ): Promise<ReviewFilePatchResult[]> =>
    invoke<ReviewFilePatchResult[]>("gitlab_diff_file_patches", {
      connectionId,
      projectId,
      mergeRequestIid,
      files,
      contextLines,
      selection,
      refs,
    }),
  getReviewDiffFileBlob: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    path: string,
    side: "old" | "new",
    selection?: ReviewDiffSelection,
    refs?: DiffRefs,
  ): Promise<ReviewDiffBlob> =>
    invoke<ReviewDiffBlob>("gitlab_diff_file_blob", {
      connectionId,
      projectId,
      mergeRequestIid,
      path,
      side,
      selection,
      refs,
    }),
  getReviewDiffFileMarkdown: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    oldPath: string,
    newPath: string,
    selection?: ReviewDiffSelection,
    refs?: DiffRefs,
  ): Promise<MarkdownDiff> =>
    invoke("gitlab_diff_file_markdown", {
      connectionId,
      projectId,
      mergeRequestIid,
      oldPath,
      newPath,
      selection,
      refs,
    }),
  getReviewCommitFileMarkdown: (
    connectionId: string,
    projectId: string,
    commitSha: string,
    oldPath: string,
    newPath: string,
  ): Promise<MarkdownDiff> =>
    invoke("gitlab_commit_file_markdown", {
      connectionId,
      projectId,
      commitSha,
      oldPath,
      newPath,
    }),
  listReviewDiscussions: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewThread[]> =>
    invoke<ReviewThread[]>("gitlab_discussion_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  updateReviewNote: (input: ReviewNoteUpdateInput): Promise<ReviewThread> =>
    invoke<ReviewThread>("gitlab_note_update", { input }),
  deleteReviewNote: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    noteId: string,
  ): Promise<ReviewThread[]> =>
    invoke<ReviewThread[]>("gitlab_note_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      noteId,
    }),
  listReviewAwardEmoji: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    noteId?: string,
  ): Promise<ReviewAwardEmoji[]> =>
    invoke<ReviewAwardEmoji[]>("gitlab_award_emoji_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
    }),
  addReviewAwardEmoji: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    name: string,
    noteId?: string,
  ): Promise<ReviewAwardEmoji> =>
    invoke<ReviewAwardEmoji>("gitlab_award_emoji_add", {
      connectionId,
      projectId,
      mergeRequestIid,
      noteId,
      name,
    }),
  deleteReviewAwardEmoji: (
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
  publishReviewDraftNotes: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewThread[]> =>
    invoke<ReviewThread[]>("gitlab_draft_notes_publish", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listReviewOutbox: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewOutboxItem[]> =>
    invoke<ReviewOutboxItem[]>("gitlab_outbox_list", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listReviewViewedFiles: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    versionId: string,
    files: { path: string; key: string }[] = [],
  ): Promise<string[]> =>
    invoke<string[]>("gitlab_viewed_file_list", {
      connectionId,
      projectId,
      mergeRequestIid,
      versionId,
      files,
    }),
  setReviewFileViewed: (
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
  applyReviewSuggestion: (
    connectionId: string,
    suggestionId: string,
    commitMessage?: string,
  ): Promise<Record<string, unknown>> =>
    invoke<Record<string, unknown>>("gitlab_suggestion_apply", {
      connectionId,
      suggestionId,
      commitMessage,
    }),
  getReviewApprovalState: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<ReviewApprovalState> =>
    invoke<ReviewApprovalState>("gitlab_merge_request_approval_get", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  createReviewApprovalRule: (
    input: ReviewApprovalRuleInput,
  ): Promise<ReviewApprovalState> =>
    invoke<ReviewApprovalState>("gitlab_merge_request_approval_rule_create", {
      input,
    }),
  updateReviewApprovalRule: (
    input: ReviewApprovalRuleInput,
  ): Promise<ReviewApprovalState> =>
    invoke<ReviewApprovalState>("gitlab_merge_request_approval_rule_update", {
      input,
    }),
  deleteReviewApprovalRule: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    ruleId: string,
  ): Promise<ReviewApprovalState> =>
    invoke<ReviewApprovalState>("gitlab_merge_request_approval_rule_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
      ruleId,
    }),
  listReviewProjectUsers: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<ReviewUser[]> =>
    invoke<ReviewUser[]>("gitlab_project_user_list", {
      connectionId,
      projectId,
      search,
    }),
  listReviewProjectLabels: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<ReviewLabel[]> =>
    invoke<ReviewLabel[]>("gitlab_project_label_list", {
      connectionId,
      projectId,
      search,
    }),
  listReviewProjectMilestones: (
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<ReviewMilestone[]> =>
    invoke<ReviewMilestone[]>("gitlab_project_milestone_list", {
      connectionId,
      projectId,
      search,
    }),
  getReviewUserAvatar: (
    connectionId: string,
    avatarUrl: string,
  ): Promise<string> =>
    invoke<string>("gitlab_user_avatar_get", { connectionId, avatarUrl }),
  assignReviewMergeRequest: (
    input: ReviewAssignmentInput,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_assign", { input }),
  updateReviewMergeRequest: (
    input: ReviewMergeRequestUpdateInput,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_update", { input }),
  createReviewComment: (input: ReviewCommentInput): Promise<ReviewThread> =>
    invoke<ReviewThread>("gitlab_comment_create", { input }),
  resolveReviewDiscussion: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    resolved: boolean,
  ): Promise<ReviewThread> =>
    invoke<ReviewThread>("gitlab_discussion_resolve", {
      connectionId,
      projectId,
      mergeRequestIid,
      discussionId,
      resolved,
    }),
  operateReviewMergeRequest: (
    input: ReviewMergeRequestOperationInput,
  ): Promise<ReviewRequest> =>
    invoke<ReviewRequest>("gitlab_merge_request_operate", { input }),
  deleteReviewMergeRequest: (
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<void> =>
    invoke<void>("gitlab_merge_request_delete", {
      connectionId,
      projectId,
      mergeRequestIid,
    }),
  listReviewWatchRules: (connectionId?: string): Promise<ReviewWatchRule[]> =>
    invoke<ReviewWatchRule[]>("gitlab_watch_rule_list", { connectionId }),
  setReviewProjectWatch: (
    connectionId: string,
    projectId: string,
    projectPath: string,
    enabled: boolean,
  ): Promise<ReviewWatchRule> =>
    invoke<ReviewWatchRule>("gitlab_project_watch_set", {
      connectionId,
      projectId,
      projectPath,
      enabled,
    }),
  getReviewNotificationPreferences:
    (): Promise<ReviewNotificationPreferences> =>
      invoke<ReviewNotificationPreferences>(
        "gitlab_notification_preferences_get",
      ),
  setReviewNotificationPreferences: (
    input: ReviewNotificationPreferences,
  ): Promise<ReviewNotificationPreferences> =>
    invoke<ReviewNotificationPreferences>(
      "gitlab_notification_preferences_set",
      { input },
    ),
  getReviewUnreadCount: (): Promise<number> =>
    invoke<number>("gitlab_unread_count"),
  markReviewNotificationsRead: (): Promise<void> =>
    invoke<void>("gitlab_notifications_mark_read"),
  openReviewExternal: (connectionId: string, url: string): Promise<void> =>
    invoke<void>("gitlab_open_external", { connectionId, url }),
  onReviewNotification: async (
    listener: (event: ReviewNotificationEvent) => void,
  ): Promise<Unlisten> =>
    listen<ReviewNotificationEvent>("review://updated", (event) =>
      listener(event.payload),
    ),
  onReviewLocalDiffRequest: async (
    listener: (event: ReviewLocalDiffRequest) => void,
  ): Promise<Unlisten> =>
    listen<ReviewLocalDiffRequest>("gitlab://local-diff-requested", (event) =>
      listener(event.payload),
    ),
  onReviewWebPageOpenRequest: async (
    listener: (event: ReviewWebPageOpenRequest) => void,
  ): Promise<Unlisten> =>
    listen<ReviewWebPageOpenRequest>(
      "gitlab://web-page-open-requested",
      (event) => listener(event.payload),
    ),
  onReviewWebPageShortcutRequest: async (
    listener: (event: ReviewWebPageShortcutRequest) => void,
  ): Promise<Unlisten> =>
    listen<ReviewWebPageShortcutRequest>(
      "gitlab://web-page-shortcut-requested",
      (event) => listener(event.payload),
    ),
  onWebTabShortcut: async (
    listener: (number: number) => void,
  ): Promise<Unlisten> =>
    listen<number>("miaogit://web-tab-shortcut", (event) =>
      listener(event.payload),
    ),
  onReviewWebPanelEvent: async (
    listener: (event: ReviewWebPanelEvent) => void,
  ): Promise<Unlisten> =>
    listen<ReviewWebPanelEvent>("gitlab://web-panel-event", (event) =>
      listener(event.payload),
    ),
  onWebsiteStorageReady: async (listener: () => void): Promise<Unlisten> =>
    listen("miaogit://storage-ready", listener),
};

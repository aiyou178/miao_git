import { createContext, useContext, type PropsWithChildren } from "react";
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

export interface MiaoGitPlatform {
  onGitLabWebPanelEvent(
    listener: (event: GitLabWebPanelEvent) => void,
  ): Promise<Unlisten>;
  listGitLabConnections(): Promise<GitLabConnection[]>;
  saveGitLabConnection(input: GitLabConnectionInput): Promise<GitLabConnection>;
  startGitLabWebLogin(connectionId: string): Promise<void>;
  showGitLabWebPanel(
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
    initialUrl?: string,
  ): Promise<void>;
  hideGitLabWebPanel(connectionId?: string, pageId?: string): Promise<void>;
  resizeGitLabWebPanel(
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
  ): Promise<void>;
  navigateGitLabWebPanel(
    connectionId: string,
    pageId: string,
    url: string,
    allowDiffNavigation?: boolean,
  ): Promise<void>;
  closeGitLabWebPanel(connectionId: string, pageId: string): Promise<void>;
  reloadGitLabWebPanel(connectionId: string, pageId: string): Promise<void>;
  gitLabWebPanelHistory(
    connectionId: string,
    pageId: string,
    goBack: boolean,
  ): Promise<boolean>;
  testGitLabConnection(connectionId: string): Promise<GitLabTestResult>;
  deleteGitLabConnection(connectionId: string): Promise<void>;
  listGitLabMergeRequests(connectionId: string): Promise<GitLabMergeRequest[]>;
  listGitLabMergeRequestPage(
    connectionId: string,
    query: GitLabMergeRequestQuery,
  ): Promise<GitLabMergeRequestPage>;
  listCachedGitLabMergeRequests(
    connectionId: string,
  ): Promise<GitLabMergeRequest[]>;
  getGitLabMergeRequest(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabMergeRequest>;
  resolveGitLabMergeRequest(
    connectionId: string,
    reference: string,
  ): Promise<GitLabMergeRequest>;
  searchGitLabReferences(
    connectionId: string,
    projectId: string,
    kind: "issue" | "merge_request",
    search: string,
  ): Promise<GitLabReferenceSuggestion[]>;
  getGitLabTodoState(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabTodoState>;
  updateGitLabTodo(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    action: "add" | "done",
  ): Promise<GitLabTodoState>;
  listGitLabCommits(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabCommit[]>;
  listGitLabContextCommits(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabCommit[] | null>;
  updateGitLabContextCommits(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    commits: string[],
    add: boolean,
  ): Promise<GitLabCommit[]>;
  listGitLabDiffVersions(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiffVersionSummary[]>;
  listGitLabProjects(
    connectionId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabProjectPage>;
  listGitLabBranches(
    connectionId: string,
    projectId: string,
    search?: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabBranchPage>;
  listGitLabPipelines(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabPipelinePage>;
  listGitLabPipelineJobs(
    connectionId: string,
    projectId: string,
    pipelineId: string,
    page?: number,
    perPage?: number,
  ): Promise<GitLabJobPage>;
  getGitLabPipelineReport(
    connectionId: string,
    projectId: string,
    pipelineId: string,
  ): Promise<GitLabPipelineReport>;
  actOnGitLabPipeline(input: GitLabCiActionInput): Promise<GitLabPipeline>;
  createGitLabPipeline(
    input: GitLabPipelineCreateInput,
  ): Promise<GitLabPipeline>;
  actOnGitLabJob(input: GitLabCiActionInput): Promise<GitLabJob>;
  downloadGitLabJobArtifacts(
    connectionId: string,
    projectId: string,
    jobId: string,
    defaultName: string,
  ): Promise<boolean>;
  uploadGitLabAttachment(
    connectionId: string,
    projectId: string,
  ): Promise<GitLabAttachment | null>;
  createGitLabMergeRequest(
    input: GitLabMergeRequestCreateInput,
  ): Promise<GitLabMergeRequest>;
  getGitLabMergeRequestRelationships(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabRelationshipSummary>;
  getGitLabDeploymentSummary(
    connectionId: string,
    projectId: string,
    sha: string,
  ): Promise<GitLabDeploymentSummary>;
  getGitLabMergeRequestTimeStats(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabTimeStats>;
  trackGitLabMergeRequestTime(
    input: GitLabTimeTrackingInput,
  ): Promise<GitLabTimeStats>;
  revertGitLabCommit(
    input: GitLabCommitRevertInput,
  ): Promise<Record<string, unknown>>;
  deleteGitLabBranch(
    connectionId: string,
    projectId: string,
    branch: string,
  ): Promise<void>;
  listGitLabMergeTrains(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<Array<Record<string, unknown>>>;
  getGitLabDiff(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    selection?: GitLabDiffSelection,
  ): Promise<GitLabDiff>;
  getGitLabCommitDiff(
    connectionId: string,
    url: string,
    ignoreWhitespace?: boolean,
  ): Promise<GitLabCommitDiff>;
  getGitLabCommitFilePatch(
    connectionId: string,
    projectId: string,
    commitSha: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
    ignoreWhitespace?: boolean,
  ): Promise<string>;
  getGitLabCommitFileBlob(
    connectionId: string,
    projectId: string,
    commitSha: string,
    path: string,
    side: "old" | "new",
  ): Promise<GitLabDiffBlob>;
  getGitLabDiffFilePatch(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
    selection?: GitLabDiffSelection,
  ): Promise<string>;
  getGitLabDiffFileBlob(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    path: string,
    side: "old" | "new",
    selection?: GitLabDiffSelection,
  ): Promise<GitLabDiffBlob>;
  listGitLabDiscussions(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiscussion[]>;
  updateGitLabNote(input: GitLabNoteUpdateInput): Promise<GitLabDiscussion>;
  deleteGitLabNote(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    noteId: string,
  ): Promise<GitLabDiscussion[]>;
  listGitLabAwardEmoji(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    noteId?: string,
  ): Promise<GitLabAwardEmoji[]>;
  addGitLabAwardEmoji(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    name: string,
    noteId?: string,
  ): Promise<GitLabAwardEmoji>;
  deleteGitLabAwardEmoji(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    awardId: string,
    noteId?: string,
  ): Promise<void>;
  publishGitLabDraftNotes(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabDiscussion[]>;
  listGitLabOutbox(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabOutboxItem[]>;
  listGitLabViewedFiles(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    versionId: string,
  ): Promise<string[]>;
  setGitLabFileViewed(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    versionId: string,
    path: string,
    viewed: boolean,
  ): Promise<void>;
  applyGitLabSuggestion(
    connectionId: string,
    suggestionId: string,
    commitMessage?: string,
  ): Promise<Record<string, unknown>>;
  getGitLabApprovalState(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<GitLabApprovalState>;
  createGitLabApprovalRule(
    input: GitLabApprovalRuleInput,
  ): Promise<GitLabApprovalState>;
  updateGitLabApprovalRule(
    input: GitLabApprovalRuleInput,
  ): Promise<GitLabApprovalState>;
  deleteGitLabApprovalRule(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    ruleId: string,
  ): Promise<GitLabApprovalState>;
  listGitLabProjectUsers(
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabUser[]>;
  listGitLabProjectLabels(
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabLabel[]>;
  listGitLabProjectMilestones(
    connectionId: string,
    projectId: string,
    search?: string,
  ): Promise<GitLabMilestone[]>;
  getGitLabUserAvatar(connectionId: string, avatarUrl: string): Promise<string>;
  assignGitLabMergeRequest(
    input: GitLabAssignmentInput,
  ): Promise<GitLabMergeRequest>;
  updateGitLabMergeRequest(
    input: GitLabMergeRequestUpdateInput,
  ): Promise<GitLabMergeRequest>;
  createGitLabComment(input: GitLabCommentInput): Promise<GitLabDiscussion>;
  resolveGitLabDiscussion(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    discussionId: string,
    resolved: boolean,
  ): Promise<GitLabDiscussion>;
  operateGitLabMergeRequest(
    input: GitLabMergeRequestOperationInput,
  ): Promise<GitLabMergeRequest>;
  deleteGitLabMergeRequest(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ): Promise<void>;
  listGitLabWatchRules(connectionId?: string): Promise<GitLabWatchRule[]>;
  setGitLabProjectWatch(
    connectionId: string,
    projectId: string,
    projectPath: string,
    enabled: boolean,
  ): Promise<GitLabWatchRule>;
  getGitLabNotificationPreferences(): Promise<GitLabNotificationPreferences>;
  setGitLabNotificationPreferences(
    input: GitLabNotificationPreferences,
  ): Promise<GitLabNotificationPreferences>;
  getGitLabUnreadCount(): Promise<number>;
  markGitLabNotificationsRead(): Promise<void>;
  openGitLabExternal(connectionId: string, url: string): Promise<void>;
  onGitLabNotification(
    listener: (event: GitLabNotificationEvent) => void,
  ): Promise<Unlisten>;
  onGitLabLocalDiffRequest(
    listener: (event: GitLabLocalDiffRequest) => void,
  ): Promise<Unlisten>;
  onGitLabWebPageOpenRequest(
    listener: (event: GitLabWebPageOpenRequest) => void,
  ): Promise<Unlisten>;
  onGitLabWebPageShortcutRequest(
    listener: (event: GitLabWebPageShortcutRequest) => void,
  ): Promise<Unlisten>;
}

const Context = createContext<MiaoGitPlatform | null>(null);
export function PlatformProvider({
  platform,
  children,
}: PropsWithChildren<{ platform: MiaoGitPlatform }>) {
  return <Context.Provider value={platform}>{children}</Context.Provider>;
}
export function usePlatform(): MiaoGitPlatform {
  const platform = useContext(Context);
  if (!platform) throw new Error("MiaoGitPlatform is not configured");
  return platform;
}

export interface GitLabConnection {
  id: string;
  displayName: string;
  baseUrl: string;
  apiBaseUrl: string;
  normalizedOrigin: string;
  remoteUserId?: string | null;
  remoteUsername?: string | null;
  authState: string;
  enabled: boolean;
  hasToken: boolean;
  lastTestedAt?: string | null;
  lastSuccessAt?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitLabConnectionInput {
  id?: string;
  displayName: string;
  baseUrl: string;
  token?: string;
  useWebSession?: boolean;
  enabled?: boolean;
}

export interface GitLabWebPanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GitLabLocalDiffRequest {
  requestId: string;
  connectionId: string;
  /** Persistent native browser/tab owner; connectionId identifies the detected site. */
  browserConnectionId?: string;
  pageId: string;
  url: string;
  versionId?: string | null;
}

export interface GitLabWebPageOpenRequest {
  requestId: string;
  connectionId: string;
  sourcePageId: string;
  url: string;
}

export interface GitLabWebPageShortcutRequest {
  connectionId: string;
  sourcePageId: string;
  shortcutNumber: number;
}

export type GitLabWebPanelEvent = {
  connectionId: string;
  pageId: string;
} & (
  | { kind: "refresh" }
  | { kind: "loading"; loading: boolean }
  | { kind: "location"; url: string }
  | { kind: "instance"; url: string; connection: GitLabConnection }
);

export interface GitLabTestResult {
  ok: boolean;
  username?: string | null;
  serverVersion?: string | null;
  detail: string;
}

export interface GitLabDiffRefs {
  baseSha: string;
  startSha: string;
  headSha: string;
}

export type GitLabMergeRequestState = "opened" | "closed" | "merged" | "locked";
export type GitLabMergeRequestScope =
  "all" | "created_by_me" | "assigned_to_me" | "reviews_for_me";
export type GitLabMergeRequestOrder =
  | "created_at"
  | "updated_at"
  | "merged_at"
  | "label_priority"
  | "priority"
  | "milestone_due"
  | "popularity"
  | "title";
export type GitLabSortDirection = "asc" | "desc";

export interface GitLabMergeRequestQuery {
  state?: GitLabMergeRequestState | "all";
  draft?: boolean;
  scope?: GitLabMergeRequestScope;
  search?: string;
  searchIn?: Array<"title" | "description">;
  authorUsername?: string;
  assigneeUsername?: string;
  reviewerUsername?: string;
  labels?: string[];
  milestone?: string;
  sourceBranch?: string;
  targetBranch?: string;
  approvedByIds?: string[];
  updatedAfter?: string;
  updatedBefore?: string;
  orderBy?: GitLabMergeRequestOrder;
  sort?: GitLabSortDirection;
  page?: number;
  perPage?: number;
}

export interface GitLabPageInfo {
  page: number;
  perPage: number;
  total?: number | null;
  totalPages?: number | null;
  nextPage?: number | null;
  previousPage?: number | null;
}

export interface GitLabMergeRequestPage {
  items: GitLabMergeRequest[];
  pageInfo: GitLabPageInfo;
  freshness: "live" | "cached" | "offline";
  syncedAt: string;
}

export interface GitLabCommit {
  id: string;
  shortId: string;
  parentIds: string[];
  title: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authoredDate: string;
  committerName: string;
  committerEmail: string;
  committedDate: string;
  webUrl: string;
}

export type GitLabDiffMode = "target" | "commit" | "version";

export interface GitLabDiffSelection {
  mode: GitLabDiffMode;
  commitSha?: string | null;
  versionId?: string | null;
  ignoreWhitespace?: boolean;
}

export interface GitLabDiffVersionSummary {
  id: string;
  baseCommitSha: string;
  startCommitSha: string;
  headCommitSha: string;
  createdAt?: string | null;
  state?: string | null;
  realSize?: string | null;
  patchIdSha?: string | null;
  commitCount?: number | null;
  current: boolean;
}

export interface GitLabLabel {
  id: string;
  name: string;
  color: string;
  textColor?: string | null;
  description?: string | null;
}

export interface GitLabMilestone {
  id: string;
  iid?: string | null;
  title: string;
  description?: string | null;
  state: string;
  dueDate?: string | null;
  webUrl?: string | null;
}

export interface GitLabReviewer extends GitLabUser {
  reviewState?: "unreviewed" | "reviewed" | "requested_changes" | string | null;
  reviewRequestedAt?: string | null;
}

export interface GitLabMergeRequest {
  connectionId: string;
  projectId: string;
  projectPath: string;
  iid: string;
  remoteId: string;
  title: string;
  description?: string | null;
  state: string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  author: Partial<GitLabUser> & Record<string, unknown>;
  assignees?: GitLabUser[];
  reviewers: GitLabReviewer[];
  participants?: GitLabUser[];
  labels: Array<GitLabLabel | string>;
  milestone?: GitLabMilestone | null;
  pipeline?: Record<string, unknown> | null;
  detailedMergeStatus?: string | null;
  hasConflicts?: boolean;
  blockingDiscussionsResolved?: boolean;
  discussionLocked?: boolean;
  subscribed?: boolean;
  squash?: boolean;
  removeSourceBranch?: boolean;
  sourceProjectId?: string | null;
  targetProjectId?: string | null;
  mergeUser?: GitLabUser | null;
  closedBy?: GitLabUser | null;
  mergedAt?: string | null;
  closedAt?: string | null;
  preparedAt?: string | null;
  mergeAfter?: string | null;
  mergeTime?: string | null;
  changesCount?: string | null;
  taskCompletionStatus?: {
    count: number;
    completed_count?: number;
    completedCount?: number;
  } | null;
  timeStats?: Record<string, unknown> | null;
  upvotes?: number;
  downvotes?: number;
  squashOnMerge?: boolean;
  allowCollaboration?: boolean;
  rebaseInProgress?: boolean;
  divergedCommitsCount?: number | null;
  mergeError?: string | null;
  sha?: string | null;
  mergeCommitSha?: string | null;
  squashCommitSha?: string | null;
  autoMergeEnabled: boolean;
  userNotesCount: number;
  webUrl: string;
  diffRefs?: GitLabDiffRefs | null;
  createdAt: string;
  updatedAt: string;
  unread: boolean;
  watched: boolean;
}

export interface GitLabUser {
  id: string;
  name: string;
  username: string;
  state: string;
  avatarUrl?: string | null;
  webUrl?: string | null;
}

export interface GitLabDiffFile {
  oldPath: string;
  newPath: string;
  changeKind: string;
  additions?: number | null;
  deletions?: number | null;
  binary: boolean;
  tooLarge: boolean;
  patch?: string | null;
}

export interface GitLabDiff {
  source: "local_git";
  completeness: "complete";
  refs: GitLabDiffRefs;
  files: GitLabDiffFile[];
  selection: GitLabDiffSelection;
  commentable: boolean;
}

export interface GitLabCommitDiff {
  projectId: string;
  projectPath: string;
  commit: GitLabCommit;
  diff: GitLabDiff;
}

export interface GitLabDiffBlob {
  side: "old" | "new";
  path: string;
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  size: number;
  dataUrl: string;
}

export interface GitLabDiffLinePoint {
  side: "old" | "new";
  oldLine?: number;
  newLine?: number;
}

export interface GitLabMarkdownRange {
  startLine: number;
  endLine: number;
}

export interface GitLabMarkdownBlock {
  kind: "same" | "added" | "removed";
  side: "old" | "new";
  source: string;
  oldRange: GitLabMarkdownRange | null;
  newRange: GitLabMarkdownRange | null;
  anchor: GitLabDiffLinePoint | null;
}

export interface GitLabMarkdownDiff {
  blocks: GitLabMarkdownBlock[];
}

export interface GitLabReferenceSuggestion {
  kind: "issue" | "merge_request";
  iid: string;
  title: string;
  reference: string;
  webUrl: string;
}

export interface GitLabTodoState {
  pending: boolean;
  todoId?: string | null;
}

export interface GitLabDiscussion {
  id: string;
  individualNote: boolean;
  notes: Array<Record<string, unknown>>;
}

export interface GitLabAwardEmoji {
  id: string;
  name: string;
  user: GitLabUser;
}

export interface GitLabApprovalUser {
  id: string;
  name: string;
  username: string;
  avatarUrl?: string | null;
  approvedAt?: string | null;
}

export interface GitLabApprovalState {
  approved: boolean;
  userHasApproved: boolean;
  approvalsRequired: number;
  approvalsLeft: number;
  approvedBy: GitLabApprovalUser[];
  rulesSupported?: boolean;
  rules?: Array<Record<string, unknown>>;
}

export interface GitLabApprovalRuleInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  ruleId?: string;
  name: string;
  approvalsRequired: number;
  userIds: string[];
  groupIds: string[];
  removeHiddenGroups?: boolean;
}

export interface GitLabPipeline {
  id: string;
  iid?: string | null;
  projectId?: string | null;
  sha: string;
  ref: string;
  status: string;
  source?: string | null;
  webUrl: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  duration?: number | null;
  queuedDuration?: number | null;
  coverage?: string | null;
  user?: GitLabUser | null;
}

export interface GitLabPipelineReport {
  pipeline: GitLabPipeline;
  testReportSupported: boolean;
  testReportSummary?: {
    total?: {
      time?: number;
      count?: number;
      success?: number;
      failed?: number;
      skipped?: number;
      error?: number;
      suite_error?: string | null;
    };
    test_suites?: Array<Record<string, unknown>>;
  } | null;
}

export interface GitLabJob {
  id: string;
  name: string;
  stage: string;
  status: string;
  webUrl: string;
  createdAt?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  duration?: number | null;
  queuedDuration?: number | null;
  allowFailure?: boolean;
  artifacts?: Array<Record<string, unknown>>;
  user?: GitLabUser | null;
}

export interface GitLabPipelinePage {
  items: GitLabPipeline[];
  pageInfo: GitLabPageInfo;
}

export interface GitLabJobPage {
  items: GitLabJob[];
  pageInfo: GitLabPageInfo;
}

export interface GitLabProject {
  id: string;
  name: string;
  pathWithNamespace: string;
  defaultBranch?: string | null;
  webUrl: string;
  archived: boolean;
  emptyRepo: boolean;
  canCreateMergeRequestIn: boolean;
}

export interface GitLabBranch {
  name: string;
  merged: boolean;
  protected: boolean;
  default: boolean;
  canPush: boolean;
  webUrl: string;
  commitSha: string;
}

export interface GitLabProjectPage {
  items: GitLabProject[];
  pageInfo: GitLabPageInfo;
}

export interface GitLabBranchPage {
  items: GitLabBranch[];
  pageInfo: GitLabPageInfo;
}

export interface GitLabPipelineCreateInput {
  connectionId: string;
  projectId: string;
  ref: string;
  variables?: Array<{
    key: string;
    value: string;
    variable_type?: "env_var" | "file";
  }>;
  inputs?: Record<string, unknown>;
}

export interface GitLabAttachment {
  alt: string;
  url: string;
  fullPath?: string | null;
  markdown: string;
}

export interface GitLabMergeRequestCreateInput {
  connectionId: string;
  projectId: string;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  draft?: boolean;
  description?: string | null;
  assigneeIds?: string[];
  reviewerIds?: string[];
  labels?: string[];
  milestoneId?: string | null;
  squash?: boolean;
  removeSourceBranch?: boolean;
}

export interface GitLabCiActionInput {
  connectionId: string;
  projectId: string;
  targetId: string;
  action: "retry" | "cancel" | "play";
}

export interface GitLabTimeStats {
  timeEstimate: number;
  totalTimeSpent: number;
  humanTimeEstimate?: string | null;
  humanTotalTimeSpent?: string | null;
}

export interface GitLabTimeTrackingInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  action: "estimate" | "reset_estimate" | "spend" | "reset_spent";
  duration?: string;
  summary?: string;
}

export interface GitLabRelationshipSummary {
  blocks: Array<Record<string, unknown>>;
  blockees: Array<Record<string, unknown>>;
  closesIssues: Array<Record<string, unknown>>;
  unavailable: string[];
}

export interface GitLabDeploymentSummary {
  deployments: Array<Record<string, unknown>>;
  environments: Array<Record<string, unknown>>;
  unavailable: string[];
}

export interface GitLabCommitRevertInput {
  connectionId: string;
  projectId: string;
  commitSha: string;
  branch: string;
  dryRun: boolean;
}

export interface GitLabCommentInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  body: string;
  parentDiscussionId?: string;
  position?: Record<string, unknown>;
  commitSha?: string;
  draft?: boolean;
}

export interface GitLabNoteUpdateInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  discussionId: string;
  noteId: string;
  body: string;
}

export interface GitLabOutboxItem {
  id: string;
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  parentDiscussionId?: string | null;
  body: string;
  position?: Record<string, unknown> | null;
  state: string;
  attemptCount: number;
  remoteDiscussionId?: string | null;
  remoteNoteId?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type GitLabMergeRequestOperation =
  | "approve"
  | "unapprove"
  | "rebase"
  | "merge"
  | "auto_merge"
  | "merge_train"
  | "cancel_auto_merge"
  | "close"
  | "reopen"
  | "draft"
  | "ready"
  | "lock"
  | "unlock"
  | "subscribe"
  | "unsubscribe";

export interface GitLabMergeRequestOperationInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  operation: GitLabMergeRequestOperation;
  skipCi?: boolean;
  squash?: boolean;
  removeSourceBranch?: boolean;
  mergeCommitMessage?: string;
  squashCommitMessage?: string;
  mergeAfter?: string | null;
  clearMergeAfter?: boolean;
}

export interface GitLabAssignmentInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  assigneeIds: string[];
  reviewerIds?: string[];
}

export interface GitLabMergeRequestUpdateInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  title?: string;
  description?: string | null;
  targetBranch?: string;
  assigneeIds?: string[];
  reviewerIds?: string[];
  addLabels?: string[];
  removeLabels?: string[];
  milestoneId?: string | null;
  squash?: boolean;
  removeSourceBranch?: boolean;
  allowCollaboration?: boolean;
  discussionLocked?: boolean;
  mergeAfter?: string | null;
}

export interface GitLabWatchRule {
  id: string;
  connectionId: string;
  scopeKind: string;
  remoteScopeId?: string | null;
  scopeLabel?: string | null;
  enabled: boolean;
  baselineState: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitLabNotificationPreferences {
  nativeEnabled: boolean;
  showPrivateDetails: boolean;
  suppressWhileFocused: boolean;
  pollIntervalSeconds: number;
}

export interface GitLabNotificationEvent {
  unreadCount: number;
  items: GitLabMergeRequest[];
  events?: Array<{
    eventKind:
      "merge_request_created" | "merge_request_updated" | "discussion_created";
    mergeRequest: GitLabMergeRequest;
  }>;
}

export type Unlisten = () => void;

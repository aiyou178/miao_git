export type ForgeKind = "gitlab" | "github";
export interface Capabilities {
  comments: boolean;
  reviews: boolean;
  approve?: boolean;
  requestChanges: boolean;
  pendingReviews?: boolean;
  resolveThreads: boolean;
  edit: boolean;
  merge: boolean;
  create: boolean;
  ciActions: boolean;
  attachments: boolean;
  approvalRules: boolean;
  timeTracking: boolean;
  mergeTrains: boolean;
  pipelineCreate: boolean;
  historicalVersions: boolean;
  deleteRequest: boolean;
  suggestions: boolean;
  mergeMethods?: string[];
}
export interface OAuthStatus {
  id: string;
  connectionId: string;
  state: string;
  verificationUrl?: string | null;
  userCode?: string | null;
  error?: string | null;
}
export interface PendingReview {
  id: string;
  commitSha: string;
  commentCount: number;
}
export interface DiffAnchor {
  refs: DiffRefs;
  oldPath: string;
  newPath: string;
  start: DiffLinePoint;
  end: DiffLinePoint;
}
export interface Connection {
  forge?: ForgeKind;
  authMethod?: string;
  oauthClientId?: string | null;
  capabilities?: Capabilities;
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

export interface ConnectionInput {
  forge?: ForgeKind;
  oauthClientId?: string;
  id?: string;
  displayName: string;
  baseUrl: string;
  token?: string;
  useWebSession?: boolean;
  enabled?: boolean;
}

export interface ChromeSessionProfile {
  id: string;
  name: string;
}

export interface ChromeSessionProfiles {
  supported: boolean;
  profiles: ChromeSessionProfile[];
  accessRequired?: boolean;
}

export interface ChromeSessionImportResult {
  connection: Connection;
  importedCookies: number;
}

export interface ChromeSessionBrowserContext {
  browserConnectionId: string;
  pageId: string;
}

export interface ReviewWebPanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WebsiteReview { history: string[]; links: {old:string;new:string}|null; detail: ReviewRequest; diff: DiffSnapshot }
export interface WebsiteSnapshot { connectionId: string; pageId: string; version: string }
export interface DiffContextGap {
  oldStart: number;
  newStart: number;
  length: number | null;
  direction: "before" | "after";
}
export interface DiffContextPage {
  oldStart: number;
  newStart: number;
  lines: string[];
  totalLines: number;
}
export interface WebsiteResources {
  context_page: [{ path: string; gap: DiffContextGap }, DiffContextPage];
  refresh: [Record<string,never>, WebsiteReview]; version: [Record<string,never>, WebsiteReview];
  files: [ { ignore: boolean }, DiffFile[] ];
  context: [ { path: string; lines: number; ignore: boolean }, string ];
  markdown: [ { path: string }, MarkdownDiff ];
  image: [ { path: string; side: "old" | "new" }, ReviewDiffBlob ];
  location: [ { path: string; side: "old" | "new"; start: number; end: number }, string ];
  comment: [{ input: { path: string; side: "old" | "new"; start: number; end: number; body: string; draft: boolean; requestId: string } }, ReviewThread];
}

export interface ReviewLocalDiffRequest {
  requestId: string;
  connectionId: string;
  /** Persistent native browser/tab owner; connectionId identifies the detected site. */
  browserConnectionId?: string;
  pageId: string;
  url: string;
  versionId?: string | null;
  commit?: boolean;
  committedNavigation?: boolean;
}

export interface ReviewWebPageOpenRequest {
  requestId: string;
  connectionId: string;
  sourcePageId: string;
  url: string;
}

export interface ReviewWebPageShortcutRequest {
  connectionId: string;
  sourcePageId: string;
  shortcutNumber: number;
}

export type ReviewWebPanelEvent = {
  connectionId: string;
  pageId: string;
} & (
  | { kind: "refresh" }
  | { kind: "loading"; loading: boolean }
  | { kind: "location"; url: string }
  | { kind: "instance"; url: string; connection: Connection }
);

export interface ReviewTestResult {
  ok: boolean;
  username?: string | null;
  serverVersion?: string | null;
  detail: string;
}

export interface DiffRefs {
  baseSha: string;
  startSha: string;
  headSha: string;
}

export type ReviewMergeRequestState = "opened" | "closed" | "merged" | "locked";
export type ReviewMergeRequestListStatus = "opened" | "draft" | "merged" | "closed";
export type ReviewMergeRequestScope =
  "all" | "created_by_me" | "assigned_to_me" | "reviews_for_me";
export type ReviewMergeRequestOrder =
  | "created_at"
  | "updated_at"
  | "merged_at"
  | "label_priority"
  | "priority"
  | "milestone_due"
  | "popularity"
  | "title";
export type ReviewSortDirection = "asc" | "desc";

export interface ReviewMergeRequestQuery {
  state?: ReviewMergeRequestState | "all";
  statuses?: ReviewMergeRequestListStatus[];
  draft?: boolean;
  scope?: ReviewMergeRequestScope;
  scopes?: ReviewMergeRequestScope[];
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
  orderBy?: ReviewMergeRequestOrder;
  sort?: ReviewSortDirection;
  page?: number;
  perPage?: number;
}

export interface ReviewPageInfo {
  page: number;
  perPage: number;
  total?: number | null;
  totalPages?: number | null;
  nextPage?: number | null;
  previousPage?: number | null;
}

export interface ReviewMergeRequestPage {
  items: ReviewRequest[];
  pageInfo: ReviewPageInfo;
  freshness: "live" | "cached" | "offline";
  syncedAt: string;
}

export interface ReviewCommit {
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

export type ReviewDiffMode = "target" | "commit" | "version";

export interface ReviewDiffSelection {
  mode: ReviewDiffMode;
  commitSha?: string | null;
  versionId?: string | null;
  ignoreWhitespace?: boolean;
}

export interface ReviewDiffVersionSummary {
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

export interface ReviewLabel {
  id: string;
  name: string;
  color: string;
  textColor?: string | null;
  description?: string | null;
}

export interface ReviewMilestone {
  id: string;
  iid?: string | null;
  title: string;
  description?: string | null;
  state: string;
  dueDate?: string | null;
  webUrl?: string | null;
}

export interface ReviewReviewer extends ReviewUser {
  reviewState?: "unreviewed" | "reviewed" | "requested_changes" | string | null;
  reviewRequestedAt?: string | null;
}

export interface ReviewRequest {
  forge?: ForgeKind;
  capabilities?: Capabilities;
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
  author: Partial<ReviewUser> & Record<string, unknown>;
  assignees?: ReviewUser[];
  reviewers: ReviewReviewer[];
  participants?: ReviewUser[];
  labels: Array<ReviewLabel | string>;
  milestone?: ReviewMilestone | null;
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
  mergeUser?: ReviewUser | null;
  closedBy?: ReviewUser | null;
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
  diffRefs?: DiffRefs | null;
  createdAt: string;
  updatedAt: string;
  unread: boolean;
  watched: boolean;
}

export interface ReviewUser {
  id: string;
  name: string;
  username: string;
  state: string;
  avatarUrl?: string | null;
  webUrl?: string | null;
}

export interface DiffFile {
  oldPath: string;
  newPath: string;
  changeKind: string;
  additions?: number | null;
  deletions?: number | null;
  binary: boolean;
  tooLarge: boolean;
  patch?: string | null;
  reviewKey?: string | null;
}

export interface DiffFilePatchRequest {
  oldPath: string;
  newPath: string;
}

export interface ReviewFilePatchResult {
  oldPath: string;
  newPath: string;
  patch?: string;
  error?: string;
}

export interface DiffSnapshot {
  source: "local_git" | "github_website";
  completeness: "complete";
  refs: DiffRefs;
  files: DiffFile[];
  selection: ReviewDiffSelection;
  commentable: boolean;
  statsPending?: boolean;
}

export interface ReviewCommitDiff {
  projectId: string;
  projectPath: string;
  commit: ReviewCommit;
  diff: DiffSnapshot;
}

export interface ReviewDiffBlob {
  side: "old" | "new";
  path: string;
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml" | "image/bmp" | "image/x-icon" | "image/avif";
  size: number;
  dataUrl: string;
}

export interface DiffLinePoint {
  side: "old" | "new";
  oldLine?: number;
  newLine?: number;
}

export interface MarkdownRange {
  startLine: number;
  endLine: number;
}

export interface MarkdownBlock {
  kind: "same" | "added" | "removed";
  side: "old" | "new";
  source: string;
  oldRange: MarkdownRange | null;
  newRange: MarkdownRange | null;
  anchor: DiffLinePoint | null;
}

export interface MarkdownDiff {
  blocks: MarkdownBlock[];
}

export interface ReviewReferenceSuggestion {
  kind: "issue" | "merge_request";
  iid: string;
  title: string;
  reference: string;
  webUrl: string;
}

export interface ReviewTodoState {
  pending: boolean;
  todoId?: string | null;
}

export interface ReviewThread {
  id: string;
  individualNote: boolean;
  notes: Array<Record<string, unknown>>;
}

export interface ReviewAwardEmoji {
  id: string;
  name: string;
  user: ReviewUser;
}

export interface ReviewApprovalUser {
  id: string;
  name: string;
  username: string;
  avatarUrl?: string | null;
  approvedAt?: string | null;
}

export interface ReviewApprovalState {
  approved: boolean;
  userHasApproved: boolean;
  approvalsRequired: number;
  approvalsLeft: number;
  approvedBy: ReviewApprovalUser[];
  rulesSupported?: boolean;
  rules?: Array<Record<string, unknown>>;
}

export interface ReviewApprovalRuleInput {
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

export interface CiRun {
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
  user?: ReviewUser | null;
}

export interface ReviewPipelineReport {
  pipeline: CiRun;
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

export interface ReviewJob {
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
  user?: ReviewUser | null;
}

export interface ReviewPipelinePage {
  items: CiRun[];
  pageInfo: ReviewPageInfo;
}

export interface ReviewJobPage {
  items: ReviewJob[];
  pageInfo: ReviewPageInfo;
}

export interface ReviewProject {
  id: string;
  name: string;
  pathWithNamespace: string;
  defaultBranch?: string | null;
  webUrl: string;
  archived: boolean;
  emptyRepo: boolean;
  canCreateMergeRequestIn: boolean;
}

export interface ReviewBranch {
  name: string;
  merged: boolean;
  protected: boolean;
  default: boolean;
  canPush: boolean;
  webUrl: string;
  commitSha: string;
}

export interface ReviewProjectPage {
  items: ReviewProject[];
  pageInfo: ReviewPageInfo;
}

export interface ReviewBranchPage {
  items: ReviewBranch[];
  pageInfo: ReviewPageInfo;
}

export interface ReviewPipelineCreateInput {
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

export interface ReviewAttachment {
  alt: string;
  url: string;
  fullPath?: string | null;
  markdown: string;
}

export interface ReviewMergeRequestCreateInput {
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

export interface ReviewCiActionInput {
  connectionId: string;
  projectId: string;
  targetId: string;
  action: "retry" | "cancel" | "play";
}

export interface ReviewTimeStats {
  timeEstimate: number;
  totalTimeSpent: number;
  humanTimeEstimate?: string | null;
  humanTotalTimeSpent?: string | null;
}

export interface ReviewTimeTrackingInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  action: "estimate" | "reset_estimate" | "spend" | "reset_spent";
  duration?: string;
  summary?: string;
}

export interface ReviewRelationshipSummary {
  blocks: Array<Record<string, unknown>>;
  blockees: Array<Record<string, unknown>>;
  closesIssues: Array<Record<string, unknown>>;
  unavailable: string[];
}

export interface ReviewDeploymentSummary {
  deployments: Array<Record<string, unknown>>;
  environments: Array<Record<string, unknown>>;
  unavailable: string[];
}

export interface ReviewCommitRevertInput {
  connectionId: string;
  projectId: string;
  commitSha: string;
  branch: string;
  dryRun: boolean;
}

export interface ReviewCommentInput {
  anchor?: DiffAnchor;
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  body: string;
  parentDiscussionId?: string;
  position?: Record<string, unknown>;
  commitSha?: string;
  draft?: boolean;
}

export interface ReviewNoteUpdateInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  discussionId: string;
  noteId: string;
  body: string;
}

export interface ReviewOutboxItem {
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

export type ReviewMergeRequestOperation =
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

export interface ReviewMergeRequestOperationInput {
  expectedHeadSha?: string;
  mergeMethod?: string;
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  operation: ReviewMergeRequestOperation;
  skipCi?: boolean;
  squash?: boolean;
  removeSourceBranch?: boolean;
  mergeCommitMessage?: string;
  squashCommitMessage?: string;
  mergeAfter?: string | null;
  clearMergeAfter?: boolean;
}

export interface ReviewAssignmentInput {
  connectionId: string;
  projectId: string;
  mergeRequestIid: string;
  assigneeIds: string[];
  reviewerIds?: string[];
}

export interface ReviewMergeRequestUpdateInput {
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

export interface ReviewWatchRule {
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

export interface ReviewNotificationPreferences {
  nativeEnabled: boolean;
  showPrivateDetails: boolean;
  suppressWhileFocused: boolean;
  pollIntervalSeconds: number;
}

export interface ReviewNotificationEvent {
  unreadCount: number;
  items: ReviewRequest[];
  events?: Array<{
    eventKind:
      "merge_request_created" | "merge_request_updated" | "discussion_created";
    mergeRequest: ReviewRequest;
  }>;
}

export type Unlisten = () => void;

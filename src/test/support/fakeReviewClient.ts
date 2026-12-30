import type { reviewClient } from "../../features/review/client";
import { useFakeReviewClient } from "./reviewClientMock";

import type {
  Connection,
  ReviewWebPanelBounds,
  ReviewLocalDiffRequest,
  ReviewWebPageOpenRequest,
  ReviewWebPageShortcutRequest,
  ReviewWebPanelEvent,
  ReviewCommit,
  ReviewDiffSelection,
  ReviewDiffVersionSummary,
  DiffRefs,
  ReviewRequest,
  ReviewUser,
  DiffSnapshot,
  DiffFile,
  DiffFilePatchRequest,
  ReviewFilePatchResult,
  MarkdownDiff,
  ReviewThread,
  ReviewApprovalState,
  ReviewPipelineReport,
  ReviewPipelinePage,
  ReviewJobPage,
  ReviewWatchRule,
  ReviewNotificationPreferences,
  ReviewNotificationEvent,
} from "../../features/review/types";

const NOW = "2026-07-16 12:00:00";
type ReviewClient = typeof reviewClient;

export class FakeReviewClient implements ReviewClient {
  constructor() {
    useFakeReviewClient(this);
  }
  dshOpen?: Parameters<ReviewClient["onDshOpen"]>[0];
  dshScope?: { generation: string; origins: string[] };
  dshReplies: [string, boolean][] = [];
  async onDshOpen(listener: Parameters<ReviewClient["onDshOpen"]>[0]) {
    this.dshOpen = listener;
    return () => { this.dshOpen = undefined; };
  }
  async dshSites(generation: string, origins: string[]) {
    this.dshScope = { generation, origins };
  }
  async acknowledgeDsh(ticket: string, opened: boolean) {
    this.dshReplies.push([ticket, opened]);
  }
  oauthState: "waiting" | "ready" | "error" = "ready";
  oauthConnectionId = "";
  async startOAuth(connectionId: string) {
    this.oauthConnectionId = connectionId;
    return {
      id: "oauth-flow",
      connectionId,
      state: "waiting",
      verificationUrl: "https://github.com/login/device",
      userCode: "CODE-1234",
    };
  }
  async oauthStatus(id: string) {
    const connection = this.gitlabConnections.find(
      (v) => v.id === this.oauthConnectionId,
    );
    if (connection && this.oauthState === "ready") {
      connection.authState = "ready";
      connection.hasToken = true;
      connection.authMethod = "oauth";
    }
    return { id, connectionId: this.oauthConnectionId, state: this.oauthState };
  }
  async cancelOAuth(_id: string) {}
  chromeProfiles: import("../../features/review/types").ChromeSessionProfiles = { supported: false, profiles: [] };
  async chromeSessionSupported() { return this.chromeProfiles.supported; }
  async chromeSessionProfiles() { return structuredClone(this.chromeProfiles); }
  async selectChromeSessionProfile(): Promise<import("../../features/review/types").ChromeSessionProfile | null> { return null; }
  async importChromeSession(connectionId: string, _profileId: string, _browserContext?: import("../../features/review/types").ChromeSessionBrowserContext): Promise<import("../../features/review/types").ChromeSessionImportResult> {
    const previous = this.gitlabConnections.find(item => item.id === connectionId);
    if (!previous) throw new Error("Connection not found");
    const connection = { ...previous, authState: "ready", authMethod: previous.authMethod === "oauth" ? "oauth" : "web_session" };
    this.gitlabConnections = this.gitlabConnections.map(item => item.id === connectionId ? connection : item);
    return { connection: structuredClone(connection), importedCookies: 2 };
  }
  async getCapabilities(_connectionId: string, _projectId?: string) {
    return {
      comments: true,
      reviews: true,
      approve: true,
      requestChanges: false,
      resolveThreads: true,
      edit: true,
      merge: true,
      create: true,
      ciActions: true,
      attachments: true,
      approvalRules: true,
      timeTracking: true,
      mergeTrains: true,
      pipelineCreate: true,
      historicalVersions: true,
      deleteRequest: true,
      suggestions: true,
    };
  }
  async getPendingReview(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
  ): Promise<import("../../features/review/types").PendingReview | null> {
    return null;
  }
  async discardPendingReview(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
  ) {}
  async submitReview(_input: Parameters<ReviewClient["submitReview"]>[0]) {}
  async resolveLocation(
    url: string,
    connectionId?: string,
  ): Promise<{
    connection: Connection;
    kind: "commit" | "review";
    url: string;
  }> {
    const site = new URL(url);
    const connection =
      this.gitlabConnections.find(
        (v) =>
          v.id === connectionId && new URL(v.baseUrl).origin === site.origin,
      ) ??
      this.gitlabConnections.find(
        (v) => new URL(v.baseUrl).origin === site.origin,
      );
    if (!connection) throw new Error("Add a connection for this site first");
    return {
      connection,
      kind: site.pathname.includes("/commit/") ? "commit" : "review",
      url,
    };
  }
  async getFileLinks(connectionId: string, projectId: string, refs: DiffRefs) {
    const request = this.gitlabMergeRequests.find(
      (v) => v.connectionId === connectionId && v.projectId === projectId,
    );
    const site = this.gitlabConnections.find((v) => v.id === connectionId);
    const project =
      request?.webUrl.split("/-/")[0] ??
      "https://gitlab.example.test/group/project";
    const separator = site?.forge === "github" ? "/blob/" : "/-/blob/";
    return {
      old: project + separator + refs.baseSha + "/",
      new: project + separator + refs.headSha + "/",
    };
  }
  async listArtifacts(
    _connectionId: string,
    _projectId: string,
    _runId: string,
  ): Promise<
    Array<{ id: number; name: string; expired: boolean; size_in_bytes: number }>
  > {
    return [];
  }
  async downloadArtifact(
    _connectionId: string,
    _projectId: string,
    _artifactId: string,
    _name: string,
  ) {}
  async downloadJobLog(
    _connectionId: string,
    _projectId: string,
    _jobId: string,
  ) {}
  gitlabMarkdownDiff: MarkdownDiff = {
    blocks: [
      {
        kind: "same",
        side: "new",
        source: "# Guide",
        oldRange: { startLine: 1, endLine: 1 },
        newRange: { startLine: 1, endLine: 1 },
        anchor: { side: "new", oldLine: 1, newLine: 1 },
      },
    ],
  };
  async getReviewDiffFileMarkdown(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    _oldPath: string,
    _newPath: string,
    _selection?: ReviewDiffSelection,
    _refs?: DiffRefs,
  ): Promise<MarkdownDiff> {
    return structuredClone(this.gitlabMarkdownDiff);
  }
  async getReviewCommitFileMarkdown(
    _connectionId: string,
    _projectId: string,
    _commitSha: string,
    _oldPath: string,
    _newPath: string,
  ): Promise<MarkdownDiff> {
    return structuredClone(this.gitlabMarkdownDiff);
  }
  async getReviewCommitDiff(
    _connectionId: string,
    url: string,
    ignoreWhitespace = false,
  ) {
    const sha = new URL(url).pathname.split("/-/commit/")[1];
    const id = sha.length === 40 ? sha : "b".repeat(40);
    const commit = {
      id,
      shortId: id.slice(0, 8),
      parentIds: ["a".repeat(40)],
      title: "Repository history commit",
      message: "Repository history commit",
      authorName: "Author",
      authorEmail: "author@example.test",
      authoredDate: NOW,
      committerName: "Author",
      committerEmail: "author@example.test",
      committedDate: NOW,
      webUrl: url,
    };
    const diff = await this.getReviewDiff(_connectionId, "42", "", {
      mode: "commit",
      commitSha: id,
      ignoreWhitespace,
    });
    return {
      projectId: "42",
      projectPath: "team/miaogit",
      commit,
      diff: { ...diff, commentable: false },
    };
  }
  async getReviewCommitFilePatch(
    connectionId: string,
    projectId: string,
    _commitSha: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
  ) {
    return this.getReviewDiffFilePatch(
      connectionId,
      projectId,
      "",
      oldPath,
      newPath,
      contextLines,
    );
  }
  async getReviewCommitFilePatches(
    connectionId: string,
    projectId: string,
    commitSha: string,
    files: DiffFilePatchRequest[],
    contextLines?: number,
    ignoreWhitespace?: boolean,
  ): Promise<ReviewFilePatchResult[]> {
    const results: ReviewFilePatchResult[] = [];
    for (const file of files) {
      try {
        const patch = await this.getReviewCommitFilePatch(
          connectionId,
          projectId,
          commitSha,
          file.oldPath,
          file.newPath,
          contextLines,
        );
        results.push({ oldPath: file.oldPath, newPath: file.newPath, patch });
      } catch (reason) {
        results.push({
          oldPath: file.oldPath,
          newPath: file.newPath,
          error: String(reason),
        });
      }
    }
    void ignoreWhitespace;
    return results;
  }
  async getReviewCommitFileBlob(
    connectionId: string,
    projectId: string,
    _commitSha: string,
    path: string,
    side: "old" | "new",
  ) {
    return this.getReviewDiffFileBlob(connectionId, projectId, "", path, side);
  }
  gitlabListeners: Array<(event: ReviewNotificationEvent) => void> = [];
  gitlabLocalDiffListeners: Array<(event: ReviewLocalDiffRequest) => void> = [];
  gitlabWebPageOpenListeners: Array<(event: ReviewWebPageOpenRequest) => void> =
    [];
  gitlabWebPageShortcutListeners: Array<
    (event: ReviewWebPageShortcutRequest) => void
  > = [];
  gitlabWebPanelListeners: Array<(event: ReviewWebPanelEvent) => void> = [];
  webTabShortcutListeners: Array<(number: number) => void> = [];
  storageReadyListeners: Array<() => void> = [];
  async onWebsiteStorageReady(listener: () => void) {
    this.storageReadyListeners.push(listener);
    return () => {
      this.storageReadyListeners = this.storageReadyListeners.filter(item => item !== listener);
    };
  }
  gitlabWebPanelCalls: Array<
    | {
        operation: "show";
        connectionId: string;
        pageId: string;
        bounds: ReviewWebPanelBounds;
        initialUrl?: string;
      }
    | {
        operation: "resize";
        connectionId: string;
        pageId: string;
        bounds: ReviewWebPanelBounds;
      }
    | { operation: "hide"; connectionId?: string; pageId?: string }
    | { operation: "close"; connectionId: string; pageId: string }
    | { operation: "reload"; connectionId: string; pageId: string }
    | {
        operation: "navigate";
        connectionId: string;
        pageId: string;
        url: string;
        allowDiffNavigation: boolean;
        returnFromDiff?: boolean;
      }
  > = [];
  gitlabConnections: Connection[] = [];
  gitlabMergeRequests: ReviewRequest[] = [];
  gitlabUsers: ReviewUser[] = [
    {
      id: "2",
      name: "Review User",
      username: "reviewer",
      state: "active",
      avatarUrl: "https://gitlab.example.test/avatar/deo.png",
      webUrl: "https://gitlab.example.test/reviewer",
    },
    {
      id: "14",
      name: "周熠真",
      username: "yizhen.zhou",
      state: "active",
      avatarUrl: null,
      webUrl: "https://gitlab.example.test/yizhen.zhou",
    },
  ];
  gitlabDiscussions: ReviewThread[] = [];
  gitlabContextCommits: ReviewCommit[] = [];
  gitlabApprovalState: ReviewApprovalState = {
    approved: false,
    userHasApproved: false,
    approvalsRequired: 0,
    approvalsLeft: 0,
    approvedBy: [],
  };
  gitlabWatchRules: ReviewWatchRule[] = [];
  gitlabNotificationPreferences: ReviewNotificationPreferences = {
    nativeEnabled: true,
    showPrivateDetails: false,
    suppressWhileFocused: true,
    pollIntervalSeconds: 120,
  };
  async listReviewConnections() {
    return structuredClone(this.gitlabConnections);
  }
  async saveReviewConnection(
    input: Parameters<ReviewClient["saveReviewConnection"]>[0],
  ) {
    const previous = this.gitlabConnections.find(
      (item) => item.id === input.id,
    );
    const connection: Connection = {
      id: input.id ?? `gitlab-${this.gitlabConnections.length + 1}`,
      forge: input.forge ?? "gitlab",
      authMethod: previous?.authMethod,
      oauthClientId: input.oauthClientId ?? previous?.oauthClientId,
      displayName: input.displayName,
      baseUrl: input.baseUrl,
      apiBaseUrl: `${input.baseUrl.replace(/\/$/, "")}/api/v4/`,
      normalizedOrigin: input.baseUrl,
      authState: previous?.authState ?? "unverified",
      enabled: input.enabled ?? true,
      hasToken:
        input.useWebSession === true
          ? false
          : Boolean(input.token) || previous?.hasToken === true,
      createdAt: previous?.createdAt ?? NOW,
      updatedAt: NOW,
    };
    this.gitlabConnections = [
      ...this.gitlabConnections.filter((item) => item.id !== connection.id),
      connection,
    ];
    return structuredClone(connection);
  }
  websiteResource: ReviewClient["websiteResource"] = async () => { throw new Error("Website resource not configured"); };
  async websitePatch(_id:string,_page:string,_url:string):Promise<import("../../features/review/types").WebsiteReview | null>{return null;}
  async startReviewWebLogin(_connectionId: string) {}
  async showReviewWebPanel(
    connectionId: string,
    pageId: string,
    bounds: ReviewWebPanelBounds,
    initialUrl?: string,
  ) {
    this.gitlabWebPanelCalls.push({
      operation: "show",
      connectionId,
      pageId,
      bounds,
      initialUrl,
    });
  }
  async hideReviewWebPanel(connectionId?: string, pageId?: string) {
    this.gitlabWebPanelCalls.push({ operation: "hide", connectionId, pageId });
  }
  async resizeReviewWebPanel(
    connectionId: string,
    pageId: string,
    bounds: ReviewWebPanelBounds,
  ) {
    this.gitlabWebPanelCalls.push({
      operation: "resize",
      connectionId,
      pageId,
      bounds,
    });
  }
  async navigateReviewWebPanel(
    connectionId: string,
    pageId: string,
    url: string,
    allowDiffNavigation = false,
    returnFromDiff?: boolean,
  ) {
    this.gitlabWebPanelCalls.push({
      operation: "navigate",
      connectionId,
      pageId,
      url,
      allowDiffNavigation,
      ...(returnFromDiff && { returnFromDiff }),
    });
  }
  async closeReviewWebPanel(connectionId: string, pageId: string) {
    this.gitlabWebPanelCalls.push({ operation: "close", connectionId, pageId });
  }
  async reloadReviewWebPanel(connectionId: string, pageId: string) {
    this.gitlabWebPanelCalls.push({
      operation: "reload",
      connectionId,
      pageId,
    });
  }
  async reviewWebPanelHistory(
    _connectionId: string,
    _pageId: string,
    _goBack: boolean,
  ) {
    return false;
  }
  async onReviewWebPanelEvent(listener: (event: ReviewWebPanelEvent) => void) {
    this.gitlabWebPanelListeners.push(listener);
    return () => {
      this.gitlabWebPanelListeners = this.gitlabWebPanelListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async testReviewConnection(connectionId: string) {
    const connection = this.gitlabConnections.find(
      (item) => item.id === connectionId,
    )!;
    connection.authState = "ready";
    connection.remoteUsername = "reviewer";
    return {
      ok: true,
      username: "reviewer",
      serverVersion: "18.2",
      detail: "Connected.",
    };
  }
  async deleteReviewConnection(connectionId: string) {
    this.gitlabConnections = this.gitlabConnections.filter(
      (item) => item.id !== connectionId,
    );
  }
  async listReviewMergeRequests(connectionId: string) {
    return structuredClone(
      this.gitlabMergeRequests.filter(
        (item) => item.connectionId === connectionId,
      ),
    );
  }
  async listReviewMergeRequestPage(
    connectionId: string,
    query: Parameters<ReviewClient["listReviewMergeRequestPage"]>[1],
  ) {
    const username = this.gitlabConnections.find(
      (item) => item.id === connectionId,
    )?.remoteUsername;
    const items = this.gitlabMergeRequests.filter(
      (item) =>
        item.connectionId === connectionId &&
        (!query.state || query.state === "all" || item.state === query.state) &&
        (query.draft === undefined || item.draft === query.draft) &&
        (!query.assigneeUsername ||
          (item.assignees ?? []).some(
            (user) => user.username === query.assigneeUsername,
          )) &&
        (!query.scope ||
          query.scope === "all" ||
          (query.scope === "created_by_me" &&
            item.author.username === username) ||
          (query.scope === "assigned_to_me" &&
            (item.assignees ?? []).some(
              (user) => user.username === username,
            )) ||
          (query.scope === "reviews_for_me" &&
            item.reviewers.some((user) => user.username === username))),
    );
    return {
      items: structuredClone(items),
      pageInfo: {
        page: query.page ?? 1,
        perPage: query.perPage ?? 50,
        total: items.length,
        totalPages: 1,
        nextPage: null,
        previousPage: null,
      },
      freshness: "live" as const,
      syncedAt: NOW,
    };
  }
  async listCachedReviewMergeRequests(connectionId: string) {
    return structuredClone(
      this.gitlabMergeRequests.filter(
        (item) => item.connectionId === connectionId,
      ),
    );
  }
  async getReviewMergeRequest(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ) {
    const item = this.gitlabMergeRequests.find(
      (mr) =>
        mr.connectionId === connectionId &&
        mr.projectId === projectId &&
        mr.iid === mergeRequestIid,
    );
    if (!item) throw new Error("not found");
    item.unread = false;
    return structuredClone(item);
  }
  async resolveReviewMergeRequest(connectionId: string, reference: string) {
    const iid =
      reference.match(/\/-\/merge_requests\/(\d+)/)?.[1] ??
      reference.match(/!(\d+)$/)?.[1] ??
      reference.split("/").filter(Boolean).pop();
    const item = this.gitlabMergeRequests.find(
      (mr) => mr.connectionId === connectionId && mr.iid === iid,
    );
    if (!item) throw new Error("not found");
    return structuredClone(item);
  }
  async searchReviewReferences(
    _connectionId: string,
    _projectId: string,
    kind: "issue" | "merge_request",
    search: string,
  ) {
    const issue = kind === "issue";
    return [
      {
        kind,
        iid: issue ? "12" : "7",
        title: `${search} ${issue ? "issue" : "merge request"}`,
        reference: `${issue ? "#" : "!"}${issue ? "12" : "7"}`,
        webUrl: `https://gitlab.example.test/group/project/-/${issue ? "issues/12" : "merge_requests/7"}`,
      },
    ];
  }
  async getReviewTodoState() {
    return { pending: false, todoId: null };
  }
  async updateReviewTodo(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    action: "add" | "done",
  ) {
    return {
      pending: action === "add",
      todoId: action === "add" ? "todo-1" : null,
    };
  }
  async listReviewCommits() {
    return [
      {
        id: "b".repeat(40),
        shortId: "bbbbbbbb",
        parentIds: ["a".repeat(40)],
        title: "Improve Review review",
        message: "Improve Review review",
        authorName: "Review User",
        authorEmail: "reviewer@example.test",
        authoredDate: NOW,
        committerName: "Review User",
        committerEmail: "reviewer@example.test",
        committedDate: NOW,
        webUrl:
          "https://gitlab.example.test/group/project/-/commit/" +
          "b".repeat(40),
      },
    ];
  }
  async listReviewContextCommits() {
    return structuredClone(this.gitlabContextCommits);
  }
  async updateReviewContextCommits(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    commits: string[],
    add: boolean,
  ) {
    if (add) {
      for (const id of commits) {
        if (this.gitlabContextCommits.some((commit) => commit.id === id))
          continue;
        this.gitlabContextCommits.push({
          id,
          shortId: id.slice(0, 8),
          parentIds: [],
          title: "Previously merged context",
          message: "Previously merged context",
          authorName: "Review User",
          authorEmail: "reviewer@example.test",
          authoredDate: NOW,
          committerName: "Review User",
          committerEmail: "reviewer@example.test",
          committedDate: NOW,
          webUrl: `https://gitlab.example.test/group/project/-/commit/${id}`,
        });
      }
    } else {
      this.gitlabContextCommits = this.gitlabContextCommits.filter(
        (commit) => !commits.includes(commit.id),
      );
    }
    return structuredClone(this.gitlabContextCommits);
  }
  async listReviewDiffVersions(): Promise<ReviewDiffVersionSummary[]> {
    return [];
  }
  async listReviewProjects() {
    return {
      items: [
        {
          id: "1",
          name: "project",
          pathWithNamespace: "group/project",
          defaultBranch: "main",
          webUrl: "https://gitlab.example.test/group/project",
          archived: false,
          emptyRepo: false,
          canCreateMergeRequestIn: true,
        },
      ],
      pageInfo: { page: 1, perPage: 50, total: 1, totalPages: 1 },
    };
  }
  async listReviewBranches() {
    return {
      items: [
        {
          name: "main",
          merged: false,
          protected: true,
          default: true,
          canPush: false,
          webUrl: "https://gitlab.example.test/group/project/-/tree/main",
          commitSha: "a".repeat(40),
        },
        {
          name: "feature/gitlab",
          merged: false,
          protected: false,
          default: false,
          canPush: true,
          webUrl:
            "https://gitlab.example.test/group/project/-/tree/feature/gitlab",
          commitSha: "b".repeat(40),
        },
      ],
      pageInfo: { page: 1, perPage: 100, total: 2, totalPages: 1 },
    };
  }
  async listReviewPipelines(): Promise<ReviewPipelinePage> {
    return {
      items: [],
      pageInfo: {
        page: 1,
        perPage: 50,
        total: 0,
        totalPages: 0,
        nextPage: null,
        previousPage: null,
      },
    };
  }
  async listReviewPipelineJobs(): Promise<ReviewJobPage> {
    return {
      items: [],
      pageInfo: {
        page: 1,
        perPage: 50,
        total: 0,
        totalPages: 0,
        nextPage: null,
        previousPage: null,
      },
    };
  }
  async getReviewPipelineReport(): Promise<ReviewPipelineReport> {
    return {
      pipeline: {
        id: "91",
        iid: "12",
        projectId: "42",
        sha: "b".repeat(40),
        ref: "feature/gitlab",
        status: "success",
        source: "merge_request_event",
        webUrl: "https://gitlab.example.test/team/miaogit/-/pipelines/91",
        coverage: "87.5",
      },
      testReportSupported: true,
      testReportSummary: {
        total: {
          time: 12.5,
          count: 42,
          success: 40,
          failed: 1,
          skipped: 1,
          error: 0,
        },
        test_suites: [{ name: "unit" }],
      },
    };
  }
  async actOnReviewPipeline(
    input: Parameters<ReviewClient["actOnReviewPipeline"]>[0],
  ) {
    return {
      id: input.targetId,
      sha: "b".repeat(40),
      ref: "feature/gitlab",
      status: input.action === "cancel" ? "canceled" : "pending",
      webUrl: `https://gitlab.example.test/pipelines/${input.targetId}`,
    };
  }
  async createReviewPipeline(
    input: Parameters<ReviewClient["createReviewPipeline"]>[0],
  ) {
    return {
      id: "pipeline-new",
      sha: "b".repeat(40),
      ref: input.ref,
      status: "pending",
      webUrl: "https://gitlab.example.test/pipelines/pipeline-new",
    };
  }
  async actOnReviewJob(input: Parameters<ReviewClient["actOnReviewJob"]>[0]) {
    return {
      id: input.targetId,
      name: "test",
      stage: "test",
      status: input.action === "cancel" ? "canceled" : "pending",
      webUrl: `https://gitlab.example.test/jobs/${input.targetId}`,
    };
  }
  async downloadReviewJobArtifacts() {
    return true;
  }
  async uploadReviewAttachment() {
    return {
      alt: "fixture.txt",
      url: "/uploads/fixture.txt",
      fullPath: "/group/project/uploads/fixture.txt",
      markdown: "[fixture.txt](/uploads/fixture.txt)",
    };
  }
  async createReviewMergeRequest(
    input: Parameters<ReviewClient["createReviewMergeRequest"]>[0],
  ) {
    const source = this.gitlabMergeRequests[0];
    if (!source) throw new Error("no fixture merge request");
    const created = {
      ...structuredClone(source),
      connectionId: input.connectionId,
      projectId: input.projectId,
      iid: String(this.gitlabMergeRequests.length + 1),
      remoteId: String(this.gitlabMergeRequests.length + 1),
      title: input.title,
      description: input.description,
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      state: "opened",
      draft: false,
    };
    this.gitlabMergeRequests.unshift(created);
    return structuredClone(created);
  }
  async getReviewMergeRequestRelationships() {
    return { blocks: [], blockees: [], closesIssues: [], unavailable: [] };
  }
  async getReviewDeploymentSummary() {
    return { deployments: [], environments: [], unavailable: [] };
  }
  async getReviewMergeRequestTimeStats() {
    return {
      timeEstimate: 0,
      totalTimeSpent: 0,
      humanTimeEstimate: null,
      humanTotalTimeSpent: null,
    };
  }
  async trackReviewMergeRequestTime(
    input: Parameters<ReviewClient["trackReviewMergeRequestTime"]>[0],
  ) {
    return {
      timeEstimate: input.action === "estimate" ? 3600 : 0,
      totalTimeSpent: input.action === "spend" ? 1800 : 0,
      humanTimeEstimate: input.action === "estimate" ? "1h" : null,
      humanTotalTimeSpent: input.action === "spend" ? "30m" : null,
    };
  }
  async revertReviewCommit() {
    return { dry_run: "success" };
  }
  async deleteReviewBranch() {}
  async listReviewMergeTrains() {
    return [];
  }
  async getReviewDiff(
    _connectionId?: string,
    _projectId?: string,
    _mergeRequestIid?: string,
    selection: ReviewDiffSelection = { mode: "target" },
  ): Promise<DiffSnapshot> {
    return this.diffFixture(selection);
  }
  private diffFixture(selection: ReviewDiffSelection): DiffSnapshot {
    return {
      source: "local_git",
      completeness: "complete",
      refs: {
        baseSha: "a".repeat(40),
        startSha: "a".repeat(40),
        headSha: selection.commitSha ?? "b".repeat(40),
      },
      selection,
      commentable:
        selection.mode === "commit" ||
        (selection.mode === "target" && !selection.commitSha),
      files: [
        {
          oldPath: "src/main.ts",
          newPath: "src/main.ts",
          changeKind: "modified",
          additions: 1,
          deletions: 1,
          binary: false,
          tooLarge: false,
          patch: "@@ -1,2 +1,2 @@\n context\n-old\n+new",
        },
      ],
    };
  }
  getReviewDiffFileContext: ReviewClient["getReviewDiffFileContext"] = async () => { throw new Error("Context not configured"); };
  async getReviewDiffFilePatch(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    _oldPath: string,
    _newPath: string,
    _contextLines?: number,
    _selection?: ReviewDiffSelection,
    _refs?: DiffRefs,
  ) {
    return "@@ -1 +1 @@\n-old\n+new";
  }
  async getReviewDiffFilePatches(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
    files: DiffFilePatchRequest[],
    contextLines?: number,
    selection?: ReviewDiffSelection,
    refs?: DiffRefs,
  ): Promise<ReviewFilePatchResult[]> {
    const results: ReviewFilePatchResult[] = [];
    for (const file of files) {
      try {
        const patch = await this.getReviewDiffFilePatch(
          connectionId,
          projectId,
          mergeRequestIid,
          file.oldPath,
          file.newPath,
          contextLines,
          selection,
          refs,
        );
        results.push({ oldPath: file.oldPath, newPath: file.newPath, patch });
      } catch (reason) {
        results.push({
          oldPath: file.oldPath,
          newPath: file.newPath,
          error: String(reason),
        });
      }
    }
    return results;
  }
  async getReviewDiffStatistics(
    _connectionId: string, _projectId: string, _iid: string, selection: ReviewDiffSelection,
    _refs: DiffRefs,
  ): Promise<DiffFile[]> {
    return this.diffFixture(selection).files;
  }
  async getReviewCommitDiffStatistics(
    _connectionId: string, _projectId: string, sha: string, ignoreWhitespace: boolean,
  ): Promise<DiffFile[]> {
    return this.diffFixture({ mode: "commit", commitSha: sha, ignoreWhitespace }).files;
  }
  async getReviewDiffFileBlob(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    path: string,
    side: "old" | "new",
    _selection?: ReviewDiffSelection,
    _refs?: DiffRefs,
  ) {
    return {
      side,
      path,
      mediaType: "image/png" as const,
      size: 4,
      dataUrl: "data:image/png;base64,iVBORw==",
    };
  }
  async listReviewDiscussions(): Promise<ReviewThread[]> {
    return structuredClone(this.gitlabDiscussions);
  }
  async updateReviewNote(
    input: Parameters<ReviewClient["updateReviewNote"]>[0],
  ): Promise<ReviewThread> {
    const discussion = this.gitlabDiscussions.find(
      (item) => item.id === input.discussionId,
    );
    if (!discussion) throw new Error("not found");
    discussion.notes = discussion.notes.map((note) =>
      String(note.id) === input.noteId
        ? { ...note, body: input.body, updated_at: NOW }
        : note,
    );
    return structuredClone(discussion);
  }
  async deleteReviewNote(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    discussionId: string,
    noteId: string,
  ): Promise<ReviewThread[]> {
    const discussion = this.gitlabDiscussions.find(
      (item) => item.id === discussionId,
    );
    if (discussion)
      discussion.notes = discussion.notes.filter(
        (note) => String(note.id) !== noteId,
      );
    this.gitlabDiscussions = this.gitlabDiscussions.filter(
      (item) => item.notes.length > 0,
    );
    return structuredClone(this.gitlabDiscussions);
  }
  async listReviewAwardEmoji() {
    return [];
  }
  async addReviewAwardEmoji(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    name: string,
    _noteId?: string,
  ) {
    return { id: "award-1", name, user: structuredClone(this.gitlabUsers[0]) };
  }
  async deleteReviewAwardEmoji() {}
  async publishReviewDraftNotes() {
    return structuredClone(this.gitlabDiscussions);
  }
  async listReviewOutbox() {
    return [];
  }
  reviewViewedFiles = new Map<string, Set<string>>();
  async listReviewViewedFiles(...scope: Parameters<ReviewClient["listReviewViewedFiles"]>) {
    const [connection, repo, iid, version, files] = scope;
    if (!files?.length) return [...(this.reviewViewedFiles.get(JSON.stringify([connection, repo, iid, version])) ?? [])];
    return files.filter(file => this.reviewViewedFiles.get(
      JSON.stringify([connection, repo, iid, file.key]),
    )?.has(file.path)).map(file => file.path);
  }
  async setReviewFileViewed(...args: Parameters<ReviewClient["setReviewFileViewed"]>) {
    const [connectionId, projectId, iid, versionId, path, viewed] = args;
    const key = JSON.stringify([connectionId, projectId, iid, versionId]);
    const paths = new Set(this.reviewViewedFiles.get(key));
    if (viewed) paths.add(path);
    else paths.delete(path);
    this.reviewViewedFiles.set(key, paths);
  }
  async applyReviewSuggestion(_connectionId: string, suggestionId: string) {
    return { id: suggestionId, applied: true };
  }
  async getReviewApprovalState(): Promise<ReviewApprovalState> {
    return structuredClone(this.gitlabApprovalState);
  }
  async createReviewApprovalRule(
    input: Parameters<ReviewClient["createReviewApprovalRule"]>[0],
  ): Promise<ReviewApprovalState> {
    const rules = this.gitlabApprovalState.rules ?? [];
    this.gitlabApprovalState.rulesSupported = true;
    this.gitlabApprovalState.rules = [
      ...rules,
      {
        id: String(rules.length + 1),
        name: input.name,
        rule_type: "regular",
        approvals_required: input.approvalsRequired,
        users: this.gitlabUsers.filter((user) =>
          input.userIds.includes(user.id),
        ),
        groups: [],
      },
    ];
    return structuredClone(this.gitlabApprovalState);
  }
  async updateReviewApprovalRule(
    input: Parameters<ReviewClient["updateReviewApprovalRule"]>[0],
  ): Promise<ReviewApprovalState> {
    this.gitlabApprovalState.rules = (this.gitlabApprovalState.rules ?? []).map(
      (rule) =>
        String(rule.id) === input.ruleId
          ? {
              ...rule,
              name: input.name,
              approvals_required: input.approvalsRequired,
              users: this.gitlabUsers.filter((user) =>
                input.userIds.includes(user.id),
              ),
            }
          : rule,
    );
    return structuredClone(this.gitlabApprovalState);
  }
  async deleteReviewApprovalRule(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    ruleId: string,
  ): Promise<ReviewApprovalState> {
    this.gitlabApprovalState.rules = (
      this.gitlabApprovalState.rules ?? []
    ).filter((rule) => String(rule.id) !== ruleId);
    return structuredClone(this.gitlabApprovalState);
  }
  async listReviewProjectUsers(
    _connectionId: string,
    _projectId: string,
    search = "",
  ) {
    const query = search.trim().toLocaleLowerCase();
    return structuredClone(
      this.gitlabUsers.filter(
        (user) =>
          !query ||
          user.name.toLocaleLowerCase().includes(query) ||
          user.username.toLocaleLowerCase().includes(query),
      ),
    );
  }
  async listReviewProjectLabels() {
    return [];
  }
  async listReviewProjectMilestones() {
    return [];
  }
  async getReviewUserAvatar(_connectionId: string, _avatarUrl: string) {
    return "data:image/png;base64,dGVzdA==";
  }
  async assignReviewMergeRequest(
    input: Parameters<ReviewClient["assignReviewMergeRequest"]>[0],
  ) {
    const item = this.gitlabMergeRequests.find(
      (mr) =>
        mr.connectionId === input.connectionId &&
        mr.projectId === input.projectId &&
        mr.iid === input.mergeRequestIid,
    );
    if (!item) throw new Error("not found");
    item.assignees = this.gitlabUsers.filter((user) =>
      input.assigneeIds.includes(user.id),
    );
    return structuredClone(item);
  }
  async updateReviewMergeRequest(
    input: Parameters<ReviewClient["updateReviewMergeRequest"]>[0],
  ) {
    const item = this.gitlabMergeRequests.find(
      (mr) =>
        mr.connectionId === input.connectionId &&
        mr.projectId === input.projectId &&
        mr.iid === input.mergeRequestIid,
    );
    if (!item) throw new Error("not found");
    if (input.title !== undefined) item.title = input.title;
    if (input.description !== undefined) item.description = input.description;
    if (input.targetBranch !== undefined)
      item.targetBranch = input.targetBranch;
    if (input.discussionLocked !== undefined)
      item.discussionLocked = input.discussionLocked;
    return structuredClone(item);
  }
  async createReviewComment(
    input: Parameters<ReviewClient["createReviewComment"]>[0],
  ): Promise<ReviewThread> {
    const discussion: ReviewThread = {
      id: input.parentDiscussionId ?? `discussion-${Date.now()}`,
      individualNote: false,
      notes: [
        {
          id: Date.now(),
          body: input.body,
          author: { username: "reviewer" },
          position: input.anchor
            ? {
                base_sha: input.anchor.refs.baseSha,
                start_sha: input.anchor.refs.startSha,
                head_sha: input.anchor.refs.headSha,
                old_path: input.anchor.oldPath,
                new_path: input.anchor.newPath,
                old_line: input.anchor.end.oldLine,
                new_line: input.anchor.end.newLine,
              }
            : input.position,
        },
      ],
    };
    const existing = this.gitlabDiscussions.find(
      (item) => item.id === discussion.id,
    );
    if (existing) existing.notes.push(...discussion.notes);
    else this.gitlabDiscussions.push(structuredClone(discussion));
    return structuredClone(discussion);
  }
  async resolveReviewDiscussion(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    discussionId: string,
    resolved: boolean,
  ): Promise<ReviewThread> {
    const discussion = this.gitlabDiscussions.find(
      (item) => item.id === discussionId,
    );
    if (!discussion) throw new Error("not found");
    discussion.notes = discussion.notes.map((note) => ({
      ...note,
      ...(note.resolvable === false ? {} : { resolved }),
    }));
    return structuredClone(discussion);
  }
  async operateReviewMergeRequest(
    input: Parameters<ReviewClient["operateReviewMergeRequest"]>[0],
  ) {
    const item = this.gitlabMergeRequests.find(
      (mr) =>
        mr.connectionId === input.connectionId &&
        mr.projectId === input.projectId &&
        mr.iid === input.mergeRequestIid,
    );
    if (!item) throw new Error("not found");
    if (input.operation === "approve") {
      this.gitlabApprovalState = {
        approved: true,
        userHasApproved: true,
        approvalsRequired: this.gitlabApprovalState.approvalsRequired,
        approvalsLeft: 0,
        approvedBy: [
          {
            id: "9",
            name: "Review User",
            username: "reviewer",
            approvedAt: NOW,
          },
        ],
      };
    } else if (input.operation === "unapprove") {
      this.gitlabApprovalState = {
        ...this.gitlabApprovalState,
        approved: false,
        userHasApproved: false,
        approvalsLeft: this.gitlabApprovalState.approvalsRequired,
        approvedBy: [],
      };
    } else if (input.operation === "merge") {
      item.state = "merged";
      item.detailedMergeStatus = "not_open";
    } else if (input.operation === "auto_merge") {
      item.autoMergeEnabled = true;
    } else if (input.operation === "cancel_auto_merge") {
      item.autoMergeEnabled = false;
    } else if (input.operation === "close") {
      item.state = "closed";
      item.detailedMergeStatus = "not_open";
    } else if (input.operation === "reopen") {
      item.state = "opened";
      item.detailedMergeStatus = "checking";
    } else if (input.operation === "rebase") {
      item.detailedMergeStatus = "checking";
    }
    return structuredClone(item);
  }
  async deleteReviewMergeRequest(
    connectionId: string,
    projectId: string,
    mergeRequestIid: string,
  ) {
    const index = this.gitlabMergeRequests.findIndex(
      (mr) =>
        mr.connectionId === connectionId &&
        mr.projectId === projectId &&
        mr.iid === mergeRequestIid,
    );
    if (index < 0) throw new Error("not found");
    this.gitlabMergeRequests.splice(index, 1);
  }
  async listReviewWatchRules(connectionId?: string) {
    return structuredClone(
      this.gitlabWatchRules.filter(
        (rule) => !connectionId || rule.connectionId === connectionId,
      ),
    );
  }
  async setReviewProjectWatch(
    connectionId: string,
    projectId: string,
    projectPath: string,
    enabled: boolean,
  ) {
    const id = `${connectionId}:project:${projectId}`;
    const rule: ReviewWatchRule = {
      id,
      connectionId,
      scopeKind: "project",
      remoteScopeId: projectId,
      scopeLabel: projectPath,
      enabled,
      baselineState: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.gitlabWatchRules = [
      ...this.gitlabWatchRules.filter((item) => item.id !== id),
      rule,
    ];
    return structuredClone(rule);
  }
  async getReviewNotificationPreferences() {
    return structuredClone(this.gitlabNotificationPreferences);
  }
  async setReviewNotificationPreferences(input: ReviewNotificationPreferences) {
    this.gitlabNotificationPreferences = structuredClone(input);
    return structuredClone(input);
  }
  async getReviewUnreadCount() {
    return this.gitlabMergeRequests.filter((item) => item.unread).length;
  }
  async markReviewNotificationsRead() {
    this.gitlabMergeRequests.forEach((item) => {
      item.unread = false;
    });
  }
  async openReviewExternal() {}
  async onReviewNotification(
    listener: (event: ReviewNotificationEvent) => void,
  ) {
    this.gitlabListeners.push(listener);
    return () => {
      this.gitlabListeners = this.gitlabListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onReviewLocalDiffRequest(
    listener: (event: ReviewLocalDiffRequest) => void,
  ) {
    this.gitlabLocalDiffListeners.push(listener);
    return () => {
      this.gitlabLocalDiffListeners = this.gitlabLocalDiffListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onReviewWebPageOpenRequest(
    listener: (event: ReviewWebPageOpenRequest) => void,
  ) {
    this.gitlabWebPageOpenListeners.push(listener);
    return () => {
      this.gitlabWebPageOpenListeners = this.gitlabWebPageOpenListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onReviewWebPageShortcutRequest(
    listener: (event: ReviewWebPageShortcutRequest) => void,
  ) {
    this.gitlabWebPageShortcutListeners.push(listener);
    return () => {
      this.gitlabWebPageShortcutListeners =
        this.gitlabWebPageShortcutListeners.filter((item) => item !== listener);
    };
  }
  async onWebTabShortcut(listener: (number: number) => void) {
    this.webTabShortcutListeners.push(listener);
    return () => {
      this.webTabShortcutListeners = this.webTabShortcutListeners.filter(item => item !== listener);
    };
  }
}

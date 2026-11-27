import type { gitlabClient } from "../features/gitlab/client";
import { useFakeGitLabClient } from "./gitlabClientMock";

import type {
  GitLabConnection,
  GitLabWebPanelBounds,
  GitLabLocalDiffRequest,
  GitLabWebPageOpenRequest,
  GitLabWebPageShortcutRequest,
  GitLabWebPanelEvent,
  GitLabCommit,
  GitLabDiffSelection,
  GitLabDiffRefs,
  GitLabMergeRequest,
  GitLabUser,
  GitLabDiff,
  GitLabMarkdownDiff,
  GitLabDiscussion,
  GitLabApprovalState,
  GitLabPipelineReport,
  GitLabPipelinePage,
  GitLabJobPage,
  GitLabWatchRule,
  GitLabNotificationPreferences,
  GitLabNotificationEvent,
} from "../features/gitlab/types";

const NOW = "2026-07-16 12:00:00";
type GitLabClient = typeof gitlabClient;

export class FakeGitLabClient implements GitLabClient {
  constructor() {
    useFakeGitLabClient(this);
  }
  gitlabMarkdownDiff: GitLabMarkdownDiff = {
    blocks: [{
      kind: "same", side: "new", source: "# Guide",
      oldRange: { startLine: 1, endLine: 1 },
      newRange: { startLine: 1, endLine: 1 },
      anchor: { side: "new", oldLine: 1, newLine: 1 },
    }],
  };
  async getGitLabDiffFileMarkdown(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    _oldPath: string,
    _newPath: string,
    _selection?: GitLabDiffSelection,
    _refs?: GitLabDiffRefs,
  ): Promise<GitLabMarkdownDiff> {
    return structuredClone(this.gitlabMarkdownDiff);
  }
  async getGitLabCommitFileMarkdown(
    _connectionId: string,
    _projectId: string,
    _commitSha: string,
    _oldPath: string,
    _newPath: string,
  ): Promise<GitLabMarkdownDiff> {
    return structuredClone(this.gitlabMarkdownDiff);
  }
  async getGitLabCommitDiff(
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
    const diff = await this.getGitLabDiff(_connectionId, "42", "", {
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
  async getGitLabCommitFilePatch(
    connectionId: string,
    projectId: string,
    _commitSha: string,
    oldPath: string,
    newPath: string,
    contextLines?: number,
  ) {
    return this.getGitLabDiffFilePatch(
      connectionId,
      projectId,
      "",
      oldPath,
      newPath,
      contextLines,
    );
  }
  async getGitLabCommitFileBlob(
    connectionId: string,
    projectId: string,
    _commitSha: string,
    path: string,
    side: "old" | "new",
  ) {
    return this.getGitLabDiffFileBlob(connectionId, projectId, "", path, side);
  }
  gitlabListeners: Array<(event: GitLabNotificationEvent) => void> = [];
  gitlabLocalDiffListeners: Array<(event: GitLabLocalDiffRequest) => void> = [];
  gitlabWebPageOpenListeners: Array<(event: GitLabWebPageOpenRequest) => void> =
    [];
  gitlabWebPageShortcutListeners: Array<
    (event: GitLabWebPageShortcutRequest) => void
  > = [];
  gitlabWebPanelListeners: Array<(event: GitLabWebPanelEvent) => void> = [];
  gitlabWebPanelCalls: Array<
    | {
        operation: "show";
        connectionId: string;
        pageId: string;
        bounds: GitLabWebPanelBounds;
        initialUrl?: string;
      }
    | {
        operation: "resize";
        connectionId: string;
        pageId: string;
        bounds: GitLabWebPanelBounds;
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
      }
  > = [];
  gitlabConnections: GitLabConnection[] = [];
  gitlabMergeRequests: GitLabMergeRequest[] = [];
  gitlabUsers: GitLabUser[] = [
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
  gitlabDiscussions: GitLabDiscussion[] = [];
  gitlabContextCommits: GitLabCommit[] = [];
  gitlabApprovalState: GitLabApprovalState = {
    approved: false,
    userHasApproved: false,
    approvalsRequired: 0,
    approvalsLeft: 0,
    approvedBy: [],
  };
  gitlabWatchRules: GitLabWatchRule[] = [];
  gitlabNotificationPreferences: GitLabNotificationPreferences = {
    nativeEnabled: true,
    showPrivateDetails: false,
    suppressWhileFocused: true,
    pollIntervalSeconds: 120,
  };
  async listGitLabConnections() {
    return structuredClone(this.gitlabConnections);
  }
  async saveGitLabConnection(
    input: Parameters<GitLabClient["saveGitLabConnection"]>[0],
  ) {
    const previous = this.gitlabConnections.find(
      (item) => item.id === input.id,
    );
    const connection: GitLabConnection = {
      id: input.id ?? `gitlab-${this.gitlabConnections.length + 1}`,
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
  async startGitLabWebLogin(_connectionId: string) {}
  async showGitLabWebPanel(
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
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
  async hideGitLabWebPanel(connectionId?: string, pageId?: string) {
    this.gitlabWebPanelCalls.push({ operation: "hide", connectionId, pageId });
  }
  async resizeGitLabWebPanel(
    connectionId: string,
    pageId: string,
    bounds: GitLabWebPanelBounds,
  ) {
    this.gitlabWebPanelCalls.push({
      operation: "resize",
      connectionId,
      pageId,
      bounds,
    });
  }
  async navigateGitLabWebPanel(
    connectionId: string,
    pageId: string,
    url: string,
    allowDiffNavigation = false,
  ) {
    this.gitlabWebPanelCalls.push({
      operation: "navigate",
      connectionId,
      pageId,
      url,
      allowDiffNavigation,
    });
  }
  async closeGitLabWebPanel(connectionId: string, pageId: string) {
    this.gitlabWebPanelCalls.push({ operation: "close", connectionId, pageId });
  }
  async reloadGitLabWebPanel(connectionId: string, pageId: string) {
    this.gitlabWebPanelCalls.push({
      operation: "reload",
      connectionId,
      pageId,
    });
  }
  async gitLabWebPanelHistory(
    _connectionId: string,
    _pageId: string,
    _goBack: boolean,
  ) {
    return false;
  }
  async onGitLabWebPanelEvent(listener: (event: GitLabWebPanelEvent) => void) {
    this.gitlabWebPanelListeners.push(listener);
    return () => {
      this.gitlabWebPanelListeners = this.gitlabWebPanelListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async testGitLabConnection(connectionId: string) {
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
  async deleteGitLabConnection(connectionId: string) {
    this.gitlabConnections = this.gitlabConnections.filter(
      (item) => item.id !== connectionId,
    );
  }
  async listGitLabMergeRequests(connectionId: string) {
    return structuredClone(
      this.gitlabMergeRequests.filter(
        (item) => item.connectionId === connectionId,
      ),
    );
  }
  async listGitLabMergeRequestPage(
    connectionId: string,
    query: Parameters<GitLabClient["listGitLabMergeRequestPage"]>[1],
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
  async listCachedGitLabMergeRequests(connectionId: string) {
    return structuredClone(
      this.gitlabMergeRequests.filter(
        (item) => item.connectionId === connectionId,
      ),
    );
  }
  async getGitLabMergeRequest(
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
  async resolveGitLabMergeRequest(connectionId: string, reference: string) {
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
  async searchGitLabReferences(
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
  async getGitLabTodoState() {
    return { pending: false, todoId: null };
  }
  async updateGitLabTodo(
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
  async listGitLabCommits() {
    return [
      {
        id: "b".repeat(40),
        shortId: "bbbbbbbb",
        parentIds: ["a".repeat(40)],
        title: "Improve GitLab review",
        message: "Improve GitLab review",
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
  async listGitLabContextCommits() {
    return structuredClone(this.gitlabContextCommits);
  }
  async updateGitLabContextCommits(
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
  async listGitLabDiffVersions() {
    return [];
  }
  async listGitLabProjects() {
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
  async listGitLabBranches() {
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
  async listGitLabPipelines(): Promise<GitLabPipelinePage> {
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
  async listGitLabPipelineJobs(): Promise<GitLabJobPage> {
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
  async getGitLabPipelineReport(): Promise<GitLabPipelineReport> {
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
  async actOnGitLabPipeline(
    input: Parameters<GitLabClient["actOnGitLabPipeline"]>[0],
  ) {
    return {
      id: input.targetId,
      sha: "b".repeat(40),
      ref: "feature/gitlab",
      status: input.action === "cancel" ? "canceled" : "pending",
      webUrl: `https://gitlab.example.test/pipelines/${input.targetId}`,
    };
  }
  async createGitLabPipeline(
    input: Parameters<GitLabClient["createGitLabPipeline"]>[0],
  ) {
    return {
      id: "pipeline-new",
      sha: "b".repeat(40),
      ref: input.ref,
      status: "pending",
      webUrl: "https://gitlab.example.test/pipelines/pipeline-new",
    };
  }
  async actOnGitLabJob(input: Parameters<GitLabClient["actOnGitLabJob"]>[0]) {
    return {
      id: input.targetId,
      name: "test",
      stage: "test",
      status: input.action === "cancel" ? "canceled" : "pending",
      webUrl: `https://gitlab.example.test/jobs/${input.targetId}`,
    };
  }
  async downloadGitLabJobArtifacts() {
    return true;
  }
  async uploadGitLabAttachment() {
    return {
      alt: "fixture.txt",
      url: "/uploads/fixture.txt",
      fullPath: "/group/project/uploads/fixture.txt",
      markdown: "[fixture.txt](/uploads/fixture.txt)",
    };
  }
  async createGitLabMergeRequest(
    input: Parameters<GitLabClient["createGitLabMergeRequest"]>[0],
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
  async getGitLabMergeRequestRelationships() {
    return { blocks: [], blockees: [], closesIssues: [], unavailable: [] };
  }
  async getGitLabDeploymentSummary() {
    return { deployments: [], environments: [], unavailable: [] };
  }
  async getGitLabMergeRequestTimeStats() {
    return {
      timeEstimate: 0,
      totalTimeSpent: 0,
      humanTimeEstimate: null,
      humanTotalTimeSpent: null,
    };
  }
  async trackGitLabMergeRequestTime(
    input: Parameters<GitLabClient["trackGitLabMergeRequestTime"]>[0],
  ) {
    return {
      timeEstimate: input.action === "estimate" ? 3600 : 0,
      totalTimeSpent: input.action === "spend" ? 1800 : 0,
      humanTimeEstimate: input.action === "estimate" ? "1h" : null,
      humanTotalTimeSpent: input.action === "spend" ? "30m" : null,
    };
  }
  async revertGitLabCommit() {
    return { dry_run: "success" };
  }
  async deleteGitLabBranch() {}
  async listGitLabMergeTrains() {
    return [];
  }
  async getGitLabDiff(
    _connectionId?: string,
    _projectId?: string,
    _mergeRequestIid?: string,
    selection: GitLabDiffSelection = { mode: "target" },
  ): Promise<GitLabDiff> {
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
  async getGitLabDiffFilePatch(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    _oldPath: string,
    _newPath: string,
    _contextLines?: number,
    _selection?: GitLabDiffSelection,
    _refs?: GitLabDiffRefs,
  ) {
    return "@@ -1 +1 @@\n-old\n+new";
  }
  async getGitLabDiffFileBlob(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    path: string,
    side: "old" | "new",
    _selection?: GitLabDiffSelection,
    _refs?: GitLabDiffRefs,
  ) {
    return {
      side,
      path,
      mediaType: "image/png" as const,
      size: 4,
      dataUrl: "data:image/png;base64,iVBORw==",
    };
  }
  async listGitLabDiscussions(): Promise<GitLabDiscussion[]> {
    return structuredClone(this.gitlabDiscussions);
  }
  async updateGitLabNote(
    input: Parameters<GitLabClient["updateGitLabNote"]>[0],
  ): Promise<GitLabDiscussion> {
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
  async deleteGitLabNote(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    discussionId: string,
    noteId: string,
  ): Promise<GitLabDiscussion[]> {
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
  async listGitLabAwardEmoji() {
    return [];
  }
  async addGitLabAwardEmoji(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    name: string,
    _noteId?: string,
  ) {
    return { id: "award-1", name, user: structuredClone(this.gitlabUsers[0]) };
  }
  async deleteGitLabAwardEmoji() {}
  async publishGitLabDraftNotes() {
    return structuredClone(this.gitlabDiscussions);
  }
  async listGitLabOutbox() {
    return [];
  }
  async listGitLabViewedFiles() {
    return [];
  }
  async setGitLabFileViewed() {}
  async applyGitLabSuggestion(_connectionId: string, suggestionId: string) {
    return { id: suggestionId, applied: true };
  }
  async getGitLabApprovalState(): Promise<GitLabApprovalState> {
    return structuredClone(this.gitlabApprovalState);
  }
  async createGitLabApprovalRule(
    input: Parameters<GitLabClient["createGitLabApprovalRule"]>[0],
  ): Promise<GitLabApprovalState> {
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
  async updateGitLabApprovalRule(
    input: Parameters<GitLabClient["updateGitLabApprovalRule"]>[0],
  ): Promise<GitLabApprovalState> {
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
  async deleteGitLabApprovalRule(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    ruleId: string,
  ): Promise<GitLabApprovalState> {
    this.gitlabApprovalState.rules = (
      this.gitlabApprovalState.rules ?? []
    ).filter((rule) => String(rule.id) !== ruleId);
    return structuredClone(this.gitlabApprovalState);
  }
  async listGitLabProjectUsers(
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
  async listGitLabProjectLabels() {
    return [];
  }
  async listGitLabProjectMilestones() {
    return [];
  }
  async getGitLabUserAvatar(_connectionId: string, _avatarUrl: string) {
    return "data:image/png;base64,dGVzdA==";
  }
  async assignGitLabMergeRequest(
    input: Parameters<GitLabClient["assignGitLabMergeRequest"]>[0],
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
  async updateGitLabMergeRequest(
    input: Parameters<GitLabClient["updateGitLabMergeRequest"]>[0],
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
  async createGitLabComment(
    input: Parameters<GitLabClient["createGitLabComment"]>[0],
  ): Promise<GitLabDiscussion> {
    const discussion: GitLabDiscussion = {
      id: input.parentDiscussionId ?? `discussion-${Date.now()}`,
      individualNote: false,
      notes: [
        {
          id: Date.now(),
          body: input.body,
          author: { username: "reviewer" },
          position: input.position,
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
  async resolveGitLabDiscussion(
    _connectionId: string,
    _projectId: string,
    _mergeRequestIid: string,
    discussionId: string,
    resolved: boolean,
  ): Promise<GitLabDiscussion> {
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
  async operateGitLabMergeRequest(
    input: Parameters<GitLabClient["operateGitLabMergeRequest"]>[0],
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
  async deleteGitLabMergeRequest(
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
  async listGitLabWatchRules(connectionId?: string) {
    return structuredClone(
      this.gitlabWatchRules.filter(
        (rule) => !connectionId || rule.connectionId === connectionId,
      ),
    );
  }
  async setGitLabProjectWatch(
    connectionId: string,
    projectId: string,
    projectPath: string,
    enabled: boolean,
  ) {
    const id = `${connectionId}:project:${projectId}`;
    const rule: GitLabWatchRule = {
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
  async getGitLabNotificationPreferences() {
    return structuredClone(this.gitlabNotificationPreferences);
  }
  async setGitLabNotificationPreferences(input: GitLabNotificationPreferences) {
    this.gitlabNotificationPreferences = structuredClone(input);
    return structuredClone(input);
  }
  async getGitLabUnreadCount() {
    return this.gitlabMergeRequests.filter((item) => item.unread).length;
  }
  async markGitLabNotificationsRead() {
    this.gitlabMergeRequests.forEach((item) => {
      item.unread = false;
    });
  }
  async openGitLabExternal() {}
  async onGitLabNotification(
    listener: (event: GitLabNotificationEvent) => void,
  ) {
    this.gitlabListeners.push(listener);
    return () => {
      this.gitlabListeners = this.gitlabListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onGitLabLocalDiffRequest(
    listener: (event: GitLabLocalDiffRequest) => void,
  ) {
    this.gitlabLocalDiffListeners.push(listener);
    return () => {
      this.gitlabLocalDiffListeners = this.gitlabLocalDiffListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onGitLabWebPageOpenRequest(
    listener: (event: GitLabWebPageOpenRequest) => void,
  ) {
    this.gitlabWebPageOpenListeners.push(listener);
    return () => {
      this.gitlabWebPageOpenListeners = this.gitlabWebPageOpenListeners.filter(
        (item) => item !== listener,
      );
    };
  }
  async onGitLabWebPageShortcutRequest(
    listener: (event: GitLabWebPageShortcutRequest) => void,
  ) {
    this.gitlabWebPageShortcutListeners.push(listener);
    return () => {
      this.gitlabWebPageShortcutListeners =
        this.gitlabWebPageShortcutListeners.filter((item) => item !== listener);
    };
  }
}

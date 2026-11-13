import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PlatformProvider } from "../platform/MiaoGitPlatform";
import { FakePlatform } from "../test/fakePlatform";
import type {
  GitLabConnection,
  GitLabMergeRequest,
  GitLabPipelinePage,
} from "../types";
import { GitLabPanel, parseGitLabDate } from "./GitLabPanel";

const connection: GitLabConnection = {
  id: "gitlab-1",
  displayName: "Engineering GitLab",
  baseUrl: "https://gitlab.example.test",
  apiBaseUrl: "https://gitlab.example.test/api/v4/",
  normalizedOrigin: "https://gitlab.example.test",
  remoteUsername: "reviewer",
  authState: "ready",
  enabled: true,
  hasToken: true,
  createdAt: "2026-08-22T00:00:00Z",
  updatedAt: "2026-08-22T00:00:00Z",
};

const mergeRequest: GitLabMergeRequest = {
  connectionId: connection.id,
  projectId: "42",
  projectPath: "team/miaogit",
  iid: "7",
  remoteId: "700",
  title: "Add local large-MR review",
  description: "Implements **local diffs**.",
  state: "opened",
  draft: false,
  sourceBranch: "feature/gitlab",
  targetBranch: "main",
  author: { username: "alice" },
  assignees: [
    { id: "14", name: "Reviewer", username: "reviewer", state: "active" },
  ],
  reviewers: [],
  labels: ["feature"],
  pipeline: { id: 91, status: "success", sha: "b".repeat(40) },
  detailedMergeStatus: "mergeable",
  autoMergeEnabled: false,
  userNotesCount: 0,
  webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/7",
  diffRefs: {
    baseSha: "a".repeat(40),
    startSha: "a".repeat(40),
    headSha: "b".repeat(40),
  },
  createdAt: "2026-08-22T00:00:00Z",
  updatedAt: "2026-08-22T01:00:00Z",
  unread: true,
  watched: false,
};

function configuredPlatform() {
  const platform = new FakePlatform();
  platform.gitlabConnections = [structuredClone(connection)];
  platform.gitlabMergeRequests = [structuredClone(mergeRequest)];
  return platform;
}

describe("GitLabPanel", () => {
  beforeEach(() => localStorage.clear());

  it("refreshes automatically discovered connections and keeps an in-flight routed diff selected", async () => {
    const platform = configuredPlatform();
    const detected: GitLabConnection = {
      ...connection,
      id: "detected-gitlab",
      displayName: "Detected GitLab",
      baseUrl: "https://gitlab.second.test/company",
      apiBaseUrl: "https://gitlab.second.test/company/api/v4/",
      normalizedOrigin: "https://gitlab.second.test",
    };
    const detectedMr = { ...mergeRequest, connectionId: detected.id, title: "Detected-site diff", webUrl: `${detected.baseUrl}/team/miaogit/-/merge_requests/7` };
    const list = vi.spyOn(platform, "listGitLabConnections");
    const handled = vi.fn();
    const view = render(<PlatformProvider platform={platform}><GitLabPanel onRouteHandled={handled} /></PlatformProvider>);
    await screen.findByRole("heading", { name: mergeRequest.title });
    const initialLists = list.mock.calls.length;
    platform.gitlabConnections.push(detected);
    platform.gitlabMergeRequests.push(detectedMr);
    const request = { requestId: "new-discovered-site", browserConnectionId: connection.id, connectionId: detected.id, pageId: "main", url: `${detectedMr.webUrl}/diffs` };
    view.rerender(<PlatformProvider platform={platform}><GitLabPanel preferredConnection={detected} connectionRevision={1} routeRequest={request} onRouteHandled={handled} /></PlatformProvider>);
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(initialLists));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "GitLab connection" })).toHaveValue(detected.id));
    await waitFor(() => expect(handled).toHaveBeenCalledWith({ request, ok: true }));
    expect(screen.getByRole("dialog", { name: "Expanded side-by-side diff" })).toBeVisible();
    expect(screen.getByRole("heading", { name: detectedMr.title })).toBeVisible();
  });

  it("clears a previous MR's network error when selecting another MR", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push({ ...structuredClone(mergeRequest), iid: "8", remoteId: "800", title: "Another merge request" });
    vi.spyOn(platform, "listGitLabDiffVersions").mockRejectedValueOnce(new Error("network error: previous MR versions"));
    render(<PlatformProvider platform={platform}><GitLabPanel /></PlatformProvider>);
    expect(await screen.findByText("network error: previous MR versions")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Another merge request/ }));
    expect(await screen.findByRole("heading", { name: "Another merge request" })).toBeVisible();
    expect(screen.queryByText("network error: previous MR versions")).not.toBeInTheDocument();
  });

  it("ignores a previous MR's network failure arriving after switching MRs", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push({ ...structuredClone(mergeRequest), iid: "8", remoteId: "800", title: "Another merge request" });
    let rejectVersions!: (reason: Error) => void;
    const versions = vi.spyOn(platform, "listGitLabDiffVersions").mockImplementationOnce(() => new Promise((_, reject) => { rejectVersions = reject; }));
    render(<PlatformProvider platform={platform}><GitLabPanel /></PlatformProvider>);
    await waitFor(() => expect(versions).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: /Another merge request/ }));
    await act(async () => rejectVersions(new Error("network error: stale request")));
    expect(screen.queryByText("network error: stale request")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Another merge request" })).toBeVisible();
  });

  it("restores UTC semantics for GitLab timestamps read from SQLite", () => {
    expect(parseGitLabDate("2026-09-04 02:03:15.276").toISOString()).toBe(
      "2026-09-04T02:03:15.276Z",
    );
    expect(parseGitLabDate("2026-09-04T10:03:15.276+08:00").toISOString()).toBe(
      "2026-09-04T02:03:15.276Z",
    );
  });

  it("shows color-coded GitLab states in the merge-request list", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push(
      {
        ...structuredClone(mergeRequest),
        iid: "8",
        remoteId: "708",
        title: "Merged review",
        state: "merged",
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/8",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "9",
        remoteId: "709",
        title: "Closed review",
        state: "closed",
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/9",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "10",
        remoteId: "710",
        title: "Draft: Draft: Add durable runtime",
        draft: true,
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/10",
      },
    );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(
      (await screen.findAllByLabelText("Merge request state: Open"))[0],
    ).toHaveClass("text-emerald-700");
    expect(screen.getByLabelText("Merge request state: Draft")).toHaveClass(
      "text-amber-700",
    );
    expect(screen.queryByLabelText("Merge request state: Merged")).toBeNull();
    expect(screen.queryByLabelText("Merge request state: Closed")).toBeNull();
    expect(screen.getAllByText("Add durable runtime")[0]).toBeVisible();
    expect(screen.queryByText(/^Draft:/)).toBeNull();

    await userEvent.click(
      screen.getByLabelText("Filter merge requests"),
    );
    expect(screen.getByRole("checkbox", { name: "Open" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Draft" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Merged" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Closed" })).not.toBeChecked();
    await userEvent.click(screen.getByRole("checkbox", { name: "Merged" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Closed" }));
    expect(
      await screen.findByLabelText("Merge request state: Merged"),
    ).toHaveClass("text-violet-700");
    expect(screen.getByLabelText("Merge request state: Closed")).toHaveClass(
      "text-red-700",
    );
    expect(
      localStorage.getItem("miaogit.gitlab.visible-merge-request-states"),
    ).toContain("merged");
  });

  it("loads a merge-request author's uploaded avatar from GitLab's API field", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].author = {
      id: "2",
      name: "Review User",
      username: "reviewer",
      avatar_url: "https://gitlab.example.test/uploads/avatar/deo.png",
    };
    const getAvatar = vi.spyOn(platform, "getGitLabUserAvatar");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await waitFor(() =>
      expect(getAvatar).toHaveBeenCalledWith(
        "gitlab-1",
        "https://gitlab.example.test/uploads/avatar/deo.png",
      ),
    );
    await waitFor(() =>
      expect(document.querySelector("img")).toHaveAttribute(
        "src",
        "data:image/png;base64,dGVzdA==",
      ),
    );
  });

  it("restores the last GitLab connection, merge request, tab, and list position", async () => {
    const platform = configuredPlatform();
    const otherConnection: GitLabConnection = {
      ...structuredClone(connection),
      id: "gitlab-2",
      displayName: "Operations GitLab",
    };
    const otherMergeRequest: GitLabMergeRequest = {
      ...structuredClone(mergeRequest),
      connectionId: otherConnection.id,
      projectId: "84",
      iid: "8",
      remoteId: "848",
      title: "Restore this review location",
      webUrl: "https://gitlab.example.test/ops/miaogit/-/merge_requests/8",
    };
    platform.gitlabConnections.push(otherConnection);
    platform.gitlabMergeRequests.push(otherMergeRequest);
    localStorage.setItem(
      "miaogit.gitlab.workspace-location.v1",
      JSON.stringify({
        connectionId: otherConnection.id,
        mergeRequestKey: "84:8",
        tab: "discussions",
        listScrollTop: 120,
      }),
    );

    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(await screen.findByText(otherMergeRequest.title)).toBeVisible();
    expect(screen.getByLabelText("GitLab connection")).toHaveValue(
      otherConnection.id,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /Discussions/ }),
      ).toHaveAttribute("aria-selected", "true"),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("complementary", { name: "Merge requests" }),
      ).toHaveProperty("scrollTop", 120),
    );
  });

  it("persists the selected status filter and keeps merged disabled by default", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push(
      {
        ...structuredClone(mergeRequest),
        iid: "8",
        remoteId: "708",
        title: "Merged review",
        state: "merged",
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/8",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "9",
        remoteId: "709",
        title: "Closed review",
        state: "closed",
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/9",
      },
    );
    const rendered = render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(
      await screen.findByLabelText("Merge request state: Open"),
    ).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Merged")).toBeNull();
    expect(screen.queryByLabelText("Merge request state: Closed")).toBeNull();
    await userEvent.click(
      screen.getByLabelText("Filter merge requests"),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Closed" }));
    expect(
      await screen.findByLabelText("Merge request state: Closed"),
    ).toBeVisible();

    rendered.unmount();
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    expect(
      await screen.findByLabelText("Merge request state: Open"),
    ).toBeVisible();
    expect(screen.getByLabelText("Merge request state: Closed")).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Merged")).toBeNull();
  });

  it("combines created and assigned scopes before applying status filters", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push(
      {
        ...structuredClone(mergeRequest),
        iid: "8",
        remoteId: "708",
        title: "Assigned review",
        author: { username: "maintainer" },
        assignees: [
          { id: "14", name: "Reviewer", username: "reviewer", state: "active" },
        ],
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/8",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "9",
        remoteId: "709",
        title: "Created and assigned review",
        author: { username: "reviewer" },
        assignees: [
          { id: "14", name: "Reviewer", username: "reviewer", state: "active" },
        ],
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/9",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "10",
        remoteId: "710",
        title: "Someone else's review",
        author: { username: "maintainer" },
        assignees: [],
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/10",
      },
      {
        ...structuredClone(mergeRequest),
        iid: "11",
        remoteId: "711",
        title: "Assigned merged review",
        state: "merged",
        author: { username: "maintainer" },
        assignees: [
          { id: "14", name: "Reviewer", username: "reviewer", state: "active" },
        ],
        webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/11",
      },
    );
    const list = vi.spyOn(platform, "listGitLabMergeRequestPage");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await userEvent.click(
      await screen.findByLabelText("Filter merge requests"),
    );
    expect(
      screen.getByRole("group", { name: "Responsibility filters" }),
    ).toBeVisible();
    expect(
      screen.getByRole("group", { name: "Status filters" }),
    ).toBeVisible();
    expect(
      screen.getByRole("checkbox", { name: "Created by me" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Assigned to me" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "All merge requests" }),
    ).not.toBeChecked();
    expect(screen.getByText("Assigned review")).toBeVisible();
    expect(screen.getByText("Created and assigned review")).toBeVisible();
    expect(screen.queryByText("Someone else's review")).toBeNull();
    expect(screen.queryByText("Assigned merged review")).toBeNull();
    expect(
      list.mock.calls.some(([, query]) => query.scope === "created_by_me"),
    ).toBe(true);
    expect(
      list.mock.calls.some(([, query]) => query.scope === "assigned_to_me"),
    ).toBe(true);

    await userEvent.click(screen.getByRole("checkbox", { name: "Merged" }));
    expect(await screen.findByText("Assigned merged review")).toBeVisible();
  });

  it("makes all merge requests exclusive and persists the scope selection", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "708",
      title: "Someone else's review",
      author: { username: "maintainer" },
      assignees: [],
      webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/8",
    });
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await userEvent.click(
      await screen.findByLabelText("Filter merge requests"),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "All merge requests" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Created by me" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Assigned to me" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "All merge requests" }),
    ).toBeChecked();
    expect(await screen.findByText("Someone else's review")).toBeVisible();
    expect(
      localStorage.getItem("miaogit.gitlab.visible-merge-request-scopes"),
    ).toBe('["all"]');
  });

  it("shows GitLab metadata, people, pipeline, and freshness in inbox rows", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0] = {
      ...platform.gitlabMergeRequests[0],
      labels: [
        {
          id: "1",
          name: "priority::high",
          color: "#d73a4a",
        },
      ],
      assignees: [
        { id: "14", name: "Reviewer", username: "reviewer", state: "active" },
      ],
      reviewers: [
        {
          id: "15",
          name: "Maintainer",
          username: "maintainer",
          state: "active",
          reviewState: "requested_changes",
          reviewRequestedAt: "2026-08-22T00:30:00Z",
        },
      ],
      userNotesCount: 4,
    };
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const title = await screen.findByText("Add local large-MR review");
    const row = title.closest("button");
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent("feature/gitlab → main");
    expect(row).toHaveTextContent("priority::high");
    expect(row).toHaveTextContent("Success");
    expect(row).toHaveTextContent("4");
    expect(within(row as HTMLElement).getByText("R")).toBeVisible();
    expect(await screen.findByText("Changes requested")).toHaveClass(
      "text-red-700",
    );
    expect(within(row as HTMLElement).getByText("M")).toBeVisible();
  });

  it("sections the combined filters, colors statuses, and dismisses the panel", async () => {
    const platform = configuredPlatform();
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const trigger = await screen.findByLabelText(
      "Filter merge requests",
    );
    const details = trigger.closest("details");
    await userEvent.click(trigger);
    expect(details).toHaveAttribute("open");
    const menu = screen.getByRole("group", { name: "Merge request filters" });
    expect(
      within(menu).getByRole("group", { name: "Responsibility filters" }),
    ).toBeVisible();
    expect(
      within(menu).getByRole("group", { name: "Status filters" }),
    ).toBeVisible();
    expect(within(menu).getByText("Open")).toHaveClass("text-emerald-700");
    expect(within(menu).getByText("Draft")).toHaveClass("text-amber-700");
    expect(within(menu).getByText("Merged")).toHaveClass("text-violet-700");
    expect(within(menu).getByText("Closed")).toHaveClass("text-red-700");

    fireEvent.pointerDown(document.body);
    expect(details).not.toHaveAttribute("open");
    await userEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(details).not.toHaveAttribute("open");
  });

  it("removes GitLab draft prefixes from the detail title", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests = [
      {
        ...structuredClone(mergeRequest),
        title: "Draft: WIP: Add durable runtime",
        draft: true,
      },
    ];
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Add durable runtime" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Merge request state: Draft")).toBeVisible();
  });

  it("shows commit and discussion counts as circular tab badges", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].userNotesCount = 5;
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const commitsTab = await screen.findByRole("tab", { name: /Commits/ });
    const discussionsTab = screen.getByRole("tab", { name: /Discussions/ });
    expect(within(commitsTab).getByText("1")).toHaveClass("rounded-full");
    expect(within(discussionsTab).getByText("5")).toHaveClass("rounded-full");
  });

  it("adds and removes previously merged context commits through GitLab", async () => {
    const platform = configuredPlatform();
    const update = vi.spyOn(platform, "updateGitLabContextCommits");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: /Commits/ }));
    const sha = "c".repeat(40);
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Context commit SHAs" }),
      sha,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add context" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("gitlab-1", "42", "7", [sha], true),
    );
    expect(
      await screen.findByRole("heading", { name: "Previously merged context" }),
    ).toBeVisible();
    expect(screen.getByText("cccccccc")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith(
        "gitlab-1",
        "42",
        "7",
        [sha],
        false,
      ),
    );
    expect(screen.getByText("No additional context commits.")).toBeVisible();
  });

  it("reconciles the list badge when fresh detail has a newer state", async () => {
    const platform = configuredPlatform();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "merged", "closed"]),
    );
    vi.spyOn(platform, "getGitLabMergeRequest").mockResolvedValue({
      ...structuredClone(mergeRequest),
      state: "merged",
      detailedMergeStatus: "not_open",
      updatedAt: "2026-08-26T08:31:00Z",
    });
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(
      await screen.findByLabelText("Merge request state: Merged"),
    ).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Open")).toBeNull();
  });

  it("reloads only the SQLite cache after a background metadata sync", async () => {
    const platform = configuredPlatform();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "merged", "closed"]),
    );
    const cached = vi.spyOn(platform, "listCachedGitLabMergeRequests");
    const remote = vi.spyOn(platform, "listGitLabMergeRequests");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByLabelText("Merge request state: Open");
    await waitFor(() => expect(platform.gitlabListeners).toHaveLength(1));
    cached.mockClear();
    remote.mockClear();

    platform.gitlabMergeRequests[0] = {
      ...platform.gitlabMergeRequests[0],
      state: "merged",
      detailedMergeStatus: "not_open",
      updatedAt: "2026-08-26T08:31:00Z",
    };
    await act(async () =>
      platform.gitlabListeners[0]({
        unreadCount: 0,
        items: [structuredClone(platform.gitlabMergeRequests[0])],
        events: [],
      }),
    );

    expect(
      await screen.findByLabelText("Merge request state: Merged"),
    ).toBeVisible();
    expect(cached).toHaveBeenCalledWith("gitlab-1");
    expect(remote).not.toHaveBeenCalled();
  });

  it("searches the SQLite-backed MR list by number, title, and project", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "19",
      remoteId: "719",
      projectPath: "team/desktop",
      title: "Cache GitLab notification updates",
      webUrl: "https://gitlab.example.test/team/desktop/-/merge_requests/19",
    });
    const cached = vi.spyOn(platform, "listCachedGitLabMergeRequests");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const search = await screen.findByLabelText("Search merge requests");
    const list = screen.getByRole("complementary", { name: "Merge requests" });
    await waitFor(() => expect(cached).toHaveBeenCalledWith("gitlab-1"));

    await userEvent.type(search, "!19");
    expect(
      within(list).getByText("Cache GitLab notification updates"),
    ).toBeVisible();
    expect(within(list).queryByText("Add local large-MR review")).toBeNull();

    await userEvent.clear(search);
    await userEvent.type(search, "notification updates");
    expect(
      within(list).getByText("Cache GitLab notification updates"),
    ).toBeVisible();

    await userEvent.clear(search);
    await userEvent.type(search, "team/desktop");
    expect(
      within(list).getByText("Cache GitLab notification updates"),
    ).toBeVisible();
  });

  it("sends documented token filters to the merge-request list API", async () => {
    const platform = configuredPlatform();
    const list = vi.spyOn(platform, "listGitLabMergeRequestPage");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const search = await screen.findByLabelText("Search merge requests");
    await userEvent.type(
      search,
      'author:reviewer label:"priority::high" runtime',
    );
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        "gitlab-1",
        expect.objectContaining({
          search: "runtime",
          authorUsername: "reviewer",
          labels: ["priority::high"],
        }),
      ),
    );
  });

  it("opens a pasted merge-request reference through the resolver", async () => {
    const platform = configuredPlatform();
    const resolve = vi.spyOn(platform, "resolveGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const search = await screen.findByLabelText("Search merge requests");
    await userEvent.type(search, "team/project!7{enter}");
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith("gitlab-1", "team/project!7"),
    );
  });

  it("routes an intercepted historical GitLab diff into the local Changes view", async () => {
    const platform = configuredPlatform();
    const resolve = vi.spyOn(platform, "resolveGitLabMergeRequest");
    const getDiff = vi.spyOn(platform, "getGitLabDiff");
    const handled = vi.fn();
    const routeRequest = {
      requestId: "route-1",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs?diff_id=44&start_sha=abc#file`,
      versionId: "44",
    };
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel
          routeRequest={routeRequest}
          onRouteHandled={handled}
        />
      </PlatformProvider>,
    );

    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(connection.id, routeRequest.url),
    );
    await waitFor(() =>
      expect(getDiff).toHaveBeenCalledWith(
        connection.id,
        mergeRequest.projectId,
        mergeRequest.iid,
        { mode: "version", versionId: "44" },
      ),
    );
    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({ request: routeRequest, ok: true }),
    );
    expect(screen.getByRole("tab", { name: /^Changes/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toHaveClass("gitlab-local-workspace", "fixed", "inset-3");
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).not.toHaveClass("relative");
  });

  it("opens the routed diff before auxiliary GitLab metadata finishes", async () => {
    const platform = configuredPlatform();
    let rejectCommits!: (reason: Error) => void;
    vi.spyOn(platform, "getGitLabMergeRequest").mockRejectedValueOnce(
      new Error("temporary detail network error"),
    );
    vi.spyOn(platform, "getGitLabApprovalState").mockRejectedValueOnce(
      new Error("temporary approval network error"),
    );
    vi.spyOn(platform, "listGitLabCommits").mockImplementationOnce(
      () => new Promise((_, reject) => { rejectCommits = reject; }),
    );
    vi.spyOn(platform, "listGitLabDiffVersions").mockRejectedValueOnce(
      new Error("temporary versions network error"),
    );
    const diff = vi.spyOn(platform, "getGitLabDiff");
    const handled = vi.fn();
    const request = {
      requestId: "metadata-failure-route",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel routeRequest={request} onRouteHandled={handled} />
      </PlatformProvider>,
    );

    await waitFor(() => expect(diff).toHaveBeenCalledWith(
      connection.id,
      mergeRequest.projectId,
      mergeRequest.iid,
      { mode: "target" },
    ));
    await waitFor(() => expect(handled).toHaveBeenCalledWith({
      request,
      ok: true,
    }));
    expect(screen.getByRole("dialog", { name: "Expanded side-by-side diff" })).toBeVisible();
    await act(async () => rejectCommits(new Error("temporary commits network error")));
    expect(handled).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Expanded side-by-side diff" })).toBeVisible();
  });

  it("keeps a routed merged MR pinned when cached and live lists omit it during diff loading", async () => {
    const platform = configuredPlatform();
    const target: GitLabMergeRequest = {
      ...structuredClone(mergeRequest),
      projectId: "84",
      projectPath: "private/dispatcher",
      iid: "2075",
      remoteId: "207500",
      title: "Merged MR outside the current list page",
      state: "merged",
      webUrl: "https://gitlab.example.test/private/dispatcher/-/merge_requests/2075",
    };
    const fixtureDiff = await platform.getGitLabDiff();
    let finishDiff!: (diff: typeof fixtureDiff) => void;
    const pendingDiff = new Promise<typeof fixtureDiff>((done) => { finishDiff = done; });
    const getDiff = vi.spyOn(platform, "getGitLabDiff").mockImplementation(() => pendingDiff);
    const cached = vi.spyOn(platform, "listCachedGitLabMergeRequests");
    vi.spyOn(platform, "resolveGitLabMergeRequest").mockResolvedValue(target);
    const handled = vi.fn();
    const layout = { listVisible: true, localDiffVisible: false, listWidth: 320 };
    const view = render(<PlatformProvider platform={platform}><GitLabPanel webLayout={layout} onRouteHandled={handled} /></PlatformProvider>);
    await waitFor(() => expect(cached).toHaveBeenCalled());
    await screen.findByRole("button", { name: /Add local large-MR review/ });
    const cachedBeforeRoute = cached.mock.calls.length;
    const request = { requestId: "merged-outside-list", connectionId: connection.id, pageId: "main", url: `${target.webUrl}/diffs` };
    view.rerender(<PlatformProvider platform={platform}><GitLabPanel webLayout={{ ...layout, localDiffVisible: true }} routeRequest={request} onRouteHandled={handled} /></PlatformProvider>);
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith(connection.id, target.projectId, target.iid, { mode: "target" }));
    // Adding the merged state starts a cache/live refresh. Both lists contain
    // only the original unrelated first row, never the directly routed MR.
    await waitFor(() => expect(cached.mock.calls.length).toBeGreaterThan(cachedBeforeRoute));
    view.rerender(<PlatformProvider platform={platform}><GitLabPanel webLayout={{ ...layout, localDiffVisible: true }} connectionRevision={1} routeRequest={request} onRouteHandled={handled} /></PlatformProvider>);
    await waitFor(() => expect(cached.mock.calls.length).toBeGreaterThan(cachedBeforeRoute + 1));
    expect(within(screen.getByRole("main")).getByText(target.title)).toBeVisible();
    expect(screen.queryByText("Opening local changes…")).not.toBeInTheDocument();
    await act(async () => { finishDiff(fixtureDiff); await pendingDiff; });
    await waitFor(() => expect(handled).toHaveBeenCalledWith({ request, ok: true }));
    expect(handled).toHaveBeenCalledOnce();
    expect(getDiff).toHaveBeenCalledOnce();
    expect(within(screen.getByRole("main")).getByText(target.title)).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Expanded side-by-side diff" })).toBeVisible();
  });

  it("re-expands a collapsed diff when a new GitLab route is intercepted", async () => {
    const platform = configuredPlatform();
    const handled = vi.fn();
    const view = render(
      <PlatformProvider platform={platform}>
        <GitLabPanel onRouteHandled={handled} />
      </PlatformProvider>,
    );

    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await screen.findByRole("dialog", { name: "Expanded side-by-side diff" });
    await userEvent.click(
      screen.getByRole("button", { name: "Close expanded diff" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeNull();

    const routeRequest = {
      requestId: "route-after-collapse",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    view.rerender(
      <PlatformProvider platform={platform}>
        <GitLabPanel
          routeRequest={routeRequest}
          onRouteHandled={handled}
        />
      </PlatformProvider>,
    );

    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({ request: routeRequest, ok: true }),
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
  });

  it("loads an MR, computes its diff through the typed platform, and watches its project", async () => {
    const platform = configuredPlatform();
    const diff = vi.spyOn(platform, "getGitLabDiff");
    const watch = vi.spyOn(platform, "setGitLabProjectWatch");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Add local large-MR review" }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await waitFor(() => expect(diff).toHaveBeenCalled());
    expect((await screen.findAllByText("src/main.ts"))[0]).toBeVisible();
    expect(screen.getByText(/local Git/)).toBeVisible();
    expect(screen.getByText("Side by side")).toBeVisible();

    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    const fileBrowserResizer = screen.getByRole("separator", {
      name: "Resize file browser",
    });
    const diffWorkspace = fileBrowserResizer.parentElement!;
    diffWorkspace.getBoundingClientRect = vi.fn(
      () =>
        ({
          left: 100,
          right: 1_100,
          top: 0,
          bottom: 700,
          width: 1_000,
          height: 700,
          x: 100,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    const resizePointerEvent = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, "pointerId", { value: 41 });
      return event;
    };
    fireEvent(
      fileBrowserResizer,
      resizePointerEvent("pointerdown", 340),
    );
    fireEvent(
      fileBrowserResizer,
      resizePointerEvent("pointermove", 460),
    );
    fireEvent(fileBrowserResizer, resizePointerEvent("pointerup", 460));
    expect(diffWorkspace.style.gridTemplateColumns).toContain("360px");
    expect(
      localStorage.getItem("miaogit.gitlab.diff-file-browser-width"),
    ).toBe("360");
    fireEvent.keyDown(fileBrowserResizer, { key: "ArrowRight" });
    expect(diffWorkspace.style.gridTemplateColumns).toContain("384px");
    expect(fileBrowserResizer).toHaveAttribute("aria-valuenow", "384");
    await userEvent.click(
      screen.getByRole("button", { name: "Comment on new line 1" }),
    );
    expect(screen.getAllByText("+1").at(-1)).toBeVisible();
    expect(screen.getByLabelText("Inline comment")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Close expanded diff" }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Watch project" }),
    );
    await waitFor(() =>
      expect(watch).toHaveBeenCalledWith("gitlab-1", "42", "team/miaogit", true),
    );
    expect(
      await screen.findByRole("button", { name: "Watching" }),
    ).toBeVisible();
  });

  it("searches diff content with Ctrl/Cmd+F without closing the diff on Escape", async () => {
    const platform = configuredPlatform();
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Expanded side-by-side diff",
    });

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const search = screen.getByRole("search", { name: "Find in diff" });
    const input = within(search).getByLabelText("Find text in diff");
    expect(input).toHaveFocus();
    await userEvent.type(input, "old");
    await waitFor(() => expect(within(search).getByText("1/1")).toBeVisible());
    await waitFor(() =>
      expect(
        document.querySelector("mark[data-diff-find-current='true']"),
      ).toHaveTextContent("old"),
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("search", { name: "Find in diff" })).toBeNull();
    expect(dialog).toBeVisible();

    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(screen.getByRole("search", { name: "Find in diff" })).toBeVisible();
  });

  it("previews binary image changes from exact local Git objects", async () => {
    const platform = configuredPlatform();
    vi.spyOn(platform, "getGitLabDiff").mockResolvedValue({
      source: "local_git",
      completeness: "complete",
      refs: {
        baseSha: "a".repeat(40),
        startSha: "a".repeat(40),
        headSha: "b".repeat(40),
      },
      selection: { mode: "target" },
      commentable: true,
      files: [
        {
          oldPath: "assets/preview.png",
          newPath: "assets/preview.png",
          changeKind: "modified",
          additions: null,
          deletions: null,
          binary: true,
          tooLarge: false,
          patch: "",
        },
      ],
    });
    const blob = vi.spyOn(platform, "getGitLabDiffFileBlob");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));

    expect(
      await screen.findByRole("img", {
        name: "old version of assets/preview.png",
      }),
    ).toHaveAttribute("src", expect.stringMatching(/^data:image\/png;base64,/));
    expect(
      screen.getByRole("img", {
        name: "new version of assets/preview.png",
      }),
    ).toBeVisible();
    await waitFor(() => expect(blob).toHaveBeenCalledTimes(2));
  });

  it("lists merge request commits and opens a selected commit-only diff", async () => {
    const platform = configuredPlatform();
    const create = vi.spyOn(platform, "createGitLabComment");
    const list = vi.spyOn(platform, "listGitLabCommits");
    const diff = vi.spyOn(platform, "getGitLabDiff");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Commits 1" }));
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith("gitlab-1", "42", "7"),
    );
    expect(screen.getByText("Improve GitLab review")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Copy commit bbbbbbbb" }),
    ).toBeVisible();

    await userEvent.click(screen.getByText("Improve GitLab review"));
    await waitFor(() =>
      expect(diff).toHaveBeenLastCalledWith("gitlab-1", "42", "7", {
        mode: "commit",
        commitSha: "b".repeat(40),
      }),
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    expect(
      screen.getByText("Selected commit · comments enabled"),
    ).toBeVisible();
    await userEvent.click(await screen.findByRole("button", { name: "Comment on new line 1" }));
    await userEvent.type(screen.getByLabelText("Inline comment"), "@review");
    await screen.findByRole("option", { name: "@reviewer Review User" });
    await userEvent.keyboard("{Enter}");
    await userEvent.type(screen.getByLabelText("Inline comment"), "Feedback on this commit.");
    await userEvent.click(screen.getByRole("button", { name: "Add comment now" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      commitSha: "b".repeat(40),
      body: "@reviewer Feedback on this commit.",
      position: expect.objectContaining({ base_sha: "a".repeat(40), start_sha: "a".repeat(40), head_sha: "b".repeat(40), new_line: 1 }),
    })));
  });

  it("switches between target accumulation and a selected commit diff", async () => {
    const platform = configuredPlatform();
    const diff = vi.spyOn(platform, "getGitLabDiff");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));

    await userEvent.selectOptions(
      await screen.findByLabelText("Diff revision"),
      "b".repeat(40),
    );
    await waitFor(() =>
      expect(diff).toHaveBeenLastCalledWith("gitlab-1", "42", "7", {
        mode: "target",
        commitSha: "b".repeat(40),
      }),
    );
    await userEvent.selectOptions(
      screen.getByLabelText("Diff comparison mode"),
      "commit",
    );
    await waitFor(() =>
      expect(diff).toHaveBeenLastCalledWith("gitlab-1", "42", "7", {
        mode: "commit",
        commitSha: "b".repeat(40),
      }),
    );
  });

  it("refreshes a historical review to the latest diff and reloads file content while preserving display preferences", async () => {
    const platform = configuredPlatform();
    const snapshot = await platform.getGitLabDiff();
    const load = vi.spyOn(platform, "getGitLabDiff").mockImplementation(async (_connection, _project, _iid, selection) => ({
      ...structuredClone(snapshot), selection: selection ?? { mode: "target" },
    }));
    const patch = vi.spyOn(platform, "getGitLabDiffFilePatch");
    const versions = vi.spyOn(platform, "listGitLabDiffVersions");
    const commits = vi.spyOn(platform, "listGitLabCommits");
    const discussions = vi.spyOn(platform, "listGitLabDiscussions");
    const changedUrl = vi.fn();
    const request = { requestId: "refresh-history", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs?diff_id=44`, versionId: "44" };
    render(<PlatformProvider platform={platform}><GitLabPanel routeRequest={request} webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} onLocalDiffUrlChange={changedUrl} /></PlatformProvider>);
    await screen.findByRole("button", { name: "Refresh diff" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Diff view mode" }), "unified");
    await userEvent.click(screen.getByLabelText("Ignore whitespace changes"));
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(connection.id, "42", "7", { mode: "version", versionId: "44", ignoreWhitespace: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh diff" })).toBeEnabled());
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "c".repeat(40);
    fresh.selection = { mode: "target", ignoreWhitespace: true };
    fresh.files[0].patch = null;
    fresh.files.push({ ...snapshot.files[0], oldPath: "src/latest.ts", newPath: "src/latest.ts", patch: "@@ -1 +1 @@\n-before\n+latest-file" });
    load.mockResolvedValueOnce(fresh);
    patch.mockResolvedValue("@@ -1 +1 @@\n-old\n+refreshed-content");
    const previousVersions = versions.mock.calls.length;
    const previousCommits = commits.mock.calls.length;
    const previousDiscussions = discussions.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Diff for src/main.ts" })).toHaveTextContent("refreshed-content"));
    expect(screen.getByRole("region", { name: "Diff for src/latest.ts" })).toBeVisible();
    expect(load).toHaveBeenLastCalledWith(connection.id, "42", "7", { mode: "target", ignoreWhitespace: true });
    expect(patch).toHaveBeenCalledWith(connection.id, "42", "7", "src/main.ts", "src/main.ts", 3, { mode: "target", ignoreWhitespace: true });
    expect(screen.getByRole("combobox", { name: "Diff revision" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Diff view mode" })).toHaveValue("unified");
    expect(screen.getByLabelText("Ignore whitespace changes")).toBeChecked();
    expect(changedUrl).toHaveBeenLastCalledWith(connection.id, `${mergeRequest.webUrl}/diffs`);
    expect(versions.mock.calls.length).toBeGreaterThan(previousVersions);
    expect(commits.mock.calls.length).toBeGreaterThan(previousCommits);
    expect(discussions.mock.calls.length).toBeGreaterThan(previousDiscussions);
  });

  it("refreshes with Cmd/Ctrl+R, ignores repeated requests, and retains the review after a failed refresh", async () => {
    const platform = configuredPlatform();
    const snapshot = await platform.getGitLabDiff();
    const load = vi.spyOn(platform, "getGitLabDiff");
    const request = { requestId: "refresh-retry", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs` };
    render(<PlatformProvider platform={platform}><GitLabPanel routeRequest={request} webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} /></PlatformProvider>);
    const refresh = await screen.findByRole("button", { name: "Refresh diff" });
    await waitFor(() => expect(refresh).toBeEnabled());
    let reject!: (reason: Error) => void;
    load.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const key = new KeyboardEvent("keydown", { key: "r", metaKey: true, cancelable: true });
    fireEvent(window, key);
    expect(key.defaultPrevented).toBe(true);
    fireEvent.keyDown(window, { key: "r", metaKey: true, repeat: true });
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    expect(load).toHaveBeenCalledTimes(2);
    expect(refresh).toBeDisabled();
    expect(screen.getByRole("region", { name: "Diff for src/main.ts" })).toBeVisible();
    await act(async () => reject(new Error("Refresh connection failed")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Refresh connection failed");
    expect(screen.getByRole("region", { name: "Diff for src/main.ts" })).toBeVisible();
    expect(refresh).toBeEnabled();
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "d".repeat(40);
    fresh.files[0].patch = "@@ -1 +1 @@\n-old\n+retry-succeeded";
    load.mockResolvedValueOnce(fresh);
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    await waitFor(() => expect(screen.getByRole("region", { name: "Diff for src/main.ts" })).toHaveTextContent("retry-succeeded"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("ignores an old refresh result after a different MR is opened", async () => {
    const platform = configuredPlatform();
    const snapshot = await platform.getGitLabDiff();
    const other = { ...structuredClone(mergeRequest), iid: "8", title: "Another review", webUrl: mergeRequest.webUrl.replace(/7$/, "8") };
    platform.gitlabMergeRequests.push(other);
    vi.spyOn(platform, "resolveGitLabMergeRequest").mockImplementation(async (_id, url) => url.includes("/8/") ? other : mergeRequest);
    const load = vi.spyOn(platform, "getGitLabDiff");
    const request = { requestId: "refresh-old", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs` };
    const layout = { listVisible: false, localDiffVisible: true, listWidth: 0 };
    const view = render(<PlatformProvider platform={platform}><GitLabPanel routeRequest={request} webLayout={layout} /></PlatformProvider>);
    await screen.findByRole("button", { name: "Refresh diff" });
    let finish!: (value: typeof snapshot) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    const next = structuredClone(snapshot);
    next.files[0].oldPath = next.files[0].newPath = "src/other.ts";
    next.files[0].patch = "@@ -1 +1 @@\n-old\n+another-review";
    load.mockResolvedValueOnce(next);
    const nextRequest = { ...request, requestId: "refresh-new", url: `${other.webUrl}/diffs` };
    view.rerender(<PlatformProvider platform={platform}><GitLabPanel routeRequest={nextRequest} webLayout={layout} /></PlatformProvider>);
    await screen.findByRole("region", { name: "Diff for src/other.ts" });
    await act(async () => finish(snapshot));
    expect(screen.getByRole("region", { name: "Diff for src/other.ts" })).toHaveTextContent("another-review");
    expect(screen.queryByRole("region", { name: "Diff for src/main.ts" })).not.toBeInTheDocument();
  });

  it("recomputes the local diff when whitespace changes are ignored", async () => {
    const platform = configuredPlatform();
    const diff = vi.spyOn(platform, "getGitLabDiff");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByLabelText("Ignore whitespace changes"),
    );
    await waitFor(() =>
      expect(diff).toHaveBeenLastCalledWith("gitlab-1", "42", "7", {
        mode: "target",
        ignoreWhitespace: true,
      }),
    );
  });

  it("navigates, filters, collapses, and switches the changed-file browser", async () => {
    const platform = configuredPlatform();
    const exactDiff = await platform.getGitLabDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    exactDiff.files.push({
      oldPath: "src/second.ts",
      newPath: "src/second.ts",
      changeKind: "modified",
      additions: 1,
      deletions: 1,
      binary: false,
      tooLarge: false,
      patch: "@@ -1 +1 @@\n-old second\n+new second",
    });
    vi.spyOn(platform, "getGitLabDiff").mockResolvedValue(exactDiff);
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Next changed file" }),
    );
    expect(screen.getByText("2/2")).toBeVisible();
    expect(screen.getAllByTitle("src/second.ts").length).toBeGreaterThan(0);

    await userEvent.click(
      screen.getByRole("button", { name: "Hide file contents" }),
    );
    expect(screen.getByText("File contents collapsed.")).toBeVisible();
    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => expect(screen.getByText("1/2")).toBeVisible());

    await userEvent.click(screen.getByRole("button", { name: "list" }));
    expect(screen.getByRole("button", { name: "list" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.selectOptions(
      screen.getByLabelText("Filter files by change"),
      "added",
    );
    expect(
      screen.getByText("No changed files match this filter."),
    ).toBeVisible();
  });

  it("opens a GitLab-style inline editor at the selected row and publishes the exact position", async () => {
    const platform = configuredPlatform();
    const create = vi.spyOn(platform, "createGitLabComment");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 1" }),
    );
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Please keep this behavior.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Preview comment" }),
    );
    expect(screen.getByText("Please keep this behavior.")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Add comment now" }),
    );

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          body: "Please keep this behavior.",
          position: expect.objectContaining({
            new_line: 1,
            old_line: 1,
            old_path: "src/main.ts",
            new_path: "src/main.ts",
            head_sha: "b".repeat(40),
          }),
        }),
      ),
    );
    expect(
      await screen.findByRole("region", { name: "Discussion on new line 1" }),
    ).toHaveTextContent("Please keep this behavior.");
  });

  it("keeps both rename paths so unchanged lines publish both GitLab coordinates", async () => {
    const platform = configuredPlatform();
    const exactDiff = await platform.getGitLabDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    exactDiff.files[0] = {
      oldPath: "views/bff_dispatcher.py",
      newPath: "views/bff/dispatcher.py",
      changeKind: "renamed",
      additions: 1,
      deletions: 1,
      binary: false,
      tooLarge: false,
    };
    vi.spyOn(platform, "getGitLabDiff").mockResolvedValue(exactDiff);
    const patch = vi
      .spyOn(platform, "getGitLabDiffFilePatch")
      .mockResolvedValue(
        "@@ -90,3 +96,3 @@\n unchanged one\n unchanged two\n unchanged three",
      );
    const create = vi.spyOn(platform, "createGitLabComment");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 98" }),
    );
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Comment on renamed context.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add comment now" }),
    );

    expect(patch).toHaveBeenCalledWith(
      "gitlab-1",
      "42",
      "7",
      "views/bff_dispatcher.py",
      "views/bff/dispatcher.py",
      3,
      { mode: "target" },
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          position: expect.objectContaining({
            old_line: 92,
            new_line: 98,
            old_path: "views/bff_dispatcher.py",
            new_path: "views/bff/dispatcher.py",
          }),
        }),
      ),
    );
  });

  it("publishes removed-side multi-line comments with an exact GitLab line range", async () => {
    const platform = configuredPlatform();
    const exactDiff = await platform.getGitLabDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    exactDiff.files[0].patch =
      "@@ -1,2 +1,2 @@\n-old one\n-old two\n+new one\n+new two";
    vi.spyOn(platform, "getGitLabDiff").mockResolvedValue(exactDiff);
    const create = vi.spyOn(platform, "createGitLabComment");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on old line 1" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Comment on old line 2" }),
      { shiftKey: true },
    );
    expect(screen.getByText("−1 to −2")).toBeVisible();
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Please keep these removed lines.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add comment now" }),
    );

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          position: expect.objectContaining({
            old_line: 2,
            old_path: "src/main.ts",
            new_path: "src/main.ts",
            line_range: {
              start: { type: "old", old_line: 1 },
              end: { type: "old", old_line: 2 },
            },
          }),
        }),
      ),
    );
  });

  it("loads existing positioned GitLab discussions into the local diff", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = [
      {
        id: "discussion-existing",
        individualNote: false,
        notes: [
          {
            id: 41,
            body: "This comment already exists in GitLab.",
            author: { name: "Alice Reviewer" },
            position: {
              new_path: "src/main.ts",
              old_path: "src/main.ts",
              new_line: 1,
            },
          },
        ],
      },
    ];
    const list = vi.spyOn(platform, "listGitLabDiscussions");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));

    await waitFor(() =>
      expect(list).toHaveBeenCalledWith("gitlab-1", "42", "7"),
    );
    const thread = await screen.findByRole("region", {
      name: "Discussion on new line 1",
    });
    expect(thread).toHaveTextContent("Alice Reviewer");
    expect(thread).toHaveTextContent("This comment already exists in GitLab.");
  });

  it("shows the complete inline comment failure without truncating it", async () => {
    const platform = configuredPlatform();
    const fullError =
      'DeepSeek Harness runtime error: GitLab token lacks the required permission (403): {"message":"The authenticated user cannot create this discussion on the protected merge request"}';
    vi.spyOn(platform, "createGitLabComment").mockRejectedValue(
      new Error(fullError),
    );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 1" }),
    );
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Please keep this behavior.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add comment now" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(fullError);
    expect(alert.querySelector(".truncate")).toBeNull();
    expect(alert.querySelector(".whitespace-pre-wrap")).not.toBeNull();
  });

  it("confirms merge-request operations and refreshes the displayed state", async () => {
    const platform = configuredPlatform();
    const operate = vi.spyOn(platform, "operateGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    expect(screen.getByText("Pipeline Success")).toBeVisible();
    expect(screen.getByText("Ready to merge")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Rebase" }));
    expect(
      screen.getByRole("dialog", { name: "Rebase source branch" }),
    ).toBeVisible();
    await userEvent.click(screen.getByLabelText("Skip creating a CI pipeline"));
    await userEvent.click(screen.getByRole("button", { name: "Start rebase" }));

    await waitFor(() =>
      expect(operate).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: "gitlab-1",
          projectId: "42",
          mergeRequestIid: "7",
          operation: "rebase",
          skipCi: true,
        }),
      ),
    );
    expect(await screen.findByText("Rebase queued in GitLab.")).toBeVisible();
  });

  it("requires the exact reference before permanently deleting an MR", async () => {
    const platform = configuredPlatform();
    const remove = vi.spyOn(platform, "deleteGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByText("Administrative actions"));
    const actions = screen
      .getByText("Administrative actions")
      .closest("details");
    expect(actions).not.toBeNull();
    await userEvent.click(
      within(actions as HTMLElement).getByRole("button", { name: "Delete" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Delete merge request permanently?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Delete permanently",
    });
    expect(confirm).toBeDisabled();
    await userEvent.type(
      within(dialog).getByLabelText("Merge request deletion confirmation"),
      "team/miaogit!7",
    );
    await userEvent.click(confirm);

    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith("gitlab-1", "42", "7"),
    );
    expect(await screen.findByText("Select a merge request.")).toBeVisible();
  });

  it("shows canonical lifecycle, task, vote, and rebase metadata", async () => {
    const platform = configuredPlatform();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "closed"]),
    );
    Object.assign(platform.gitlabMergeRequests[0], {
      state: "closed",
      closedAt: "2026-08-30T02:30:00Z",
      closedBy: {
        id: "14",
        name: "Maintainer User",
        username: "maintainer",
        state: "active",
      },
      taskCompletionStatus: { count: 4, completed_count: 3 },
      upvotes: 5,
      downvotes: 1,
      divergedCommitsCount: 2,
      mergeError: "Rebase failed. Please rebase locally",
    });
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await screen.findByRole("heading", { name: "Add local large-MR review" });
    expect(screen.getByText(/Closed by/)).toHaveTextContent("Maintainer User");
    expect(screen.getByText("3 of 4 completed")).toBeVisible();
    expect(screen.getByText("👍 5")).toBeVisible();
    expect(screen.getByText("👎 1")).toBeVisible();
    expect(screen.getByText("2 commits behind target.")).toBeVisible();
    expect(
      screen.getByText("Rebase failed. Please rebase locally"),
    ).toBeVisible();
  });

  it("replaces Approve with GitLab approval state and supports revoking it", async () => {
    const platform = configuredPlatform();
    const operate = vi.spyOn(platform, "operateGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("dialog", { name: "Approve merge request" }),
      ).getByRole("button", { name: "Approve" }),
    );

    await waitFor(() =>
      expect(operate).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "approve" }),
      ),
    );
    expect(await screen.findByText("Approved by you")).toBeVisible();
    expect(
      within(screen.getByLabelText("Approved by")).getByText("Review User"),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Revoke approval" }),
    );
    await userEvent.click(
      within(screen.getByRole("dialog", { name: "Revoke approval" })).getByRole(
        "button",
        { name: "Revoke approval" },
      ),
    );
    await waitFor(() =>
      expect(operate).toHaveBeenLastCalledWith(
        expect.objectContaining({ operation: "unapprove" }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Approve" }),
    ).toBeVisible();
  });

  it("manages merge-request approval rules only when GitLab exposes them", async () => {
    const platform = configuredPlatform();
    platform.gitlabUsers = platform.gitlabUsers.map((user) => ({
      ...user,
      avatarUrl: null,
    }));
    platform.gitlabApprovalState.rulesSupported = true;
    platform.gitlabApprovalState.rules = [
      {
        id: "91",
        name: "Maintainer review",
        rule_type: "regular",
        approvals_required: 1,
        users: [structuredClone(platform.gitlabUsers[0])],
        groups: [],
      },
    ];
    const create = vi.spyOn(platform, "createGitLabApprovalRule");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByText("Approval rules (1)"));
    await userEvent.click(screen.getByRole("button", { name: "Add rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add approval rule" });
    await userEvent.type(within(dialog).getByLabelText("Rule name"), "QA review");
    await userEvent.clear(
      within(dialog).getByLabelText("Required approvals"),
    );
    await userEvent.type(
      within(dialog).getByLabelText("Required approvals"),
      "2",
    );
    await waitFor(() =>
      expect(platform.listGitLabProjectUsers).toBeDefined(),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save rule" }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        connectionId: "gitlab-1",
        projectId: "42",
        mergeRequestIid: "7",
        ruleId: undefined,
        name: "QA review",
        approvalsRequired: 2,
        userIds: [],
        groupIds: [],
        removeHiddenGroups: false,
      }),
    );
    expect(await screen.findByText(/Approval rules \(2\)/)).toBeVisible();
  });

  it("lists project users and updates merge request assignees", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].author = { username: "reviewer" };
    platform.gitlabMergeRequests[0].assignees = [
      structuredClone(platform.gitlabUsers[0]),
    ];
    const listUsers = vi.spyOn(platform, "listGitLabProjectUsers");
    const getAvatar = vi.spyOn(platform, "getGitLabUserAvatar");
    const assign = vi.spyOn(platform, "assignGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const panel = await screen.findByRole("region", {
      name: "Merge request assignees",
    });
    expect(within(panel).getByText("Review User")).toBeVisible();
    await waitFor(() =>
      expect(getAvatar).toHaveBeenCalledWith(
        "gitlab-1",
        "https://gitlab.example.test/avatar/deo.png",
      ),
    );
    await waitFor(() =>
      expect(panel.querySelector("img")).toHaveAttribute(
        "src",
        "data:image/png;base64,dGVzdA==",
      ),
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "Assign" }),
    );

    const dialog = screen.getByRole("dialog", { name: "Assign merge request" });
    await waitFor(() =>
      expect(listUsers).toHaveBeenCalledWith("gitlab-1", "42", ""),
    );
    expect(
      within(dialog).getByRole("checkbox", { name: /Review User/ }),
    ).toBeChecked();
    await userEvent.type(
      within(dialog).getByLabelText("Search project members"),
      "周",
    );
    await waitFor(() =>
      expect(listUsers).toHaveBeenLastCalledWith("gitlab-1", "42", "周"),
    );
    await userEvent.click(
      within(dialog).getByRole("checkbox", { name: /周熠真/ }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save assignees" }),
    );

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith({
        connectionId: "gitlab-1",
        projectId: "42",
        mergeRequestIid: "7",
        assigneeIds: ["2", "14"],
      }),
    );
    expect(
      within(
        await screen.findByRole("region", { name: "Merge request assignees" }),
      ).getByText("周熠真"),
    ).toBeVisible();
    expect(
      await screen.findByText("Assignees updated in GitLab."),
    ).toBeVisible();
  });

  it("uses initials when a GitLab avatar cannot be loaded", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].author = { username: "reviewer" };
    platform.gitlabMergeRequests[0].assignees = [
      {
        ...structuredClone(platform.gitlabUsers[0]),
        avatarUrl: "https://gitlab.example.test/avatar/broken.png",
      },
    ];
    vi.spyOn(platform, "getGitLabUserAvatar").mockRejectedValue(
      new Error("avatar unavailable"),
    );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const panel = await screen.findByRole("region", {
      name: "Merge request assignees",
    });
    expect(await within(panel).findByText("RU")).toBeVisible();
    expect(panel.querySelector("img")).toBeNull();
  });

  it("automatically dismisses a successful merge-request operation notice", async () => {
    const platform = configuredPlatform();
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      fireEvent.click(
        within(
          screen.getByRole("dialog", { name: "Approve merge request" }),
        ).getByRole("button", { name: "Approve" }),
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByText("Approval published to GitLab.")).toBeVisible();
      act(() => vi.advanceTimersByTime(5_000));
      expect(screen.queryByText("Approval published to GitLab.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves and reopens GitLab discussions from the local overview flow", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = [
      {
        id: "thread-1",
        individualNote: false,
        notes: [
          {
            id: 44,
            body: "Please fix this.",
            author: { name: "Reviewer" },
            resolvable: true,
            resolved: false,
          },
        ],
      },
    ];
    const resolve = vi.spyOn(platform, "resolveGitLabDiscussion");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));
    expect(screen.getByText("Please fix this.")).toBeVisible();
    await userEvent.click(
      await screen.findByRole("button", { name: "Resolve thread" }),
    );
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(
        "gitlab-1",
        "42",
        "7",
        "thread-1",
        true,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Reopen thread" }),
    ).toBeVisible();
    expect(screen.queryByText("Please fix this.")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Expand resolved thread by Reviewer",
      }),
    );
    expect(screen.getByText("Please fix this.")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Collapse resolved thread by Reviewer",
      }),
    );
    expect(screen.queryByText("Please fix this.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reopen thread" }));
    await waitFor(() =>
      expect(resolve).toHaveBeenLastCalledWith(
        "gitlab-1",
        "42",
        "7",
        "thread-1",
        false,
      ),
    );
    expect(await screen.findByText("Please fix this.")).toBeVisible();
  });

  it("summarizes resolved discussion replies until the thread is expanded", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = [
      {
        id: "resolved-thread",
        individualNote: false,
        notes: [
          {
            id: 51,
            body: "Original review feedback.",
            author: { name: "Reviewer" },
            resolvable: true,
            resolved: true,
          },
          {
            id: 52,
            body: "Updated in the latest revision.",
            author: { name: "Author" },
            resolvable: true,
            resolved: true,
          },
          {
            id: 53,
            body: "Confirmed, thank you.",
            author: { name: "Reviewer" },
            resolvable: true,
            resolved: true,
          },
        ],
      },
    ];
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));

    const expand = await screen.findByRole("button", {
      name: "Expand resolved thread by Reviewer",
    });
    expect(expand).toHaveTextContent("2 replies · Last reply by Reviewer");
    expect(screen.queryByText("Original review feedback.")).toBeNull();
    expect(screen.queryByText("Confirmed, thank you.")).toBeNull();

    await userEvent.click(expand);
    expect(screen.getByText("Original review feedback.")).toBeVisible();
    expect(screen.getByText("Confirmed, thank you.")).toBeVisible();
  });

  it("renders GitLab system notes as activity without thread actions or raw HTML", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = [
      {
        id: "system-1",
        individualNote: true,
        notes: [
          {
            id: 88,
            system: true,
            body: "added 1 commit<ul><li><code>bbbbbbbb</code> - Improve review</li></ul>",
            author: { name: "GitLab" },
          },
        ],
      },
    ];
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));
    expect(await screen.findByText("Activity")).toBeVisible();
    expect(screen.getByText(/bbbbbbbb/)).toBeVisible();
    expect(screen.queryByText(/<ul>/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });

  it("filters, groups, and anchors the complete overview activity timeline", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = [
      {
        id: "commit-event",
        individualNote: true,
        notes: [
          {
            id: 88,
            system: true,
            body: "added 1 commit: Improve review",
            created_at: "2026-08-29T09:00:00Z",
            author: { name: "GitLab" },
          },
        ],
      },
      {
        id: "history-event",
        individualNote: true,
        notes: [
          {
            id: 89,
            system: true,
            body: "closed the merge request",
            created_at: "2026-08-28T09:00:00Z",
            author: { name: "Alice" },
          },
        ],
      },
      {
        id: "open-thread",
        individualNote: false,
        notes: [
          {
            id: 90,
            body: "Please add a regression test",
            created_at: "2026-08-29T10:00:00Z",
            author: { name: "Reviewer" },
            resolvable: true,
            resolved: false,
          },
        ],
      },
    ];
    const rendered = render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    const activity = screen.getByRole("region", { name: "Recent activity" });
    expect(
      within(activity).getByText("Improve review", { exact: false }),
    ).toBeVisible();
    expect(
      within(activity).getByText("closed the merge request"),
    ).toBeVisible();
    expect(rendered.container.querySelector("#note-90")).not.toBeNull();

    await userEvent.click(
      within(activity).getByRole("button", { name: "Commits" }),
    );
    expect(
      within(activity).getByText("Improve review", { exact: false }),
    ).toBeVisible();
    expect(within(activity).queryByText("closed the merge request")).toBeNull();
    expect(localStorage.getItem("miaogit.gitlab.activity-filter")).toBe(
      "commits",
    );

    await userEvent.click(
      within(activity).getByRole("button", { name: "Unresolved" }),
    );
    expect(
      within(activity).getByText("Please add a regression test"),
    ).toBeVisible();
    expect(
      within(activity).queryByText("Improve review", { exact: false }),
    ).toBeNull();
    expect(
      within(activity).getByRole("button", {
        name: "Copy link to activity 90",
      }),
    ).toBeVisible();
  });

  it("shows and cancels GitLab auto-merge state", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].detailedMergeStatus =
      "discussions_not_resolved";
    const operate = vi.spyOn(platform, "operateGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(
      screen.getByRole("button", { name: "Set to auto-merge" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("dialog", { name: "Set to auto-merge" }),
      ).getByRole("button", { name: "Set to auto-merge" }),
    );
    await waitFor(() =>
      expect(operate).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "auto_merge",
          removeSourceBranch: true,
        }),
      ),
    );
    expect(await screen.findByText("Auto-merge is active")).toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Cancel auto-merge" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("dialog", { name: "Cancel auto-merge" }),
      ).getByRole("button", { name: "Cancel auto-merge" }),
    );
    await waitFor(() =>
      expect(operate).toHaveBeenLastCalledWith(
        expect.objectContaining({ operation: "cancel_auto_merge" }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Set to auto-merge" }),
    ).toBeVisible();
  });

  it("shows an auto-merge failure in its dialog and dismisses it automatically", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].detailedMergeStatus =
      "discussions_not_resolved";
    vi.spyOn(platform, "operateGitLabMergeRequest").mockRejectedValueOnce(
      new Error(
        'GitLab request failed (422): {"message":"Branch cannot be merged"}',
      ),
    );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(
      screen.getByRole("button", { name: "Set to auto-merge" }),
    );

    vi.useFakeTimers();
    try {
      const dialog = screen.getByRole("dialog", { name: "Set to auto-merge" });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Set to auto-merge" }),
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        'GitLab request failed (422): {"message":"Branch cannot be merged"}',
      );
      expect(
        within(dialog).getByRole("button", {
          name: "Dismiss Set to auto-merge error",
        }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Dismiss GitLab error" }),
      ).toBeNull();

      act(() => vi.advanceTimersByTime(5_000));
      expect(within(dialog).queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes an overview comment through the durable comment boundary", async () => {
    const platform = configuredPlatform();
    const create = vi.spyOn(platform, "createGitLabComment");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.type(
      screen.getByPlaceholderText("Write a review comment…"),
      "Please add a regression test.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Publish to GitLab" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: "gitlab-1",
          projectId: "42",
          mergeRequestIid: "7",
          body: "Please add a regression test.",
        }),
      ),
    );
  });

  it("uploads a protected GitLab attachment and inserts returned Markdown", async () => {
    const platform = configuredPlatform();
    const upload = vi.spyOn(platform, "uploadGitLabAttachment");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("button", { name: "Attach" }));
    await waitFor(() => expect(upload).toHaveBeenCalledWith("gitlab-1", "42"));
    expect(screen.getByPlaceholderText("Write a review comment…")).toHaveValue(
      "[fixture.txt](/uploads/fixture.txt)",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "/ Quick actions" }),
    );
    expect(screen.getByText(/Documented GitLab quick actions/)).toBeVisible();
  });

  it("updates description task-list items through the authoritative MR API", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests[0].description =
      "Checklist\n\n- [ ] Verify the packaged app\n- [x] Run unit tests";
    const update = vi.spyOn(platform, "updateGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const task = await screen.findByRole("checkbox", {
      name: "Verify the packaged app",
    });
    expect(task).not.toBeChecked();
    await userEvent.click(task);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: "gitlab-1",
          projectId: "42",
          mergeRequestIid: "7",
          description: expect.stringContaining("- [x] Verify the packaged app"),
        }),
      ),
    );
  });

  it("autocompletes issue references from GitLab in overview comments", async () => {
    const platform = configuredPlatform();
    const search = vi.spyOn(platform, "searchGitLabReferences");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    const composer = await screen.findByRole("textbox", {
      name: "Add an overview comment",
    });
    await userEvent.type(composer, "Relates to #parity");
    expect(
      await screen.findByRole("listbox", {
        name: "GitLab reference suggestions",
      }),
    ).toBeVisible();
    await waitFor(() =>
      expect(search).toHaveBeenCalledWith("gitlab-1", "42", "issue", "parity"),
    );
    await userEvent.click(
      screen.getByRole("option", { name: "#12 parity issue" }),
    );
    expect(composer).toHaveValue("Relates to #12 ");
  });

  it("adds and completes the current merge request GitLab to-do", async () => {
    const platform = configuredPlatform();
    const update = vi.spyOn(platform, "updateGitLabTodo");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add to-do" }),
    );
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("gitlab-1", "42", "7", "add"),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Mark to-do done" }),
    );
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith("gitlab-1", "42", "7", "done"),
    );
  });

  it("loads each exact local file once and reuses the in-memory visual patch", async () => {
    const platform = configuredPlatform();
    vi.spyOn(platform, "getGitLabDiff").mockResolvedValue({
      source: "local_git",
      completeness: "complete",
      refs: {
        baseSha: "a".repeat(40),
        startSha: "a".repeat(40),
        headSha: "b".repeat(40),
      },
      selection: { mode: "target" },
      commentable: true,
      files: [
        {
          oldPath: "src/first.ts",
          newPath: "src/first.ts",
          changeKind: "modified",
          binary: false,
          tooLarge: false,
        },
        {
          oldPath: "src/second.ts",
          newPath: "src/second.ts",
          changeKind: "modified",
          binary: false,
          tooLarge: false,
        },
      ],
    });
    const patch = vi
      .spyOn(platform, "getGitLabDiffFilePatch")
      .mockImplementation(
        async (_connection, _project, _iid, path) =>
          `@@ -1 +1 @@\n-old ${path}\n+new ${path}`,
      );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByTitle("src/second.ts"));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByTitle("src/first.ts"));
    await userEvent.click(screen.getByTitle("src/second.ts"));
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it("widens the local patch when a hunk context control is used", async () => {
    const platform = configuredPlatform();
    const patch = vi
      .spyOn(platform, "getGitLabDiffFilePatch")
      .mockResolvedValue(
        "@@ -1,4 +1,4 @@\n expanded context only\n context\n-old\n+new",
      );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Show 20 lines after this hunk",
      }),
    );

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "gitlab-1",
        "42",
        "7",
        "src/main.ts",
        "src/main.ts",
        23,
        { mode: "target" },
      ),
    );
    expect(
      (await screen.findAllByText("expanded context only"))[0],
    ).toBeVisible();
  });

  it("saves and tests a new self-hosted connection without exposing its token", async () => {
    const platform = new FakePlatform();
    const save = vi.spyOn(platform, "saveGitLabConnection");
    const test = vi.spyOn(platform, "testGitLabConnection");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add connection" }),
    );
    await userEvent.clear(screen.getByLabelText("GitLab address"));
    await userEvent.type(
      screen.getByLabelText("GitLab address"),
      "https://gitlab.example.test",
    );
    await userEvent.type(screen.getByLabelText("Access token"), "glpat-secret");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and test" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "https://gitlab.example.test",
          token: "glpat-secret",
        }),
      ),
    );
    await waitFor(() => expect(test).toHaveBeenCalled());
    expect(screen.queryByDisplayValue("glpat-secret")).not.toBeInTheDocument();
  });

  it("returns to MiaoGit automatically after GitLab web login succeeds", async () => {
    const platform = new FakePlatform();
    const save = vi.spyOn(platform, "saveGitLabConnection");
    const startWebLogin = vi.spyOn(platform, "startGitLabWebLogin");
    const test = vi.spyOn(platform, "testGitLabConnection");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add connection" }),
    );
    await userEvent.clear(screen.getByLabelText("GitLab address"));
    await userEvent.type(
      screen.getByLabelText("GitLab address"),
      "https://gitlab.example.test",
    );
    await userEvent.click(screen.getByRole("radio", { name: /Web login/ }));
    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /Local diffs fetch repository objects with your system SSH/,
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/separate token connection with read_repository access/),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Open GitLab sign-in" }),
    );

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "https://gitlab.example.test",
          useWebSession: true,
        }),
      ),
    );
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty("token");
    expect(startWebLogin).toHaveBeenCalledWith("gitlab-1");
    await waitFor(() => expect(test).toHaveBeenCalledWith("gitlab-1"));
    expect(
      screen.queryByRole("dialog", { name: "GitLab connection" }),
    ).not.toBeInTheDocument();
  });

  it("guides an expired web session to sign-in without showing the raw API error", async () => {
    const platform = new FakePlatform();
    const webConnection = {
      ...structuredClone(connection),
      hasToken: false,
    };
    platform.gitlabConnections = [webConnection];
    vi.spyOn(platform, "listGitLabMergeRequestPage").mockRejectedValue(
      new Error("GitLab web session expired; sign in to continue"),
    );
    const onWebLoginRequired = vi.fn();
    const onOpenWebUrl = vi.fn();
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel
          onWebLoginRequired={onWebLoginRequired}
          onOpenWebUrl={onOpenWebUrl}
        />
      </PlatformProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Sign in to GitLab" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onWebLoginRequired).toHaveBeenCalledWith(webConnection);

    await userEvent.click(screen.getByRole("button", { name: "Open sign-in" }));
    expect(onOpenWebUrl).toHaveBeenCalledWith(
      webConnection.id,
      webConnection.baseUrl,
    );
  });

  it("creates a merge request from an existing GitLab branch", async () => {
    const platform = configuredPlatform();
    const create = vi.spyOn(platform, "createGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("button", { name: "New MR" }));
    const dialog = screen.getByRole("form", { name: "Create merge request" });
    await userEvent.type(
      within(dialog).getByLabelText("Source branch"),
      "feature/new-review",
    );
    await userEvent.type(
      within(dialog).getByLabelText("Title"),
      "Create from MiaoGit",
    );
    await userEvent.click(within(dialog).getByLabelText("Start as draft"));
    await waitFor(() => expect(platform.listGitLabBranches).toBeDefined());
    await userEvent.selectOptions(within(dialog).getByLabelText("Assignees"), [
      "14",
    ]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create merge request" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: "gitlab-1",
          projectId: "42",
          sourceBranch: "feature/new-review",
          targetBranch: "main",
          title: "Create from MiaoGit",
          draft: true,
          assigneeIds: ["14"],
          removeSourceBranch: true,
        }),
      ),
    );
    expect(
      await screen.findByText("Merge request created in GitLab."),
    ).toBeVisible();
  });

  it("creates a pipeline with variables and typed inputs", async () => {
    const platform = configuredPlatform();
    const create = vi.spyOn(platform, "createGitLabPipeline");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Run pipeline" }),
    );
    const dialog = screen.getByRole("form", { name: "Run pipeline" });
    await userEvent.type(
      within(dialog).getByLabelText(/Variables/),
      "DEPLOY_ENV=staging",
    );
    fireEvent.change(within(dialog).getByLabelText(/Pipeline inputs/), {
      target: { value: '{"smoke":true}' },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Run pipeline" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        connectionId: "gitlab-1",
        projectId: "42",
        ref: "feature/gitlab",
        variables: [{ key: "DEPLOY_ENV", value: "staging" }],
        inputs: { smoke: true },
      }),
    );
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("bulk edits metadata with an exact per-item result", async () => {
    const platform = configuredPlatform();
    platform.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "708",
      title: "Second review",
    });
    const update = vi.spyOn(platform, "updateGitLabMergeRequest");
    const operate = vi.spyOn(platform, "operateGitLabMergeRequest");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("button", { name: "Select" }));
    await userEvent.click(screen.getByLabelText("Select team/miaogit!7"));
    await userEvent.click(screen.getByLabelText("Select team/miaogit!8"));
    await userEvent.click(
      screen.getByRole("button", { name: "Edit metadata" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Bulk edit merge requests",
    });
    await userEvent.type(
      within(dialog).getByLabelText("Add labels"),
      "verified",
    );
    await userEvent.selectOptions(
      within(dialog).getByLabelText("Lifecycle"),
      "close",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Apply to 2" }),
    );
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(operate).toHaveBeenCalledTimes(2));
    expect(within(dialog).getAllByText("success")).toHaveLength(2);
  });

  it("runs permitted pipeline actions and refreshes the local status", async () => {
    const platform = configuredPlatform();
    vi.spyOn(platform, "listGitLabPipelines").mockResolvedValue({
      items: [
        {
          id: "91",
          sha: "b".repeat(40),
          ref: "feature/gitlab",
          status: "failed",
          webUrl: "https://gitlab.example.test/pipelines/91",
        },
      ],
      pageInfo: {
        page: 1,
        perPage: 50,
        total: 1,
        totalPages: 1,
        nextPage: null,
        previousPage: null,
      },
    } as GitLabPipelinePage);
    const action = vi.spyOn(platform, "actOnGitLabPipeline");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({
        connectionId: "gitlab-1",
        projectId: "42",
        targetId: "91",
        action: "retry",
      }),
    );
    expect(
      await screen.findByText("Pipeline retry requested in GitLab."),
    ).toBeVisible();
  });

  it("polls a canceling pipeline until GitLab reports its terminal status", async () => {
    const platform = configuredPlatform();
    const runningPipeline = {
      id: "91",
      sha: "b".repeat(40),
      ref: "feature/gitlab",
      status: "running",
      webUrl: "https://gitlab.example.test/pipelines/91",
    };
    const list = vi
      .spyOn(platform, "listGitLabPipelines")
      .mockResolvedValueOnce({
        items: [runningPipeline],
        pageInfo: {
          page: 1,
          perPage: 50,
          total: 1,
          totalPages: 1,
          nextPage: null,
          previousPage: null,
        },
      } as GitLabPipelinePage)
      .mockResolvedValue({
        items: [{ ...runningPipeline, status: "canceled" }],
        pageInfo: {
          page: 1,
          perPage: 50,
          total: 1,
          totalPages: 1,
          nextPage: null,
          previousPage: null,
        },
      } as GitLabPipelinePage);
    vi.spyOn(platform, "actOnGitLabPipeline").mockResolvedValue(
      runningPipeline,
    );
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Canceling")).toBeVisible();
    await waitFor(() => expect(screen.getByText("Canceled")).toBeVisible(), {
      timeout: 4_000,
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("loads coverage and unit-test report summaries only when a pipeline expands", async () => {
    const platform = configuredPlatform();
    vi.spyOn(platform, "listGitLabPipelines").mockResolvedValue({
      items: [
        {
          id: "91",
          iid: "12",
          projectId: "42",
          sha: "b".repeat(40),
          ref: "feature/gitlab",
          status: "success",
          webUrl: "https://gitlab.example.test/pipelines/91",
        },
      ],
      pageInfo: { page: 1, perPage: 50, total: 1, totalPages: 1 },
    } as GitLabPipelinePage);
    const report = vi.spyOn(platform, "getGitLabPipelineReport");
    vi.spyOn(platform, "listGitLabPipelineJobs").mockResolvedValue({
      items: [
        {
          id: "101",
          name: "lint",
          stage: "verify",
          status: "success",
          webUrl: "https://gitlab.example.test/jobs/101",
          artifacts: [{ file_type: "codequality", filename: "gl-code-quality-report.json" }],
        },
        {
          id: "102",
          name: "unit",
          stage: "verify",
          status: "failed",
          webUrl: "https://gitlab.example.test/jobs/102",
          artifacts: [{ file_type: "sast", filename: "gl-sast-report.json" }],
        },
        {
          id: "103",
          name: "package",
          stage: "build",
          status: "pending",
          webUrl: "https://gitlab.example.test/jobs/103",
        },
      ],
      pageInfo: { page: 1, perPage: 100, total: 3, totalPages: 1 },
    });
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
    expect(report).not.toHaveBeenCalled();

    await userEvent.click(
      await screen.findByRole("button", { name: /Pipeline #12/ }),
    );
    await waitFor(() =>
      expect(report).toHaveBeenCalledWith("gitlab-1", "42", "91"),
    );
    const summary = await screen.findByRole("region", {
      name: "Pipeline 12 report",
    });
    expect(within(summary).getByText("87.5%")).toBeVisible();
    expect(within(summary).getByText("42")).toBeVisible();
    expect(within(summary).getByText("40")).toBeVisible();
    expect(within(summary).getByText("1")).toBeVisible();
    const verifyStage = screen.getByRole("region", { name: "verify stage" });
    expect(within(verifyStage).getByText("2")).toBeVisible();
    expect(within(verifyStage).getByText("lint")).toBeVisible();
    expect(within(verifyStage).getByText("unit")).toBeVisible();
    const buildStage = screen.getByRole("region", { name: "build stage" });
    expect(within(buildStage).getByText("1")).toBeVisible();
    expect(within(buildStage).getByText("package")).toBeVisible();
    const artifactReports = screen.getByRole("region", {
      name: "Pipeline report artifacts",
    });
    expect(within(artifactReports).getByText("Code quality")).toBeVisible();
    expect(within(artifactReports).getByText("SAST")).toBeVisible();
  });

  it("resolves every open resolvable discussion sequentially", async () => {
    const platform = configuredPlatform();
    platform.gitlabDiscussions = ["one", "two"].map((id) => ({
      id,
      individualNote: false,
      notes: [
        {
          id,
          body: id,
          author: { name: "Reviewer" },
          resolvable: true,
          resolved: false,
        },
      ],
    }));
    const resolve = vi.spyOn(platform, "resolveGitLabDiscussion");
    render(
      <PlatformProvider platform={platform}>
        <GitLabPanel />
      </PlatformProvider>,
    );
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Resolve all" }),
    );
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(resolve.mock.calls.map((call) => call[3])).toEqual(["one", "two"]);
    expect(resolve.mock.calls.every((call) => call[4] === true)).toBe(true);
  });
});

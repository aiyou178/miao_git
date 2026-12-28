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

import { FakeReviewClient } from "../support/fakeReviewClient";
import type {
  Connection,
  ReviewRequest,
  ReviewPipelinePage,
} from "../../features/review/types";
import {
  ReviewPanel,
  parseReviewDate,
} from "../../features/review/ReviewPanel";

const connection: Connection = {
  id: "gitlab-1",
  displayName: "Engineering Review",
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

const mergeRequest: ReviewRequest = {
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

function configuredClient() {
  const client = new FakeReviewClient();
  client.gitlabConnections = [structuredClone(connection)];
  client.gitlabMergeRequests = [structuredClone(mergeRequest)];
  return client;
}

describe("ReviewPanel", () => {
  it("opens before the first patch and preserves an editor when background files and statistics finish", async () => {
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewComment");
    const snapshot = await client.getReviewDiff();
    snapshot.statsPending = true;
    snapshot.files[0].patch = null;
    snapshot.files[0].additions = snapshot.files[0].deletions = null;
    snapshot.files.push({ ...snapshot.files[0], oldPath: "src/other.ts", newPath: "src/other.ts" });
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    let firstReady!: (patch: string) => void;
    let otherReady!: (patch: string) => void;
    let statsReady!: (files: typeof snapshot.files) => void;
    const first = new Promise<string>(resolve => { firstReady = resolve; });
    const other = new Promise<string>(resolve => { otherReady = resolve; });
    vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(
      (_site, _repo, _iid, path) => path === "src/main.ts" ? first : other,
    );
    vi.spyOn(client, "getReviewDiffStatistics").mockReturnValue(
      new Promise(resolve => { statsReady = resolve; }),
    );
    const handled = vi.fn();
    const request = { requestId: "progressive", connectionId: connection.id, pageId: "main",
      url: `${mergeRequest.webUrl}/diffs` };
    render(<ReviewPanel routeRequest={request} onRouteHandled={handled}
      webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} />);
    const firstFile = await screen.findByRole("region", { name: "Diff for src/main.ts" });
    expect(firstFile).toBeVisible();
    expect(handled).toHaveBeenCalledWith({ request, ok: true });
    expect(within(firstFile).queryByRole("button", { name: "Comment on new line 1" })).toBeNull();
    await act(async () => { firstReady("@@ -1 +1 @@\n-before\n+first ready"); });
    await userEvent.click(await within(firstFile).findByRole("button", { name: "Comment on new line 1" }));
    const input = screen.getByLabelText("Inline comment");
    await userEvent.type(input, "Keep ");
    expect(input).toHaveFocus();
    await act(async () => {
      otherReady("@@ -1 +1 @@\n-before\n+other ready");
      statsReady(snapshot.files.map(file => ({ ...file, additions: 1, deletions: 1 })));
    });
    expect(screen.getByLabelText("Inline comment")).toBe(input);
    expect(input).toHaveFocus();
    await userEvent.type(input, "this");
    expect(input).toHaveValue("Keep this");
    expect(create).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    localStorage.clear();
    window.getSelection()?.removeAllRanges();
  });

  it("refreshes automatically discovered connections and keeps an in-flight routed diff selected", async () => {
    const client = configuredClient();
    const detected: Connection = {
      ...connection,
      id: "detected-gitlab",
      displayName: "Detected Review",
      baseUrl: "https://gitlab.second.test/company",
      apiBaseUrl: "https://gitlab.second.test/company/api/v4/",
      normalizedOrigin: "https://gitlab.second.test",
    };
    const detectedMr = {
      ...mergeRequest,
      connectionId: detected.id,
      title: "Detected-site diff",
      webUrl: `${detected.baseUrl}/team/miaogit/-/merge_requests/7`,
    };
    const list = vi.spyOn(client, "listReviewConnections");
    const handled = vi.fn();
    const view = render(<ReviewPanel onRouteHandled={handled} />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    const initialLists = list.mock.calls.length;
    client.gitlabConnections.push(detected);
    client.gitlabMergeRequests.push(detectedMr);
    const request = {
      requestId: "new-discovered-site",
      browserConnectionId: connection.id,
      connectionId: detected.id,
      pageId: "main",
      url: `${detectedMr.webUrl}/diffs`,
    };
    view.rerender(
      <ReviewPanel
        preferredConnection={detected}
        connectionRevision={1}
        routeRequest={request}
        onRouteHandled={handled}
      />,
    );
    await waitFor(() =>
      expect(list.mock.calls.length).toBeGreaterThan(initialLists),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Review connection" }),
      ).toHaveValue(detected.id),
    );
    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({ request, ok: true }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: detectedMr.title }),
    ).toBeVisible();
  });

  it.each([
    "success-before-diff",
    "success-after-diff",
    "failure-after-diff",
  ] as const)("ignores a previous connection's late list result (%s)", async (order) => {
    const client = configuredClient();
    const detected: Connection = {
      ...connection,
      id: "detected-gitlab",
      displayName: "Detected Review",
      baseUrl: "https://gitlab.second.test/company",
      apiBaseUrl: "https://gitlab.second.test/company/api/v4/",
      normalizedOrigin: "https://gitlab.second.test",
    };
    const detectedMr = {
      ...mergeRequest,
      connectionId: detected.id,
      title: "Detected-site diff",
      webUrl: `${detected.baseUrl}/team/miaogit/-/merge_requests/7`,
    };
    const oldPage = await client.listReviewMergeRequestPage(connection.id, {});
    oldPage.items[0].title = "Late previous-connection item";
    let finishList!: (value: typeof oldPage) => void;
    let failList!: (reason: Error) => void;
    const pendingList = new Promise<typeof oldPage>((resolve, reject) => {
      finishList = resolve;
      failList = reject;
    });
    const fixtureDiff = await client.getReviewDiff();
    let finishDiff!: (value: typeof fixtureDiff) => void;
    const pendingDiff = new Promise<typeof fixtureDiff>((resolve) => {
      finishDiff = resolve;
    });
    const getDiff = vi.spyOn(client, "getReviewDiff").mockReturnValue(pendingDiff);
    const page = client.listReviewMergeRequestPage.bind(client);
    let delayOldList = false;
    let pendingRequests = 0;
    vi.spyOn(client, "listReviewMergeRequestPage").mockImplementation((id, query) => {
      if (delayOldList && id === connection.id) {
        pendingRequests += 1;
        return pendingList;
      }
      return page(id, query);
    });
    const handled = vi.fn();
    const view = render(<ReviewPanel onRouteHandled={handled} />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled(),
    );
    delayOldList = true;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(pendingRequests).toBeGreaterThan(0));

    client.gitlabConnections.push(detected);
    client.gitlabMergeRequests.push(detectedMr);
    const request = {
      requestId: "discovered-during-list-refresh",
      connectionId: detected.id,
      pageId: "main",
      url: `${detectedMr.webUrl}/diffs`,
    };
    view.rerender(
      <ReviewPanel preferredConnection={detected} connectionRevision={1}
        routeRequest={request} onRouteHandled={handled} />,
    );
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith(
      detected.id, detectedMr.projectId, detectedMr.iid, { mode: "target" },
    ));
    const completeDiff = async () => {
      await act(async () => { finishDiff(fixtureDiff); });
      await screen.findByRole("dialog", { name: "Expanded side-by-side diff" });
    };
    if (order !== "success-before-diff") await completeDiff();
    await act(async () => {
      if (order === "failure-after-diff") failList(new Error("previous site unavailable"));
      else finishList(oldPage);
    });
    if (order === "success-before-diff") await completeDiff();

    expect(screen.getByRole("combobox", { name: "Review connection" })).toHaveValue(detected.id);
    expect(screen.getByRole("heading", { name: detectedMr.title })).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Expanded side-by-side diff" })).toBeVisible();
    expect(screen.queryByText("Late previous-connection item")).not.toBeInTheDocument();
    expect(screen.queryByText("previous site unavailable")).not.toBeInTheDocument();
    expect(handled).toHaveBeenCalledExactlyOnceWith({ request, ok: true });
    expect(getDiff).toHaveBeenCalledOnce();
  });

  it("clears a previous MR's network error when selecting another MR", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "800",
      title: "Another merge request",
    });
    vi.spyOn(client, "listReviewDiffVersions").mockRejectedValueOnce(
      new Error("network error: previous MR versions"),
    );
    render(<ReviewPanel />);
    expect(
      await screen.findByText("network error: previous MR versions"),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: /Another merge request/ }),
    );
    expect(
      await screen.findByRole("heading", { name: "Another merge request" }),
    ).toBeVisible();
    expect(
      screen.queryByText("network error: previous MR versions"),
    ).not.toBeInTheDocument();
  });

  it("ignores a previous MR's network failure arriving after switching MRs", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "800",
      title: "Another merge request",
    });
    let rejectVersions!: (reason: Error) => void;
    const versions = vi
      .spyOn(client, "listReviewDiffVersions")
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectVersions = reject;
          }),
      );
    render(<ReviewPanel />);
    await waitFor(() => expect(versions).toHaveBeenCalled());
    await userEvent.click(
      screen.getByRole("button", { name: /Another merge request/ }),
    );
    await act(async () =>
      rejectVersions(new Error("network error: stale request")),
    );
    expect(
      screen.queryByText("network error: stale request"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Another merge request" }),
    ).toBeVisible();
  });

  it("restores UTC semantics for Review timestamps read from SQLite", () => {
    expect(parseReviewDate("2026-09-04 02:03:15.276").toISOString()).toBe(
      "2026-09-04T02:03:15.276Z",
    );
    expect(parseReviewDate("2026-09-04T10:03:15.276+08:00").toISOString()).toBe(
      "2026-09-04T02:03:15.276Z",
    );
  });

  it("shows color-coded Review states in the merge-request list", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests.push(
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
    render(<ReviewPanel />);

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

    await userEvent.click(screen.getByLabelText("Filter merge requests"));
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

  it("loads a merge-request author's uploaded avatar from Review's API field", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0].author = {
      id: "2",
      name: "Review User",
      username: "reviewer",
      avatar_url: "https://gitlab.example.test/uploads/avatar/deo.png",
    };
    const getAvatar = vi.spyOn(client, "getReviewUserAvatar");
    render(<ReviewPanel />);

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

  it("restores the last Review connection, merge request, tab, and list position", async () => {
    const client = configuredClient();
    const otherConnection: Connection = {
      ...structuredClone(connection),
      id: "gitlab-2",
      displayName: "Operations Review",
    };
    const otherMergeRequest: ReviewRequest = {
      ...structuredClone(mergeRequest),
      connectionId: otherConnection.id,
      projectId: "84",
      iid: "8",
      remoteId: "848",
      title: "Restore this review location",
      webUrl: "https://gitlab.example.test/ops/miaogit/-/merge_requests/8",
    };
    client.gitlabConnections.push(otherConnection);
    client.gitlabMergeRequests.push(otherMergeRequest);
    localStorage.setItem(
      "miaogit.gitlab.workspace-location.v1",
      JSON.stringify({
        connectionId: otherConnection.id,
        mergeRequestKey: "84:8",
        tab: "discussions",
        listScrollTop: 120,
      }),
    );

    render(<ReviewPanel />);

    expect(await screen.findByText(otherMergeRequest.title)).toBeVisible();
    expect(screen.getByLabelText("Review connection")).toHaveValue(
      otherConnection.id,
    );
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Discussions/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("complementary", { name: "Merge requests" }),
      ).toHaveProperty("scrollTop", 120),
    );
  });

  it("persists the selected status filter and keeps merged disabled by default", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests.push(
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
    const rendered = render(<ReviewPanel />);

    expect(
      await screen.findByLabelText("Merge request state: Open"),
    ).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Merged")).toBeNull();
    expect(screen.queryByLabelText("Merge request state: Closed")).toBeNull();
    await userEvent.click(screen.getByLabelText("Filter merge requests"));
    await userEvent.click(screen.getByRole("checkbox", { name: "Closed" }));
    expect(
      await screen.findByLabelText("Merge request state: Closed"),
    ).toBeVisible();

    rendered.unmount();
    render(<ReviewPanel />);
    expect(
      await screen.findByLabelText("Merge request state: Open"),
    ).toBeVisible();
    expect(screen.getByLabelText("Merge request state: Closed")).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Merged")).toBeNull();
  });

  it("combines created and assigned scopes before applying status filters", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests.push(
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
    const list = vi.spyOn(client, "listReviewMergeRequestPage");
    render(<ReviewPanel />);

    await userEvent.click(
      await screen.findByLabelText("Filter merge requests"),
    );
    expect(
      screen.getByRole("group", { name: "Responsibility filters" }),
    ).toBeVisible();
    expect(screen.getByRole("group", { name: "Status filters" })).toBeVisible();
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
    const client = configuredClient();
    client.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "708",
      title: "Someone else's review",
      author: { username: "maintainer" },
      assignees: [],
      webUrl: "https://gitlab.example.test/team/miaogit/-/merge_requests/8",
    });
    render(<ReviewPanel />);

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

  it("shows Review metadata, people, pipeline, and freshness in inbox rows", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0] = {
      ...client.gitlabMergeRequests[0],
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
    render(<ReviewPanel />);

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
    const client = configuredClient();
    render(<ReviewPanel />);

    const trigger = await screen.findByLabelText("Filter merge requests");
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

  it("removes Review draft prefixes from the detail title", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests = [
      {
        ...structuredClone(mergeRequest),
        title: "Draft: WIP: Add durable runtime",
        draft: true,
      },
    ];
    render(<ReviewPanel />);

    expect(
      await screen.findByRole("heading", { name: "Add durable runtime" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Merge request state: Draft")).toBeVisible();
  });

  it("shows commit and discussion counts as circular tab badges", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0].userNotesCount = 5;
    render(<ReviewPanel />);

    const commitsTab = await screen.findByRole("tab", { name: /Commits/ });
    const discussionsTab = screen.getByRole("tab", { name: /Discussions/ });
    expect(within(commitsTab).getByText("1")).toHaveClass("rounded-full");
    expect(within(discussionsTab).getByText("5")).toHaveClass("rounded-full");
  });

  it("adds and removes previously merged context commits through Review", async () => {
    const client = configuredClient();
    const update = vi.spyOn(client, "updateReviewContextCommits");
    render(<ReviewPanel />);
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
    const client = configuredClient();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "merged", "closed"]),
    );
    vi.spyOn(client, "getReviewMergeRequest").mockResolvedValue({
      ...structuredClone(mergeRequest),
      state: "merged",
      detailedMergeStatus: "not_open",
      updatedAt: "2026-08-26T08:31:00Z",
    });
    render(<ReviewPanel />);

    expect(
      await screen.findByLabelText("Merge request state: Merged"),
    ).toBeVisible();
    expect(screen.queryByLabelText("Merge request state: Open")).toBeNull();
  });

  it("reloads only the SQLite cache after a background metadata sync", async () => {
    const client = configuredClient();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "merged", "closed"]),
    );
    const cached = vi.spyOn(client, "listCachedReviewMergeRequests");
    const remote = vi.spyOn(client, "listReviewMergeRequests");
    render(<ReviewPanel />);
    await screen.findByLabelText("Merge request state: Open");
    await waitFor(() => expect(client.gitlabListeners).toHaveLength(1));
    cached.mockClear();
    remote.mockClear();

    client.gitlabMergeRequests[0] = {
      ...client.gitlabMergeRequests[0],
      state: "merged",
      detailedMergeStatus: "not_open",
      updatedAt: "2026-08-26T08:31:00Z",
    };
    await act(async () =>
      client.gitlabListeners[0]({
        unreadCount: 0,
        items: [structuredClone(client.gitlabMergeRequests[0])],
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
    const client = configuredClient();
    client.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "19",
      remoteId: "719",
      projectPath: "team/desktop",
      title: "Cache Review notification updates",
      webUrl: "https://gitlab.example.test/team/desktop/-/merge_requests/19",
    });
    const cached = vi.spyOn(client, "listCachedReviewMergeRequests");
    render(<ReviewPanel />);

    const search = await screen.findByLabelText("Search merge requests");
    const list = screen.getByRole("complementary", { name: "Merge requests" });
    await waitFor(() => expect(cached).toHaveBeenCalledWith("gitlab-1"));

    await userEvent.type(search, "!19");
    expect(
      within(list).getByText("Cache Review notification updates"),
    ).toBeVisible();
    expect(within(list).queryByText("Add local large-MR review")).toBeNull();

    await userEvent.clear(search);
    await userEvent.type(search, "notification updates");
    expect(
      within(list).getByText("Cache Review notification updates"),
    ).toBeVisible();

    await userEvent.clear(search);
    await userEvent.type(search, "team/desktop");
    expect(
      within(list).getByText("Cache Review notification updates"),
    ).toBeVisible();
  });

  it("sends documented token filters to the merge-request list API", async () => {
    const client = configuredClient();
    const list = vi.spyOn(client, "listReviewMergeRequestPage");
    render(<ReviewPanel />);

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
    const client = configuredClient();
    const resolve = vi.spyOn(client, "resolveReviewMergeRequest");
    render(<ReviewPanel />);

    const search = await screen.findByLabelText("Search merge requests");
    await userEvent.type(search, "team/project!7{enter}");
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith("gitlab-1", "team/project!7"),
    );
  });

  it("routes an intercepted historical Review diff into the local Changes view", async () => {
    const client = configuredClient();
    const resolve = vi.spyOn(client, "resolveReviewMergeRequest");
    const getDiff = vi.spyOn(client, "getReviewDiff");
    const handled = vi.fn();
    const routeRequest = {
      requestId: "route-1",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs?diff_id=44&start_sha=abc#file`,
      versionId: "44",
    };
    render(
      <ReviewPanel routeRequest={routeRequest} onRouteHandled={handled} />,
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
    ).toHaveClass(
      "gitlab-local-workspace",
      "fixed",
      "inset-x-3",
      "bottom-3",
      "top-shell-header",
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).not.toHaveClass("relative");
  });

  it("opens the routed diff before auxiliary Review metadata finishes", async () => {
    const client = configuredClient();
    let rejectCommits!: (reason: Error) => void;
    const detail = vi.spyOn(client, "getReviewMergeRequest").mockRejectedValueOnce(
      new Error("temporary detail network error"),
    );
    const approval = vi.spyOn(client, "getReviewApprovalState").mockRejectedValueOnce(
      new Error("temporary approval network error"),
    );
    vi.spyOn(client, "listReviewCommits").mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectCommits = reject;
        }),
    );
    vi.spyOn(client, "listReviewDiffVersions").mockRejectedValueOnce(
      new Error("temporary versions network error"),
    );
    const relationships = vi.spyOn(client, "getReviewMergeRequestRelationships");
    const time = vi.spyOn(client, "getReviewMergeRequestTimeStats");
    const trains = vi.spyOn(client, "listReviewMergeTrains");
    const todo = vi.spyOn(client, "getReviewTodoState");
    const diff = vi.spyOn(client, "getReviewDiff");
    const handled = vi.fn();
    const request = {
      requestId: "metadata-failure-route",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    render(<ReviewPanel routeRequest={request} onRouteHandled={handled} />);

    await waitFor(() =>
      expect(diff).toHaveBeenCalledWith(
        connection.id,
        mergeRequest.projectId,
        mergeRequest.iid,
        { mode: "target" },
      ),
    );
    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({
        request,
        ok: true,
      }),
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    for (const unused of [detail, approval, relationships, time, trains, todo]) expect(unused).not.toHaveBeenCalled();
    await act(async () =>
      rejectCommits(new Error("temporary commits network error")),
    );
    expect(handled).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
  });

  it("does not fetch review lists or counts for a diff-only website tab", async () => {
    const client = configuredClient();
    const pages = vi.spyOn(client, "listReviewMergeRequestPage");
    const lists = vi.spyOn(client, "listReviewMergeRequests");
    const request = { requestId: "diff-only-requests", connectionId: connection.id,
      pageId: "main", url: `${mergeRequest.webUrl}/diffs` };
    const props = { routeRequest: request, webLayout: { listVisible: false, localDiffVisible: true, listWidth: 0 } };
    const view = render(<ReviewPanel {...props} />);
    await screen.findByRole("region", { name: "Diff for src/main.ts" });
    expect(pages).not.toHaveBeenCalled();
    expect(lists).not.toHaveBeenCalled();
    view.rerender(<ReviewPanel {...props} webLayout={{ ...props.webLayout, listVisible: true, listWidth: 300 }} />);
    await waitFor(() => expect(pages).toHaveBeenCalled());
  });

  it("loads overview-only metadata only when opening Overview from a routed diff", async () => {
    const client = configuredClient();
    const detail = vi.spyOn(client, "getReviewMergeRequest");
    const relationships = vi.spyOn(client, "getReviewMergeRequestRelationships");
    const discussions = vi.spyOn(client, "listReviewDiscussions");
    render(<ReviewPanel routeRequest={{ requestId: "overview-on-demand", connectionId: connection.id,
      pageId: "main", url: `${mergeRequest.webUrl}/diffs` }} />);
    await screen.findByRole("dialog", { name: "Expanded side-by-side diff" });
    expect(detail).not.toHaveBeenCalled();
    expect(relationships).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Close expanded diff" }));
    await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
    await waitFor(() => expect(detail).toHaveBeenCalledTimes(1));
    expect(relationships).toHaveBeenCalledTimes(1);
    const calls = discussions.mock.calls.length;
    await userEvent.click(screen.getByRole("tab", { name: /^Changes/ }));
    expect(discussions).toHaveBeenCalledTimes(calls);
  });

  it.each(["success", "failure"])("reloads Overview after a diff refresh invalidates its pending request (%s)", async (outcome) => {
    const client = configuredClient();
    let finishOld!: (value: ReviewRequest) => void;
    let rejectOld!: (reason: Error) => void;
    const updated = { ...structuredClone(mergeRequest), title: "Fresh overview after refresh" };
    const overview = vi.spyOn(client, "getReviewMergeRequest")
      .mockImplementationOnce(() => new Promise((resolve, reject) => { finishOld = resolve; rejectOld = reject; }))
      .mockResolvedValueOnce(updated);
    render(<ReviewPanel />);
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await screen.findByRole("button", { name: "Refresh diff" });
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh diff" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Close expanded diff" }));
    await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
    await screen.findByRole("heading", { name: updated.title });
    expect(overview).toHaveBeenCalledTimes(2);
    await act(async () => outcome === "success"
      ? finishOld({ ...mergeRequest, title: "Obsolete overview" })
      : rejectOld(Error("Obsolete overview error")));
    expect(screen.queryByText("Obsolete overview error")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: updated.title })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Obsolete overview" })).not.toBeInTheDocument();
  });

  it("keeps revision metadata available when Overview fails", async () => {
    const client = configuredClient();
    vi.spyOn(client, "getReviewApprovalState").mockRejectedValueOnce(Error("Overview unavailable"));
    vi.spyOn(client, "listReviewDiffVersions").mockResolvedValueOnce([{
      id: "44", baseCommitSha: "a".repeat(40), startCommitSha: "a".repeat(40),
      headCommitSha: "b".repeat(40), current: true,
    }]);
    render(<ReviewPanel />);
    await screen.findByText("Overview unavailable");
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    expect(await screen.findByRole("option", { name: /Version 1/ })).toBeInTheDocument();
  });

  it("revalidates a cached Changes view after Overview observes new refs", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "c".repeat(40);
    fresh.files[0].patch = "@@ -1 +1 @@\n-before\n+newly observed version";
    const load = vi.spyOn(client, "getReviewDiff").mockResolvedValueOnce(snapshot).mockResolvedValueOnce(fresh);
    const next = { ...structuredClone(mergeRequest), title: "MR with new remote refs", diffRefs: fresh.refs };
    vi.spyOn(client, "getReviewMergeRequest").mockResolvedValueOnce(next);
    render(<ReviewPanel routeRequest={{ requestId: "observed-new-refs", connectionId: connection.id,
      pageId: "main", url: `${mergeRequest.webUrl}/diffs` }} />);
    await screen.findByRole("dialog", { name: "Expanded side-by-side diff" });
    await userEvent.click(screen.getByRole("button", { name: "Close expanded diff" }));
    await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
    await screen.findByRole("heading", { name: next.title });
    await userEvent.click(screen.getByRole("tab", { name: /^Changes/ }));
    await screen.findByText("newly observed version");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps a routed merged MR pinned when cached and live lists omit it during diff loading", async () => {
    const client = configuredClient();
    const target: ReviewRequest = {
      ...structuredClone(mergeRequest),
      projectId: "84",
      projectPath: "private/dispatcher",
      iid: "2075",
      remoteId: "207500",
      title: "Merged MR outside the current list page",
      state: "merged",
      webUrl:
        "https://gitlab.example.test/private/dispatcher/-/merge_requests/2075",
    };
    const fixtureDiff = await client.getReviewDiff();
    let finishDiff!: (diff: typeof fixtureDiff) => void;
    const pendingDiff = new Promise<typeof fixtureDiff>((done) => {
      finishDiff = done;
    });
    const getDiff = vi
      .spyOn(client, "getReviewDiff")
      .mockImplementation(() => pendingDiff);
    const cached = vi.spyOn(client, "listCachedReviewMergeRequests");
    vi.spyOn(client, "resolveReviewMergeRequest").mockResolvedValue(target);
    const handled = vi.fn();
    const layout = {
      listVisible: true,
      localDiffVisible: false,
      listWidth: 320,
    };
    const view = render(
      <ReviewPanel webLayout={layout} onRouteHandled={handled} />,
    );
    await waitFor(() => expect(cached).toHaveBeenCalled());
    await screen.findByRole("button", { name: /Add local large-MR review/ });
    const cachedBeforeRoute = cached.mock.calls.length;
    const request = {
      requestId: "merged-outside-list",
      connectionId: connection.id,
      pageId: "main",
      url: `${target.webUrl}/diffs`,
    };
    view.rerender(
      <ReviewPanel
        webLayout={{ ...layout, localDiffVisible: true }}
        routeRequest={request}
        onRouteHandled={handled}
      />,
    );
    await waitFor(() =>
      expect(getDiff).toHaveBeenCalledWith(
        connection.id,
        target.projectId,
        target.iid,
        { mode: "target" },
      ),
    );
    // Adding the merged state starts a cache/live refresh. Both lists contain
    // only the original unrelated first row, never the directly routed MR.
    await waitFor(() =>
      expect(cached.mock.calls.length).toBeGreaterThan(cachedBeforeRoute),
    );
    view.rerender(
      <ReviewPanel
        webLayout={{ ...layout, localDiffVisible: true }}
        connectionRevision={1}
        routeRequest={request}
        onRouteHandled={handled}
      />,
    );
    await waitFor(() =>
      expect(cached.mock.calls.length).toBeGreaterThan(cachedBeforeRoute + 1),
    );
    expect(
      within(screen.getByRole("main")).getByText(target.title),
    ).toBeVisible();
    expect(
      screen.queryByText("Opening local changes…"),
    ).not.toBeInTheDocument();
    await act(async () => {
      finishDiff(fixtureDiff);
      await pendingDiff;
    });
    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({ request, ok: true }),
    );
    expect(handled).toHaveBeenCalledOnce();
    expect(getDiff).toHaveBeenCalledOnce();
    expect(
      within(screen.getByRole("main")).getByText(target.title),
    ).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    const embedded = screen.getByRole("region", { name: "Expanded side-by-side diff" });
    expect(embedded).toHaveClass("absolute", "inset-0");
    expect(embedded).not.toHaveClass("fixed");
    expect(embedded).not.toHaveAttribute("aria-modal");
    expect(screen.queryByRole("dialog", { name: "Expanded side-by-side diff" })).not.toBeInTheDocument();
  });

  it("re-expands a collapsed diff when a new Review route is intercepted", async () => {
    const client = configuredClient();
    const handled = vi.fn();
    const view = render(<ReviewPanel onRouteHandled={handled} />);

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
      <ReviewPanel routeRequest={routeRequest} onRouteHandled={handled} />,
    );

    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({ request: routeRequest, ok: true }),
    );
    expect(
      screen.getByRole("dialog", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
  });

  it("loads an MR, computes its diff through the typed client, and watches its project", async () => {
    const client = configuredClient();
    const diff = vi.spyOn(client, "getReviewDiff");
    const watch = vi.spyOn(client, "setReviewProjectWatch");
    render(<ReviewPanel />);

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
    fireEvent(fileBrowserResizer, resizePointerEvent("pointerdown", 340));
    fireEvent(fileBrowserResizer, resizePointerEvent("pointermove", 460));
    fireEvent(fileBrowserResizer, resizePointerEvent("pointerup", 460));
    expect(diffWorkspace.style.gridTemplateColumns).toContain("360px");
    expect(localStorage.getItem("miaogit.gitlab.diff-file-browser-width")).toBe(
      "360",
    );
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
      expect(watch).toHaveBeenCalledWith(
        "gitlab-1",
        "42",
        "team/miaogit",
        true,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Watching" }),
    ).toBeVisible();
  });

  it("searches diff content with Ctrl/Cmd+F without closing the diff on Escape", async () => {
    const client = configuredClient();
    render(<ReviewPanel />);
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

  it.each([
    { mode: "side-by-side", continuous: false },
    { mode: "unified", continuous: false },
    { mode: "side-by-side", continuous: true },
    { mode: "unified", continuous: true },
  ] as const)(
    "prefills selected text and starts at that occurrence in $mode diffs (continuous: $continuous)",
    async ({ mode, continuous }) => {
      const client = configuredClient();
      const diff = await client.getReviewDiff("gitlab-1", "42", "7", {
        mode: "target",
      });
      diff.files = [
        {
          ...diff.files[0],
          oldPath: "a.txt",
          newPath: "a.txt",
          patch: "@@ -1 +1 @@\n needle before",
        },
        {
          ...diff.files[0],
          oldPath: "z.txt",
          newPath: "z.txt",
          patch:
            "@@ -10,3 +20,3 @@\n needle before\n needle target needle\n needle after",
        },
      ];
      vi.spyOn(client, "getReviewDiff").mockResolvedValue(diff);
      const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
      const visited: Element[] = [];
      const fileJumps: Element[] = [];
      HTMLElement.prototype.scrollIntoView = function () {
        const cell = this.closest("[data-diff-line]");
        if (cell) visited.push(cell);
        else fileJumps.push(this);
      };
      try {
        if (continuous) {
          render(
            <ReviewPanel
              routeRequest={{
                requestId: "selected-text-find",
                connectionId: connection.id,
                pageId: "main",
                url: `${mergeRequest.webUrl}/diffs`,
              }}
              webLayout={{
                listVisible: false,
                localDiffVisible: true,
                listWidth: 0,
              }}
            />,
          );
        } else {
          render(<ReviewPanel />);
          await screen.findByRole("heading", { name: mergeRequest.title });
          await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
        }
        const dialog = await screen.findByRole(continuous ? "region" : "dialog", {
          name: "Expanded side-by-side diff",
        });
        if (!continuous) {
          await userEvent.click(
            screen.getByRole("button", { name: "Next changed file" }),
          );
        }
        if (mode === "unified") {
          fireEvent.change(screen.getByLabelText("Diff view mode"), {
            target: { value: mode },
          });
        }
        const cell = await waitFor(() => {
          const element = dialog.querySelector<HTMLElement>(
            "[data-diff-side='new'][data-diff-line='21']",
          );
          expect(element).toHaveTextContent("needle target needle");
          return element!;
        });
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode()!;
        const range = document.createRange();
        range.setStart(text, 14);
        range.setEnd(text, 20);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        expect(window.getSelection()!.toString()).toBe("needle");
        fileJumps.length = 0;

        fireEvent.keyDown(
          window,
          mode === "unified"
            ? { key: "f", metaKey: true }
            : { key: "f", ctrlKey: true },
        );
        const search = screen.getByRole("search", { name: "Find in diff" });
        const input = within(search).getByLabelText("Find text in diff");
        expect(input).toHaveValue("needle");
        expect(input).toHaveFocus();
        const initialCount = mode === "unified" ? "4/5" : "8/10";
        await waitFor(() =>
          expect(within(search).getByRole("status")).toHaveTextContent(
            initialCount,
          ),
        );
        expect(cell.querySelectorAll("mark")[1]).toHaveAttribute(
          "data-diff-find-current",
          "true",
        );
        if (mode === "unified") await waitFor(() => expect(visited[0]).toBe(cell));
        expect(fileJumps).toHaveLength(0);

        fireEvent.keyDown(input, { key: "Enter" });
        const nextCount = mode === "unified" ? "5/5" : "9/10";
        expect(within(search).getByRole("status")).toHaveTextContent(nextCount);
        fireEvent.keyDown(input, { key: "f", ctrlKey: true });
        expect(input).toHaveValue("needle");
        expect(within(search).getByRole("status")).toHaveTextContent(nextCount);
        fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
        expect(cell.querySelectorAll("mark")[1]).toHaveAttribute(
          "data-diff-find-current",
          "true",
        );

        fireEvent.change(input, { target: { value: "" } });
        await userEvent.type(input, "needle");
        expect(within(search).getByRole("status")).toHaveTextContent(
          initialCount,
        );
        expect(cell.querySelectorAll("mark")[1]).toHaveAttribute(
          "data-diff-find-current",
          "true",
        );
      } finally {
        HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
        window.getSelection()?.removeAllRanges();
      }
    },
  );

  it.each([false, true])("opens the changed file at the displayed head without changing viewed state (continuous: %s)", async (continuous) => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files = [
      { ...snapshot.files[0], oldPath: "old.ts", newPath: "src/new file.ts", changeKind: "renamed" },
      { ...snapshot.files[0], oldPath: "deleted.ts", newPath: "deleted.ts", changeKind: "deleted" },
    ];
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    const viewed = vi.spyOn(client, "setReviewFileViewed");
    const links = vi.spyOn(client, "getFileLinks");
    const open = vi.fn();
    render(<ReviewPanel onOpenWebUrl={open} {...(continuous ? {
      routeRequest: { requestId: "view-file", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs` },
      webLayout: { listVisible: false, localDiffVisible: true, listWidth: 0 },
    } : {})} />);
    if (!continuous) {
      await screen.findByRole("heading", { name: mergeRequest.title });
      await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    }
    await userEvent.click(await screen.findByRole("button", { name: "View file src/new file.ts" }));
    expect(links).toHaveBeenCalledWith(connection.id, "42", snapshot.refs);
    expect(open).toHaveBeenCalledWith(connection.id,
      `https://gitlab.example.test/team/miaogit/-/blob/${snapshot.refs.headSha}/src/new%20file.ts`, true);
    expect(viewed).not.toHaveBeenCalled();
    if (!continuous) await userEvent.click(screen.getByRole("button", { name: "Next changed file" }));
    expect(screen.queryByRole("button", { name: "View file deleted.ts" })).toBeNull();
    expect(screen.queryByRole("button", { name: /View old file/ })).toBeNull();
  });

  it("keeps a manual file selection while search stays open and returns only on another search navigation", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files = [
      { ...snapshot.files[0], patch: "@@ -1 +1 @@\n-old\n+unique search result" },
      { ...snapshot.files[0], oldPath: "second.ts", newPath: "second.ts", patch: "@@ -1 +1 @@\n-old\n+second file content" },
    ];
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(await screen.findByRole("button", { name: "Find in diff" }));
    await userEvent.type(screen.getByLabelText("Find text in diff"), "unique search result");
    await waitFor(() => expect(document.querySelector("[data-diff-find-current='true']")).toBeVisible());
    await userEvent.click(screen.getByRole("button", { name: "Next changed file" }));
    expect(await screen.findByText("second file content")).toBeVisible();
    expect(screen.getByText("2/2")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Next diff match" }));
    await waitFor(() => expect(document.querySelector("[data-diff-find-current='true']")).toBeVisible());
    expect(screen.getByText("1/2")).toBeVisible();
  });

  it.each([false, true])("reveals a search match in a collapsed Markdown preview (continuous: %s)", async (continuous) => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files[0] = { ...snapshot.files[0], oldPath: "guide.md", newPath: "guide.md",
      patch: "@@ -1 +1 @@\n-old\n+find this source" };
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    render(<ReviewPanel {...(continuous ? {
      routeRequest: { requestId: "find-preview", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs` },
      webLayout: { listVisible: false, localDiffVisible: true, listWidth: 0 },
    } : {})} />);
    if (!continuous) {
      await screen.findByRole("heading", { name: mergeRequest.title });
      await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    }
    await userEvent.click(await screen.findByRole("button", { name: "Rendered markdown" }));
    await screen.findByRole("heading", { name: "Guide" });
    await userEvent.click(screen.getByRole("button", { name: "Collapse all files" }));
    await userEvent.click(screen.getByRole("button", { name: "Find in diff" }));
    const search = screen.getByRole("search", { name: "Find in diff" });
    expect(search).not.toHaveClass("absolute");
    await userEvent.type(within(search).getByLabelText("Find text in diff"), "find this source");
    await waitFor(() => expect(document.querySelector("[data-diff-find-current='true']")).toBeVisible());
    expect(screen.queryByRole("heading", { name: "Guide" })).toBeNull();
  });

  it("previews binary image changes from exact local Git objects", async () => {
    const client = configuredClient();
    vi.spyOn(client, "getReviewDiff").mockResolvedValue({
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
    const blob = vi.spyOn(client, "getReviewDiffFileBlob");
    render(<ReviewPanel />);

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
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewComment");
    const list = vi.spyOn(client, "listReviewCommits");
    const diff = vi.spyOn(client, "getReviewDiff");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Commits 1" }));
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith("gitlab-1", "42", "7"),
    );
    expect(screen.getByText("Improve Review review")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Copy commit bbbbbbbb" }),
    ).toBeVisible();

    await userEvent.click(screen.getByText("Improve Review review"));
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
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 1" }),
    );
    await userEvent.type(screen.getByLabelText("Inline comment"), "@review");
    await screen.findByRole("option", { name: "@reviewer Review User" });
    await userEvent.keyboard("{Enter}");
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Feedback on this commit.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add comment now" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          commitSha: "b".repeat(40),
          body: "@reviewer Feedback on this commit.",
          anchor: expect.objectContaining({
            refs: {
              baseSha: "a".repeat(40),
              startSha: "a".repeat(40),
              headSha: "b".repeat(40),
            },
            end: expect.objectContaining({ side: "new", newLine: 1 }),
          }),
        }),
      ),
    );
  });

  it("switches between target accumulation and a selected commit diff", async () => {
    const client = configuredClient();
    const diff = vi.spyOn(client, "getReviewDiff");
    render(<ReviewPanel />);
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
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const load = vi
      .spyOn(client, "getReviewDiff")
      .mockImplementation(async (_connection, _project, _iid, selection) => ({
        ...structuredClone(snapshot),
        selection: selection ?? { mode: "target" },
      }));
    const localFiles = vi.spyOn(client, "getReviewDiffStatistics").mockResolvedValue(snapshot.files);
    const patch = vi.spyOn(client, "getReviewDiffFilePatch");
    const versions = vi.spyOn(client, "listReviewDiffVersions");
    const commits = vi.spyOn(client, "listReviewCommits");
    const discussions = vi.spyOn(client, "listReviewDiscussions");
    const changedUrl = vi.fn();
    const request = {
      requestId: "refresh-history",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs?diff_id=44`,
      versionId: "44",
    };
    render(
      <ReviewPanel
        routeRequest={request}
        webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }}
        onLocalDiffUrlChange={changedUrl}
      />,
    );
    await screen.findByRole("button", { name: "Refresh diff" });
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Diff view mode" }),
      "unified",
    );
    await userEvent.click(screen.getByLabelText("Ignore whitespace changes"));
    await waitFor(() =>
      expect(localFiles).toHaveBeenLastCalledWith(connection.id, "42", "7", {
        mode: "version", versionId: "44", ignoreWhitespace: true,
      }, snapshot.refs),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh diff" }),
      ).toBeEnabled(),
    );
    expect(load).toHaveBeenCalledTimes(1);
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "c".repeat(40);
    fresh.selection = { mode: "target", ignoreWhitespace: true };
    fresh.files[0].patch = null;
    fresh.files.push({
      ...snapshot.files[0],
      oldPath: "src/latest.ts",
      newPath: "src/latest.ts",
      patch: "@@ -1 +1 @@\n-before\n+latest-file",
    });
    load.mockResolvedValueOnce(fresh);
    patch.mockResolvedValue("@@ -1 +1 @@\n-old\n+refreshed-content");
    const previousVersions = versions.mock.calls.length;
    const previousCommits = commits.mock.calls.length;
    const previousDiscussions = discussions.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Diff for src/main.ts" }),
      ).toHaveTextContent("refreshed-content"),
    );
    expect(
      screen.getByRole("region", { name: "Diff for src/latest.ts" }),
    ).toBeVisible();
    expect(load).toHaveBeenLastCalledWith(connection.id, "42", "7", {
      mode: "target",
      ignoreWhitespace: true,
    });
    expect(patch).toHaveBeenCalledWith(
      connection.id,
      "42",
      "7",
      "src/main.ts",
      "src/main.ts",
      3,
      { mode: "target", ignoreWhitespace: true },
      fresh.refs,
    );
    expect(screen.getByRole("combobox", { name: "Diff revision" })).toHaveValue(
      "",
    );
    expect(
      screen.getByRole("combobox", { name: "Diff view mode" }),
    ).toHaveValue("unified");
    expect(screen.getByLabelText("Ignore whitespace changes")).toBeChecked();
    expect(changedUrl).toHaveBeenLastCalledWith(
      connection.id,
      `${mergeRequest.webUrl}/diffs`,
    );
    expect(versions.mock.calls.length).toBeGreaterThan(previousVersions);
    expect(commits.mock.calls.length).toBeGreaterThan(previousCommits);
    expect(discussions.mock.calls.length).toBeGreaterThan(previousDiscussions);
  });

  it("refreshes with Cmd/Ctrl+R, ignores repeated requests, and retains the review after a failed refresh", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const load = vi.spyOn(client, "getReviewDiff");
    const request = {
      requestId: "refresh-retry",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    render(
      <ReviewPanel
        routeRequest={request}
        webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }}
      />,
    );
    const refresh = await screen.findByRole("button", { name: "Refresh diff" });
    await waitFor(() => expect(refresh).toBeEnabled());
    let reject!: (reason: Error) => void;
    load.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const key = new KeyboardEvent("keydown", {
      key: "r",
      metaKey: true,
      cancelable: true,
    });
    fireEvent(window, key);
    expect(key.defaultPrevented).toBe(true);
    fireEvent.keyDown(window, { key: "r", metaKey: true, repeat: true });
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    expect(load).toHaveBeenCalledTimes(2);
    expect(refresh).toBeDisabled();
    expect(
      screen.getByRole("region", { name: "Diff for src/main.ts" }),
    ).toBeVisible();
    await act(async () => reject(new Error("Refresh connection failed")));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Refresh connection failed",
    );
    expect(
      screen.getByRole("region", { name: "Diff for src/main.ts" }),
    ).toBeVisible();
    expect(refresh).toBeEnabled();
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "d".repeat(40);
    fresh.files[0].patch = "@@ -1 +1 @@\n-old\n+retry-succeeded";
    load.mockResolvedValueOnce(fresh);
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Diff for src/main.ts" }),
      ).toHaveTextContent("retry-succeeded"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("ignores an old refresh result after a different MR is opened", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const other = {
      ...structuredClone(mergeRequest),
      iid: "8",
      title: "Another review",
      webUrl: mergeRequest.webUrl.replace(/7$/, "8"),
    };
    client.gitlabMergeRequests.push(other);
    vi.spyOn(client, "resolveReviewMergeRequest").mockImplementation(
      async (_id, url) => (url.includes("/8/") ? other : mergeRequest),
    );
    const load = vi.spyOn(client, "getReviewDiff");
    const request = {
      requestId: "refresh-old",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    const layout = { listVisible: false, localDiffVisible: true, listWidth: 0 };
    const view = render(
      <ReviewPanel routeRequest={request} webLayout={layout} />,
    );
    await screen.findByRole("button", { name: "Refresh diff" });
    let finish!: (value: typeof snapshot) => void;
    load.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    const next = structuredClone(snapshot);
    next.files[0].oldPath = next.files[0].newPath = "src/other.ts";
    next.files[0].patch = "@@ -1 +1 @@\n-old\n+another-review";
    load.mockResolvedValueOnce(next);
    const nextRequest = {
      ...request,
      requestId: "refresh-new",
      url: `${other.webUrl}/diffs`,
    };
    view.rerender(
      <ReviewPanel routeRequest={nextRequest} webLayout={layout} />,
    );
    await screen.findByRole("region", { name: "Diff for src/other.ts" });
    await act(async () => finish(snapshot));
    expect(
      screen.getByRole("region", { name: "Diff for src/other.ts" }),
    ).toHaveTextContent("another-review");
    expect(
      screen.queryByRole("region", { name: "Diff for src/main.ts" }),
    ).not.toBeInTheDocument();
  });

  it("recomputes the local diff when whitespace changes are ignored", async () => {
    const client = configuredClient();
    const diff = vi.spyOn(client, "getReviewDiff");
    const local = vi.spyOn(client, "getReviewDiffStatistics");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByLabelText("Ignore whitespace changes"),
    );
    await waitFor(() =>
      expect(local).toHaveBeenLastCalledWith("gitlab-1", "42", "7", {
        mode: "target", ignoreWhitespace: true,
      }, mergeRequest.diffRefs),
    );
    expect(diff).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("expands and collapses all files and folds viewed files (continuous: %s)", async (continuous) => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files.push({ ...snapshot.files[0], oldPath: "src/second.ts", newPath: "src/second.ts" });
    const load = vi.spyOn(client, "getReviewDiff").mockImplementation(async () => structuredClone(snapshot));
    const listViewed = vi.spyOn(client, "listReviewViewedFiles");
    const saveViewed = vi.spyOn(client, "setReviewFileViewed");
    const props = continuous ? {
      routeRequest: { requestId: "viewed-files", connectionId: connection.id,
        pageId: "main", url: `${mergeRequest.webUrl}/diffs` },
      webLayout: { listVisible: false, localDiffVisible: true, listWidth: 0 },
    } : {};
    const view = render(<ReviewPanel {...props} />);
    if (!continuous) {
      await screen.findByRole("heading", { name: mergeRequest.title });
      await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    }
    const first = () => continuous
      ? within(screen.getByRole("region", { name: "Diff for src/main.ts" })) : screen;
    const expectCollapsed = (collapsed: boolean) => {
      if (continuous) expect(first().getByRole("button", {
        name: `${collapsed ? "Expand" : "Collapse"} diff for src/main.ts`,
      })).toHaveAttribute("aria-expanded", String(!collapsed));
      else expect(screen.getByRole("button", {
        name: collapsed ? "Show file contents" : "Hide file contents",
      })).toBeVisible();
    };
    await waitFor(() => expect(first().getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Collapse all files" }));
    expectCollapsed(true);
    if (continuous) expect(screen.getByRole("button", {
      name: "Expand diff for src/second.ts",
    })).toHaveAttribute("aria-expanded", "false");
    else {
      await userEvent.click(screen.getByRole("button", { name: "Next changed file" }));
      expectCollapsed(true);
    }
    await userEvent.click(screen.getByRole("button", { name: "Expand all files" }));
    expectCollapsed(false);
    if (!continuous) await userEvent.click(screen.getByRole("button", { name: "Previous changed file" }));
    else expect(screen.getByRole("button", {
      name: "Collapse diff for src/second.ts",
    })).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(await first().findByRole("button", { name: "Comment on new line 2" }));
    const draft = screen.getByLabelText("Inline comment");
    await userEvent.type(draft, "Keep folded draft");
    saveViewed.mockRejectedValueOnce(Error("Cannot save viewed state"));
    await userEvent.click(first().getByRole("button", { name: "Mark viewed" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot save viewed state");
    expectCollapsed(false);
    expect(first().getByRole("button", { name: "Mark viewed" })).toBeEnabled();
    await userEvent.click(first().getByRole("button", { name: "Mark viewed" }));
    await first().findByRole("button", { name: "Viewed locally" });
    expectCollapsed(true);
    saveViewed.mockRejectedValueOnce(Error("Cannot clear viewed state"));
    await userEvent.click(first().getByRole("button", { name: "Viewed locally" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot clear viewed state");
    expect(screen.getByRole("alert")).toBeVisible();
    expectCollapsed(true);
    // An unchanged refresh must not reload the flags or reopen the file.
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh diff" })).toBeEnabled());
    expect(listViewed).toHaveBeenCalledTimes(1);
    expectCollapsed(true);
    expect(draft).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Expand all files" }));
    expectCollapsed(false);
    expect(first().getByRole("button", { name: "Viewed locally" })).toBeEnabled();
    expect(screen.getByLabelText("Inline comment")).toBe(draft);
    expect(draft).toBeVisible();
    expect(draft).toHaveValue("Keep folded draft");
    await userEvent.click(first().getByRole("button", { name: "Viewed locally" }));
    await first().findByRole("button", { name: "Mark viewed" });
    expectCollapsed(false);
    await userEvent.click(first().getByRole("button", { name: "Mark viewed" }));
    await first().findByRole("button", { name: "Viewed locally" });
    // Stored flags reopen as collapsed for the same file content.
    view.unmount();
    render(<ReviewPanel {...props} />);
    await screen.findByRole("button", { name: "Viewed locally" });
    expectCollapsed(true);
  });

  it.each(["viewed", "collapse", "collapse all", "unviewed filter"])("keeps the file header in place when folding a long file with %s", async (action) => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files[0].patch = "@@ -1,2000 +1,2000 @@\n" +
      Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join("\n");
    snapshot.files.push({ ...snapshot.files[0], oldPath: "src/next.ts", newPath: "src/next.ts" });
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    render(<ReviewPanel routeRequest={{ requestId: "fold-position", connectionId: connection.id,
      pageId: "main", url: `${mergeRequest.webUrl}/diffs` }}
      webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} />);
    const first = await screen.findByRole("region", { name: "Diff for src/main.ts" });
    await waitFor(() => expect(within(first).getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    if (action === "unviewed filter") fireEvent.change(screen.getByLabelText("Filter files by change"), { target: { value: "unviewed" } });
    const root = screen.getByLabelText("Continuous file diffs");
    const next = screen.getByRole("region", { name: "Diff for src/next.ts" });
    const header = first.querySelector("header")!;
    root.getBoundingClientRect = () => new DOMRect(0, 100, 900, 500);
    first.getBoundingClientRect = () => new DOMRect(0, 124 - root.scrollTop, 900, first.dataset.collapsed === "true" ? 42 : 40_000);
    header.getBoundingClientRect = () => new DOMRect(0, 100 + (first.dataset.collapsed === "true"
      ? 24 - root.scrollTop : Math.max(0, 24 - root.scrollTop)), 900, 42);
    const nextTop = () => !first.isConnected ? 24 : first.dataset.collapsed === "true" ? 82 : 40_040;
    next.getBoundingClientRect = () => new DOMRect(0, 100 + nextTop() - root.scrollTop, 900, 40_000);
    next.querySelector("header")!.getBoundingClientRect = () => new DOMRect(0, 100 + Math.max(0, nextTop() - root.scrollTop), 900, 42);
    root.scrollTop = 12_000;

    if (action === "collapse") await userEvent.click(within(first).getByRole("button", { name: "Collapse diff for src/main.ts" }));
    else if (action === "collapse all") await userEvent.click(screen.getByRole("button", { name: "Collapse all files" }));
    else await userEvent.click(within(first).getByRole("button", { name: "Mark viewed" }));
    await waitFor(() => expect(root.scrollTop).toBe(24));
    if (action === "unviewed filter") expect(first).not.toBeInTheDocument();
    else expect(first).toHaveAttribute("data-collapsed", "true");
    expect(next).toHaveAttribute("data-collapsed", action === "collapse all" ? "true" : "false");
  });

  it.each(["base", "head", "version"] as const)("preserves unchanged viewed files when the remote %s changes", async (changed) => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.selection.versionId = "version-1";
    snapshot.files[0].reviewKey = "file-v1:main";
    snapshot.files.push({ ...snapshot.files[0], oldPath: "src/second.ts", newPath: "src/second.ts", reviewKey: "file-v1:second" });
    const load = vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    const listViewed = vi.spyOn(client, "listReviewViewedFiles");
    const props = {
      routeRequest: { requestId: `viewed-${changed}`, connectionId: connection.id,
        pageId: "main", url: `${mergeRequest.webUrl}/diffs` },
      webLayout: { listVisible: false, localDiffVisible: true, listWidth: 0 },
    };
    let view = render(<ReviewPanel {...props} />);
    const file = (path: string) => within(screen.getByRole("region", { name: `Diff for ${path}` }));
    await waitFor(() => expect(file("src/main.ts").getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    for (const path of ["src/main.ts", "src/second.ts"]) {
      await userEvent.click(file(path).getByRole("button", { name: "Mark viewed" }));
      await file(path).findByRole("button", { name: "Viewed locally" });
    }
    const fresh = structuredClone(snapshot);
    if (changed === "base") fresh.refs.baseSha = "c".repeat(40);
    else if (changed === "head") fresh.refs.headSha = "c".repeat(40);
    else fresh.selection.versionId = "version-2";
    fresh.files[1].reviewKey = "file-v1:second-updated";
    fresh.files.push({ ...fresh.files[0], oldPath: "src/new.ts", newPath: "src/new.ts", reviewKey: "file-v1:new" });
    load.mockResolvedValue(fresh);
    let finishList!: (paths: string[]) => void;
    listViewed.mockReturnValueOnce(new Promise(resolve => { finishList = resolve; }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(listViewed).toHaveBeenCalledTimes(2));
    // An unchanged file must never flash open while persistence is loading.
    expect(file("src/main.ts").getByRole("button", { name: "Viewed locally" })).toBeVisible();
    expect(file("src/main.ts").getByRole("button", { name: "Expand diff for src/main.ts" })).toBeVisible();
    for (const path of ["src/second.ts", "src/new.ts"]) {
      expect(file(path).getByRole("button", { name: "Mark viewed" })).toBeVisible();
      expect(file(path).getByRole("button", { name: `Collapse diff for ${path}` })).toBeVisible();
    }
    await act(async () => { finishList(["src/main.ts"]); });
    expect(file("src/main.ts").getByRole("button", { name: "Viewed locally" })).toBeEnabled();
    // Reopening uses the per-file persisted identity, even after the MR changes.
    view.unmount();
    view = render(<ReviewPanel {...props} />);
    await screen.findByRole("button", { name: "Viewed locally" });
    expect(file("src/main.ts").getByRole("button", { name: "Expand diff for src/main.ts" })).toBeVisible();
    expect(file("src/second.ts").getByRole("button", { name: "Mark viewed" })).toBeEnabled();
    // Looking at an already reviewed file preserves its flag.
    await userEvent.click(file("src/main.ts").getByRole("button", { name: "Expand diff for src/main.ts" }));
    expect(file("src/main.ts").getByRole("button", { name: "Viewed locally" })).toBeEnabled();
    await userEvent.click(file("src/main.ts").getByRole("button", { name: "Viewed locally" }));
    await file("src/main.ts").findByRole("button", { name: "Mark viewed" });
    view.unmount();
    render(<ReviewPanel {...props} />);
    await waitFor(() => expect(file("src/main.ts").getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Viewed locally" })).toBeNull();
  });

  it("ignores a viewed save that finishes after a different remote comparison opens", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const load = vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    let finishSave!: () => void;
    vi.spyOn(client, "setReviewFileViewed").mockReturnValueOnce(new Promise(resolve => { finishSave = resolve; }));
    render(<ReviewPanel routeRequest={{ requestId: "late-viewed-save", connectionId: connection.id,
      pageId: "main", url: `${mergeRequest.webUrl}/diffs` }}
      webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} />);
    await screen.findByRole("button", { name: "Mark viewed" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Mark viewed" }));
    const fresh = structuredClone(snapshot);
    fresh.refs.headSha = "c".repeat(40);
    load.mockResolvedValue(fresh);
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    await act(async () => { finishSave(); });
    expect(screen.queryByRole("button", { name: "Viewed locally" })).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse diff for src/main.ts" })).toBeVisible();
  });

  it("navigates, filters, collapses, and switches the changed-file browser", async () => {
    const client = configuredClient();
    const exactDiff = await client.getReviewDiff("gitlab-1", "42", "7", {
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
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(exactDiff);
    render(<ReviewPanel />);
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

  it("opens a Review-style inline editor at the selected row and publishes the exact position", async () => {
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewComment");
    render(<ReviewPanel />);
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
          anchor: expect.objectContaining({
            oldPath: "src/main.ts",
            newPath: "src/main.ts",
            refs: expect.objectContaining({ headSha: "b".repeat(40) }),
            start: expect.objectContaining({
              side: "new",
              oldLine: 1,
              newLine: 1,
            }),
            end: expect.objectContaining({
              side: "new",
              oldLine: 1,
              newLine: 1,
            }),
          }),
        }),
      ),
    );
    expect(
      await screen.findByRole("region", { name: "Discussion on new line 1" }),
    ).toHaveTextContent("Please keep this behavior.");
  });

  it.each([false, true])(
    "publishes Markdown context comments at native coordinates (continuous: %s)",
    async (continuous) => {
      const client = configuredClient();
      const exactDiff = await client.getReviewDiff("gitlab-1", "42", "7", {
        mode: "target",
      });
      exactDiff.files = [
        {
          ...exactDiff.files[0],
          oldPath: "docs/old.md",
          newPath: "docs/guide.md",
          patch: "@@ -99 +101 @@\n context\n",
        },
      ];
      client.gitlabMarkdownDiff = {
        blocks: [
          {
            kind: "same",
            side: "new",
            source: "# Review paragraph",
            oldRange: { startLine: 99, endLine: 99 },
            newRange: { startLine: 101, endLine: 101 },
            anchor: { side: "new", oldLine: 99, newLine: 101 },
          },
        ],
      };
      vi.spyOn(client, "getReviewDiff").mockResolvedValue(exactDiff);
      const markdown = vi.spyOn(client, "getReviewDiffFileMarkdown");
      const create = vi.spyOn(client, "createReviewComment");
      if (continuous) {
        render(
          <ReviewPanel
            routeRequest={{
              requestId: "markdown-comments",
              connectionId: connection.id,
              pageId: "main",
              url: `${mergeRequest.webUrl}/diffs`,
            }}
            webLayout={{
              listVisible: false,
              localDiffVisible: true,
              listWidth: 0,
            }}
          />,
        );
      } else {
        render(<ReviewPanel />);
        await screen.findByRole("heading", { name: mergeRequest.title });
        await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
      }
      await userEvent.click(
        await screen.findByRole("button", { name: "Rendered markdown" }),
      );
      expect(
        await screen.findByRole("heading", { name: "Review paragraph" }),
      ).toBeVisible();
      expect(markdown).toHaveBeenCalledWith(
        "gitlab-1",
        "42",
        "7",
        "docs/old.md",
        "docs/guide.md",
        { mode: "target" },
        exactDiff.refs,
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Comment on new line 101" }),
      );
      await userEvent.type(
        screen.getByLabelText("Inline comment"),
        "Rendered Markdown review.",
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Add comment now" }),
      );
      await waitFor(() =>
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({
            body: "Rendered Markdown review.",
            anchor: expect.objectContaining({
              oldPath: "docs/old.md",
              newPath: "docs/guide.md",
              refs: exactDiff.refs,
              start: expect.objectContaining({
                side: "new",
                oldLine: 99,
                newLine: 101,
              }),
              end: expect.objectContaining({
                side: "new",
                oldLine: 99,
                newLine: 101,
              }),
            }),
          }),
        ),
      );
      expect(
        await screen.findByRole("region", {
          name: "Discussion on new line 101",
        }),
      ).toHaveTextContent("Rendered Markdown review.");
    },
  );

  it("keeps both rename paths so unchanged lines publish both Review coordinates", async () => {
    const client = configuredClient();
    const exactDiff = await client.getReviewDiff("gitlab-1", "42", "7", {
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
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(exactDiff);
    const patch = vi
      .spyOn(client, "getReviewDiffFilePatch")
      .mockResolvedValue(
        "@@ -90,3 +96,3 @@\n unchanged one\n unchanged two\n unchanged three",
      );
    const create = vi.spyOn(client, "createReviewComment");
    render(<ReviewPanel />);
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
      exactDiff.refs,
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          anchor: expect.objectContaining({
            oldPath: "views/bff_dispatcher.py",
            newPath: "views/bff/dispatcher.py",
            refs: exactDiff.refs,
            start: expect.objectContaining({ oldLine: 92, newLine: 98 }),
            end: expect.objectContaining({ oldLine: 92, newLine: 98 }),
          }),
        }),
      ),
    );
  });

  it("publishes removed-side multi-line comments with an exact Review line range", async () => {
    const client = configuredClient();
    const exactDiff = await client.getReviewDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    exactDiff.files[0].patch =
      "@@ -1,2 +1,2 @@\n-old one\n-old two\n+new one\n+new two";
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(exactDiff);
    const create = vi.spyOn(client, "createReviewComment");
    render(<ReviewPanel />);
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
          anchor: expect.objectContaining({
            oldPath: "src/main.ts",
            newPath: "src/main.ts",
            refs: exactDiff.refs,
            start: expect.objectContaining({ side: "old", oldLine: 1 }),
            end: expect.objectContaining({ side: "old", oldLine: 2 }),
          }),
        }),
      ),
    );
  });

  it("loads existing positioned Review discussions into the local diff", async () => {
    const client = configuredClient();
    client.gitlabDiscussions = [
      {
        id: "discussion-existing",
        individualNote: false,
        notes: [
          {
            id: 41,
            body: "This comment already exists in Review.",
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
    const list = vi.spyOn(client, "listReviewDiscussions");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));

    await waitFor(() =>
      expect(list).toHaveBeenCalledWith("gitlab-1", "42", "7"),
    );
    const thread = await screen.findByRole("region", {
      name: "Discussion on new line 1",
    });
    expect(thread).toHaveTextContent("Alice Reviewer");
    expect(thread).toHaveTextContent("This comment already exists in Review.");
  });

  it("shows the complete inline comment failure without truncating it", async () => {
    const client = configuredClient();
    const fullError =
      'DeepSeek Harness runtime error: Review token lacks the required permission (403): {"message":"The authenticated user cannot create this discussion on the protected merge request"}';
    vi.spyOn(client, "createReviewComment").mockRejectedValue(
      new Error(fullError),
    );
    render(<ReviewPanel />);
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
    const client = configuredClient();
    const operate = vi.spyOn(client, "operateReviewMergeRequest");
    render(<ReviewPanel />);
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
    expect(await screen.findByText("Rebase queued in Review.")).toBeVisible();
  });

  it("requires the exact reference before permanently deleting an MR", async () => {
    const client = configuredClient();
    const remove = vi.spyOn(client, "deleteReviewMergeRequest");
    render(<ReviewPanel />);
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
    const client = configuredClient();
    localStorage.setItem(
      "miaogit.gitlab.visible-merge-request-states",
      JSON.stringify(["opened", "draft", "closed"]),
    );
    Object.assign(client.gitlabMergeRequests[0], {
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
    render(<ReviewPanel />);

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

  it("replaces Approve with Review approval state and supports revoking it", async () => {
    const client = configuredClient();
    const operate = vi.spyOn(client, "operateReviewMergeRequest");
    render(<ReviewPanel />);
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

  it("manages merge-request approval rules only when Review exposes them", async () => {
    const client = configuredClient();
    client.gitlabUsers = client.gitlabUsers.map((user) => ({
      ...user,
      avatarUrl: null,
    }));
    client.gitlabApprovalState.rulesSupported = true;
    client.gitlabApprovalState.rules = [
      {
        id: "91",
        name: "Maintainer review",
        rule_type: "regular",
        approvals_required: 1,
        users: [structuredClone(client.gitlabUsers[0])],
        groups: [],
      },
    ];
    const create = vi.spyOn(client, "createReviewApprovalRule");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByText("Approval rules (1)"));
    await userEvent.click(screen.getByRole("button", { name: "Add rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add approval rule" });
    await userEvent.type(
      within(dialog).getByLabelText("Rule name"),
      "QA review",
    );
    await userEvent.clear(within(dialog).getByLabelText("Required approvals"));
    await userEvent.type(
      within(dialog).getByLabelText("Required approvals"),
      "2",
    );
    await waitFor(() => expect(client.listReviewProjectUsers).toBeDefined());
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save rule" }),
    );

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
    const client = configuredClient();
    client.gitlabMergeRequests[0].author = { username: "reviewer" };
    client.gitlabMergeRequests[0].assignees = [
      structuredClone(client.gitlabUsers[0]),
    ];
    const listUsers = vi.spyOn(client, "listReviewProjectUsers");
    const getAvatar = vi.spyOn(client, "getReviewUserAvatar");
    const assign = vi.spyOn(client, "assignReviewMergeRequest");
    render(<ReviewPanel />);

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
      await screen.findByText("Assignees updated in Review."),
    ).toBeVisible();
  });

  it("uses initials when a Review avatar cannot be loaded", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0].author = { username: "reviewer" };
    client.gitlabMergeRequests[0].assignees = [
      {
        ...structuredClone(client.gitlabUsers[0]),
        avatarUrl: "https://gitlab.example.test/avatar/broken.png",
      },
    ];
    vi.spyOn(client, "getReviewUserAvatar").mockRejectedValue(
      new Error("avatar unavailable"),
    );
    render(<ReviewPanel />);

    const panel = await screen.findByRole("region", {
      name: "Merge request assignees",
    });
    expect(await within(panel).findByText("RU")).toBeVisible();
    expect(panel.querySelector("img")).toBeNull();
  });

  it("automatically dismisses a successful merge-request operation notice", async () => {
    const client = configuredClient();
    render(<ReviewPanel />);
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

      expect(screen.getByText("Approval published to Review.")).toBeVisible();
      act(() => vi.advanceTimersByTime(5_000));
      expect(screen.queryByText("Approval published to Review.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves and reopens Review discussions from the local overview flow", async () => {
    const client = configuredClient();
    client.gitlabDiscussions = [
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
    const resolve = vi.spyOn(client, "resolveReviewDiscussion");
    render(<ReviewPanel />);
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
    await userEvent.click(
      screen.getByRole("button", { name: "Reopen thread" }),
    );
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
    const client = configuredClient();
    client.gitlabDiscussions = [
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
    render(<ReviewPanel />);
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

  it("renders Review system notes as activity without thread actions or raw HTML", async () => {
    const client = configuredClient();
    client.gitlabDiscussions = [
      {
        id: "system-1",
        individualNote: true,
        notes: [
          {
            id: 88,
            system: true,
            body: "added 1 commit<ul><li><code>bbbbbbbb</code> - Improve review</li></ul>",
            author: { name: "Review" },
          },
        ],
      },
    ];
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));
    expect(await screen.findByText("Activity")).toBeVisible();
    expect(screen.getByText(/bbbbbbbb/)).toBeVisible();
    expect(screen.queryByText(/<ul>/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });

  it("filters, groups, and anchors the complete overview activity timeline", async () => {
    const client = configuredClient();
    client.gitlabDiscussions = [
      {
        id: "commit-event",
        individualNote: true,
        notes: [
          {
            id: 88,
            system: true,
            body: "added 1 commit: Improve review",
            created_at: "2026-08-29T09:00:00Z",
            author: { name: "Review" },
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
    const rendered = render(<ReviewPanel />);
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

  it("shows and cancels Review auto-merge state", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0].detailedMergeStatus =
      "discussions_not_resolved";
    const operate = vi.spyOn(client, "operateReviewMergeRequest");
    render(<ReviewPanel />);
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
          removeSourceBranch: false,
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
    const client = configuredClient();
    client.gitlabMergeRequests[0].detailedMergeStatus =
      "discussions_not_resolved";
    vi.spyOn(client, "operateReviewMergeRequest").mockRejectedValueOnce(
      new Error(
        'Review request failed (422): {"message":"Branch cannot be merged"}',
      ),
    );
    render(<ReviewPanel />);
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
        'Review request failed (422): {"message":"Branch cannot be merged"}',
      );
      expect(
        within(dialog).getByRole("button", {
          name: "Dismiss Set to auto-merge error",
        }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Dismiss Review error" }),
      ).toBeNull();

      act(() => vi.advanceTimersByTime(5_000));
      expect(within(dialog).queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes an overview comment through the durable comment boundary", async () => {
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewComment");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.type(
      screen.getByPlaceholderText("Write a review comment…"),
      "Please add a regression test.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Publish to Review" }),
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

  it("uploads a protected Review attachment and inserts returned Markdown", async () => {
    const client = configuredClient();
    const upload = vi.spyOn(client, "uploadReviewAttachment");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("button", { name: "Attach" }));
    await waitFor(() => expect(upload).toHaveBeenCalledWith("gitlab-1", "42"));
    expect(screen.getByPlaceholderText("Write a review comment…")).toHaveValue(
      "[fixture.txt](/uploads/fixture.txt)",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "/ Quick actions" }),
    );
    expect(screen.getByText(/Documented Review quick actions/)).toBeVisible();
  });

  it("updates description task-list items through the authoritative MR API", async () => {
    const client = configuredClient();
    client.gitlabMergeRequests[0].description =
      "Checklist\n\n- [ ] Verify the packaged app\n- [x] Run unit tests";
    const update = vi.spyOn(client, "updateReviewMergeRequest");
    render(<ReviewPanel />);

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

  it("autocompletes issue references from Review in overview comments", async () => {
    const client = configuredClient();
    const search = vi.spyOn(client, "searchReviewReferences");
    render(<ReviewPanel />);

    const composer = await screen.findByRole("textbox", {
      name: "Add an overview comment",
    });
    await userEvent.type(composer, "Relates to #parity");
    expect(
      await screen.findByRole("listbox", {
        name: "Review reference suggestions",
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

  it("adds and completes the current merge request Review to-do", async () => {
    const client = configuredClient();
    const update = vi.spyOn(client, "updateReviewTodo");
    render(<ReviewPanel />);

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
    const client = configuredClient();
    vi.spyOn(client, "getReviewDiff").mockResolvedValue({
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
      .spyOn(client, "getReviewDiffFilePatch")
      .mockImplementation(
        async (_connection, _project, _iid, path) =>
          `@@ -1 +1 @@\n-old ${path}\n+new ${path}`,
      );
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByTitle("src/second.ts"));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByTitle("src/first.ts"));
    await userEvent.click(screen.getByTitle("src/second.ts"));
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it("revalidates an unchanged diff without refetching patches or resetting the current review", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    snapshot.files = ["first", "second"].map((name) => ({
      ...snapshot.files[0],
      oldPath: `src/${name}.ts`,
      newPath: `src/${name}.ts`,
      patch: null,
    }));
    const load = vi
      .spyOn(client, "getReviewDiff")
      .mockImplementation(async () => structuredClone(snapshot));
    const patches = vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(
      async (_connection, _project, _iid, _old, path) =>
        `@@ -1,5 +1,5 @@\n context\n-old\n+new ${path}\n three\n four\n five`,
    );
    const context = vi.spyOn(client, "getReviewDiffFileContext").mockResolvedValue({
      oldStart: 6, newStart: 6, lines: ["expanded context"], totalLines: 6,
    });
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Next changed file" }),
    );
    await screen.findByRole("button", { name: "Comment on new line 2" });
    await userEvent.click(
      screen.getByRole("button", { name: "Show 20 lines after this hunk" }),
    );
    await waitFor(() => expect(context).toHaveBeenLastCalledWith(
      "gitlab-1", "42", snapshot.refs, "src/second.ts",
      { oldStart: 6, newStart: 6, length: null, direction: "after" },
    ));
    expect(patches).toHaveBeenLastCalledWith("gitlab-1", "42", "7", "src/second.ts", "src/second.ts", 3, { mode: "target" }, snapshot.refs);
    await userEvent.click(
      screen.getByRole("button", { name: "Comment on new line 2" }),
    );
    await userEvent.type(
      screen.getByLabelText("Inline comment"),
      "Keep this draft",
    );
    const viewport = screen.getByTestId("gitlab-split-diff-viewport");
    viewport.scrollTop = 20;
    fireEvent.scroll(viewport);
    const calls = patches.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh diff" }),
      ).toBeEnabled(),
    );
    expect(context).toHaveBeenCalledOnce();
    expect(screen.getAllByText("expanded context")).toHaveLength(2);
    expect(patches).toHaveBeenCalledTimes(calls);
    expect(screen.getByLabelText("Inline comment")).toHaveValue(
      "Keep this draft",
    );
    expect(screen.getByTestId("gitlab-split-diff-viewport")).toBe(viewport);
    expect(viewport.scrollTop).toBe(20);
    expect(screen.getByText("2/2")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Close expanded diff" }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
    await userEvent.click(screen.getByRole("tab", { name: /^Changes/ }));
    expect(load).toHaveBeenCalledTimes(2);
    expect(patches).toHaveBeenCalledTimes(calls);
  });

  it("invalidates patches and continuous views when the base changes even if the head stays the same", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff("gitlab-1", "42", "7", {
      mode: "target",
    });
    snapshot.files[0].patch = null;
    const load = vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    const patches = vi
      .spyOn(client, "getReviewDiffFilePatch")
      .mockResolvedValue("@@ -1 +1 @@\n-before\n+unchanged head");
    render(
      <ReviewPanel
        routeRequest={{
          requestId: "cached-base",
          connectionId: connection.id,
          pageId: "main",
          url: `${mergeRequest.webUrl}/diffs`,
        }}
        webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }}
      />,
    );
    const region = await screen.findByRole("region", {
      name: "Diff for src/main.ts",
    });
    await waitFor(() => expect(region).toHaveTextContent("before"));
    expect(patches).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByText("Indexing…")).not.toBeInTheDocument(),
    );
    fireEvent.keyDown(window, { key: "Escape" });
    const fresh = structuredClone(snapshot);
    fresh.refs.baseSha = "c".repeat(40);
    fresh.refs.startSha = "c".repeat(40);
    fresh.files.push({
      ...snapshot.files[0],
      oldPath: "added.txt",
      newPath: "added.txt",
      changeKind: "added",
      patch: "@@ -0,0 +1 @@\n+newly visible file",
    });
    load.mockResolvedValueOnce(fresh);
    patches.mockResolvedValue(
      "@@ -1 +1 @@\n-new comparison base\n+unchanged head",
    );
    await userEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Diff for src/main.ts" }),
      ).toHaveTextContent("new comparison base"),
    );
    expect(
      screen.getByRole("region", { name: "Diff for src/main.ts" }),
    ).not.toBe(region);
    expect(
      screen.getByRole("region", { name: "Diff for added.txt" }),
    ).toHaveTextContent("newly visible file");
    expect(patches).toHaveBeenLastCalledWith(
      connection.id,
      "42",
      "7",
      "src/main.ts",
      "src/main.ts",
      3,
      { mode: "target" },
      fresh.refs,
    );
  });

  it("reads a pinned context window without requesting another full file patch", async () => {
    const client = configuredClient();
    const source = await client.getReviewDiff();
    source.files[0].patch = "@@ -1,5 +1,5 @@\n context\n-old\n+new\n three\n four\n five";
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(source);
    const patch = vi.spyOn(client, "getReviewDiffFilePatch");
    const context = vi.spyOn(client, "getReviewDiffFileContext").mockResolvedValue({
      oldStart: 6, newStart: 6, lines: ["expanded context only"], totalLines: 6,
    });
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(await screen.findByRole("button", { name: "Show 20 lines after this hunk" }));
    expect(context).toHaveBeenCalledWith("gitlab-1", "42", {
      baseSha: "a".repeat(40), startSha: "a".repeat(40), headSha: "b".repeat(40),
    }, "src/main.ts", { oldStart: 6, newStart: 6, length: null, direction: "after" });
    expect((await screen.findAllByText("expanded context only"))[0]).toBeVisible();
    expect(screen.queryByRole("button", { name: /Show 20 lines/ })).toBeNull();
    expect(patch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Find in diff" }));
    const field = screen.getByRole("search").querySelector("input")!;
    fireEvent.change(field, { target: { value: "expanded context only" } });
    await waitFor(() => expect(document.querySelector("[data-diff-find-current]"))
      .toHaveTextContent("expanded context only"));
  });

  it("saves a self-hosted OAuth connection without exposing a token", async () => {
    const client = new FakeReviewClient();
    const save = vi.spyOn(client, "saveReviewConnection");
    const start = vi.spyOn(client, "startOAuth");
    render(<ReviewPanel />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add connection" }),
    );
    await userEvent.clear(screen.getByLabelText("Site URL"));
    await userEvent.type(
      screen.getByLabelText("Site URL"),
      "https://gitlab.example.test",
    );
    await userEvent.type(
      screen.getByLabelText("OAuth client ID"),
      "public-client",
    );
    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with GitLab" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "https://gitlab.example.test",
          forge: "gitlab",
          oauthClientId: "public-client",
        }),
      ),
    );
    expect(save.mock.calls[0][0]).not.toHaveProperty("token");
    expect(start).toHaveBeenCalledWith("gitlab-1");
    await waitFor(
      () =>
        expect(
          screen.queryByRole("dialog", { name: "Connection" }),
        ).not.toBeInTheDocument(),
      { timeout: 2000 },
    );
  });
  it("returns to native review automatically after browser OAuth succeeds", async () => {
    const client = new FakeReviewClient();
    const start = vi.spyOn(client, "startOAuth");
    const embedded = vi.spyOn(client, "startReviewWebLogin");
    render(<ReviewPanel />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add connection" }),
    );
    await userEvent.clear(screen.getByLabelText("Site URL"));
    await userEvent.type(
      screen.getByLabelText("Site URL"),
      "https://gitlab.example.test",
    );
    await userEvent.type(
      screen.getByLabelText("OAuth client ID"),
      "public-client",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with GitLab" }),
    );
    expect(
      await screen.findByLabelText("Authorization code"),
    ).toHaveTextContent("CODE-1234");
    await waitFor(
      () =>
        expect(
          screen.queryByRole("dialog", { name: "Connection" }),
        ).not.toBeInTheDocument(),
      { timeout: 2000 },
    );
    expect(start).toHaveBeenCalledWith("gitlab-1");
    expect(embedded).not.toHaveBeenCalled();
    expect(client.gitlabConnections[0].authMethod).toBe("oauth");
  });

  it("keeps an expired legacy session in reviews and offers its existing website and retry without opening OAuth", async () => {
    const client = new FakeReviewClient();
    const webConnection = {
      ...structuredClone(connection),
      hasToken: false,
    };
    client.gitlabConnections = [webConnection];
    client.gitlabMergeRequests = [structuredClone(mergeRequest)];
    const list = client.listReviewMergeRequestPage.bind(client);
    let signedIn = false;
    vi.spyOn(client, "listReviewMergeRequestPage").mockImplementation((id, query) => signedIn
      ? list(id, query)
      : Promise.reject(new Error("invalid input: GitLab web session expired; sign in to continue")));
    const onWebLoginRequired = vi.fn();
    const onOpenWebUrl = vi.fn();
    const oauth = vi.spyOn(client, "startOAuth");
    render(
      <ReviewPanel
        onWebLoginRequired={onWebLoginRequired}
        onOpenWebUrl={onOpenWebUrl}
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "GitLab session unavailable" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
    expect(onWebLoginRequired).toHaveBeenCalledWith(webConnection);

    await userEvent.click(screen.getByRole("button", { name: "Open GitLab website" }));
    expect(onOpenWebUrl).toHaveBeenCalledExactlyOnceWith(connection.id, connection.baseUrl);
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
    signedIn = true;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: mergeRequest.title })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "GitLab session unavailable" })).not.toBeInTheDocument();
    expect(oauth).not.toHaveBeenCalled();
  });

  it("shows a web-session permission failure as an error without treating the logged-in account as expired", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [{ ...structuredClone(connection), authMethod: "legacy", hasToken: false }];
    const message = "MiaoGit operation failed: GitLab web session lacks permission for this action (403): insufficient_scope";
    vi.spyOn(client, "listReviewMergeRequestPage").mockRejectedValue(new Error(message));
    const required = vi.fn();
    const oauth = vi.spyOn(client, "startOAuth");
    render(<ReviewPanel onWebLoginRequired={required} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("heading", { name: "GitLab session unavailable" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
    expect(required).not.toHaveBeenCalled();
    expect(oauth).not.toHaveBeenCalled();
  });

  it("leaves an OAuth authorization failure distinct from the website session", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [{ ...structuredClone(connection), authMethod: "oauth", hasToken: false }];
    const message = "invalid input: Authorization expired; sign in again";
    vi.spyOn(client, "listReviewMergeRequestPage").mockRejectedValue(new Error(message));
    const required = vi.fn();
    render(<ReviewPanel onWebLoginRequired={required} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("heading", { name: "GitLab session unavailable" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
    expect(required).not.toHaveBeenCalled();
  });

  it("refreshes catalog and the current review connection on reactivation without switching to the website's first connection", async () => {
    const client = configuredClient();
    const other = { ...structuredClone(connection), id: "other-account", displayName: "Other account" };
    const otherMr = { ...structuredClone(mergeRequest), connectionId: other.id, iid: "8", title: "Selected account review" };
    client.gitlabConnections.push(other);
    client.gitlabMergeRequests.push(otherMr);
    const catalog = vi.spyOn(client, "listReviewConnections");
    const list = vi.spyOn(client, "listReviewMergeRequestPage");
    const view = render(<ReviewPanel active />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    expect(catalog).toHaveBeenCalledOnce();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Review connection" }), other.id);
    await screen.findByRole("heading", { name: otherMr.title });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    view.rerender(<ReviewPanel active={false} />);
    catalog.mockClear(); list.mockClear();
    client.gitlabConnections[1] = { ...other, displayName: "Updated selected account", updatedAt: "2026-11-30T09:00:00Z" };
    client.gitlabMergeRequests[1] = { ...otherMr, title: "Reloaded after website sign-in" };
    view.rerender(<ReviewPanel active />);
    expect(await screen.findByRole("button", { name: /Reloaded after website sign-in/ })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    expect(catalog).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "Review connection" })).toHaveValue(other.id);
    expect(screen.getByRole("option", { name: "Updated selected account" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: otherMr.title })).toBeVisible();
    expect(list.mock.calls.some(([id, query]) => id === other.id && query.perPage === 50)).toBe(true);
    expect(list.mock.calls.every(([id]) => id === other.id)).toBe(true);
    catalog.mockClear(); list.mockClear();
    view.rerender(<ReviewPanel active />);
    await act(async () => {});
    expect(catalog).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it.each(["success", "failure"] as const)("discards an older same-connection list %s after reactivation succeeds", async outcome => {
    const client = configuredClient();
    client.gitlabConnections[0] = { ...client.gitlabConnections[0], authMethod: "legacy", hasToken: false };
    const baseline = client.listReviewMergeRequestPage.bind(client);
    const oldPage = await baseline(connection.id, { perPage: 50 });
    oldPage.items[0].title = "Stale list before website login";
    let resolveOld!: (page: typeof oldPage) => void;
    let rejectOld!: (reason: Error) => void;
    const pendingOld = new Promise<typeof oldPage>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    let delayOld = false;
    let oldRequests = 0;
    vi.spyOn(client, "listReviewMergeRequestPage").mockImplementation((id, query) => {
      if (delayOld && query.perPage === 50) { oldRequests += 1; return pendingOld; }
      return baseline(id, query);
    });
    const oauth = vi.spyOn(client, "startOAuth");
    const view = render(<ReviewPanel active />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    delayOld = true;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(oldRequests).toBeGreaterThan(0));
    view.rerender(<ReviewPanel active={false} />);
    delayOld = false;
    client.gitlabMergeRequests[0] = { ...client.gitlabMergeRequests[0], title: "Fresh list after website login" };
    view.rerender(<ReviewPanel active />);
    await screen.findByRole("button", { name: /Fresh list after website login/ });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    await act(async () => {
      if (outcome === "failure") rejectOld(new Error("invalid input: GitLab web session expired; sign in to continue"));
      else resolveOld(oldPage);
    });
    expect(screen.getByRole("button", { name: /Fresh list after website login/ })).toBeVisible();
    expect(screen.getByRole("heading", { name: mergeRequest.title })).toBeVisible();
    expect(screen.queryByText("Stale list before website login")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "GitLab session unavailable" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
    expect(oauth).not.toHaveBeenCalled();
  });

  it("lets the user refresh again when reactivation's catalog lookup fails while an older list was loading", async () => {
    const client = configuredClient();
    const baseline = client.listReviewMergeRequestPage.bind(client);
    let rejectOld!: (reason: Error) => void;
    const pendingOld = new Promise<Awaited<ReturnType<typeof baseline>>>((_resolve, reject) => { rejectOld = reject; });
    let delayOld = false;
    let pendingRequests = 0;
    vi.spyOn(client, "listReviewMergeRequestPage").mockImplementation((id, query) => {
      if (delayOld && query.perPage === 50) { pendingRequests += 1; return pendingOld; }
      return baseline(id, query);
    });
    const catalog = vi.spyOn(client, "listReviewConnections");
    const view = render(<ReviewPanel active />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    delayOld = true;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(pendingRequests).toBeGreaterThan(0));
    view.rerender(<ReviewPanel active={false} />);
    catalog.mockRejectedValueOnce(new Error("Could not refresh the connection catalog"));
    view.rerender(<ReviewPanel active />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh the connection catalog");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await act(async () => rejectOld(new Error("invalid input: GitLab web session expired; sign in to continue")));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh the connection catalog");
    delayOld = false;
    client.gitlabMergeRequests[0] = { ...client.gitlabMergeRequests[0], title: "Manual retry after catalog failure" };
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: /Manual retry after catalog failure/ })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    expect(screen.queryByRole("dialog", { name: "Connection" })).not.toBeInTheDocument();
  });

  it("creates a merge request from an existing Review branch", async () => {
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewMergeRequest");
    render(<ReviewPanel />);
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
    await waitFor(() => expect(client.listReviewBranches).toBeDefined());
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
          removeSourceBranch: false,
        }),
      ),
    );
    expect(
      await screen.findByText("Merge request created in Review."),
    ).toBeVisible();
  });

  it("creates a pipeline with variables and typed inputs", async () => {
    const client = configuredClient();
    const create = vi.spyOn(client, "createReviewPipeline");
    render(<ReviewPanel />);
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
    const client = configuredClient();
    client.gitlabMergeRequests.push({
      ...structuredClone(mergeRequest),
      iid: "8",
      remoteId: "708",
      title: "Second review",
    });
    const update = vi.spyOn(client, "updateReviewMergeRequest");
    const operate = vi.spyOn(client, "operateReviewMergeRequest");
    render(<ReviewPanel />);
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
    const client = configuredClient();
    vi.spyOn(client, "listReviewPipelines").mockResolvedValue({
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
    } as ReviewPipelinePage);
    const action = vi.spyOn(client, "actOnReviewPipeline");
    render(<ReviewPanel />);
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
      await screen.findByText("Pipeline retry requested in Review."),
    ).toBeVisible();
  });

  it("polls a canceling pipeline until Review reports its terminal status", async () => {
    const client = configuredClient();
    const runningPipeline = {
      id: "91",
      sha: "b".repeat(40),
      ref: "feature/gitlab",
      status: "running",
      webUrl: "https://gitlab.example.test/pipelines/91",
    };
    const list = vi
      .spyOn(client, "listReviewPipelines")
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
      } as ReviewPipelinePage)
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
      } as ReviewPipelinePage);
    vi.spyOn(client, "actOnReviewPipeline").mockResolvedValue(runningPipeline);
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Cancel" }),
    );

    expect(await screen.findByText("Canceling")).toBeVisible();
    await waitFor(() => expect(screen.getByText("Canceled")).toBeVisible(), {
      timeout: 4_000,
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("loads coverage and unit-test report summaries only when a pipeline expands", async () => {
    const client = configuredClient();
    vi.spyOn(client, "listReviewPipelines").mockResolvedValue({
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
    } as ReviewPipelinePage);
    const report = vi.spyOn(client, "getReviewPipelineReport");
    vi.spyOn(client, "listReviewPipelineJobs").mockResolvedValue({
      items: [
        {
          id: "101",
          name: "lint",
          stage: "verify",
          status: "success",
          webUrl: "https://gitlab.example.test/jobs/101",
          artifacts: [
            {
              file_type: "codequality",
              filename: "gl-code-quality-report.json",
            },
          ],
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
    render(<ReviewPanel />);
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
    const client = configuredClient();
    client.gitlabDiscussions = ["one", "two"].map((id) => ({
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
    const resolve = vi.spyOn(client, "resolveReviewDiscussion");
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: "Add local large-MR review" });
    await userEvent.click(screen.getByRole("tab", { name: "Discussions" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Resolve all" }),
    );
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(resolve.mock.calls.map((call) => call[3])).toEqual(["one", "two"]);
    expect(resolve.mock.calls.every((call) => call[4] === true)).toBe(true);
  });

  it("skips aggregate startup polling and notifications in diff-only mode with a preferred connection", async () => {
    const client = configuredClient();
    const listConnections = vi.spyOn(client, "listReviewConnections");
    const prefs = vi.spyOn(client, "getReviewNotificationPreferences");
    const unread = vi.spyOn(client, "getReviewUnreadCount");
    const subscribe = vi.spyOn(client, "onReviewNotification");
    const request = {
      requestId: "diff-only-startup",
      connectionId: connection.id,
      pageId: "main",
      url: `${mergeRequest.webUrl}/diffs`,
    };
    render(
      <ReviewPanel
        preferredConnection={connection}
        routeRequest={request}
        webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0, active: true }}
      />,
    );
    expect(
      await screen.findByRole("region", { name: "Expanded side-by-side diff" }),
    ).toBeVisible();
    expect(listConnections).not.toHaveBeenCalled();
    expect(prefs).not.toHaveBeenCalled();
    expect(unread).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("clears the find index on close and batches missing native files when reopening find", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files = [
      { ...snapshot.files[0], oldPath: "first.ts", newPath: "first.ts", patch: null },
      { ...snapshot.files[0], oldPath: "second.ts", newPath: "second.ts", patch: null },
    ];
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    const batch = vi.spyOn(client, "getReviewDiffFilePatches").mockResolvedValue([
      { oldPath: "first.ts", newPath: "first.ts", patch: "@@ -1 +1 @@\n-a\n+batch needle one" },
      { oldPath: "second.ts", newPath: "second.ts", patch: "@@ -1 +1 @@\n-b\n+batch needle two" },
    ]);
    render(<ReviewPanel />);
    await screen.findByRole("heading", { name: mergeRequest.title });
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await userEvent.click(await screen.findByRole("button", { name: "Find in diff" }));
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    const findInput = screen.getByLabelText("Find text in diff");
    await userEvent.type(findInput, "batch needle");
    await waitFor(() =>
      expect(within(findInput.parentElement!).getByRole("status")).toHaveTextContent("1/2"),
    );
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("Find text in diff")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Find in diff" }));
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(2));
  });

  it("unloads offscreen continuous files while keeping files with open comment editors mounted", async () => {
    const observers = new Map<Element, IntersectionObserverCallback>();
    const visibleSections = new Set<Element>();
    const deliver = (target: Element, isIntersecting: boolean) => {
      for (const [element, callback] of [...observers.entries()]) {
        if (element === target || target.contains(element)) {
          callback(
            [{ isIntersecting, target: element } as unknown as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        }
      }
    };
    const OriginalObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) { this.callback = callback; }
      observe(element: Element) {
        observers.set(element, this.callback);
        for (const section of visibleSections) {
          if (section !== element && section.contains(element)) {
            queueMicrotask(() => {
              if (observers.get(element) === this.callback) {
                this.callback(
                  [{ isIntersecting: true, target: element } as unknown as IntersectionObserverEntry],
                  {} as IntersectionObserver,
                );
              }
            });
            break;
          }
        }
      }
      disconnect() {
        for (const [el, cb] of observers) {
          if (cb === this.callback) observers.delete(el);
        }
      }
      unobserve(element: Element) { observers.delete(element); }
    } as unknown as typeof IntersectionObserver;
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    snapshot.files = [
      { ...snapshot.files[0], oldPath: "alpha.ts", newPath: "alpha.ts", patch: null },
      { ...snapshot.files[0], oldPath: "beta.ts", newPath: "beta.ts", patch: null },
    ];
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(async (_c, _p, _i, oldPath) =>
      oldPath === "alpha.ts" ? "@@ -1 +1 @@\n-oldA\n+newA" : "@@ -1 +1 @@\n-oldB\n+newB",
    );
    vi.spyOn(client, "getReviewDiffFilePatches").mockResolvedValue([
      { oldPath: "alpha.ts", newPath: "alpha.ts", patch: "@@ -1 +1 @@\n-oldA\n+newA" },
      { oldPath: "beta.ts", newPath: "beta.ts", patch: "@@ -1 +1 @@\n-oldB\n+newB" },
    ]);
    const draftChange = vi.fn();
    try {
      render(
        <ReviewPanel
          preferredConnection={connection}
          routeRequest={{ requestId: "offscreen-unload", connectionId: connection.id, pageId: "main", url: `${mergeRequest.webUrl}/diffs` }}
          webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0, active: true }}
          onDraftChange={draftChange}
        />,
      );
      await screen.findByRole("region", { name: "Expanded side-by-side diff" });
      const alpha = await screen.findByLabelText("Diff for alpha.ts");
      const beta = await screen.findByLabelText("Diff for beta.ts");
      act(() => {
        visibleSections.add(alpha);
        visibleSections.add(beta);
        deliver(alpha, true);
        deliver(beta, true);
      });
      expect(await screen.findByText("newA")).toBeVisible();
      expect(await screen.findByText("newB")).toBeVisible();
      await userEvent.click(within(alpha).getByRole("button", { name: "Comment on new line 1" }));
      const editor = within(alpha).getByRole("textbox", { name: "Inline comment" });
      await userEvent.type(editor, "Keep alpha draft");
      await waitFor(() => expect(draftChange).toHaveBeenLastCalledWith(true));
      act(() => {
        visibleSections.delete(alpha);
        visibleSections.delete(beta);
        deliver(alpha, false);
        deliver(beta, false);
      });
      await waitFor(() => expect(within(beta).getByText("Scroll to load this file…")).toBeVisible());
      expect(beta.querySelector("header")).not.toHaveClass("sticky");
      expect(within(alpha).getByRole("textbox", { name: "Inline comment" })).toHaveValue("Keep alpha draft");
      expect(within(alpha).getByRole("textbox", { name: "Inline comment" })).toHaveFocus();
      act(() => {
        visibleSections.add(beta);
        deliver(beta, true);
      });
      expect(await within(beta).findByText("newB")).toBeVisible();
      expect(beta.querySelector("header")).toHaveClass("sticky");
    } finally {
      globalThis.IntersectionObserver = OriginalObserver;
    }
  });

  it("virtualizes large continuous diffs, jumps deeply without mounting all files, and pins open inline editors with focus", async () => {
    const client = configuredClient();
    const snapshot = await client.getReviewDiff();
    const template = snapshot.files[0];
    snapshot.files = Array.from({ length: 120 }, (_, index) => {
      const dir = String(Math.floor(index / 10)).padStart(2, "0");
      const num = String(index).padStart(3, "0");
      const path = `dir${dir}/file_${num}.ts`;
      return {
        ...template,
        oldPath: path,
        newPath: path,
        additions: 1,
        deletions: 1,
        patch: null,
      };
    });
    vi.spyOn(client, "getReviewDiff").mockResolvedValue(snapshot);
    vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(
      async (_c, _p, _i, oldPath) => `@@ -1 +1 @@\n-removed_placeholder\n+new:${oldPath}`,
    );
    vi.spyOn(client, "getReviewDiffFilePatches").mockImplementation(
      async (_c, _p, _i, files) =>
        files.map((item) => ({
          oldPath: item.oldPath,
          newPath: item.newPath,
          patch: `@@ -1 +1 @@\n-removed_placeholder\n+new:${item.oldPath}`,
        })),
    );

    render(
      <ReviewPanel
        preferredConnection={connection}
        routeRequest={{
          requestId: "virtual-continuous-large",
          connectionId: connection.id,
          pageId: "main",
          url: `${mergeRequest.webUrl}/diffs`,
        }}
        webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0, active: true }}
      />,
    );

    await screen.findByRole("region", { name: "Expanded side-by-side diff" });
    const continuous = screen.getByLabelText("Continuous file diffs");
    Object.defineProperty(continuous, "clientHeight", {
      configurable: true,
      value: 600,
    });
    const mountedSections = () =>
      continuous.querySelectorAll("section.gitlab-diff-file");

    expect(mountedSections().length).toBeGreaterThan(0);
    expect(mountedSections().length).toBeLessThan(25);
    expect(continuous.querySelectorAll("[data-diff-spacer]").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Diff for dir09/file_095.ts")).not.toBeInTheDocument();

    // Open an inline comment composer on file 0 and verify focus + draft survive scrolling far away and back.
    const firstSection = await screen.findByLabelText("Diff for dir00/file_000.ts");
    expect(await within(firstSection).findByText("new:dir00/file_000.ts")).toBeVisible();
    await userEvent.click(
      within(firstSection).getByRole("button", { name: "Comment on new line 1" }),
    );
    const editor = within(firstSection).getByRole("textbox", { name: "Inline comment" });
    await userEvent.type(editor, "Pinned draft across virtual scroll");
    expect(editor).toHaveFocus();

    continuous.scrollTop = 12_000;
    fireEvent.scroll(continuous);
    await waitFor(() => {
      expect(screen.queryByLabelText("Diff for dir00/file_001.ts")).not.toBeInTheDocument();
    });
    expect(mountedSections().length).toBeLessThan(25);
    expect(screen.getByLabelText("Diff for dir00/file_000.ts")).toBeInTheDocument();
    expect(within(firstSection).getByRole("textbox", { name: "Inline comment" })).toHaveValue(
      "Pinned draft across virtual scroll",
    );
    expect(within(firstSection).getByRole("textbox", { name: "Inline comment" })).toHaveFocus();

    continuous.scrollTop = 0;
    fireEvent.scroll(continuous);
    await waitFor(() => {
      expect(screen.getByLabelText("Diff for dir00/file_001.ts")).toBeInTheDocument();
    });
    expect(within(firstSection).getByRole("textbox", { name: "Inline comment" })).toHaveValue(
      "Pinned draft across virtual scroll",
    );
    expect(within(firstSection).getByRole("textbox", { name: "Inline comment" })).toHaveFocus();

    // Jump deeply via file search without mounting the whole 120-file list.
    const searchInput = screen.getByPlaceholderText("Search files");
    await userEvent.type(searchInput, "file_095");
    const targetRow = await screen.findByTitle("dir09/file_095.ts");
    await userEvent.click(targetRow);
    const targetSection = await screen.findByLabelText("Diff for dir09/file_095.ts");
    expect(await within(targetSection).findByText("new:dir09/file_095.ts")).toBeVisible();
    expect(mountedSections().length).toBeLessThan(25);
  });
});

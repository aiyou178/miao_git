import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MiaoGitShell } from "../../app/MiaoGitShell";
import { restoreTabs } from "../../app/browserTabs";
import { githubConnection, githubRequest } from "../fixtures/github";
import { FakeReviewClient } from "../support/fakeReviewClient";

const connection = { ...githubConnection, id: "site", forge: "gitlab" as const,
  displayName: "GitLab",
  baseUrl: "https://gitlab.example.test", normalizedOrigin: "https://gitlab.example.test",
  apiBaseUrl: "https://gitlab.example.test/api/v4/" };
const mr = { ...githubRequest, connectionId: connection.id, forge: "gitlab" as const,
  projectId: "42", projectPath: "team/repo", webUrl: `${connection.baseUrl}/team/repo/-/merge_requests/7` };

function restoredDiff(stage: "resolve" | "diff" | "commit") {
  const client = new FakeReviewClient();
  client.gitlabConnections = [connection];
  client.gitlabMergeRequests = [mr];
  const url = stage === "commit"
    ? `${connection.baseUrl}/team/repo/-/commit/${"b".repeat(40)}`
    : `${mr.webUrl}/diffs?diff_id=44`;
  localStorage.setItem("miaogit.web-pages", JSON.stringify({ site: {
    pages: [{ id: "main", initialUrl: url }], activePageId: "main",
  } }));
  const request = { requestId: "restart", connectionId: connection.id, pageId: "main", url,
    committedNavigation: true, commit: stage === "commit", versionId: stage === "commit" ? undefined : "44" };
  const showPanel = client.showReviewWebPanel.bind(client);
  let reported = false;
  const show = vi.spyOn(client, "showReviewWebPanel").mockImplementation(async (...args) => {
    await showPanel(...args);
    if (!reported) {
      reported = true;
      client.gitlabLocalDiffListeners.forEach(report => report(request));
    }
  });
  const load = vi.spyOn(client, stage === "resolve" ? "resolveReviewMergeRequest"
    : stage === "diff" ? "getReviewDiff" : "getReviewCommitDiff");
  load.mockRejectedValueOnce(Error("Connection temporarily unavailable"));
  return { client, url, request, show, load,
    navigate: vi.spyOn(client, "navigateReviewWebPanel"),
    hide: vi.spyOn(client, "hideReviewWebPanel") };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe("native diff fallback after restart", () => {
  it.each(["resolve", "diff", "commit"] as const)("falls back to the exact website comparison after a %s failure without repeating native loads", async stage => {
    const { url, show, load, navigate } = restoredDiff(stage);
    render(<MiaoGitShell />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(connection.id, "main", url, true));
    expect(screen.getByRole("textbox", { name: "Website address" })).toHaveValue(url);
    expect(restoreTabs(connection.id).pages[0].initialUrl).toBe(url);
    expect(await screen.findByRole("button", { name: "Reload website" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledTimes(2);
  });
});

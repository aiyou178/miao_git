import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FakeGitLabClient } from "../../test/fakeGitLabClient";
import { GitLabCommitDiffPanel } from "./GitLabCommitDiffPanel";
import {
  isGitLabCommitRoute,
  isGitLabMergeRequestDiffRoute,
} from "./gitlabCommitRoute";

const request = {
  requestId: "history-commit",
  connectionId: "site",
  pageId: "main",
  url: `https://gitlab.example.test/team/miaogit/-/commit/${"b".repeat(40)}`,
};

describe("repository commit diffs", () => {
  it("loads without a merge request, supports whitespace, context and unified rendering", async () => {
    const client = new FakeGitLabClient();
    const resolveMr = vi.spyOn(client, "resolveGitLabMergeRequest");
    const load = vi.spyOn(client, "getGitLabCommitDiff");
    const patch = vi.spyOn(client, "getGitLabCommitFilePatch");
    const handled = vi.fn();
    const exit = vi.fn();
    render(
      <GitLabCommitDiffPanel
        request={request}
        onRouteHandled={handled}
        onExit={exit}
      />,
    );
    expect(
      await screen.findByRole("region", { name: "Local commit diff" }),
    ).toBeVisible();
    expect(screen.getByText("Repository history commit")).toBeVisible();
    expect(resolveMr).not.toHaveBeenCalled();
    expect(handled).toHaveBeenCalledWith({ request, ok: true });
    fireEvent.click(screen.getByRole("button", { name: "More context" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "site",
        "42",
        "b".repeat(40),
        "src/main.ts",
        "src/main.ts",
        23,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Diff view mode"), {
      target: { value: "unified" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Ignore whitespace" }),
    );
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith("site", request.url, true),
    );
    expect(
      await screen.findByRole("region", { name: "Local commit diff" }),
    ).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(exit).toHaveBeenCalledOnce();
  });

  it("requests a native Markdown model for a repository commit without enabling MR comments", async () => {
    const client = new FakeGitLabClient();
    const data = await client.getGitLabCommitDiff("site", request.url);
    data.diff.files = [{ ...data.diff.files[0], oldPath: "docs/old.md", newPath: "docs/guide.md", patch: "@@ -1 +1 @@\n-old\n+new" }];
    vi.spyOn(client, "getGitLabCommitDiff").mockResolvedValue(data);
    const markdown = vi.spyOn(client, "getGitLabCommitFileMarkdown");
    render(<GitLabCommitDiffPanel request={request} onRouteHandled={vi.fn()} onExit={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rendered markdown" }));
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeVisible();
    expect(markdown).toHaveBeenCalledWith("site", "42", data.commit.id, "docs/old.md", "docs/guide.md");
    expect(screen.queryByRole("button", { name: /Comment on/ })).not.toBeInTheDocument();
  });

  it("reports initial loading failures so the shell can fall back to GitLab", async () => {
    const client = new FakeGitLabClient();
    vi.spyOn(client, "getGitLabCommitDiff").mockRejectedValue(
      new Error("Commit unavailable"),
    );
    const handled = vi.fn();
    render(
      <GitLabCommitDiffPanel
        request={request}
        onRouteHandled={handled}
        onExit={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(handled).toHaveBeenCalledWith({
        request,
        ok: false,
        error: "Error: Commit unavailable",
      }),
    );
  });

  it("previews an image added by a root commit without loading a missing old side", async () => {
    const client = new FakeGitLabClient();
    const value = await client.getGitLabCommitDiff("site", request.url);
    vi.spyOn(client, "getGitLabCommitDiff").mockResolvedValue({
      ...value,
      commit: { ...value.commit, parentIds: [] },
      diff: {
        ...value.diff,
        files: [
          {
            oldPath: "image.png",
            newPath: "image.png",
            changeKind: "added",
            binary: true,
            tooLarge: false,
          },
        ],
      },
    });
    const blob = vi.spyOn(client, "getGitLabCommitFileBlob");
    render(
      <GitLabCommitDiffPanel
        request={request}
        onRouteHandled={vi.fn()}
        onExit={vi.fn()}
      />,
    );
    expect(
      await screen.findByRole("img", { name: "new version of image.png" }),
    ).toBeVisible();
    expect(blob).toHaveBeenCalledExactlyOnceWith(
      "site",
      "42",
      "b".repeat(40),
      "image.png",
      "new",
    );
  });

  it("ignores a stale commit load when another commit is selected", async () => {
    const client = new FakeGitLabClient();
    let finish!: (
      value: Awaited<ReturnType<FakeGitLabClient["getGitLabCommitDiff"]>>,
    ) => void;
    const pending = new Promise<
      Awaited<ReturnType<FakeGitLabClient["getGitLabCommitDiff"]>>
    >((resolve) => {
      finish = resolve;
    });
    const value = await client.getGitLabCommitDiff("site", request.url);
    vi.spyOn(client, "getGitLabCommitDiff")
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({
        ...value,
        commit: { ...value.commit, title: "Newer selection" },
      });
    const handled = vi.fn();
    const view = render(
      <GitLabCommitDiffPanel
        request={request}
        onRouteHandled={handled}
        onExit={vi.fn()}
      />,
    );
    const next = {
      ...request,
      requestId: "new-selection",
      url: request.url.replace("b".repeat(40), "c".repeat(40)),
    };
    view.rerender(
      <GitLabCommitDiffPanel
        request={next}
        onRouteHandled={handled}
        onExit={vi.fn()}
      />,
    );
    await screen.findByText("Newer selection");
    await act(async () => finish(value));
    expect(
      screen.queryByText("Repository history commit"),
    ).not.toBeInTheDocument();
    expect(handled).toHaveBeenCalledTimes(1);
    expect(handled).toHaveBeenCalledWith({ request: next, ok: true });
  });

  it("recognizes commit pages while leaving history and MR pages alone", () => {
    expect(isGitLabCommitRoute(request.url)).toBe(true);
    expect(
      isGitLabCommitRoute(request.url.slice(0, -33) + "?view=parallel#file"),
    ).toBe(true);
    for (const url of [
      "invalid",
      "https://gitlab.example.test/team/app/-/commits/main",
      "https://gitlab.example.test/team/app/-/commit/not-a-sha",
      "https://gitlab.example.test/team/app/-/merge_requests/2/diffs",
    ])
      expect(isGitLabCommitRoute(url)).toBe(false);
  });

  it("recognizes merge request diff pages for restored local routes", () => {
    expect(
      isGitLabMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2/diffs?diff_id=44",
      ),
    ).toBe(true);
    expect(
      isGitLabMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2/changes",
      ),
    ).toBe(true);
    expect(
      isGitLabMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2",
      ),
    ).toBe(false);
  });
});

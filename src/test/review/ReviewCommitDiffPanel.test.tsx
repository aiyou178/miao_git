import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FakeReviewClient } from "../support/fakeReviewClient";
import { ReviewCommitDiffPanel } from "../../features/review/ReviewCommitDiffPanel";
import {
  isReviewCommitRoute,
  isReviewMergeRequestDiffRoute,
} from "../../features/review/reviewCommitRoute";

const request = {
  requestId: "history-commit",
  connectionId: "site",
  pageId: "main",
  url: `https://gitlab.example.test/team/miaogit/-/commit/${"b".repeat(40)}`,
};

describe("repository commit diffs", () => {
  it("opens the catalog while the selected patch is still pending", async () => {
    const client = new FakeReviewClient();
    const data = await client.getReviewCommitDiff("site", request.url);
    data.diff.files[0].patch = null;
    vi.spyOn(client, "getReviewCommitDiff").mockResolvedValue(data);
    let finish!: (text: string) => void;
    vi.spyOn(client, "getReviewCommitFilePatch").mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const handled = vi.fn();
    render(<ReviewCommitDiffPanel request={request} onRouteHandled={handled} onExit={() => {}} />);
    expect(await screen.findByRole("region", { name: "Local commit diff" })).toBeVisible();
    expect(screen.getByRole("treeitem", { name: /main.ts/ })).toBeVisible();
    expect(handled).toHaveBeenCalledWith({ request, ok: true });
    expect(await screen.findByRole("status")).toHaveTextContent("Loading exact local file");
    await act(async () => { finish("@@ -1 +1 @@\n-before\n+ready"); });
    expect(await screen.findByText("ready")).toBeVisible();
  });
  it("opens a commit's changed file in a new website tab", async () => {
    const client = new FakeReviewClient();
    const data = await client.getReviewCommitDiff("site", request.url);
    const urls = await client.getFileLinks("site", data.projectId, data.diff.refs);
    let finish!: (value: typeof urls) => void;
    const links = vi.spyOn(client, "getFileLinks").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const open = vi.fn();
    render(<ReviewCommitDiffPanel request={request} onOpenWebUrl={open} onRouteHandled={vi.fn()} onExit={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "View file src/main.ts" }));
    expect(links).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    await act(async () => finish(urls));
    await waitFor(() => expect(open).toHaveBeenCalledWith("site", expect.stringContaining(`/blob/${data.diff.refs.headSha}/src/main.ts`), true));
    expect(links).toHaveBeenCalledExactlyOnceWith("site", data.projectId, data.diff.refs);
  });
  it.each(["success", "failure"])("does not reuse another commit's file links while new links load (%s)", async (outcome) => {
    const client = new FakeReviewClient();
    const getLinks = client.getFileLinks.bind(client);
    const next = { ...request, requestId: "next-commit", url: request.url.replace("b".repeat(40), "c".repeat(40)) };
    const data = await client.getReviewCommitDiff("site", next.url);
    const nextLinks = await getLinks("site", data.projectId, data.diff.refs);
    let finish!: (value: typeof nextLinks) => void;
    let fail!: (reason: Error) => void;
    const links = vi.spyOn(client, "getFileLinks")
      .mockImplementationOnce(getLinks)
      .mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    const open = vi.fn();
    const handled = vi.fn();
    const exit = vi.fn();
    const view = render(<ReviewCommitDiffPanel request={request} onOpenWebUrl={open} onRouteHandled={handled} onExit={exit} />);
    fireEvent.click(await screen.findByRole("button", { name: "View file src/main.ts" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    open.mockClear();

    view.rerender(<ReviewCommitDiffPanel request={next} onOpenWebUrl={open} onRouteHandled={handled} onExit={exit} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "View file src/main.ts" })).toHaveAttribute("title", `View file at ${"c".repeat(8)}`));
    fireEvent.click(screen.getByRole("button", { name: "View file src/main.ts" }));
    expect(open).not.toHaveBeenCalled();
    if (outcome === "success") {
      await act(async () => finish(nextLinks));
      await waitFor(() => expect(open).toHaveBeenCalledWith("site", nextLinks.new + "src/main.ts", true));
    } else {
      await act(async () => fail(new Error("File links unavailable")));
      expect(await screen.findByRole("alert")).toHaveTextContent("File links unavailable");
      expect(open).not.toHaveBeenCalled();
    }
    expect(links).toHaveBeenCalledTimes(2);
  });

  it("loads one preceding window of the exact commit in unified mode", async () => {
    const client = new FakeReviewClient();
    const data = await client.getReviewCommitDiff("site", request.url);
    data.diff.files[0].patch = "@@ -3 +3 @@\n-before\n+after";
    vi.spyOn(client, "getReviewCommitDiff").mockResolvedValue(data);
    const load = vi.spyOn(client, "getReviewDiffFileContext").mockResolvedValue({
      oldStart: 1, newStart: 1, lines: ["first", "second"], totalLines: 3,
    });
    render(<ReviewCommitDiffPanel request={request} onRouteHandled={vi.fn()} onExit={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Diff view mode"), {target:{value:"unified"}});
    fireEvent.click(await screen.findByRole("button", { name: "Show 20 lines before this hunk" }));
    expect(await screen.findByText("first")).toBeVisible();
    expect(load).toHaveBeenCalledWith("site", data.projectId, data.diff.refs, "src/main.ts",
      {oldStart:1, newStart:1, direction:"before", length:2});
  });

  it("loads without a merge request, supports whitespace, context and unified rendering", async () => {
    const client = new FakeReviewClient();
    const resolveMr = vi.spyOn(client, "resolveReviewMergeRequest");
    const load = vi.spyOn(client, "getReviewCommitDiff");
    const patch = vi.spyOn(client, "getReviewCommitFilePatch");
    const handled = vi.fn();
    const exit = vi.fn();
    render(
      <ReviewCommitDiffPanel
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
    const client = new FakeReviewClient();
    const data = await client.getReviewCommitDiff("site", request.url);
    data.diff.files = [{ ...data.diff.files[0], oldPath: "docs/old.md", newPath: "docs/guide.md", patch: "@@ -1 +1 @@\n-old\n+new" }];
    vi.spyOn(client, "getReviewCommitDiff").mockResolvedValue(data);
    const markdown = vi.spyOn(client, "getReviewCommitFileMarkdown");
    render(<ReviewCommitDiffPanel request={request} onRouteHandled={vi.fn()} onExit={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rendered markdown" }));
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeVisible();
    expect(markdown).toHaveBeenCalledWith("site", "42", data.commit.id, "docs/old.md", "docs/guide.md");
    expect(screen.queryByRole("button", { name: /Comment on/ })).not.toBeInTheDocument();
  });

  it("previews textual SVG changes and can switch back to source", async () => {
    const client=new FakeReviewClient();const data=await client.getReviewCommitDiff("site",request.url);
    data.diff.files=[{...data.diff.files[0],oldPath:"logo.svg",newPath:"logo.svg",patch:"@@ -1 +1 @@\n-old\n+new"}];
    vi.spyOn(client,"getReviewCommitDiff").mockResolvedValue(data);const read=vi.spyOn(client,"getReviewCommitFileBlob");
    render(<ReviewCommitDiffPanel request={request} onRouteHandled={vi.fn()} onExit={vi.fn()}/>);
    expect(await screen.findByRole("img",{name:"new version of logo.svg"})).toBeVisible();expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button",{name:"Rendered image"}));
    expect(await screen.findByText("@@ -1 +1 @@")).toBeVisible();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("reports initial loading failures so the shell can fall back to Review", async () => {
    const client = new FakeReviewClient();
    vi.spyOn(client, "getReviewCommitDiff").mockRejectedValue(
      new Error("Commit unavailable"),
    );
    const handled = vi.fn();
    render(
      <ReviewCommitDiffPanel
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
    const client = new FakeReviewClient();
    const value = await client.getReviewCommitDiff("site", request.url);
    vi.spyOn(client, "getReviewCommitDiff").mockResolvedValue({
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
    const blob = vi.spyOn(client, "getReviewCommitFileBlob");
    render(
      <ReviewCommitDiffPanel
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
    const client = new FakeReviewClient();
    let finish!: (
      value: Awaited<ReturnType<FakeReviewClient["getReviewCommitDiff"]>>,
    ) => void;
    const pending = new Promise<
      Awaited<ReturnType<FakeReviewClient["getReviewCommitDiff"]>>
    >((resolve) => {
      finish = resolve;
    });
    const value = await client.getReviewCommitDiff("site", request.url);
    vi.spyOn(client, "getReviewCommitDiff")
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({
        ...value,
        commit: { ...value.commit, title: "Newer selection" },
      });
    const handled = vi.fn();
    const view = render(
      <ReviewCommitDiffPanel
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
      <ReviewCommitDiffPanel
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
    expect(isReviewCommitRoute(request.url)).toBe(true);
    expect(
      isReviewCommitRoute(request.url.slice(0, -33) + "?view=parallel#file"),
    ).toBe(true);
    for (const url of [
      "invalid",
      "https://gitlab.example.test/team/app/-/commits/main",
      "https://gitlab.example.test/team/app/-/commit/not-a-sha",
      "https://gitlab.example.test/team/app/-/merge_requests/2/diffs",
    ])
      expect(isReviewCommitRoute(url)).toBe(false);
  });

  it("recognizes merge request diff pages for restored local routes", () => {
    expect(
      isReviewMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2/diffs?diff_id=44",
      ),
    ).toBe(true);
    expect(
      isReviewMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2/changes",
      ),
    ).toBe(true);
    expect(
      isReviewMergeRequestDiffRoute(
        "https://gitlab.example.test/team/app/-/merge_requests/2",
      ),
    ).toBe(false);
  });
});

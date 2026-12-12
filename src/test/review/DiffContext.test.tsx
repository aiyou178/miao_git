import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { contextProps, contextRows, useDiffContext } from "../../features/review/DiffContext";
import { parseUnifiedDiff, ReviewSplitDiff } from "../../features/review/ReviewSplitDiff";
import { UnifiedDiff } from "../../features/review/ReviewPanel";
import { diffFindFileKey } from "../../features/review/reviewDiffFind";
import type { DiffContextPage, DiffSnapshot } from "../../features/review/types";
import { FakeReviewClient } from "../support/fakeReviewClient";

const patch = "@@ -1,2 +1,3 @@\n a\n-old\n+new\n+added\n@@ -46,2 +47,2 @@\n tail\n-last\n+end";
const up = "Show 20 lines before this hunk";
const down = "Show 20 lines after this hunk";
function page(start: number, count: number) {
  return { oldStart: start - 1, newStart: start, totalLines: 48,
    lines: Array.from({ length: count }, (_, index) => `hidden ${start + index}`) };
}
function Source({ diff, unified, editor }: { diff: DiffSnapshot; unified?: boolean; editor?: boolean }) {
  const file = diff.files[0];
  const { opened, expand } = useDiffContext("site", "repo", diff);
  const props = contextProps(file, expand, opened[diffFindFileKey(file.oldPath, file.newPath)]);
  const point = {side: "new" as const, newLine: 48};
  return unified ? <UnifiedDiff patch={patch} {...props} /> :
    <ReviewSplitDiff path="file.txt" patch={patch} {...props} onSelectLine={() => {}}
      selection={editor ? { start: point, end: point } : null}
      inlineEditor={editor && <textarea aria-label="Draft" />} />;
}

describe("directional source context", () => {
  it("opens both ends independently across view modes, and closes the remaining small gap exactly once", async () => {
    const client = new FakeReviewClient();
    const diff = await client.getReviewDiff();
    const load = vi.spyOn(client, "getReviewDiffFileContext")
      .mockResolvedValueOnce(page(27, 20)).mockResolvedValueOnce(page(4, 20)).mockResolvedValueOnce(page(24, 3));
    const view = render(<Source diff={diff} />);
    fireEvent.click(screen.getByRole("button", { name: up }));
    await screen.findByRole("button", { name: "Comment on new line 27" });
    expect(screen.queryByRole("button", { name: "Comment on new line 26" })).toBeNull();
    expect(screen.getByRole("button", { name: "Comment on old line 26" })).toBeVisible();
    expect(load.mock.calls[0][4]).toEqual({oldStart: 3, newStart: 4, length: 43, direction: "before"});
    view.rerender(<Source diff={diff} unified />);
    expect(screen.getByText("hidden 27")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: down }));
    await screen.findByText("hidden 4");
    expect(screen.queryByText("hidden 24")).toBeNull();
    expect(load.mock.calls[1][4]).toEqual({oldStart: 3, newStart: 4, length: 23, direction: "after"});
    fireEvent.click(screen.getByRole("button", { name: up }));
    await screen.findByText("hidden 24");
    expect(load.mock.calls[2][4]).toEqual({oldStart: 23, newStart: 24, length: 3, direction: "before"});
    expect(screen.queryByRole("button", { name: /Show 20 lines/ })).toBeNull();
    expect(screen.getAllByText(/^hidden /).map(node => node.textContent)).toEqual(page(4, 43).lines);
  });

  it("keeps the existing rows and draft on failure, retries in place and anchors an upward expansion", async () => {
    const client = new FakeReviewClient();
    const diff = await client.getReviewDiff();
    vi.spyOn(client, "getReviewDiffFileContext").mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(page(27, 20));
    render(<Source diff={diff} editor />);
    const draft = screen.getByLabelText("Draft");
    fireEvent.change(draft, {target: { value: "unfinished" }});
    fireEvent.click(screen.getByRole("button", {name: up}));
    expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
    expect(screen.getByText("end")).toBeVisible();
    const root = screen.getByTestId("gitlab-split-diff-viewport");
    root.scrollTop = 40;
    Object.defineProperty(root, "scrollHeight", {get: () => root.querySelector('[data-diff-line="27"]') ? 900 : 500});
    fireEvent.click(screen.getByRole("button", {name: up}));
    await waitFor(() => expect(root.scrollTop).toBe(440));
    expect(screen.getByLabelText("Draft")).toBe(draft);
    expect(draft).toHaveValue("unfinished");
  });

  it("discards late pages from the previous base even when path and head are unchanged", async () => {
    const client = new FakeReviewClient();
    const diff = await client.getReviewDiff();
    let finish!: (page: DiffContextPage) => void;
    vi.spyOn(client, "getReviewDiffFileContext").mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = render(<Source diff={diff} />);
    fireEvent.click(screen.getByRole("button", {name: up}));
    view.rerender(<Source diff={{...diff, refs:{...diff.refs,baseSha:"d".repeat(40)}}} />);
    await act(async () => finish(page(27, 20)));
    expect(screen.queryByText("hidden 27")).toBeNull();
  });

  it("handles zero-length hunk coordinates and omits the tail for known EOF", () => {
    const rows = contextRows(parseUnifiedDiff("@@ -5,0 +6 @@\n+insert\n@@ -10 +10,0 @@\n-deleted"), [], 0);
    expect(rows.filter(row => row.gap).map(row => row.gap)).toEqual([
      { oldStart: 1, newStart: 1, length: 5, before: true, after: false },
      { oldStart: 6, newStart: 7, length: 4, before: true, after: true },
      { oldStart: 11, newStart: 11, length: null, before: false, after: true },
    ]);
    const eof = parseUnifiedDiff("@@ -1,4 +1,4 @@\n-old\n+new\n a\n b\n c\n\\ No newline at end of file");
    expect(contextRows(eof).some(row => row.gap)).toBe(false);
  });
});

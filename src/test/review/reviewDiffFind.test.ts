import { describe, expect, it } from "vitest";

import type { DiffFile } from "../../features/review/types";
import { buildDiffFindIndex, diffFindMatches, diffFindStartPosition } from "../../features/review/ReviewPanel";
import { diffFindFileKey, findTextMatchStarts, readDiffFindContext } from "../../features/review/reviewDiffFind";

describe("diff find helpers", () => {
  it("finds case-insensitive, non-overlapping text occurrences", () => {
    expect(findTextMatchStarts("Alpha alpha ALPHA", "alpha")).toEqual([0, 6, 12]);
    expect(findTextMatchStarts("aaaa", "aa")).toEqual([0, 2]);
    expect(findTextMatchStarts("unchanged", "")).toEqual([]);
  });

  it("keeps old and new paths in the file identity", () => {
    expect(diffFindFileKey("old/name.ts", "new/name.ts")).toBe(
      "old/name.ts\u0000new/name.ts",
    );
  });

  it("reads highlighted text and caret offsets, or starts at the visible line when the selection is elsewhere", () => {
    const root = document.createElement("div");
    root.innerHTML = `<section data-diff-old-path="before.ts" data-diff-new-path="after.ts">
      <div data-diff-viewport>
        <code data-diff-side="new" data-diff-line="1">earlier</code>
        <code data-diff-side="new" data-diff-line="12">const <em>needle</em></code>
        <code data-diff-side="new" data-diff-line="13">later</code>
      </div>
    </section>`;
    const outside = document.createElement("p");
    outside.textContent = "outside selection";
    document.body.append(root, outside);
    const selection = window.getSelection()!;
    const cells = root.querySelectorAll<HTMLElement>("code");
    root.getBoundingClientRect = () => new DOMRect(0, 100, 200, 100);
    root.querySelector<HTMLElement>("[data-diff-viewport]")!.getBoundingClientRect = root.getBoundingClientRect;
    [50, 100, 124].forEach((top, index) => {
      cells[index].getBoundingClientRect = () => new DOMRect(0, top, 200, 24);
    });
    const select = (node: Node, start: number, end: number) => {
      selection.removeAllRanges();
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      selection.addRange(range);
    };
    const fileKey = diffFindFileKey("before.ts", "after.ts");
    try {
      select(cells[1].querySelector("em")!.firstChild!, 1, 5);
      expect(readDiffFindContext(root)).toEqual({
        query: "eedl", anchor: { fileKey, side: "new", line: 12, start: 7 },
      });
      select(cells[2].firstChild!, 2, 2);
      expect(readDiffFindContext(root)).toEqual({
        query: null, anchor: { fileKey, side: "new", line: 13, start: 2 },
      });
      select(cells[0].firstChild!, 0, 0);
      expect(readDiffFindContext(root)).toEqual({
        query: null, anchor: { fileKey, side: "new", line: 12, start: 0 },
      });
      select(outside.firstChild!, 0, 7);
      expect(readDiffFindContext(root)).toEqual({
        query: null, anchor: { fileKey, side: "new", line: 12, start: 0 },
      });
    } finally {
      selection.removeAllRanges();
      root.remove();
      outside.remove();
    }
  });

  it("indexes matches across loaded and separately fetched file patches", () => {
    const files: DiffFile[] = [
      {
        oldPath: "a.ts",
        newPath: "a.ts",
        changeKind: "modified",
        additions: 0,
        deletions: 0,
        binary: false,
        tooLarge: false,
        patch: "@@ -1 +1 @@\n needle",
      },
      {
        oldPath: "b.ts",
        newPath: "b.ts",
        changeKind: "modified",
        additions: 1,
        deletions: 0,
        binary: false,
        tooLarge: false,
      },
    ];
    const patches = {
      [diffFindFileKey("b.ts", "b.ts")]: "@@ -0,0 +1 @@\n+Needle",
    };
    const index = buildDiffFindIndex(files, patches);
    expect(diffFindMatches(index, "needle", "side-by-side")).toHaveLength(3);
    expect(diffFindMatches(index, "needle", "unified")).toEqual([
      expect.objectContaining({ newPath: "a.ts", side: "new", line: 1 }),
      expect.objectContaining({ newPath: "b.ts", side: "new", line: 1 }),
    ]);
    expect(diffFindMatches(index, "need", "unified").map(match => match.length)).toEqual([4, 4]);
    const updated = buildDiffFindIndex(files, {
      [diffFindFileKey("b.ts", "b.ts")]: "@@ -0,0 +1 @@\n+replacement",
    });
    expect(diffFindMatches(updated, "needle", "unified")).toEqual([
      expect.objectContaining({ newPath: "a.ts", side: "new", line: 1 }),
    ]);
    expect(diffFindMatches(updated, "replacement", "unified")).toEqual([
      expect.objectContaining({ newPath: "b.ts", side: "new", line: 1 }),
    ]);
  });

  it("starts at the selected occurrence, continues across files and wraps at the end", () => {
    const file = (path: string, patch: string): DiffFile => ({
      oldPath: path,
      newPath: path,
      changeKind: "modified",
      additions: 0,
      deletions: 0,
      binary: false,
      tooLarge: false,
      patch,
    });
    const files = [
      file("a.txt", "@@ -1 +1 @@\n needle"),
      file("b.txt", "@@ -10,2 +20,2 @@\n needle before\n needle and needle"),
      file("c.txt", "@@ -1 +1 @@\n needle after"),
    ];
    const index = buildDiffFindIndex(files, {});
    const matches = diffFindMatches(index, "needle", "side-by-side");
    const anchor = {
      fileKey: diffFindFileKey("b.txt", "b.txt"),
      side: "new" as const,
      line: 21,
      start: 11,
    };
    const position = diffFindStartPosition(index, matches, anchor);
    expect(matches[position]).toMatchObject({ newPath: "b.txt", side: "new", line: 21, start: 11 });
    expect(matches[diffFindStartPosition(index, matches, { ...anchor, start: 50 })])
      .toMatchObject({ newPath: "c.txt", line: 1 });
    expect(diffFindStartPosition(index, matches, {
      ...anchor, fileKey: diffFindFileKey("c.txt", "c.txt"), line: 100,
    })).toBe(0);
    expect(diffFindStartPosition(index, [], anchor)).toBe(-1);

    const laterOnly = diffFindMatches(index, "after", "unified");
    expect(diffFindStartPosition(index, laterOnly, anchor)).toBe(0);
    expect(laterOnly[0]).toMatchObject({ newPath: "c.txt", side: "new" });
  });
});

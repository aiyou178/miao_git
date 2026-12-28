import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "../../styles/gitlab.css";
import { describe, expect, it, vi } from "vitest";
import { useRef, useState } from 'react';

import hljs from "highlight.js/lib/core";
import { ReviewSplitDiff, parseUnifiedDiff } from "../../features/review/ReviewSplitDiff";
import { UnifiedDiff } from "../../features/review/ReviewPanel";
import { ReviewCommentTextarea } from "../../features/review/ReviewCommentTextarea";

function DraftEditor() {
  const [body, setBody] = useState("");
  return <ReviewCommentTextarea connectionId="site" projectId="42" value={body} onValueChange={setBody} aria-label="Inline comment" />;
}

describe("ReviewSplitDiff", () => {
  it("highlights every visible match and distinguishes the active occurrence", () => {
    render(
      <ReviewSplitDiff
        path="example.txt"
        patch={'@@ -1 +1 @@\n-old\n+find me and find me'}
        findQuery="find me"
        findMatch={{
          id: "example:new:1:12",
          fileKey: "example.txt\u0000example.txt",
          oldPath: "example.txt",
          newPath: "example.txt",
          side: "new",
          row: 1,
          line: 1,
          start: 12,
          length: 7,
        }}
      />,
    );
    const matches = screen.getAllByText("find me");
    expect(matches).toHaveLength(2);
    expect(matches[0]).not.toHaveClass("is-current");
    expect(matches[1]).toHaveClass("is-current");
    expect(matches[1]).toHaveAttribute("data-diff-find-current", "true");
  });

  it("observes unified diff content as one block rather than observing every source line", () => {
    const targets: Element[] = [];
    const OriginalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe(target: Element) { targets.push(target); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const patch = '@@ -1,300 +1,300 @@\n' + Array.from({ length: 300 }, (_, index) => ` line ${index + 1}`).join('\n');
      render(<UnifiedDiff patch={patch} findQuery="line 200" findMatch={{
        id: "unified:200", fileKey: "large.txt", oldPath: "large.txt", newPath: "large.txt",
        side: "new", row: 200, line: 200, start: 0, length: 8,
      }} />);
      expect(new Set(targets).size).toBe(2);
      expect(targets.some(target => target.hasAttribute("data-diff-line"))).toBe(false);
    } finally { globalThis.ResizeObserver = OriginalObserver; }
  });

  it("keeps the requested search occurrence visible as preceding files grow until the reader scrolls", async () => {
    const observers: Array<{ update: () => void; targets: Element[] }> = [];
    const OriginalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      record: { update: () => void; targets: Element[] };
      constructor(update: () => void) { this.record = { update, targets: [] }; observers.push(this.record); }
      observe(target: Element) { this.record.targets.push(target); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const patch = '@@ -1,2000 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join('\n');
      function SharedScroll() {
        const root = useRef<HTMLDivElement>(null);
        return <div ref={root} data-diff-scroll-root data-testid="shared-scroll"><section data-testid="preceding-file" /><section>
          <ReviewSplitDiff path="large.txt" patch={patch} scrollRoot={root} findQuery="line 1000"
            findMatch={{ id: "large:new:1000", fileKey: "large", oldPath: "large.txt", newPath: "large.txt", side: "new", row: 1000, line: 1000, start: 0, length: 9 }} />
        </section></div>;
      }
      render(<SharedScroll />);
      const root = screen.getByTestId("shared-scroll");
      const viewport = screen.getByTestId("gitlab-split-diff-viewport");
      let precedingHeight = 1000;
      Object.defineProperty(root, "clientHeight", { configurable: true, value: 480 });
      root.getBoundingClientRect = () => new DOMRect(0, 0, 980, 480);
      viewport.getBoundingClientRect = () => new DOMRect(0, precedingHeight - root.scrollTop, 980, 40320);
      await waitFor(() => expect(root.scrollTop).toBeCloseTo(20940.16, 2));
      fireEvent.scroll(root);
      expect(document.querySelector("[data-diff-find-current='true']")).toHaveTextContent("line 1000");
      const preceding = screen.getByTestId("preceding-file");
      precedingHeight = 3000;
      act(() => observers.filter(value => value.targets.includes(preceding)).forEach(value => value.update()));
      await waitFor(() => expect(root.scrollTop).toBeCloseTo(22940.16, 2));
      fireEvent.wheel(root);
      precedingHeight = 6000;
      act(() => observers.filter(value => value.targets.includes(preceding)).forEach(value => value.update()));
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(root.scrollTop).toBeCloseTo(22940.16, 2);
    } finally { globalThis.ResizeObserver = OriginalObserver; }
  });

  it('keeps offscreen shared diffs dormant until they approach the viewport', () => {
    let notify: IntersectionObserverCallback | undefined;
    const OriginalObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
      constructor(callback: IntersectionObserverCallback) { notify = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    } as unknown as typeof IntersectionObserver;
    try {
      const patch = '@@ -1,2000 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join('\n');
      function SharedScroll() {
        const root = useRef<HTMLDivElement>(null);
        return <div ref={root} data-testid="shared-scroll"><ReviewSplitDiff path="large.txt" patch={patch} scrollRoot={root} onSelectLine={() => undefined} /></div>;
      }
      render(<SharedScroll />);
      expect(screen.queryByRole('button', { name: 'Comment on new line 1' })).not.toBeInTheDocument();
      act(() => notify?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(screen.getByRole('button', { name: 'Comment on new line 1' })).toBeInTheDocument();
      act(() => notify?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(screen.queryByRole('button', { name: 'Comment on new line 1' })).not.toBeInTheDocument();
    } finally { globalThis.IntersectionObserver = OriginalObserver; }
  });

  it('refreshes visible rows when a preceding lazy file grows without scrolling', () => {
    const observers: { update: () => void; targets: Element[] }[] = [];
    const OriginalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      record: { update: () => void; targets: Element[] };
      constructor(update: () => void) { this.record = { update, targets: [] }; observers.push(this.record); }
      observe(target: Element) { this.record.targets.push(target); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const patch = '@@ -1,2000 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join('\n');
      function SharedScroll() {
        const root = useRef<HTMLDivElement>(null);
        return <div ref={root} data-testid="shared-scroll"><section data-testid="preceding-file" /><section><ReviewSplitDiff path="large.txt" patch={patch} scrollRoot={root} onSelectLine={() => undefined} /></section></div>;
      }
      render(<SharedScroll />);
      const root = screen.getByTestId('shared-scroll');
      const viewport = screen.getByTestId('gitlab-split-diff-viewport');
      root.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
      viewport.getBoundingClientRect = () => ({ top: -20160 } as DOMRect);
      fireEvent.scroll(root);
      expect(screen.getByRole('button', { name: 'Comment on new line 1000' })).toBeInTheDocument();
      fireEvent.scroll(viewport);
      expect(screen.getByRole('button', { name: 'Comment on new line 1000' })).toBeInTheDocument();
      viewport.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
      const observer = observers.find(({ targets }) => targets.includes(screen.getByTestId('preceding-file')));
      expect(observer).toBeDefined();
      act(() => observer!.update());
      expect(screen.getByRole('button', { name: 'Comment on new line 1' })).toBeInTheDocument();
    } finally { globalThis.ResizeObserver = OriginalObserver; }
  });
  it('virtualizes rows using the shared file-list scroll container', () => {
    const patch = '@@ -1,2000 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join('\n');
    function SharedScroll() {
      const root = useRef<HTMLDivElement>(null);
      return <div ref={root} data-testid="shared-scroll"><ReviewSplitDiff path="large.txt" patch={patch} scrollRoot={root} onSelectLine={() => undefined} /></div>;
    }
    render(<SharedScroll />);
    const root = screen.getByTestId('shared-scroll');
    const viewport = screen.getByTestId('gitlab-split-diff-viewport');
    expect(viewport).not.toHaveClass('overflow-y-auto');
    expect(screen.queryByRole('button', { name: 'Comment on new line 1000' })).not.toBeInTheDocument();
    root.getBoundingClientRect = () => ({ top: 0, bottom: 480 } as DOMRect);
    viewport.getBoundingClientRect = () => ({ top: -20160 } as DOMRect);
    fireEvent.scroll(root);
    expect(screen.getByRole('button', { name: 'Comment on new line 1000' })).toBeInTheDocument();
    viewport.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
    fireEvent.scroll(root);
    expect(screen.getByRole('button', { name: 'Comment on new line 1' })).toBeInTheDocument();
  });
  it("keeps header-like source lines inside hunks and ignores the trailing delimiter", () => {
    const rows = parseUnifiedDiff("--- a/a\n+++ b/a\n@@ -1 +1 @@\n--- old\n+++ new\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({oldLine: 1, newLine: 1, oldText: "-- old", newText: "++ new"});
  });
  it("aligns removal and addition blocks into side-by-side rows", () => {
    const rows = parseUnifiedDiff(
      "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -9,3 +9,4 @@\n keep\n-old name\n-old value\n+new name\n+new value\n+extra\n tail",
    );

    expect(
      rows.map((row) => [
        row.kind,
        row.oldLine,
        row.newLine,
        row.oldText,
        row.newText,
      ]),
    ).toEqual([
      ["hunk", null, null, "", ""],
      ["line", 9, 9, "keep", "keep"],
      ["line", 10, 10, "old name", "new name"],
      ["line", 11, 11, "old value", "new value"],
      ["line", null, 12, "", "extra"],
      ["line", 12, 13, "tail", "tail"],
    ]);
  });

  it("makes new-side line numbers directly selectable for inline comments", async () => {
    const selected: unknown[] = [];
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -1 +1 @@\n-old_value = 1\n+new_value = 2"}
        onSelectLine={(point) => selected.push(point)}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Comment on new line 1" }),
    );
    expect(selected).toEqual([{ side: "new", newLine: 1 }]);
    expect(screen.getByText("new_value")).toBeVisible();
  });

  it("lets users select and copy code without opening an inline comment", async () => {
    const selectLine = vi.fn();
    render(
      <ReviewSplitDiff
        path="notes.txt"
        patch={"@@ -1 +1 @@\n-old copy value\n+new copy value"}
        onSelectLine={selectLine}
      />,
    );

    const code = document.querySelector(
      '[data-diff-side="new"][data-diff-line="1"]',
    );
    expect(code).toBeInstanceOf(HTMLSpanElement);
    expect(code).toHaveClass("gitlab-diff-code");
    expect(code).not.toHaveAttribute("title");
    await userEvent.click(code!);
    expect(selectLine).not.toHaveBeenCalled();

    const range = document.createRange();
    range.selectNodeContents(code!);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    expect(window.getSelection()?.toString()).toContain("new copy value");
  });

  it("retains both coordinates when selecting an unchanged context line", async () => {
    const selected: unknown[] = [];
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -37,2 +33,2 @@\n unchanged\n-old value\n+new value"}
        onSelectLine={(point) => selected.push(point)}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Comment on new line 33" }),
    );
    expect(selected).toEqual([{ side: "new", oldLine: 37, newLine: 33 }]);
  });

  it("selects removed lines and extends a contiguous range with shift-click", async () => {
    const selected: Array<{ point: unknown; extend: boolean }> = [];
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -7,2 +7,2 @@\n-old one\n-old two\n+new one\n+new two"}
        onSelectLine={(point, extend) => selected.push({ point, extend })}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Comment on old line 7" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Comment on old line 8" }),
      { shiftKey: true },
    );
    expect(selected).toEqual([
      { point: { side: "old", oldLine: 7 }, extend: false },
      { point: { side: "old", oldLine: 8 }, extend: true },
    ]);
  });

  it("offers Review-style controls to reveal context around a hunk", async () => {
    const expand = vi.fn();
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -20,4 +20,4 @@\n-old\n+new\n a\n b\n c"}
        onExpandContext={expand}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Show 20 lines before this hunk" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show 20 lines after this hunk" }),
    );
    expect(expand).toHaveBeenCalledTimes(2);
    expect(expand.mock.calls).toEqual([
      [{ oldStart: 1, newStart: 1, length: 19, direction: "before" }],
      [{ oldStart: 24, newStart: 24, length: null, direction: "after" }],
    ]);
  });

  it("renders long replacement lines intact without an unbounded word comparison", () => {
    const oldText = "old ".repeat(3000);
    const newText = "new ".repeat(3000);
    const { container } = render(<ReviewSplitDiff path="source.ts" patch={`@@ -1 +1 @@\n-${oldText}\n+${newText}`} />);
    expect(container.querySelector('[data-diff-side="old"]')?.textContent).toBe(oldText);
    expect(container.querySelector('[data-diff-side="new"]')?.textContent).toBe(newText);
    expect(container.querySelector(".gitlab-diff-word")).toBeNull();
  });

  it("inserts the comment editor directly after the selected virtualized row", () => {
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -1 +1 @@\n-old_value = 1\n+new_value = 2"}
        selection={{
          start: { side: "new", newLine: 1 },
          end: { side: "new", newLine: 1 },
        }}
        inlineEditor={<div>Inline editor</div>}
      />,
    );

    const editor = screen.getByText("Inline editor").parentElement;
    expect(editor).toHaveStyle({ top: "40.32px", height: "252px" });
  });

  it("keeps the draft, caret and focus when scrolling past the comment anchor", async () => {
    const patch = "@@ -1,2000 +1,2000 @@\n" + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join("\n");
    render(<ReviewSplitDiff path="large.txt" patch={patch}
      selection={{ start: { side: "new", newLine: 1 }, end: { side: "new", newLine: 1 } }}
      inlineEditor={<DraftEditor />} onSelectLine={() => undefined} />);
    const input = screen.getByRole("textbox", { name: "Inline comment" }) as HTMLTextAreaElement;
    await userEvent.type(input, "Keep this draft");
    input.setSelectionRange(5, 9);
    const viewport = screen.getByTestId("gitlab-split-diff-viewport");
    fireEvent.scroll(viewport, { target: { scrollTop: 20160 } });
    expect(screen.getByRole("textbox", { name: "Inline comment" })).toBe(input);
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Keep this draft");
    expect([input.selectionStart, input.selectionEnd]).toEqual([5, 9]);
    expect(screen.queryByRole("button", { name: "Comment on new line 1" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Comment on new line 1000" })).toBeInTheDocument();
    fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
    await userEvent.keyboard("the");
    expect(input).toHaveValue("Keep the draft");
  });

  it("keeps a composing editor mounted when the shared diff leaves the viewport", async () => {
    let notify: IntersectionObserverCallback | undefined;
    const OriginalObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [];
      constructor(callback: IntersectionObserverCallback) { notify = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    } as unknown as typeof IntersectionObserver;
    try {
      const patch = "@@ -1,2000 +1,2000 @@\n" + Array.from({ length: 2000 }, (_, index) => ` line ${index + 1}`).join("\n");
      function SharedScroll() {
        const root = useRef<HTMLDivElement>(null);
        return <div ref={root}><ReviewSplitDiff path="large.txt" patch={patch} scrollRoot={root}
          selection={{ start: { side: "new", newLine: 1 }, end: { side: "new", newLine: 1 } }}
          inlineEditor={<DraftEditor />} onSelectLine={() => undefined} /></div>;
      }
      const view = render(<SharedScroll />);
      act(() => notify?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      const input = screen.getByRole("textbox", { name: "Inline comment" }) as HTMLTextAreaElement;
      await userEvent.click(input);
      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: "正在输入", selectionStart: 4, selectionEnd: 4 } });
      act(() => notify?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver));
      view.rerender(<SharedScroll />);
      expect(screen.getByRole("textbox", { name: "Inline comment" })).toBe(input);
      expect(input).toHaveFocus();
      expect(input).toHaveValue("正在输入");
      expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4]);
      expect(screen.queryByRole("button", { name: "Comment on new line 1" })).not.toBeInTheDocument();
      fireEvent.compositionEnd(input);
      act(() => notify?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(screen.getByRole("textbox", { name: "Inline comment" })).toBe(input);
      expect(input).toHaveFocus();
      expect(screen.getByRole("button", { name: "Comment on new line 1" })).toBeInTheDocument();
    } finally { globalThis.IntersectionObserver = OriginalObserver; }
  });

  it("keeps the editor in place when a background discussion moves across its anchor", async () => {
    const props = {
      path: "example.txt",
      patch: "@@ -1,5 +1,5 @@\n one\n two\n three\n four\n five",
      selection: { start: { side: "new" as const, newLine: 3 }, end: { side: "new" as const, newLine: 3 } },
      inlineEditor: <DraftEditor />,
    };
    const threads = (line: number) => [{ key: "discussion", side: "new" as const, line, content: <div>Loaded discussion</div> }];
    const view = render(<ReviewSplitDiff {...props} inlineThreads={threads(5)} />);
    const input = screen.getByRole("textbox", { name: "Inline comment" }) as HTMLTextAreaElement;
    await userEvent.type(input, "Keep this draft");
    input.setSelectionRange(5, 9, "backward");
    const editorHost = input.closest(".absolute")!;
    const moved = vi.spyOn(editorHost.parentNode!, "appendChild");
    const inserted = vi.spyOn(editorHost.parentNode!, "insertBefore");
    try {
      view.rerender(<ReviewSplitDiff {...props} inlineThreads={threads(1)} />);
      expect(screen.getByRole("textbox", { name: "Inline comment" })).toBe(input);
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([5, 9, "backward"]);
      expect(moved.mock.calls.every(([node]) => node !== editorHost)).toBe(true);
      expect(inserted.mock.calls.every(([node]) => node !== editorHost)).toBe(true);
      await userEvent.keyboard("the");
      expect(input).toHaveValue("Keep the draft");
    } finally { moved.mockRestore(); inserted.mockRestore(); }
  });

  it("keeps existing discussion threads anchored below their diff row", () => {
    render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -1 +1 @@\n-old_value = 1\n+new_value = 2"}
        inlineThreads={[
          {
            key: "thread-1",
            line: 1,
            side: "new",
            content: <div>Existing discussion</div>,
          },
        ]}
      />,
    );

    const thread = screen.getByText("Existing discussion").parentElement;
    expect(thread).toHaveStyle({ top: "40.32px", height: "164px" });
  });

  it("wraps long old and new code without horizontal scrolling or repeated line numbers", () => {
    const longLine = "long content ".repeat(100);
    render(<ReviewSplitDiff path="example.txt" patch={`@@ -1,2 +1,2 @@\n-old\n+${longLine}\n next`} onSelectLine={vi.fn()} />);
    const canvas = screen.getByTestId("gitlab-split-diff-canvas");
    expect(screen.queryByLabelText(/Scroll .* code horizontally/)).not.toBeInTheDocument();
    expect(canvas).toHaveTextContent(longLine);
    expect(screen.getAllByRole("button", { name: "Comment on new line 1" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Comment on old line 1" })).toHaveLength(1);
    const content = canvas.querySelector<HTMLElement>('[data-diff-side="new"] .gitlab-diff-code-content')!;
    expect(content).not.toHaveAttribute("style");
    fireEvent.wheel(content, { deltaX: 160, deltaY: 0 });
    expect(content).not.toHaveAttribute("style");
    const following = document.querySelector<HTMLElement>('[data-diff-side="new"][data-diff-line="2"]')!.parentElement!;
    expect(parseFloat(following.style.top)).toBeGreaterThan(100);
  });

  it("accounts for long offscreen lines in virtualized total height", () => {
    const shortPatch = "@@ -1 +1 @@\n-old\n+new";
    const view = render(<ReviewSplitDiff path="example.txt" patch={shortPatch} />);
    const longLine = "long content ".repeat(100);
    const longPatch = "@@ -1,100 +1,100 @@\n" +
      Array.from({ length: 99 }, (_, index) => ` line ${index + 1}`).join("\n") + `\n-old\n+${longLine}`;
    view.rerender(<ReviewSplitDiff path="example.txt" patch={longPatch} />);
    expect(screen.queryByLabelText(/Scroll .* code horizontally/)).not.toBeInTheDocument();
    expect(parseFloat(screen.getByTestId("gitlab-split-diff-canvas").style.height)).toBeGreaterThan(101 * 20.16);
    expect(screen.queryByText(longLine)).not.toBeInTheDocument();
    view.rerender(<ReviewSplitDiff path="example.txt" patch={shortPatch} />);
    expect(screen.getByTestId("gitlab-split-diff-viewport")).toHaveTextContent("new");
  });

  it("starts each selected file at its first line and left edge", () => {
    const { rerender } = render(
      <ReviewSplitDiff
        path="src/first.py"
        patch={"@@ -1 +1 @@\n-old\n+first"}
        onSelectLine={() => undefined}
      />,
    );
    const viewport = screen.getByTestId("gitlab-split-diff-viewport");
    viewport.scrollTop = 480;
    viewport.scrollLeft = 320;

    rerender(
      <ReviewSplitDiff
        path="src/second.py"
        patch={"@@ -0,0 +1,2 @@\n+line one\n+line two"}
        onSelectLine={() => undefined}
      />,
    );

    expect(viewport.scrollTop).toBe(0);
    expect(viewport.scrollLeft).toBe(0);
    expect(
      screen.getByRole("button", { name: "Comment on new line 1" }),
    ).toBeVisible();
  });

  it("keeps the current viewport while a wider context patch replaces the same file", () => {
    const { rerender } = render(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -20 +20 @@\n-old\n+new"}
      />,
    );
    const viewport = screen.getByTestId("gitlab-split-diff-viewport");
    viewport.scrollTop = 120;
    viewport.scrollLeft = 80;

    rerender(
      <ReviewSplitDiff
        path="src/example.py"
        patch={"@@ -1,20 +1,20 @@\n first context\n second context\n-old\n+new"}
      />,
    );

    expect(viewport.scrollTop).toBe(120);
    expect(viewport.scrollLeft).toBe(80);
  });
});

describe("search retains horizontal position", () => {
  const text = "a".repeat(30) + "needle" + "b".repeat(70) + "needle" + "c".repeat(80);
  const patch = `@@ -1 +1 @@\n-${text}\n+${text}`;
  const match = (side: "old" | "new", start: number) => ({
    id: `${side}:${start}`, fileKey: "file.txt", oldPath: "file.txt", newPath: "file.txt",
    side, row: 1, line: 1, start, length: 6,
  });

  it.each(["old", "new"] as const)("only scrolls vertically for %s matches throughout wrapped lines", async side => {
    const { rerender } = render(<ReviewSplitDiff path="file.txt" patch={patch} findQuery="needle" findMatch={match(side, 106)} />);
    await waitFor(() => expect(document.querySelector('[data-diff-find-current="true"]')).toHaveTextContent("needle"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(screen.queryByLabelText(/Scroll .* code horizontally/)).not.toBeInTheDocument();
    expect(screen.getByTestId("gitlab-split-diff-viewport").scrollLeft).toBe(0);
    expect(document.querySelector(`[data-diff-side="${side}"] .gitlab-diff-code-content`)).not.toHaveAttribute("style");
    rerender(<ReviewSplitDiff path="file.txt" patch={patch} findQuery="needle" findMatch={match(side, 30)} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(screen.getByTestId("gitlab-split-diff-viewport").scrollLeft).toBe(0);
    expect(document.querySelector(`[data-diff-side="${side}"] .gitlab-diff-code-content`)).not.toHaveAttribute("style");
  });
});

describe("wrapped row geometry", () => {
  it("uses measured row heights for following source lines and inline attachments", () => {
    const rowHeight = 20.16 * 4;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("gitlab-diff-row") ? new DOMRect(0, 0, 980, rowHeight) : original.call(this);
    });
    try {
      render(<ReviewSplitDiff path="file.txt" patch={"@@ -1,2 +1,2 @@\n short\n next"}
        selection={{ start: { side: "new", newLine: 1 }, end: { side: "new", newLine: 1 } }}
        inlineEditor={<textarea aria-label="Wrapped line comment" />} onSelectLine={vi.fn()} />);
      const editor = screen.getByRole("textbox").parentElement!;
      expect(parseFloat(editor.style.top)).toBeCloseTo(20.16 + rowHeight);
      const next = document.querySelector<HTMLElement>('[data-diff-side="new"][data-diff-line="2"]')!.parentElement!;
      expect(parseFloat(next.style.top)).toBeCloseTo(20.16 + rowHeight + 252);
      const gutter = screen.getByRole("button", { name: "Comment on new line 1" });
      expect(getComputedStyle(gutter).alignItems).toBe("flex-start");
    } finally { bounds.mockRestore(); }
  });

  it("recomputes wrapped heights when the viewport narrows", () => {
    const observers: Array<() => void> = [];
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      render(<ReviewSplitDiff path="file.txt" patch={`@@ -1,2 +1,2 @@\n ${"x".repeat(180)}\n next`} />);
      const viewport = screen.getByTestId("gitlab-split-diff-viewport");
      const following = () => document.querySelector<HTMLElement>('[data-diff-side="new"][data-diff-line="2"]')!.parentElement!;
      const initialTop = parseFloat(following().style.top);
      Object.defineProperty(viewport, "clientWidth", { configurable: true, value: 500 });
      act(() => observers.slice().forEach(update => update()));
      expect(parseFloat(following().style.top)).toBeGreaterThan(initialTop);
      expect(parseFloat(screen.getByTestId("gitlab-split-diff-canvas").style.width)).toBe(500);
    } finally { globalThis.ResizeObserver = originalObserver; }
  });

  it("wraps unified lines with one top-aligned source line number", () => {
    render(<UnifiedDiff patch={`@@ -1 +1 @@\n+${"token".repeat(100)}`} onSelectLine={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: "Comment on new line 1" })).toHaveLength(1);
    expect(screen.getByRole("button")).toHaveStyle({ alignItems: "flex-start" });
    expect(document.querySelector(".gitlab-unified-row")).toHaveClass("grid-cols-[3rem_1.25rem_minmax(0,1fr)]");
    expect(document.querySelector("code")).toHaveClass("whitespace-pre-wrap", "break-all");
  });

  it("shares one row ResizeObserver across many rows and reuses syntax highlight caches", () => {
    let observerCount = 0;
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor() { observerCount += 1; }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    const highlight = vi.spyOn(hljs, "highlight");
    const uniqueToken = `sharedCacheProbe_${Date.now()}`;
    const repeatedContext = `const ${uniqueToken} = 1;`;
    const patch = [
      "@@ -1,24 +1,24 @@",
      ...Array.from({ length: 24 }, () => ` ${repeatedContext}`),
    ].join("\n");
    try {
      render(<ReviewSplitDiff path="src/cache-probe.ts" patch={patch} />);
      expect(observerCount).toBe(2);
      const hits = highlight.mock.calls.filter(([code]) => code === repeatedContext);
      expect(hits).toHaveLength(1);
    } finally {
      highlight.mockRestore();
      globalThis.ResizeObserver = originalObserver;
    }
  });
});

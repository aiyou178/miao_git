import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewSplitDiff } from "../../features/review/ReviewSplitDiff";
import "../../styles/gitlab.css";

const patch = "@@ -1,2 +1,2 @@\n-old one\n-old two\n+new one\n+new two";
const cells = (side: "old" | "new") => Array.from(document.querySelectorAll<HTMLElement>(
  `.gitlab-diff-code[data-diff-side="${side}"]`,
));
const press = (target: Element, options: MouseEventInit = {}) =>
  fireEvent(target, new MouseEvent("pointerdown", { bubbles: true, button: 0, ...options }));

afterEach(() => window.getSelection()?.removeAllRanges());

describe("split diff text selection", () => {
  it.each(["old", "new"] as const)("keeps only the %s side selectable after dragging and pointer release", (side) => {
    const comment = vi.fn();
    render(<ReviewSplitDiff path="example.txt" patch={patch} onSelectLine={comment} />);
    press(cells(side)[0].querySelector(".gitlab-diff-code-content")!);
    fireEvent(document, new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    expect(cells(side).every(cell => getComputedStyle(cell).userSelect === "text")).toBe(true);
    const other = side === "old" ? "new" : "old";
    expect(cells(other).every(cell => getComputedStyle(cell).userSelect === "none")).toBe(true);
    expect(comment).not.toHaveBeenCalled();
    const range = document.createRange();
    range.selectNodeContents(cells(side)[0]);
    window.getSelection()!.addRange(range);
    expect(window.getSelection()!.toString()).toBe(`${side} one`);
  });

  it("switches sides on a fresh selection and retains the anchor side for Shift selection", () => {
    render(<ReviewSplitDiff path="example.txt" patch={patch} />);
    press(cells("old")[0]);
    const range = document.createRange();
    range.selectNodeContents(cells("old")[0].querySelector(".gitlab-diff-code-content")!);
    window.getSelection()!.addRange(range);
    press(cells("new")[1], { shiftKey: true });
    expect(getComputedStyle(cells("new")[1]).userSelect).toBe("none");
    press(cells("new")[0]);
    expect(getComputedStyle(cells("new")[0]).userSelect).toBe("text");
    expect(getComputedStyle(cells("old")[0]).userSelect).toBe("none");
    press(cells("old")[0], { button: 2 });
    expect(getComputedStyle(cells("old")[0]).userSelect).toBe("none");
  });

  it("uses one selection side across files in a continuous diff", () => {
    function Continuous() {
      const root = useRef<HTMLDivElement>(null);
      return <div ref={root} data-diff-scroll-root>
        <ReviewSplitDiff path="first.txt" patch={patch} scrollRoot={root} />
        <ReviewSplitDiff path="second.txt" patch={patch} scrollRoot={root} />
      </div>;
    }
    render(<Continuous />);
    press(cells("old")[0]);
    expect(cells("old")).toHaveLength(4);
    expect(cells("new").every(cell => getComputedStyle(cell).userSelect === "none")).toBe(true);
    press(cells("new")[3]);
    expect(cells("old").every(cell => getComputedStyle(cell).userSelect === "none")).toBe(true);
    expect(cells("new").every(cell => getComputedStyle(cell).userSelect === "text")).toBe(true);
  });

  it("keeps comment controls and editor selection available", () => {
    const comment = vi.fn();
    render(<ReviewSplitDiff path="example.txt" patch={patch} onSelectLine={comment}
      selection={{ start: { side: "new", newLine: 1 }, end: { side: "new", newLine: 1 } }}
      inlineEditor={<textarea aria-label="Comment draft" defaultValue="keep this draft" />} />);
    press(cells("old")[0]);
    const line = screen.getByRole("button", { name: "Comment on new line 2" });
    press(line);
    fireEvent.click(line);
    expect(comment).toHaveBeenCalledWith({ side: "new", newLine: 2 }, false);
    press(cells("new")[0]);
    const editor = screen.getByRole("textbox", { name: "Comment draft" }) as HTMLTextAreaElement;
    press(editor);
    editor.focus();
    editor.setSelectionRange(0, 4);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 4]);
    expect(cells("old").every(cell => getComputedStyle(cell).userSelect === "text")).toBe(true);
  });
});

function copyRange(first: HTMLElement, last: HTMLElement, start = 0, end?: number, backwards = false) {
  let firstText = first.querySelector(".gitlab-diff-code-content")!.firstChild!;
  let lastText = last.querySelector(".gitlab-diff-code-content")!.lastChild!;
  while (firstText.firstChild) firstText = firstText.firstChild;
  while (lastText.lastChild) lastText = lastText.lastChild;
  const range = document.createRange();
  range.setStart(firstText, start);
  range.setEnd(lastText, end ?? lastText.textContent!.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  if (backwards) {
    selection.collapse(lastText, end ?? lastText.textContent!.length);
    selection.extend(firstText, start);
  }
  const setData = vi.fn();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { setData } });
  first.dispatchEvent(event);
  return { setData, event };
}

describe("split diff clipboard", () => {
  const unequalPatch = "@@ -1,5 +1,6 @@\n header\n-old first\n+new first\n+alignment only\n \n-old last\n+new last\n footer";

  it.each(["old", "new"] as const)("copies %s source lines, retaining real blanks and skipping alignment cells", (side) => {
    render(<ReviewSplitDiff path="example.txt" patch={unequalPatch} />);
    const sourceCells = cells(side).filter(cell => cell.dataset.diffLine);
    const { setData, event } = copyRange(sourceCells[0], sourceCells.at(-1)!);
    const expected = side === "old"
      ? "header\nold first\n\nold last\nfooter"
      : "header\nnew first\nalignment only\n\nnew last\nfooter";
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", expected);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([false, true])("preserves partial endpoints and indentation with backwards=%s", (backwards) => {
    render(<ReviewSplitDiff path="example.txt" patch={"@@ -1,2 +1,2 @@\n  indented first\n  indented last"} />);
    const { setData } = copyRange(cells("new")[0], cells("new")[1], 3, 6, backwards);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "dented first\n inden");
  });

  it("copies a substring within syntax-highlighted and word-diff spans", () => {
    render(<ReviewSplitDiff path="example.py" patch={"@@ -1 +1 @@\n-def old_name():\n+def new_name():"} />);
    const cell = cells("new")[0];
    const spans = cell.querySelectorAll(".gitlab-diff-code-content > span");
    const range = document.createRange();
    range.setStart(spans[0].firstChild!, 1);
    range.setEnd(spans[spans.length - 1].firstChild!, 1);
    window.getSelection()!.addRange(range);
    const setData = vi.fn();
    fireEvent.copy(cell, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "ef new_name(");
  });


  it("copies highlighted code using source characters and preserves tabs", () => {
    render(<ReviewSplitDiff path="example.py" patch={"@@ -1 +1 @@\n \treturn value"} />);
    const cell = cells("new")[0];
    const content = cell.querySelector(".gitlab-diff-code-content")!;
    const keyword = content.querySelector(".hljs-keyword")!;
    const range = document.createRange();
    range.setStart(content.querySelector("span")!.firstChild!, 0);
    range.setEnd(keyword.firstChild!, 3);
    window.getSelection()!.addRange(range);
    const setData = vi.fn();
    fireEvent.copy(cell, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "\tret");
  });

  it("copies a real empty line without its rendered nonbreaking space", () => {
    render(<ReviewSplitDiff path="example.txt" patch={"@@ -1 +1 @@\n "} />);
    const { setData } = copyRange(cells("new")[0], cells("new")[0]);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "");
  });

  it("omits hunk labels and comments between selected lines", () => {
    render(<ReviewSplitDiff path="example.txt" patch={"@@ -1 +1 @@\n first\n@@ -8 +8 @@\n last"}
      inlineThreads={[{ key: "thread", side: "new", line: 1, content: <div>Comment text</div> }]} />);
    const { setData } = copyRange(cells("new")[0], cells("new")[1]);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "first\nlast");
  });

  it("copies unrendered source rows between selected endpoints", () => {
    const largePatch = "@@ -1,160 +1,160 @@\n" + Array.from({ length: 160 }, (_, i) => ` line ${i + 1}`).join("\n");
    render(<ReviewSplitDiff path="example.txt" patch={largePatch} />);
    const rendered = cells("new").filter(cell => cell.dataset.diffLine);
    rendered[1].closest(".gitlab-diff-row")!.remove();
    const { setData } = copyRange(rendered[0], rendered.at(-1)!);
    const lastLine = Number(rendered.at(-1)!.dataset.diffLine);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain",
      Array.from({ length: lastLine }, (_, i) => `line ${i + 1}`).join("\n"));
  });

  it("copies across files once in a continuous diff", () => {
    function Continuous() {
      const root = useRef<HTMLDivElement>(null);
      return <div ref={root} data-diff-scroll-root>
        <ReviewSplitDiff path="first.txt" patch={patch} scrollRoot={root} />
        <ReviewSplitDiff path="second.txt" patch={patch} scrollRoot={root} />
      </div>;
    }
    render(<Continuous />);
    const { setData } = copyRange(cells("old")[0], cells("old")[3]);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "old one\nold two\nold one\nold two");
  });

  it("leaves editor copying to the browser even with a code selection", () => {
    render(<ReviewSplitDiff path="example.txt" patch={patch}
      selection={{ start: { side: "new", newLine: 1 }, end: { side: "new", newLine: 1 } }}
      inlineEditor={<textarea aria-label="Copy draft" defaultValue="draft" />} />);
    copyRange(cells("new")[0], cells("new")[1]);
    const setData = vi.fn();
    fireEvent.copy(screen.getByRole("textbox"), { clipboardData: { setData } });
    expect(setData).not.toHaveBeenCalled();
  });
});


describe("wrapped code copying", () => {
  it.each(["old", "new"] as const)("copies the %s source with visual wraps excluded and real blank lines retained", side => {
    const longLine = "\t" + "long_token_".repeat(100);
    render(<ReviewSplitDiff path="file.txt" patch={`@@ -1,3 +1,3 @@\n ${longLine}\n \n end`} />);
    const source = cells(side);
    expect(getComputedStyle(source[0]).whiteSpace).toBe("pre-wrap");
    expect(getComputedStyle(source[0]).overflowWrap).toBe("anywhere");
    const { setData } = copyRange(source[0], source[2]);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", `${longLine}\n\nend`);
  });

  it("copies a partial range across wrapped text in either drag direction", () => {
    const text = "0123456789".repeat(100);
    render(<ReviewSplitDiff path="file.txt" patch={`@@ -1 +1 @@\n ${text}`} />);
    const cell = cells("new")[0];
    const { setData } = copyRange(cell, cell, 42, 178, true);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", text.slice(42, 178));
  });
});


describe("alignment placeholder selection", () => {
  it.each(["old", "new"] as const)("keeps %s alignment placeholders empty and unselectable while real blank lines remain selectable", side => {
    const changes = side === "old" ? "-old\n+new\n+extra" : "-old\n-extra\n+new";
    render(<ReviewSplitDiff path="file.txt" patch={`@@ -1,4 +1,4 @@\n header\n${changes}\n \n footer`} />);
    press(cells(side)[0]);
    const placeholder = cells(side).find(cell => !cell.dataset.diffLine)!;
    expect(placeholder).toBeDefined();
    expect(placeholder).toBeEmptyDOMElement();
    expect(getComputedStyle(placeholder).userSelect).toBe("none");
    const blank = cells(side).find(cell => cell.dataset.diffLine && cell.textContent === "\u00a0")!;
    expect(blank).toBeDefined();
    expect(getComputedStyle(blank).userSelect).toBe("text");
    const source = cells(side).filter(cell => cell.dataset.diffLine);
    const { setData } = copyRange(source[0], source.at(-1)!);
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain",
      side === "old" ? "header\nold\n\nfooter" : "header\nnew\n\nfooter");
  });
});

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

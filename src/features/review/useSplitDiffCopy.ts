import { useEffect, type RefObject } from "react";
import type { SplitDiffRow } from "./ReviewSplitDiff";

const sources = new WeakMap<HTMLElement, SplitDiffRow[]>();
const codeCellSelector = ".gitlab-diff-code[data-diff-line]";

function codeCell(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>(codeCellSelector);
}

function textOffset(cell: HTMLElement, node: Node, offset: number) {
  const prefix = document.createRange();
  prefix.selectNodeContents(cell.querySelector(".gitlab-diff-code-content")!);
  prefix.setEnd(node, offset);
  return prefix.toString().length;
}

// Copy source lines instead of WebKit's text representation of the split grid.
export function useSplitDiffCopy(
  viewport: RefObject<HTMLDivElement>,
  rows: SplitDiffRow[],
  scrollRoot?: RefObject<HTMLDivElement>,
) {
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    sources.set(element, rows);
    const copy = (event: ClipboardEvent) => {
      const selection = window.getSelection();
      const anchor = codeCell(selection?.anchorNode ?? null);
      if (!selection || selection.isCollapsed || !anchor || !element.contains(anchor)
        || !event.clipboardData || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]")) return;
      const range = selection.getRangeAt(0);
      const first = codeCell(range.startContainer);
      const last = codeCell(range.endContainer);
      const root = scrollRoot?.current ?? element;
      const side = anchor.dataset.diffSide;
      if (!first || !last || first.dataset.diffSide !== side || last.dataset.diffSide !== side
        || !root.contains(first) || !root.contains(last)) return;

      const viewports = root.matches("[data-diff-viewport]")
        ? [root] : Array.from(root.querySelectorAll<HTMLElement>("[data-diff-viewport]"));
      const lines: string[] = [];
      for (const current of viewports) {
        const source = sources.get(current);
        if (!source || !range.intersectsNode(current)) continue;
        const firstLine = current.contains(first) ? Number(first.dataset.diffLine) : null;
        const lastLine = current.contains(last) ? Number(last.dataset.diffLine) : null;
        for (const row of source) {
          const line = side === "old" ? row.oldLine : row.newLine;
          if (row.kind !== "line" || line == null
            || (firstLine != null && line < firstLine)
            || (lastLine != null && line > lastLine)) continue;
          const text = side === "old" ? row.oldText : row.newText;
          const start = line === firstLine
            ? textOffset(first, range.startContainer, range.startOffset) : 0;
          const end = line === lastLine
            ? textOffset(last, range.endContainer, range.endOffset) : text.length;
          lines.push(text.slice(start, end));
        }
      }
      if (!lines.length) return;
      event.clipboardData.setData("text/plain", lines.join("\n"));
      event.preventDefault();
    };
    document.addEventListener("copy", copy);
    return () => {
      document.removeEventListener("copy", copy);
      sources.delete(element);
    };
  }, [rows, scrollRoot, viewport]);
}

export interface ReviewDiffFindAnchor {
  fileKey: string;
  side: "old" | "new";
  line: number;
  start: number;
}

export interface ReviewDiffFindMatch extends ReviewDiffFindAnchor {
  id: string;
  oldPath: string;
  newPath: string;
  row: number;
  length: number;
}

export function diffFindFileKey(oldPath: string, newPath: string) {
  return `${oldPath}\u0000${newPath}`;
}

export function readDiffFindContext(root: HTMLElement | null): {
  query: string | null;
  anchor: ReviewDiffFindAnchor | null;
} {
  if (!root) return { query: null, anchor: null };
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const codeSelector = "[data-diff-side][data-diff-line]";
  const pointIn = (cell: HTMLElement, start = 0): ReviewDiffFindAnchor | null => {
    const file = cell.closest<HTMLElement>("[data-diff-new-path]");
    const { diffSide: side, diffLine } = cell.dataset;
    const line = Number(diffLine);
    if (
      !file ||
      file.dataset.diffOldPath == null ||
      file.dataset.diffNewPath == null ||
      (side !== "old" && side !== "new") ||
      !Number.isInteger(line) ||
      line < 1
    ) return null;
    return {
      fileKey: diffFindFileKey(file.dataset.diffOldPath, file.dataset.diffNewPath),
      side,
      line,
      start,
    };
  };
  const isVisible = (cell: HTMLElement) => {
    const viewport = cell.closest<HTMLElement>("[data-diff-scroll-root]") ??
      cell.closest<HTMLElement>("[data-diff-viewport]") ?? root;
    const bounds = cell.getBoundingClientRect();
    const viewportBounds = viewport.getBoundingClientRect();
    const rootBounds = root.getBoundingClientRect();
    return bounds.bottom > Math.max(viewportBounds.top, rootBounds.top) &&
      bounds.top < Math.min(viewportBounds.bottom, rootBounds.bottom);
  };
  if (range && root.contains(range.startContainer) && root.contains(range.endContainer)) {
    const element = range.startContainer instanceof Element
      ? range.startContainer : range.startContainer.parentElement;
    const cell = element?.closest<HTMLElement>(codeSelector);
    if (cell && (!selection?.isCollapsed || isVisible(cell))) {
      const before = range.cloneRange();
      before.selectNodeContents(cell);
      before.setEnd(range.startContainer, range.startOffset);
      const anchor = pointIn(cell, before.toString().length);
      if (anchor) return {
        query: selection?.isCollapsed ? null : range.toString(),
        anchor,
      };
    }
  }
  const visibleCell = Array.from(root.querySelectorAll<HTMLElement>(codeSelector))
    .find(isVisible);
  return { query: null, anchor: visibleCell ? pointIn(visibleCell) : null };
}

export function findTextMatchStarts(text: string, query: string): number[] {
  if (!query) return [];
  return findNormalizedTextMatchStarts(text.toLocaleLowerCase(), query.toLocaleLowerCase());
}

export function findNormalizedTextMatchStarts(normalizedText: string, normalizedQuery: string): number[] {
  if (!normalizedQuery) return [];
  const starts: number[] = [];
  let offset = 0;
  while (offset <= normalizedText.length - normalizedQuery.length) {
    const found = normalizedText.indexOf(normalizedQuery, offset);
    if (found < 0) break;
    starts.push(found);
    offset = found + Math.max(1, normalizedQuery.length);
  }
  return starts;
}

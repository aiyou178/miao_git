import { useDiffNavigation } from "./useDiffNavigation";
import { useSplitDiffCopy } from "./useSplitDiffCopy";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { diffWordsWithSpace, type Change } from "diff";
import { ContextBar, contextRows, useContextControls, type ContextProps, type Gap } from "./DiffContext";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import {
  findTextMatchStarts,
  type ReviewDiffFindMatch,
} from "./reviewDiffFind";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("python", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

// GitLab default: 14px × 90% code text with a 1.6 line height.
const ROW_HEIGHT = 20.16;
const INLINE_EDITOR_HEIGHT = 252;
const INLINE_THREAD_HEIGHT = 164;
const OVERSCAN = 36;
const GUTTER_WIDTH = 44;
const MONOSPACE_CHARACTER_WIDTH = 7.56;
const CODE_HORIZONTAL_PADDING = 37.8;
const MAX_RENDER_CACHE_ENTRIES = 2000;
const highlightCache = new Map<string, string>();
const wordDiffCache = new Map<string, Change[] | null>();

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const value = cache.get(key);
  if (value === undefined) return undefined;
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function lruSet<V>(cache: Map<string, V>, key: string, value: V) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_RENDER_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function cachedWordDiff(oldText: string, newText: string): Change[] | undefined {
  const cacheKey = `${oldText}\0${newText}`;
  const cached = lruGet(wordDiffCache, cacheKey);
  if (cached !== undefined) return cached ?? undefined;
  const parts = diffWordsWithSpace(oldText, newText, { maxEditLength: 128 });
  lruSet(wordDiffCache, cacheKey, parts ?? null);
  return parts;
}

type LineKind = "context" | "removed" | "added" | "empty";

export interface SplitDiffRow {
  key: string;
  kind: "line" | "hunk";
  oldLine: number | null;
  newLine: number | null;
  oldText: string;
  newText: string;
  oldKind: LineKind;
  newKind: LineKind;
  label?: string;
  range?: { oldStart: number; newStart: number; oldEnd: number; newEnd: number };
  gap?: Gap;
  eof?: boolean;
}

export interface SplitDiffInlineThread {
  key: string;
  line: number;
  side: "old" | "new";
  content: ReactNode;
}

const EMPTY_INLINE_THREADS: SplitDiffInlineThread[] = [];

export interface SplitDiffLinePoint {
  side: "old" | "new";
  oldLine?: number;
  newLine?: number;
}

export interface SplitDiffLineSelection {
  start: SplitDiffLinePoint;
  end: SplitDiffLinePoint;
}

interface PendingLine {
  line: number;
  text: string;
}

export function parseUnifiedDiff(patch: string): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let header: SplitDiffRow | undefined;
  let pendingOld: PendingLine[] = [];
  let pendingNew: PendingLine[] = [];

  const flushChanges = () => {
    const length = Math.max(pendingOld.length, pendingNew.length);
    for (let index = 0; index < length; index += 1) {
      const old = pendingOld[index];
      const next = pendingNew[index];
      rows.push({
        key: `change:${old?.line ?? "-"}:${next?.line ?? "-"}:${rows.length}`,
        kind: "line",
        oldLine: old?.line ?? null,
        newLine: next?.line ?? null,
        oldText: old?.text ?? "",
        newText: next?.text ?? "",
        oldKind: old ? "removed" : "empty",
        newKind: next ? "added" : "empty",
      });
    }
    pendingOld = [];
    pendingNew = [];
  };

  for (const rawLine of patch.replaceAll("\r\n", "\n").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
    if (hunk) {
      flushChanges();
      const oldCount = Number(hunk[2] ?? 1), newCount = Number(hunk[4] ?? 1);
      oldLine = Number(hunk[1]) + Number(oldCount === 0);
      newLine = Number(hunk[3]) + Number(newCount === 0);
      header = {
        range: { oldStart: oldLine, newStart: newLine, oldEnd: oldLine + oldCount, newEnd: newLine + newCount },
        key: `hunk:${oldLine}:${newLine}:${rows.length}`,
        kind: "hunk",
        oldLine: null,
        newLine: null,
        oldText: "",
        newText: "",
        oldKind: "empty",
        newKind: "empty",
        label: rawLine,
      };
      rows.push(header);
      continue;
    }
    if (header && rawLine.startsWith("\\ No newline")) header.eof = true;
    if (
      !rows.length ||
      rawLine.startsWith("diff --git ") ||
      rawLine.startsWith("index ") ||
      rawLine === "" ||
      rawLine === "\\ No newline at end of file"
    )
      continue;
    if (rawLine.startsWith("-")) {
      pendingOld.push({ line: oldLine, text: rawLine.slice(1) });
      oldLine += 1;
      continue;
    }
    if (rawLine.startsWith("+")) {
      pendingNew.push({ line: newLine, text: rawLine.slice(1) });
      newLine += 1;
      continue;
    }
    flushChanges();
    const text = rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine;
    rows.push({
      key: `context:${oldLine}:${newLine}:${rows.length}`,
      kind: "line",
      oldLine,
      newLine,
      oldText: text,
      newText: text,
      oldKind: "context",
      newKind: "context",
    });
    oldLine += 1;
    newLine += 1;
  }
  flushChanges();
  return rows;
}

// Every nearby file moves when an earlier lazy section changes height. Share
// one set of observations per list instead of observing all siblings per file.
const sharedLists = new WeakMap<HTMLElement, {
  listeners: Set<() => void>;
  dispose: () => void;
}>();
function observeList(root: HTMLElement, update: () => void) {
  let list = sharedLists.get(root);
  if (!list) {
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach(listener => listener());
    const sizes = new ResizeObserver(notify);
    sizes.observe(root);
    for (const child of Array.from(root.children)) sizes.observe(child);
    const children = new MutationObserver(records => {
      for (const record of records) {
        record.removedNodes.forEach(child => { if (child instanceof Element) sizes.unobserve(child); });
        record.addedNodes.forEach(child => { if (child instanceof Element) sizes.observe(child); });
      }
      notify();
    });
    children.observe(root, { childList: true });
    root.addEventListener("scroll", notify, { passive: true });
    list = { listeners, dispose() {
      children.disconnect();
      sizes.disconnect();
      root.removeEventListener("scroll", notify);
      sharedLists.delete(root);
    } };
    sharedLists.set(root, list);
  }
  list.listeners.add(update);
  return () => {
    list.listeners.delete(update);
    if (!list.listeners.size) list.dispose();
  };
}

export function ReviewSplitDiff({
  path,
  patch,
  selection,
  onSelectLine,
  contextPages,
  contextLines,
  onExpandContext,
  inlineEditor,
  inlineThreads = EMPTY_INLINE_THREADS,
  scrollRoot,
  findQuery = "",
  findMatch,
}: ContextProps & {
  path: string;
  patch: string;
  selection?: SplitDiffLineSelection | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
  scrollRoot?: RefObject<HTMLDivElement>;
  findQuery?: string;
  findMatch?: ReviewDiffFindMatch | null;
}) {
  const sourceRows = useMemo(() => parseUnifiedDiff(patch), [patch]);
  const expandable = !!onExpandContext;
  const rows = useMemo(() => expandable ? contextRows(sourceRows, contextPages, contextLines) : sourceRows,
    [sourceRows, contextPages, contextLines, expandable]);
  const language = useMemo(() => languageForPath(path), [path]);
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useContextControls(viewport, rows, onExpandContext);
  useSplitDiffCopy(viewport, rows, scrollRoot);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(480);
  const [width, setWidth] = useState(980);
  const [nearSharedViewport, setNearSharedViewport] = useState(!scrollRoot);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const update = () => {
      const bounds = element.getBoundingClientRect();
      if (!scrollRoot) setHeight(element.clientHeight || 480);
      // A narrow embedded diff can have a 980px intrinsic canvas while its
      // grid column is visibly clipped by the app window. Keep the inline
      // composer inside the actual viewport instead of that virtual canvas.
      setWidth(
        Math.max(
          320,
          Math.min(element.clientWidth || 980, window.innerWidth - bounds.left),
        ),
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [scrollRoot]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    element.scrollTop = 0;
    element.scrollLeft = 0;
    setScrollTop(0);
  }, [path]);

  const canvasWidth = width;
  const codeColumnWidth = Math.max(80, (canvasWidth - GUTTER_WIDTH * 2) / 2);
  const columns = `${GUTTER_WIDTH}px ${codeColumnWidth}px ${GUTTER_WIDTH}px ${codeColumnWidth}px`;
  const [measurements, setMeasurements] = useState<{ width: number; source: SplitDiffRow[]; heights: Map<SplitDiffRow, number> }>({ width: 0, source: sourceRows, heights: new Map() });
  const observedRows = useRef(new Map<Element, SplitDiffRow>());
  const rowObserver = useRef<ResizeObserver | null>(null);
  const measureScope = useRef({ width, sourceRows });
  measureScope.current = { width, sourceRows };
  const applyMeasuredRows = useCallback((updates: Array<[SplitDiffRow, number]>) => {
    if (!updates.length) return;
    const { width: currentWidth, sourceRows: currentSource } = measureScope.current;
    setMeasurements(current => {
      const base = current.width === currentWidth && current.source === currentSource
        ? current.heights
        : new Map<SplitDiffRow, number>();
      let next: Map<SplitDiffRow, number> | null = null;
      for (const [row, measuredHeight] of updates) {
        if (measuredHeight <= 0) continue;
        if ((next ?? base).get(row) === measuredHeight) continue;
        if (!next) next = new Map(base);
        next.set(row, measuredHeight);
      }
      if (!next) return current;
      return { width: currentWidth, source: currentSource, heights: next };
    });
  }, []);
  const ensureRowObserver = useCallback(() => {
    if (!rowObserver.current && typeof ResizeObserver !== "undefined") {
      rowObserver.current = new ResizeObserver((entries) => {
        const updates: Array<[SplitDiffRow, number]> = [];
        if (entries && entries.length > 0) {
          for (const entry of entries) {
            const row = observedRows.current.get(entry.target);
            if (!row) continue;
            const measuredHeight = entry.target.getBoundingClientRect().height;
            if (measuredHeight > 0) updates.push([row, measuredHeight]);
          }
        } else {
          for (const [node, row] of observedRows.current) {
            const measuredHeight = node.getBoundingClientRect().height;
            if (measuredHeight > 0) updates.push([row, measuredHeight]);
          }
        }
        applyMeasuredRows(updates);
      });
    }
    return rowObserver.current;
  }, [applyMeasuredRows]);
  const observeRow = useCallback((node: Element, row: SplitDiffRow) => {
    observedRows.current.set(node, row);
    ensureRowObserver()?.observe(node);
    return () => {
      rowObserver.current?.unobserve(node);
      observedRows.current.delete(node);
    };
  }, [ensureRowObserver]);
  useLayoutEffect(() => () => {
    rowObserver.current?.disconnect();
    rowObserver.current = null;
    observedRows.current.clear();
  }, []);
  const rowHeights = useMemo(() => rows.map(row => {
    if (row.kind === "hunk") return ROW_HEIGHT;
    const measured = measurements.width === width && measurements.source === sourceRows
      ? measurements.heights.get(row)
      : undefined;
    const columns = Math.max(1, Math.floor((codeColumnWidth - CODE_HORIZONTAL_PADDING) / MONOSPACE_CHARACTER_WIDTH));
    return measured ?? ROW_HEIGHT * Math.max(1,
      Math.ceil(displayColumns(row.oldText) / columns),
      Math.ceil(displayColumns(row.newText) / columns));
  }), [rows, measurements, width, sourceRows, codeColumnWidth]);

  const selectedIndex = useMemo(() => {
    if (!selection) return -1;
    const point = selection.end;
    return rows.findIndex((row) =>
      point.side === "new"
        ? row.newLine === point.newLine
        : row.oldLine === point.oldLine,
    );
  }, [rows, selection]);
  const layout = useMemo(() => {
    const attachments: Array<{
      key: string;
      rowIndex: number;
      height: number;
      content: ReactNode;
      editor: boolean;
    }> = [];
    const oldRows = new Map<number, number>();
    const newRows = new Map<number, number>();
    if (inlineThreads.length) rows.forEach((row, index) => {
      if (row.oldLine != null) oldRows.set(row.oldLine, index);
      if (row.newLine != null) newRows.set(row.newLine, index);
    });
    for (const thread of inlineThreads) {
      const rowIndex = (thread.side === "new" ? newRows : oldRows).get(
        thread.line,
      );
      if (rowIndex != null)
        attachments.push({
          key: thread.key,
          rowIndex,
          height: INLINE_THREAD_HEIGHT,
          content: thread.content,
          editor: false,
        });
    }
    if (selectedIndex >= 0 && inlineEditor != null) {
      attachments.push({
        key: "inline-editor",
        rowIndex: selectedIndex,
        height: INLINE_EDITOR_HEIGHT,
        content: inlineEditor,
        editor: true,
      });
    }
    attachments.sort(
      (left, right) =>
        left.rowIndex - right.rowIndex ||
        Number(left.editor) - Number(right.editor) ||
        left.key.localeCompare(right.key),
    );
    const attachmentsByRow = new Map<number, typeof attachments>();
    for (const attachment of attachments) {
      const current = attachmentsByRow.get(attachment.rowIndex) ?? [];
      current.push(attachment);
      attachmentsByRow.set(attachment.rowIndex, current);
    }
    const rowTops: number[] = [];
    const attachmentTops = new Map<string, number>();
    let totalHeight = 0;
    for (let index = 0; index < rows.length; index += 1) {
      rowTops.push(totalHeight);
      let withinRow = 0;
      for (const attachment of attachmentsByRow.get(index) ?? []) {
        attachmentTops.set(
          attachment.key,
          totalHeight + rowHeights[index] + withinRow,
        );
        withinRow += attachment.height;
      }
      totalHeight += rowHeights[index] + withinRow;
    }
    return {
      attachments,
      attachmentTops,
      rowTops,
      totalHeight,
    };
  }, [inlineEditor, inlineThreads, rows, rowHeights, selectedIndex]);

  useEffect(() => {
    const root = scrollRoot?.current;
    const element = viewport.current;
    if (!root || !element) {
      setNearSharedViewport(true);
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setNearSharedViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) =>
        setNearSharedViewport(entries.some((entry) => entry.isIntersecting)),
      { root, rootMargin: "1200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    const root = scrollRoot?.current;
    const element = viewport.current;
    if (!root || !element || !nearSharedViewport) return;
    const update = () => {
      setScrollTop(Math.max(0, root.getBoundingClientRect().top - element.getBoundingClientRect().top));
      setHeight(root.clientHeight || 480);
    };
    update();
    return observeList(root, update);
  }, [scrollRoot, layout.totalHeight, nearSharedViewport]);
  const renderSharedRows = !scrollRoot || nearSharedViewport;
  const start = renderSharedRows
    ? Math.max(0, lowerBound(layout.rowTops, scrollTop) - OVERSCAN - 1)
    : 0;
  const end = renderSharedRows
    ? Math.min(
        rows.length,
        lowerBound(layout.rowTops, scrollTop + height) + OVERSCAN + 1,
      )
    : 0;
  const visible = rows.slice(start, end);
  useLayoutEffect(() => {
    const updates: Array<[SplitDiffRow, number]> = [];
    for (const [node, row] of observedRows.current) {
      const measuredHeight = node.getBoundingClientRect().height;
      if (measuredHeight > 0) updates.push([row, measuredHeight]);
    }
    applyMeasuredRows(updates);
  }, [width, rows, start, end, applyMeasuredRows]);
  const editorAttachment = layout.attachments.find(
    (attachment) => attachment.editor,
  );
  const hasEditor = editorAttachment != null;
  const editorTop = editorAttachment
    ? (layout.attachmentTops.get(editorAttachment.key) ?? 0)
    : 0;
  const findRowIndex = useMemo(() => {
    if (!findMatch) return -1;
    return rows.findIndex((row) =>
      findMatch.side === "new"
        ? row.newLine === findMatch.line &&
          findTextMatchStarts(row.newText, findQuery).includes(findMatch.start)
        : row.oldLine === findMatch.line &&
          findTextMatchStarts(row.oldText, findQuery).includes(findMatch.start),
    );
  }, [findMatch, findQuery, rows]);

  useDiffNavigation(viewport, findMatch?.id ?? null, () => {
    const element = viewport.current;
    if (!element || findRowIndex < 0) return;
    const row = rows[findRowIndex];
    const text = findMatch?.side === "old" ? row.oldText : row.newText;
    const columns = Math.max(1, Math.floor((codeColumnWidth - CODE_HORIZONTAL_PADDING) / MONOSPACE_CHARACTER_WIDTH));
    const wrappedOffset = Math.floor(displayColumns(text.slice(0, findMatch?.start ?? 0)) / columns) * ROW_HEIGHT;
    let rowTop = (layout.rowTops[findRowIndex] ?? 0) + wrappedOffset;
    const marker = element.querySelector<HTMLElement>("[data-diff-find-current='true']");
    if (marker && marker.getBoundingClientRect().height > 0) {
      rowTop = marker.getBoundingClientRect().top - element.getBoundingClientRect().top + (scrollRoot ? 0 : element.scrollTop);
    }
    const root = scrollRoot?.current;
    if (root) {
      const rootBounds = root.getBoundingClientRect();
      const elementBounds = element.getBoundingClientRect();
      const target =
        root.scrollTop + elementBounds.top - rootBounds.top + rowTop;
      root.scrollTop = Math.max(0, target - root.clientHeight / 2 + ROW_HEIGHT);
      return;
    }
    element.scrollTop = Math.max(
      0,
      rowTop - element.clientHeight / 2 + ROW_HEIGHT,
    );
    setScrollTop(element.scrollTop);
  });

  // Opening or moving a draft should reveal it. Inserting context above an
  // existing draft must leave the reader at the expanded gap.
  const editorAnchor = hasEditor && selection ? selection.end : null;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !editorAnchor) return;
    if (scrollRoot?.current) {
      const root = scrollRoot.current;
      const bottom = element.getBoundingClientRect().top + editorTop + INLINE_EDITOR_HEIGHT;
      const overflow = bottom - root.getBoundingClientRect().bottom;
      if (overflow > 0) root.scrollTop += overflow + 12;
      return;
    }
    const editorBottom = editorTop + INLINE_EDITOR_HEIGHT;
    if (editorBottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = Math.min(
        editorTop - ROW_HEIGHT,
        editorBottom - element.clientHeight + 12,
      );
      setScrollTop(element.scrollTop);
    }
  }, [editorAnchor?.side, editorAnchor?.oldLine, editorAnchor?.newLine, scrollRoot]);

  if (!rows.length)
    return (
      <div className="grid h-full place-items-center bg-[color:var(--diff-background)] text-sm text-[color:var(--diff-muted)]">
        No textual changes.
      </div>
    );

  return (
    <div className="relative min-h-0 bg-[color:var(--diff-background)]" style={{ height: scrollRoot ? layout.totalHeight : '100%' }}>
      <div
        ref={viewport}
        data-diff-viewport
        data-testid="gitlab-split-diff-viewport"
        className={`gitlab-split-diff scrollbar-thin h-full min-h-0 ${scrollRoot ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden overscroll-contain'}`}
        onPointerDownCapture={event => {
          if (event.button !== 0) return;
          const root = scrollRoot?.current ?? event.currentTarget;
          const target = event.target instanceof Element
            ? event.target.closest<HTMLElement>(".gitlab-diff-code[data-diff-side]") : null;
          const selection = window.getSelection();
          const anchor = selection?.anchorNode instanceof Element
            ? selection.anchorNode : selection?.anchorNode?.parentElement;
          const anchorCell = event.shiftKey
            ? anchor?.closest<HTMLElement>(".gitlab-diff-code[data-diff-side]") : null;
          const side = anchorCell && root.contains(anchorCell)
            ? anchorCell.dataset.diffSide : target?.dataset.diffSide;
          if (side) root.dataset.diffTextSelectionSide = side;
          else delete root.dataset.diffTextSelectionSide;
        }}
        onScroll={(event) => { if (!scrollRoot) setScrollTop(event.currentTarget.scrollTop); }}
      >
        <div
          data-testid="gitlab-split-diff-canvas"
          className="relative"
          style={{
            width: canvasWidth,
            height: layout.totalHeight,
          }}
        >
          {visible.map((row, offset) => {
            const index = start + offset;
            const top = layout.rowTops[index];
            return (
              <SplitRow
                key={row.key}
                row={row}
                language={language}
                top={top}
                columns={columns}
                onObserveRow={observeRow}
                selected={rowInSelection(row, selection)}
                onSelectLine={onSelectLine}
                controls={row.kind === "hunk" ? controls : undefined}
                findQuery={findQuery}
                findMatch={findMatch}
              />
            );
          })}
          {layout.attachments
            .filter(
              (attachment) =>
                !attachment.editor &&
                attachment.rowIndex >= start && attachment.rowIndex < end,
            )
            .map((attachment) => (
              <div
                key={attachment.key}
                className="absolute left-0 z-10 border-y border-[color:var(--diff-border)] bg-[color:var(--diff-surface)]"
                style={{
                  top: layout.attachmentTops.get(attachment.key),
                  width,
                  height: attachment.height,
                }}
              >
                {attachment.content}
              </div>
            ))}
          {/* Keep the editor outside the changing discussion/row lists so late
              loads cannot move its DOM node, including during composition. */}
          {editorAttachment && (
            <div
              className="absolute left-0 z-10 border-y border-[color:var(--diff-border)] bg-[color:var(--diff-surface)]"
              style={{ top: editorTop, width, height: INLINE_EDITOR_HEIGHT }}
            >
              {editorAttachment.content}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function displayColumns(value: string) {
  let columns = 0;
  for (const character of value) {
    if (character === "\t") columns += 4 - (columns % 4);
    else columns += character.codePointAt(0)! > 0xff ? 2 : 1;
  }
  return columns;
}

function lowerBound(values: number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

const SplitRow = memo(function SplitRow({
  row,
  language,
  top,
  columns,
  onObserveRow,
  selected,
  onSelectLine,
  controls,
  findQuery,
  findMatch,
}: {
  row: SplitDiffRow;
  language?: string;
  top: number;
  columns: string;
  onObserveRow: (node: Element, row: SplitDiffRow) => () => void;
  selected: boolean;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  controls?: ReturnType<typeof useContextControls>;
  findQuery: string;
  findMatch?: ReviewDiffFindMatch | null;
}) {
  const parts = useMemo(() => {
    if (row.oldKind !== "removed" || row.newKind !== "added" ||
        row.oldText.length + row.newText.length > 4096) return;
    // Compare a pair once. A wholesale replacement should never block scrolling.
    return cachedWordDiff(row.oldText, row.newText);
  }, [row]);
  const sharedHighlight = useMemo(() => row.oldKind === "context"
    ? highlighted(row.oldText, language) : undefined, [row, language]);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node || row.kind === "hunk") return;
    return onObserveRow(node, row);
  }, [row, onObserveRow]);
  if (row.kind === "hunk") {
    return (
      <div
        className="gitlab-diff-hunk absolute left-0 right-0 flex items-center font-mono text-xs"
        style={{ top, height: ROW_HEIGHT }}
      >
        {controls && <ContextBar row={row} controls={controls} />}
      </div>
    );
  }
  const oldPoint =
    row.oldLine == null
      ? null
      : {
          side: "old" as const,
          oldLine: row.oldLine,
          ...(row.oldKind === "context" && row.newLine != null
            ? { newLine: row.newLine }
            : {}),
        };
  const newPoint =
    row.newLine == null
      ? null
      : {
          side: "new" as const,
          newLine: row.newLine,
          ...(row.newKind === "context" && row.oldLine != null
            ? { oldLine: row.oldLine }
            : {}),
        };
  return (
    <div
      ref={element}
      className={`gitlab-diff-row absolute left-0 right-0 grid ${selected ? "is-selected" : ""}`}
      style={{ top, minHeight: ROW_HEIGHT, gridTemplateColumns: columns }}
    >
      <LineNumber
        value={row.oldLine}
        kind={row.oldKind}
        side="old"
        onClick={
          oldPoint && onSelectLine
            ? (extend) => onSelectLine(oldPoint, extend)
            : undefined
        }
      />
      <CodeCell
        text={row.oldText}
        line={row.oldLine}
        kind={row.oldKind}
        language={language}
        parts={parts} sharedHighlight={sharedHighlight}
        side="old"
        findQuery={findQuery}
        activeFindStart={
          findMatch?.side === "old" && findMatch.line === row.oldLine
            ? findMatch.start
            : null
        }
      />
      <LineNumber
        value={row.newLine}
        kind={row.newKind}
        side="new"
        onClick={
          newPoint && onSelectLine
            ? (extend) => onSelectLine(newPoint, extend)
            : undefined
        }
      />
      <CodeCell
        text={row.newText}
        line={row.newLine}
        kind={row.newKind}
        language={language}
        parts={parts} sharedHighlight={sharedHighlight}
        side="new"
        findQuery={findQuery}
        activeFindStart={
          findMatch?.side === "new" && findMatch.line === row.newLine
            ? findMatch.start
            : null
        }
      />
    </div>
  );
});

function rowInSelection(
  row: SplitDiffRow,
  selection?: SplitDiffLineSelection | null,
) {
  if (!selection || selection.start.side !== selection.end.side) return false;
  const side = selection.start.side;
  const coordinate = side === "new" ? row.newLine : row.oldLine;
  const start =
    side === "new" ? selection.start.newLine : selection.start.oldLine;
  const end = side === "new" ? selection.end.newLine : selection.end.oldLine;
  if (coordinate == null || start == null || end == null) return false;
  return (
    coordinate >= Math.min(start, end) && coordinate <= Math.max(start, end)
  );
}

function LineNumber({
  value,
  kind,
  side,
  onClick,
}: {
  value: number | null;
  kind: LineKind;
  side: "old" | "new";
  onClick?: (extend: boolean) => void;
}) {
  const className = `gitlab-diff-gutter gitlab-diff-${kind}`;
  if (!onClick) return <span className={className}>{value ?? ""}</span>;
  return (
    <button
      className={className}
      aria-label={`Comment on ${side} line ${value}`}
      onClick={(event) => onClick(event.shiftKey)}
    >
      {value}
    </button>
  );
}

function highlighted(text: string, language?: string) {
  if (!text) return "\u00a0";
  if (!language || text.length > 4096) return text;
  const cacheKey = `${language}\0${text}`;
  let html = lruGet(highlightCache, cacheKey);
  if (html === undefined) {
    html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    lruSet(highlightCache, cacheKey, html);
  }
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function CodeCell({
  text,
  line,
  kind,
  language,
  parts,
  sharedHighlight,
  side,
  findQuery,
  activeFindStart,
}: {
  text: string;
  line: number | null;
  kind: LineKind;
  language?: string;
  parts?: Change[];
  sharedHighlight?: ReactNode;
  side: "old" | "new";
  findQuery: string;
  activeFindStart: number | null;
}) {
  const content = useMemo(() => {
    const findStarts = findTextMatchStarts(text, findQuery);
    if (findStarts.length) {
      const fragments: ReactNode[] = [];
      let offset = 0;
      findStarts.forEach((start, index) => {
        if (start > offset) fragments.push(text.slice(offset, start));
        fragments.push(
          <mark
            key={`${start}:${index}`}
            className={`gitlab-diff-find-match ${start === activeFindStart ? "is-current" : ""}`}
            data-diff-find-current={start === activeFindStart || undefined}
          >
            {text.slice(start, start + findQuery.length)}
          </mark>,
        );
        offset = start + findQuery.length;
      });
      if (offset < text.length) fragments.push(text.slice(offset));
      return fragments;
    }
    if (parts) {
      return parts
        .filter((part) => (side === "old" ? !part.added : !part.removed))
        .map((part, index) => (
          <span
            key={`${index}:${part.value.length}`}
            className={
              part.added || part.removed ? "gitlab-diff-word" : undefined
            }
          >
            {part.value}
          </span>
        ));
    }
    return sharedHighlight ?? highlighted(text, language);
  }, [activeFindStart, findQuery, language, parts, sharedHighlight, side, text]);
  const className = `gitlab-diff-code gitlab-diff-${kind}`;
  const renderedContent = (
    <span
      className="gitlab-diff-code-content"
    >
      {content}
    </span>
  );
  return (
    <span
      className={className}
      data-diff-side={side}
      data-diff-line={line ?? undefined}
    >
      {line == null ? null : renderedContent}
    </span>
  );
}

function languageForPath(path: string) {
  const extension = path.split(".").pop()?.toLowerCase();
  return (
    {
      bash: "bash",
      sh: "bash",
      zsh: "bash",
      c: "cpp",
      cc: "cpp",
      cpp: "cpp",
      cxx: "cpp",
      h: "cpp",
      hpp: "cpp",
      css: "css",
      go: "go",
      java: "java",
      js: "javascript",
      jsx: "javascript",
      mjs: "javascript",
      cjs: "javascript",
      json: "json",
      py: "python",
      pyw: "python",
      rs: "rust",
      sql: "sql",
      ts: "typescript",
      tsx: "typescript",
      html: "xml",
      htm: "xml",
      svg: "xml",
      xml: "xml",
      yaml: "yaml",
      yml: "yaml",
    } as Record<string, string>
  )[extension ?? ""];
}

import { ArrowDown, ArrowUp, Loader2 } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { reviewClient } from "./client";
import { diffFindFileKey } from "./reviewDiffFind";
import type { SplitDiffRow } from "./ReviewSplitDiff";
import type { DiffContextGap, DiffContextPage, DiffFile, DiffSnapshot, WebsiteSnapshot } from "./types";

export type ContextPages = Record<string, DiffContextPage[]>;
export type ExpandContext = (file: DiffFile, gap: DiffContextGap) => Promise<DiffContextPage>;
const EMPTY: ContextPages = {};

// Keep the original patch immutable. Split, unified and search project the same
// opened intervals, scoped to a comparison rather than a transient renderer.
export function useDiffContext(connectionId: string, projectId: string, diff: DiffSnapshot | null, website?: WebsiteSnapshot, context = 3) {
  const scope = JSON.stringify([connectionId, projectId, diff?.refs, diff?.selection, website, context]);
  const [state, setState] = useState({ scope, pages: EMPTY });
  const opened = state.scope === scope ? state.pages : EMPTY;
  const generation = useRef(0);
  useLayoutEffect(() => {
    return () => { generation.current++; };
  }, [scope]);
  const expand = useCallback<ExpandContext>(async (file, gap) => {
    if (!diff) throw new Error("No comparison open");
    const request = generation.current;
    const page = website
      ? await reviewClient.websiteResource(website, "context_page", { path: file.newPath, gap })
      : await reviewClient.getReviewDiffFileContext(connectionId, projectId, diff.refs, file.newPath, gap);
    if (generation.current !== request) throw new Error("Comparison changed");
    const key = diffFindFileKey(file.oldPath, file.newPath);
    setState(prev => {
      const files = prev.scope === scope ? prev.pages : EMPTY;
      const pages = files[key] ?? [];
      if (pages.some(p => p.newStart === page.newStart)) return prev;
      return { scope, pages: { ...files, [key]: [...pages, page].sort((a, b) => a.newStart - b.newStart) } };
    });
    return page;
  }, [scope]);
  return { opened, expand };
}

export function contextProps(file: DiffFile, expand: ExpandContext, contextPages?: DiffContextPage[]): ContextProps {
  if (file.changeKind === "added" || file.changeKind === "deleted" || file.binary || file.tooLarge) return {};
  return { contextPages, onExpandContext: gap => expand(file, gap) };
}

export interface Gap extends Omit<DiffContextGap, "direction"> {
  before: boolean;
  after: boolean;
}
export interface ContextProps {
  contextPages?: DiffContextPage[];
  onExpandContext?: (gap: DiffContextGap) => Promise<DiffContextPage>;
  contextLines?: number;
}

// A hunk with zero lines starts immediately *after* its header coordinate.
// All coordinates here are one-based, with the end pointing past the last row.
export function contextRows(rows: SplitDiffRow[], pages: DiffContextPage[] = [], contextLines = 3): SplitDiffRow[] {
  if (!rows.length || !rows[0].range) return rows;
  const result: SplitDiffRow[] = [];
  let nextOld = 1, nextNew = 1, pageIndex = 0;
  let previous: SplitDiffRow | undefined;
  const appendGap = (header?: SplitDiffRow) => {
    const end = header?.range?.newStart ?? (pages.length ? pages[0].totalLines + 1 : null);
    const separator = (length: number | null) => {
      const gap = { oldStart: nextOld, newStart: nextNew, length, before: !!header, after: !!previous };
      if (header) result.push({ ...header, gap });
      else if (previous) result.push({ ...previous, label: "", key: "tail", gap });
    };
    if (header && !previous && end === nextNew) result.push(header);
    while (pageIndex < pages.length && (end === null || pages[pageIndex].newStart < end)) {
      const page = pages[pageIndex++];
      if (page.newStart < nextNew) continue;
      if (page.newStart > nextNew) separator(page.newStart - nextNew);
      nextOld = page.oldStart;
      nextNew = page.newStart;
      for (const text of page.lines) {
        result.push({ kind: "line", key: `expanded:${nextOld}:${nextNew}`,
          oldLine: nextOld++, newLine: nextNew++, oldText: text, newText: text,
          oldKind: "context", newKind: "context" });
      }
    }
    if (end === null || end > nextNew) separator(end === null ? null : end - nextNew);
  };
  let trailing = 0;
  for (const row of rows) {
    if (row.range) {
      appendGap(row);
      nextOld = row.range.oldEnd;
      nextNew = row.range.newEnd;
      previous = row;
      trailing = 0;
    } else {
      result.push(row);
      trailing = row.newKind === "context" ? trailing + 1 : 0;
    }
  }
  // A shorter context run (or a missing final newline) already proves EOF.
  if (previous && !previous.eof && trailing >= contextLines) appendGap();
  return result;
}

export function useContextControls(viewport: RefObject<HTMLDivElement>, rows: SplitDiffRow[], expand?: ContextProps["onExpandContext"]) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const anchor = useRef<{ root: HTMLElement; top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    const element = viewport.current;
    if (!saved || !element || saved.root.scrollTop !== saved.top) return;
    saved.root.scrollTop += element.scrollHeight - saved.height;
  }, [rows, viewport]);
  const reveal = async (row: SplitDiffRow, direction: DiffContextGap["direction"]) => {
    if (busy || !row.gap || !expand) return;
    const { oldStart, newStart, length } = row.gap;
    setError(null);
    setBusy(row.key);
    try {
      const element = viewport.current;
      const root = element?.closest<HTMLElement>("[data-diff-scroll-root]") ?? element;
      if (direction === "before" && element && root && root.scrollTop > 0) {
        anchor.current = { root, top: root.scrollTop, height: element.scrollHeight };
      }
      await expand({ oldStart, newStart, length, direction });
    } catch (reason) {
      anchor.current = null;
      setError({ key: row.key, message: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, reveal };
}

export function ContextBar({ row, controls }: { row: SplitDiffRow; controls: ReturnType<typeof useContextControls> }) {
  const { busy, error, reveal } = controls;
  const button = (direction: "before" | "after", Icon: typeof ArrowUp) => (
    <button type="button" className="gitlab-diff-context-button" disabled={!!busy}
      aria-label={`Show 20 lines ${direction} this hunk`} title={`Show lines ${direction}`}
      onClick={() => void reveal(row, direction)}>
      {busy === row.key ? <Loader2 className="h-3 w-3 animate-spin" /> : <Icon className="h-3 w-3" />}
      <span>Show lines {direction}</span>
    </button>
  );
  return <>
    {row.gap?.after && button("after", ArrowDown)}
    {row.gap?.before && button("before", ArrowUp)}
    {error?.key === row.key ? <span role="alert" className="truncate text-destructive" title={error.message}>{error.message}</span>
      : <span className="min-w-0 flex-1 truncate px-1">{row.label}</span>}
  </>;
}

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronsDown,
  ChevronsUp,
  Folder,
  FolderOpen,
} from "lucide-react";

import type { DiffFile } from "./types";
import { diffFileLabel, diffFilePath, FileChangeBadge, isUnchangedRename } from "./reviewFileChange";

interface DirectoryNode {
  kind: "directory";
  name: string;
  path: string;
  directories: Map<string, DirectoryNode>;
  files: FileNode[];
  children: TreeNode[];
  fileCount: number;
}

interface FileNode {
  kind: "file";
  name: string;
  path: string;
  file: DiffFile;
}

type TreeNode = DirectoryNode | FileNode;

type FlatTreeEntry =
  | {
      kind: "directory";
      key: string;
      path: string;
      label: string;
      depth: number;
      expanded: boolean;
      guides: number[];
    }
  | {
      kind: "file";
      key: string;
      name: string;
      file: DiffFile;
      depth: number;
      guides: number[];
    };

const fileNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const VIRTUALIZE_TREE_ROWS_THRESHOLD = 60;
const TREE_ROW_HEIGHT = 32;
const TREE_OVERSCAN = 12;

export function orderedDiffFiles(files: DiffFile[], mode: "tree" | "list"): DiffFile[] {
  if (mode === "list") return [...files].sort((left, right) =>
    fileNameCollator.compare(fileTreePath(left), fileTreePath(right)),
  );
  const flatten = (directory: DirectoryNode): DiffFile[] =>
    directory.children.flatMap((node) => node.kind === "file" ? [node.file] : flatten(node));
  return flatten(buildFileTree(files));
}

export const ReviewFileTree = memo(function ReviewFileTree({
  files,
  totalFiles = files,
  statsPending = false,
  selectedFile,
  query,
  mode = "tree",
  onSelect,
}: {
  files: DiffFile[];
  totalFiles?: DiffFile[];
  statsPending?: boolean;
  selectedFile: DiffFile | null;
  query: string;
  mode?: "tree" | "list";
  onSelect: (file: DiffFile) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const normalizedQuery = query.trim().toLowerCase();
  const totals = useMemo(() => totalFiles.reduce((sum, file) => ({
    additions: sum.additions + (file.additions ?? 0),
    deletions: sum.deletions + (file.deletions ?? 0),
  }), { additions: 0, deletions: 0 }), [totalFiles]);
  const totalsReady = !statsPending;
  const visibleFiles = useMemo(
    () =>
      normalizedQuery
        ? files.filter((file) =>
            `${file.oldPath}\n${file.newPath}`
              .toLowerCase()
              .includes(normalizedQuery),
          )
        : files,
    [files, normalizedQuery],
  );
  const tree = useMemo(
    () => (mode === "tree" ? buildFileTree(visibleFiles) : null),
    [mode, visibleFiles],
  );
  const flatFiles = useMemo(
    () => (mode === "list" ? orderedDiffFiles(visibleFiles, "list") : []),
    [visibleFiles, mode],
  );
  const expandablePaths = useMemo(
    () => (tree ? collectExpandablePaths(tree) : []),
    [tree],
  );
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(new Set());
  const [collapsedSearchPaths, setCollapsedSearchPaths] = useState<Set<string>>(
    new Set(),
  );

  // Selection follows diff navigation; folder expansion remains user-controlled.
  useEffect(() => setCollapsedSearchPaths(new Set()), [normalizedQuery]);
  const searching = normalizedQuery.length > 0;
  const isExpanded = useCallback(
    (path: string) =>
      searching ? !collapsedSearchPaths.has(path) : !collapsedPaths.has(path),
    [searching, collapsedSearchPaths, collapsedPaths],
  );
  const toggle = useCallback((path: string) => {
    const update = searching ? setCollapsedSearchPaths : setCollapsedPaths;
    update((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, [searching]);
  const treeEntries = useMemo(
    () => (tree ? flattenTreeEntries(tree, isExpanded) : []),
    [tree, isExpanded],
  );
  const rowCount = mode === "list" ? flatFiles.length : treeEntries.length;
  const virtualized = rowCount > VIRTUALIZE_TREE_ROWS_THRESHOLD;
  const stickyHeaderOffset = mode === "tree" && expandablePaths.length > 0 ? 36 : 4;
  const [scrollWindow, setScrollWindow] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(rowCount, Math.ceil(640 / TREE_ROW_HEIGHT) + TREE_OVERSCAN),
  });
  useEffect(() => {
    if (!virtualized) return;
    const container = findScrollContainer(hostRef.current);
    const computeRange = () => {
      const viewportHeight = container?.clientHeight || 640;
      const maxScrollTop = Math.max(0, rowCount * TREE_ROW_HEIGHT - viewportHeight);
      const scrollTop = Math.min(
        maxScrollTop,
        Math.max(0, (container?.scrollTop ?? 0) - stickyHeaderOffset),
      );
      const first = Math.floor(scrollTop / TREE_ROW_HEIGHT);
      const last = Math.ceil((scrollTop + viewportHeight) / TREE_ROW_HEIGHT);
      const start = Math.max(0, first - TREE_OVERSCAN);
      const end = Math.min(rowCount, last + TREE_OVERSCAN);
      setScrollWindow((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    computeRange();
    if (!container) return;
    container.addEventListener("scroll", computeRange, { passive: true });
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(computeRange)
        : null;
    observer?.observe(container);
    return () => {
      container.removeEventListener("scroll", computeRange);
      observer?.disconnect();
    };
  }, [virtualized, rowCount, stickyHeaderOffset]);

  const visibleStart = virtualized
    ? Math.min(scrollWindow.start, Math.max(0, rowCount - 1))
    : 0;
  const visibleEnd = virtualized
    ? Math.min(
        rowCount,
        Math.max(visibleStart + 1, scrollWindow.end),
      )
    : rowCount;
  const topSpacerHeight = virtualized ? visibleStart * TREE_ROW_HEIGHT : 0;
  const bottomSpacerHeight = virtualized
    ? Math.max(0, rowCount - visibleEnd) * TREE_ROW_HEIGHT
    : 0;

  if (!visibleFiles.length)
    return (
      <p className="p-5 text-center text-xs text-muted-foreground">
        No changed files match this filter.
      </p>
    );

  if (mode === "list") {
    const renderedFiles = virtualized
      ? flatFiles.slice(visibleStart, visibleEnd)
      : flatFiles;
    return (
      <div ref={hostRef} role="tree" aria-label="Changed files" className="py-1">
        {topSpacerHeight > 0 && <div aria-hidden="true" style={{ height: topSpacerHeight }} />}
        {renderedFiles.map((file) => (
          <FlatFileRow
            key={fileTreePath(file)}
            file={file}
            selected={selectedFile === file}
            onSelect={onSelect}
          />
        ))}
        {bottomSpacerHeight > 0 && <div aria-hidden="true" style={{ height: bottomSpacerHeight }} />}
      </div>
    );
  }

  const allExpanded =
    expandablePaths.length > 0 && expandablePaths.every(isExpanded);
  const toggleAll = () => {
    if (normalizedQuery.length > 0) {
      setCollapsedSearchPaths(
        allExpanded ? new Set(expandablePaths) : new Set(),
      );
    } else {
      setCollapsedPaths(allExpanded ? new Set(expandablePaths) : new Set());
    }
  };

  const renderedEntries = virtualized
    ? treeEntries.slice(visibleStart, visibleEnd)
    : treeEntries;

  return (
    <div ref={hostRef} className="py-1">
      {expandablePaths.length > 0 && (
        <div className="sticky top-0 z-10 flex h-8 items-center justify-end gap-2 border-b bg-card/95 px-2 backdrop-blur-sm">
          <span
            role="group"
            aria-label="Total changed lines"
            title="Total added and removed lines across all changed files"
            aria-busy={!totalsReady}
            className="flex items-center gap-1 whitespace-nowrap text-[11px] tabular-nums"
          >
            <span className="text-emerald-600">{totalsReady ? `+${totals.additions}` : "…"}</span>
            <span className="text-red-500">{totalsReady ? `−${totals.deletions}` : "…"}</span>
          </span>
          <button
            type="button"
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={
              allExpanded ? "Collapse all folders" : "Expand all folders"
            }
            onClick={toggleAll}
          >
            {allExpanded ? (
              <ChevronsUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronsDown className="h-3.5 w-3.5" />
            )}
            {allExpanded ? "Collapse all" : "Expand all"}
          </button>
        </div>
      )}
      <div role="tree" aria-label="Changed files">
        {topSpacerHeight > 0 && <div aria-hidden="true" style={{ height: topSpacerHeight }} />}
        {renderedEntries.map((entry) => (
          <FlatTreeRow
            key={entry.key}
            entry={entry}
            selected={entry.kind === "file" && selectedFile === entry.file}
            onToggle={toggle}
            onSelect={onSelect}
          />
        ))}
        {bottomSpacerHeight > 0 && <div aria-hidden="true" style={{ height: bottomSpacerHeight }} />}
      </div>
    </div>
  );
});

const FlatFileRow = memo(function FlatFileRow({
  file,
  selected,
  onSelect,
}: {
  file: DiffFile;
  selected: boolean;
  onSelect: (file: DiffFile) => void;
}) {
  const hasStats = file.additions != null || file.deletions != null;
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      title={diffFileLabel(file)}
      className={`group flex h-8 w-full items-center gap-2 px-2 text-left text-[13px] hover:bg-accent/70 ${selected ? "bg-primary/10 text-foreground shadow-[inset_3px_0_hsl(var(--primary))]" : "text-muted-foreground"}`}
      onClick={() => onSelect(file)}
    >
      <span
        aria-hidden="true"
        className={`h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 border-current ${selected ? "text-primary" : "text-muted-foreground/70 group-hover:text-muted-foreground"}`}
      />
      <span className="min-w-0 flex-1 truncate font-semibold">
        {diffFileLabel(file)}
      </span>
      <FileChangeBadge file={file} />
      {isUnchangedRename(file) ? null : hasStats ? (
        <span className="flex flex-shrink-0 items-center gap-1 text-[11px] tabular-nums">
          <span className="text-emerald-600">+{file.additions ?? 0}</span>
          <span className="text-red-500">−{file.deletions ?? 0}</span>
        </span>
      ) : (
        <span className={`text-[10px] ${changeKindColor(file.changeKind)}`}>
          {file.changeKind.slice(0, 1).toUpperCase()}
        </span>
      )}
    </button>
  );
});

const FlatTreeRow = memo(function FlatTreeRow({
  entry,
  selected,
  onToggle,
  onSelect,
}: {
  entry: FlatTreeEntry;
  selected: boolean;
  onToggle: (path: string) => void;
  onSelect: (file: DiffFile) => void;
}) {
  const paddingLeft = 10 + entry.depth * 20;
  if (entry.kind === "file") {
    const hasStats = entry.file.additions != null || entry.file.deletions != null;
    return (
      <button
        type="button"
        role="treeitem"
        aria-selected={selected}
        aria-level={entry.depth + 1}
        title={diffFileLabel(entry.file)}
        className={`group relative flex h-8 w-full items-center gap-2 pr-2 text-left text-[13px] hover:bg-accent/70 ${selected ? "bg-primary/10 text-foreground shadow-[inset_3px_0_hsl(var(--primary))]" : "text-muted-foreground"}`}
        style={{ paddingLeft }}
        onClick={() => onSelect(entry.file)}
      >
        {entry.guides.map((left) => (
          <span
            key={left}
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 w-px bg-border"
            style={{ left }}
          />
        ))}
        <span
          aria-hidden="true"
          className={`h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 border-current ${selected ? "text-primary" : "text-muted-foreground/70 group-hover:text-muted-foreground"}`}
        />
        <span className="min-w-0 flex-1 truncate font-semibold">
          {entry.name}
        </span>
        <FileChangeBadge file={entry.file} />
        {isUnchangedRename(entry.file) ? null : hasStats ? (
          <span className="flex flex-shrink-0 items-center gap-1 text-[11px] tabular-nums">
            <span className="text-emerald-600">
              +{entry.file.additions ?? 0}
            </span>
            <span className="text-red-500">−{entry.file.deletions ?? 0}</span>
          </span>
        ) : (
          <span
            className={`text-[10px] ${changeKindColor(entry.file.changeKind)}`}
          >
            {entry.file.changeKind.slice(0, 1).toUpperCase()}
          </span>
        )}
      </button>
    );
  }

  return (
    <div
      role="treeitem"
      aria-expanded={entry.expanded}
      aria-label={entry.label}
      aria-level={entry.depth + 1}
      className="relative h-8"
    >
      {entry.guides.map((left) => (
        <span
          key={left}
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 top-0 w-px bg-border"
          style={{ left }}
        />
      ))}
      <button
        type="button"
        className="flex h-8 w-full items-center gap-2 pr-2 text-left text-[13px] text-foreground hover:bg-accent/70"
        style={{ paddingLeft }}
        title={entry.path}
        aria-label={`${entry.expanded ? "Collapse" : "Expand"} ${entry.path}`}
        onClick={() => onToggle(entry.path)}
      >
        {entry.expanded ? (
          <FolderOpen className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate font-semibold">
          {entry.label}
        </span>
      </button>
    </div>
  );
});

function flattenTreeEntries(
  root: DirectoryNode,
  isExpanded: (path: string) => boolean,
): FlatTreeEntry[] {
  const entries: FlatTreeEntry[] = [];
  const visit = (children: TreeNode[], depth: number, guides: number[]) => {
    const paddingLeft = 10 + depth * 20;
    for (const node of children) {
      if (node.kind === "file") {
        entries.push({
          kind: "file",
          key: `file:${node.path}`,
          name: node.name,
          file: node.file,
          depth,
          guides,
        });
        continue;
      }
      const compacted = compactDirectory(node);
      const expanded = isExpanded(compacted.node.path);
      entries.push({
        kind: "directory",
        key: `directory:${compacted.node.path}`,
        path: compacted.node.path,
        label: compacted.label,
        depth,
        expanded,
        guides,
      });
      if (expanded) {
        visit(compacted.node.children, depth + 1, [...guides, paddingLeft + 7]);
      }
    }
  };
  visit(root.children, 0, []);
  return entries;
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  const parent = element?.parentElement ?? null;
  let current = parent;
  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return parent;
}

function buildFileTree(files: DiffFile[]): DirectoryNode {
  const root: DirectoryNode = {
    kind: "directory",
    name: "",
    path: "",
    directories: new Map(),
    files: [],
    children: [],
    fileCount: 0,
  };
  for (const file of files) {
    const path = fileTreePath(file);
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop() ?? path;
    let directory = root;
    directory.fileCount += 1;
    for (const part of parts) {
      const childPath = directory.path ? `${directory.path}/${part}` : part;
      let child = directory.directories.get(part);
      if (!child) {
        child = {
          kind: "directory",
          name: part,
          path: childPath,
          directories: new Map(),
          files: [],
          children: [],
          fileCount: 0,
        };
        directory.directories.set(part, child);
      }
      child.fileCount += 1;
      directory = child;
    }
    directory.files.push({ kind: "file", name, path, file });
  }
  const sortChildren = (directory: DirectoryNode) => {
    directory.children = [
      ...directory.directories.values(),
      ...directory.files,
    ].sort((left, right) => left.kind === right.kind
      ? fileNameCollator.compare(left.name, right.name)
      : left.kind === "directory" ? -1 : 1);
    directory.directories.forEach(sortChildren);
  };
  sortChildren(root);
  return root;
}

function compactDirectory(directory: DirectoryNode) {
  const names = [directory.name];
  let node = directory;
  while (node.files.length === 0 && node.directories.size === 1) {
    node = Array.from(node.directories.values())[0];
    names.push(node.name);
  }
  return { node, label: names.join("/") };
}

function collectExpandablePaths(directory: DirectoryNode) {
  const paths: string[] = [];
  for (const child of directory.directories.values()) {
    const compacted = compactDirectory(child);
    paths.push(compacted.node.path);
    paths.push(...collectExpandablePaths(compacted.node));
  }
  return paths;
}

function fileTreePath(file: DiffFile | null) {
  return file ? diffFilePath(file) : "";
}

function changeKindColor(kind: string) {
  return kind === "added"
    ? "text-emerald-600"
    : kind === "deleted"
      ? "text-red-500"
      : kind === "renamed"
        ? "text-amber-500"
        : "text-muted-foreground";
}

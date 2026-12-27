import { memo, useCallback, useEffect, useMemo, useState } from "react";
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

const fileNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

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
  const tree = useMemo(() => buildFileTree(visibleFiles), [visibleFiles]);
  const flatFiles = useMemo(() => mode === "list" ? orderedDiffFiles(visibleFiles, "list") : [], [visibleFiles, mode]);
  const expandablePaths = useMemo(() => collectExpandablePaths(tree), [tree]);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set(expandablePaths),
  );
  const [collapsedSearchPaths, setCollapsedSearchPaths] = useState<Set<string>>(
    new Set(),
  );

  // Selection follows diff navigation; folder expansion remains user-controlled.
  useEffect(() => setCollapsedSearchPaths(new Set()), [normalizedQuery]);
  const searching = normalizedQuery.length > 0;
  const isExpanded = useCallback((path: string) =>
    searching ? !collapsedSearchPaths.has(path) : expandedPaths.has(path),
    [searching, collapsedSearchPaths, expandedPaths],
  );
  const toggle = useCallback((path: string) => {
    const update = searching ? setCollapsedSearchPaths : setExpandedPaths;
    update((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, [searching]);

  if (!visibleFiles.length)
    return (
      <p className="p-5 text-center text-xs text-muted-foreground">
        No changed files match this filter.
      </p>
    );

  if (mode === "list") {
    return (
      <div role="tree" aria-label="Changed files" className="py-1">
        {flatFiles
          .map((file) => (
            <FlatFileRow
              key={fileTreePath(file)}
              file={file}
              selected={selectedFile === file}
              onSelect={onSelect}
            />
          ))}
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
      setExpandedPaths(allExpanded ? new Set() : new Set(expandablePaths));
    }
  };

  return (
    <div className="py-1">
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
        {tree.children.map((node) => (
          <TreeRow
            key={`${node.kind}:${node.path}`}
            node={node}
            depth={0}
            selectedFile={selectedFileInNode(node, selectedFile)}
            isExpanded={isExpanded}
            onToggle={toggle}
            onSelect={onSelect}
          />
        ))}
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
  const path = fileTreePath(file);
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

const TreeRow = memo(function TreeRow({
  node,
  depth,
  selectedFile,
  isExpanded,
  onToggle,
  onSelect,
}: {
  node: TreeNode;
  depth: number;
  selectedFile: DiffFile | null;
  isExpanded: (path: string) => boolean;
  onToggle: (path: string) => void;
  onSelect: (file: DiffFile) => void;
}) {
  const paddingLeft = 10 + depth * 20;
  if (node.kind === "file") {
    const selected = selectedFile === node.file;
    const hasStats = node.file.additions != null || node.file.deletions != null;
    return (
      <button
        type="button"
        role="treeitem"
        aria-selected={selected}
        title={diffFileLabel(node.file)}
        className={`group flex h-8 w-full items-center gap-2 pr-2 text-left text-[13px] hover:bg-accent/70 ${selected ? "bg-primary/10 text-foreground shadow-[inset_3px_0_hsl(var(--primary))]" : "text-muted-foreground"}`}
        style={{ paddingLeft }}
        onClick={() => onSelect(node.file)}
      >
        <span
          aria-hidden="true"
          className={`h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 border-current ${selected ? "text-primary" : "text-muted-foreground/70 group-hover:text-muted-foreground"}`}
        />
        <span className="min-w-0 flex-1 truncate font-semibold">
          {node.name}
        </span>
        <FileChangeBadge file={node.file} />
        {isUnchangedRename(node.file) ? null : hasStats ? (
          <span className="flex flex-shrink-0 items-center gap-1 text-[11px] tabular-nums">
            <span className="text-emerald-600">
              +{node.file.additions ?? 0}
            </span>
            <span className="text-red-500">−{node.file.deletions ?? 0}</span>
          </span>
        ) : (
          <span
            className={`text-[10px] ${changeKindColor(node.file.changeKind)}`}
          >
            {node.file.changeKind.slice(0, 1).toUpperCase()}
          </span>
        )}
      </button>
    );
  }

  const compacted = compactDirectory(node);
  const expanded = isExpanded(compacted.node.path);
  return (
    <div role="treeitem" aria-expanded={expanded} aria-label={compacted.label}>
      <button
        type="button"
        className="flex h-8 w-full items-center gap-2 pr-2 text-left text-[13px] text-foreground hover:bg-accent/70"
        style={{ paddingLeft }}
        title={compacted.node.path}
        aria-label={`${expanded ? "Collapse" : "Expand"} ${compacted.node.path}`}
        onClick={() => onToggle(compacted.node.path)}
      >
        {expanded ? (
          <FolderOpen className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate font-semibold">
          {compacted.label}
        </span>
      </button>
      {expanded && (
        <div role="group" className="relative">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2 top-0 w-px bg-border"
            style={{ left: paddingLeft + 7 }}
          />
          {compacted.node.children.map((child) => (
            <TreeRow
              key={`${child.kind}:${child.path}`}
              node={child}
              depth={depth + 1}
              selectedFile={selectedFileInNode(child, selectedFile)}
              isExpanded={isExpanded}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
});

function selectedFileInNode(node: TreeNode, file: DiffFile | null) {
  if (!file) return null;
  return (node.kind === "file"
    ? node.file === file
    : fileTreePath(file).startsWith(`${node.path}/`)) ? file : null;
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

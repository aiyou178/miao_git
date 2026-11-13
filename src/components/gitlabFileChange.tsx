import type { GitLabDiffFile } from "../types";

export function diffFileLabel(file: GitLabDiffFile): string {
  return file.changeKind === "renamed"
    ? `${file.oldPath} → ${file.newPath}`
    : diffFilePath(file);
}

export function diffFilePath(file: GitLabDiffFile): string {
  return file.changeKind === "deleted"
    ? file.oldPath || file.newPath
    : file.newPath || file.oldPath;
}

export function isUnchangedRename(file: GitLabDiffFile): boolean {
  return file.changeKind === "renamed" && !file.binary && !file.tooLarge
    && file.additions === 0 && file.deletions === 0;
}

export function FileChangeBadge({ file }: { file: GitLabDiffFile }) {
  const presentation =
    file.changeKind === "renamed"
      ? { label: "Renamed", color: "text-amber-500" }
      : file.changeKind === "deleted"
        ? { label: "Deleted", color: "text-red-500" }
        : null;
  return presentation ? (
    <span
      className={`shrink-0 text-[11px] font-medium ${presentation.color}`}
      title={`${presentation.label}: ${diffFileLabel(file)}`}
    >
      {presentation.label}
    </span>
  ) : null;
}

export function RenameNotice({ file }: { file: GitLabDiffFile }) {
  return <div className="p-6 text-sm text-[#8b949e]">
    <div className="break-words font-mono">{diffFileLabel(file)}</div>
    <p className="mt-2">File renamed; contents unchanged.</p>
  </div>;
}

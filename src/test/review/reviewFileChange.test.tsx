import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { DiffFile } from "../../features/review/types";
import {
  diffFileLabel,
  diffFilePath,
  FileChangeBadge,
  isUnchangedRename,
  RenameNotice,
} from "../../features/review/reviewFileChange";

const file = {
  oldPath: "views/old.py", newPath: "util/new.py", changeKind: "renamed",
  additions: 0, deletions: 0, binary: false, tooLarge: false,
} as DiffFile;

it("explains the old and new paths for a rename without textual changes", () => {
  expect(isUnchangedRename(file)).toBe(true);
  render(<RenameNotice file={file} />);
  expect(screen.getByText("views/old.py → util/new.py")).toBeVisible();
  expect(screen.getByText("File renamed; contents unchanged.")).toBeVisible();
});

it("does not mistake edited, binary, oversized or unknown-stat files for unchanged renames", () => {
  for (const update of [{ additions: 1 }, { deletions: 1 }, { binary: true }, { tooLarge: true }, { additions: undefined }, { changeKind: "modified" }]) {
    expect(isUnchangedRename({ ...file, ...update })).toBe(false);
  }
});

it("labels deleted files with their original path", () => {
  const deleted = {
    ...file,
    oldPath: "legacy/removed.py",
    newPath: "",
    changeKind: "deleted",
    deletions: 12,
  };
  expect(diffFilePath(deleted)).toBe("legacy/removed.py");
  expect(diffFileLabel(deleted)).toBe("legacy/removed.py");
  render(<FileChangeBadge file={deleted} />);
  expect(screen.getByText("Deleted")).toHaveClass("text-red-500");
  expect(screen.getByText("Deleted")).toHaveAttribute(
    "title",
    "Deleted: legacy/removed.py",
  );
});

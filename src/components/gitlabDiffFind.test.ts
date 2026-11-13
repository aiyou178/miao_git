import { describe, expect, it } from "vitest";

import type { GitLabDiffFile } from "../types";
import { diffFindMatches } from "./GitLabPanel";
import { diffFindFileKey, findTextMatchStarts } from "./gitlabDiffFind";

describe("diff find helpers", () => {
  it("finds case-insensitive, non-overlapping text occurrences", () => {
    expect(findTextMatchStarts("Alpha alpha ALPHA", "alpha")).toEqual([0, 6, 12]);
    expect(findTextMatchStarts("aaaa", "aa")).toEqual([0, 2]);
    expect(findTextMatchStarts("unchanged", "")).toEqual([]);
  });

  it("keeps old and new paths in the file identity", () => {
    expect(diffFindFileKey("old/name.ts", "new/name.ts")).toBe(
      "old/name.ts\u0000new/name.ts",
    );
  });

  it("indexes matches across loaded and separately fetched file patches", () => {
    const files: GitLabDiffFile[] = [
      {
        oldPath: "a.ts",
        newPath: "a.ts",
        changeKind: "modified",
        additions: 0,
        deletions: 0,
        binary: false,
        tooLarge: false,
        patch: "@@ -1 +1 @@\n needle",
      },
      {
        oldPath: "b.ts",
        newPath: "b.ts",
        changeKind: "modified",
        additions: 1,
        deletions: 0,
        binary: false,
        tooLarge: false,
      },
    ];
    const patches = {
      [diffFindFileKey("b.ts", "b.ts")]: "@@ -0,0 +1 @@\n+Needle",
    };
    expect(diffFindMatches(files, patches, "needle", "side-by-side")).toHaveLength(3);
    expect(diffFindMatches(files, patches, "needle", "unified")).toEqual([
      expect.objectContaining({ newPath: "a.ts", side: "new", line: 1 }),
      expect.objectContaining({ newPath: "b.ts", side: "new", line: 1 }),
    ]);
  });
});

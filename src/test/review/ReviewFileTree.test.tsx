import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DiffFile } from "../../features/review/types";
import { ReviewFileTree, orderedDiffFiles } from "../../features/review/ReviewFileTree";

const files: DiffFile[] = [
  changedFile("README.md"),
  changedFile("src/main.ts", 8, 27),
  changedFile("src/lib/deep.ts"),
  changedFile("test/main.test.ts"),
];

describe("ReviewFileTree", () => {
  it("waits for statistics instead of presenting unknown totals as zero", () => {
    const view = render(<ReviewFileTree files={files} statsPending selectedFile={null} query="" onSelect={vi.fn()} />);
    const totals = screen.getByRole("group", { name: "Total changed lines" });
    expect(totals).toHaveAttribute("aria-busy", "true");
    expect(within(totals).queryByText("+0")).toBeNull();
    view.rerender(<ReviewFileTree files={files} selectedFile={null} query="" onSelect={vi.fn()} />);
    expect(totals).toHaveAttribute("aria-busy", "false");
    expect(totals).toHaveTextContent("+8−27");
  });
  it.each(["tree", "list"] as const)("identifies unchanged and edited renames in %s mode", (mode) => {
    const renamed = { ...changedFile("util/new.py", 0, 0), oldPath: "views/old.py", changeKind: "renamed" };
    const edited = { ...changedFile("util/edited.py", 4, 2), oldPath: "views/edited.py", changeKind: "renamed" };
    render(<ReviewFileTree files={[renamed, edited]} selectedFile={null} query="" mode={mode} onSelect={vi.fn()} />);
    const row = screen.getByRole("treeitem", { name: /new.py.*Renamed/ });
    expect(row).toHaveAttribute("title", "views/old.py → util/new.py");
    expect(within(row).queryByText("+0")).not.toBeInTheDocument();
    expect(within(row).queryByText("−0")).not.toBeInTheDocument();
    const changed = screen.getByRole("treeitem", { name: /edited.py.*Renamed/ });
    expect(within(changed).getByText("+4")).toBeVisible();
    expect(within(changed).getByText("−2")).toBeVisible();
  });
  it.each(["tree", "list"] as const)("shows deleted files from their old path in %s mode", (mode) => {
    const deleted = {
      ...changedFile("", 0, 12),
      oldPath: "legacy/removed.py",
      changeKind: "deleted",
    };
    render(<ReviewFileTree files={[deleted]} selectedFile={deleted} query="" mode={mode} onSelect={vi.fn()} />);
    const row = screen.getByTitle("legacy/removed.py");
    expect(within(row).getByText("Deleted")).toHaveClass("text-red-500");
    expect(within(row).getByText("+0")).toBeVisible();
    expect(within(row).getByText("−12")).toBeVisible();
  });
  it("shows complete diff totals before collapse all, independent of filters and collapsed folders", async () => {
    const totalFiles = [changedFile("src/a.ts", 12, 3), changedFile("test/b.ts", 8, 7), changedFile("image.png")];
    render(<ReviewFileTree files={[totalFiles[0]]} totalFiles={totalFiles} selectedFile={null} query="a.ts" onSelect={vi.fn()} />);
    const totals = screen.getByRole("group", { name: "Total changed lines" });
    expect(within(totals).getByText("+20")).toBeVisible();
    expect(within(totals).getByText("−10")).toBeVisible();
    const collapse = screen.getByRole("button", { name: "Collapse all folders" });
    expect(totals.nextElementSibling).toBe(collapse);
    await userEvent.click(collapse);
    expect(totals).toHaveTextContent("+20−10");
  });
  it('shares directory-first tree order and natural flat-list order without mutating input', () => {
    const input = ['util/session.py', 'util/settings/file10.py', 'util/context.py', 'util/settings/file2.py', 'README.md'].map((path) => changedFile(path));
    const original = [...input];
    expect(orderedDiffFiles(input, 'tree').map((file) => file.newPath)).toEqual([
      'util/settings/file2.py', 'util/settings/file10.py', 'util/context.py', 'util/session.py', 'README.md',
    ]);
    expect(orderedDiffFiles(input, 'list').map((file) => file.newPath)).toEqual([
      'README.md', 'util/context.py', 'util/session.py', 'util/settings/file2.py', 'util/settings/file10.py',
    ]);
    expect(input).toEqual(original);
  });
  it("renders folders before root files and expands every branch by default", async () => {
    const onSelect = vi.fn();
    render(
      <ReviewFileTree
        files={files}
        selectedFile={files[0]}
        query=""
        onSelect={onSelect}
      />,
    );

    expect(screen.getByRole("tree")).toBeVisible();
    expect(screen.getByRole("button", { name: "Collapse src" })).toBeVisible();
    expect(screen.getByTitle("src/main.ts")).toBeVisible();
    expect(within(screen.getByTitle("src/main.ts")).getByText("+8")).toBeVisible();
    expect(within(screen.getByTitle("src/main.ts")).getByText("−27")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Collapse src/lib" }),
    ).toBeVisible();
    await userEvent.click(screen.getByTitle("src/main.ts"));
    expect(onSelect).toHaveBeenCalledWith(files[1]);
  });

  it("highlights the initial selected file in the initially expanded tree", () => {
    render(
      <ReviewFileTree
        files={files}
        selectedFile={files[2]}
        query=""
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Collapse src" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Collapse src/lib" }),
    ).toBeVisible();
    expect(screen.getByTitle("src/lib/deep.ts")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("keeps manually collapsed ancestors closed when selection changes or refreshes", async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<ReviewFileTree files={files} selectedFile={files[1]} query="" onSelect={onSelect} />);
    await userEvent.click(screen.getByRole("button", { name: "Collapse src/lib" }));
    rerender(<ReviewFileTree files={files} selectedFile={files[2]} query="" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: "Expand src/lib" })).toBeVisible();
    expect(screen.queryByTitle("src/lib/deep.ts")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Collapse src" }));
    const refreshed = files.map((file) => ({ ...file }));
    rerender(<ReviewFileTree files={refreshed} selectedFile={refreshed[2]} query="" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: "Expand src" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Expand src" }));
    expect(screen.getByRole("button", { name: "Expand src/lib" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Expand src/lib" }));
    expect(screen.getByTitle("src/lib/deep.ts")).toHaveAttribute("aria-selected", "true");
  });

  it.each(["tree", "list"] as const)("moves selection between branches in %s mode without losing file updates", (mode) => {
    const onSelect = vi.fn();
    const view = render(<ReviewFileTree files={files} selectedFile={files[1]} query="" mode={mode} onSelect={onSelect} />);
    expect(screen.getByTitle("src/main.ts")).toHaveAttribute("aria-selected", "true");
    view.rerender(<ReviewFileTree files={files} selectedFile={files[3]} query="" mode={mode} onSelect={onSelect} />);
    expect(screen.getByTitle("src/main.ts")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTitle("test/main.test.ts")).toHaveAttribute("aria-selected", "true");

    const refreshed = files.map(file => ({ ...file, additions: 42 }));
    view.rerender(<ReviewFileTree files={refreshed} selectedFile={refreshed[3]} query="" mode={mode} onSelect={onSelect} />);
    expect(screen.getByTitle("test/main.test.ts")).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByTitle("test/main.test.ts")).getByText("+42")).toBeVisible();
  });

  it("keeps collapse-all state when navigating to another file", async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<ReviewFileTree files={files} selectedFile={files[0]} query="" onSelect={onSelect} />);
    await userEvent.click(screen.getByRole("button", { name: "Collapse all folders" }));
    rerender(<ReviewFileTree files={files} selectedFile={files[2]} query="" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: "Expand src" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Expand test" })).toBeVisible();
    expect(screen.queryByTitle("src/lib/deep.ts")).not.toBeInTheDocument();
  });

  it("expands and collapses every folder from one helper", async () => {
    render(
      <ReviewFileTree
        files={files}
        selectedFile={files[0]}
        query=""
        onSelect={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Collapse all folders" }),
    ).toBeVisible();
    expect(screen.getByTitle("src/main.ts")).toBeVisible();
    expect(screen.getByTitle("src/lib/deep.ts")).toBeVisible();
    expect(screen.getByTitle("test/main.test.ts")).toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Collapse all folders" }),
    );
    expect(screen.queryByTitle("src/main.ts")).not.toBeInTheDocument();
    expect(screen.queryByTitle("src/lib/deep.ts")).not.toBeInTheDocument();
    expect(screen.queryByTitle("test/main.test.ts")).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Expand all folders" }),
    );
    expect(screen.getByTitle("src/lib/deep.ts")).toBeVisible();
  });

  it("shows matching files with their ancestor folders regardless of collapse state", () => {
    render(
      <ReviewFileTree
        files={files}
        selectedFile={files[0]}
        query="deep"
        onSelect={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Collapse src/lib" }),
    ).toHaveTextContent("src/lib");
    expect(screen.getByTitle("src/lib/deep.ts")).toBeVisible();
    expect(screen.queryByTitle("README.md")).not.toBeInTheDocument();
    expect(screen.queryByTitle("test/main.test.ts")).not.toBeInTheDocument();
  });

  it("offers a flat path list without folder rows", () => {
    render(
      <ReviewFileTree
        files={files}
        selectedFile={files[1]}
        query=""
        mode="list"
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole("tree")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Collapse src" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTitle("src/main.ts")).toHaveTextContent("src/main.ts");
    expect(screen.getByTitle("src/main.ts")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it.each(["tree", "list"] as const)(
    "virtualizes large %s file lists, reveals deeper rows on scroll, and supports search and selection",
    async (mode) => {
      const largeFiles = Array.from({ length: 300 }, (_, index) => {
        const group = String(Math.floor(index / 10)).padStart(2, "0");
        const item = String(index).padStart(3, "0");
        return changedFile(`pkg${group}/file_${item}.ts`, index % 5, 1);
      });
      const onSelect = vi.fn();
      const { container, rerender } = render(
        <div data-testid="tree-scroll" style={{ height: 320, overflow: "auto" }}>
          <ReviewFileTree
            files={largeFiles}
            selectedFile={largeFiles[0]}
            query=""
            mode={mode}
            onSelect={onSelect}
          />
        </div>,
      );
      const scrollContainer = screen.getByTestId("tree-scroll");
      Object.defineProperty(scrollContainer, "clientHeight", {
        configurable: true,
        value: 320,
      });
      fireEvent.scroll(scrollContainer);

      const initialItems = screen.getAllByRole("treeitem");
      expect(initialItems.length).toBeLessThan(80);
      expect(screen.queryByTitle("pkg29/file_299.ts")).not.toBeInTheDocument();

      scrollContainer.scrollTop = 10_000;
      fireEvent.scroll(scrollContainer);
      const deepRow = await screen.findByTitle("pkg29/file_299.ts");
      await userEvent.click(deepRow);
      expect(onSelect).toHaveBeenCalledWith(largeFiles[299]);
      expect(screen.getAllByRole("treeitem").length).toBeLessThan(80);

      rerender(
        <div data-testid="tree-scroll" style={{ height: 320, overflow: "auto" }}>
          <ReviewFileTree
            files={largeFiles}
            selectedFile={largeFiles[299]}
            query="file_299"
            mode={mode}
            onSelect={onSelect}
          />
        </div>,
      );
      expect(screen.getByTitle("pkg29/file_299.ts")).toBeVisible();
      expect(screen.getByTitle("pkg29/file_299.ts")).toHaveAttribute("aria-selected", "true");
      expect(container.querySelectorAll('[role="treeitem"]').length).toBeLessThanOrEqual(2);
    },
  );

  it("keeps folders expanded when switching from flat list mode to tree mode", () => {
    const view = render(
      <ReviewFileTree
        files={files}
        selectedFile={files[0]}
        query=""
        mode="list"
        onSelect={vi.fn()}
      />,
    );
    view.rerender(
      <ReviewFileTree
        files={files}
        selectedFile={files[0]}
        query=""
        mode="tree"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Collapse src" })).toBeVisible();
    expect(screen.getByTitle("src/lib/deep.ts")).toBeVisible();
  });
});

function changedFile(
  path: string,
  additions?: number,
  deletions?: number,
): DiffFile {
  return {
    oldPath: path,
    newPath: path,
    changeKind: "modified",
    additions,
    deletions,
    binary: false,
    tooLarge: false,
  };
}

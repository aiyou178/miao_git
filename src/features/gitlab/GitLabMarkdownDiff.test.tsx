import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn().mockResolvedValue({
    svg: '<svg data-testid="mermaid-svg" viewBox="0 0 10 10"><path /></svg>',
  }),
}));

vi.mock("mermaid", () => ({ default: mermaidMock }));

import {
  diffMarkdown,
  isMarkdownDiffFile,
  MarkdownRenderedDiff,
  patchSides,
  resolveRepoPath,
} from "./GitLabMarkdownDiff";

const patch = [
  "diff --git a/docs/guide.md b/docs/guide.md",
  "--- a/docs/guide.md",
  "+++ b/docs/guide.md",
  "@@ -1,7 +1,8 @@",
  " # Guide",
  " ",
  "-Old intro.",
  "+New intro with [link](../README.md#usage).",
  " ",
  " - one",
  " - two",
  "+- three",
  " ",
  " ![Diagram](images/flow.png)",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("markdown rendered diff", () => {
  it("detects markdown text files", () => {
    expect(isMarkdownDiffFile({ oldPath: "a.md", newPath: "a.md" })).toBe(true);
    expect(isMarkdownDiffFile({ oldPath: "a.MARKDOWN", newPath: "a.MARKDOWN" })).toBe(true);
    expect(isMarkdownDiffFile({ oldPath: "a.ts", newPath: "a.ts" })).toBe(false);
    expect(isMarkdownDiffFile({ oldPath: "a.md", newPath: "a.md", binary: true })).toBe(false);
  });

  it("rebuilds both file versions from a full context patch", () => {
    const sides = patchSides(patch);
    expect(sides.complete).toBe(true);
    expect(sides.oldText).toBe(
      "# Guide\n\nOld intro.\n\n- one\n- two\n\n![Diagram](images/flow.png)",
    );
    expect(sides.newText).toBe(
      "# Guide\n\nNew intro with [link](../README.md#usage).\n\n- one\n- two\n- three\n\n![Diagram](images/flow.png)",
    );
    expect(patchSides("@@ -1,2 +1,2 @@\n a\n@@ -40,2 +40,2 @@\n b\n").complete).toBe(false);
    expect(patchSides("@@ -0,0 +1,1 @@\n+added\n")).toEqual({
      oldText: "",
      newText: "added\n",
      complete: true,
    });
  });

  it("diffs rendered blocks and list items", () => {
    const { oldText, newText } = patchSides(patch);
    const result = diffMarkdown(oldText, newText);
    expect(result.blocks.map((block) => [block.kind, block.source])).toEqual([
      ["same", "# Guide"],
      ["removed", "Old intro."],
      ["added", "New intro with [link](../README.md#usage)."],
      ["same", "- one"],
      ["same", "- two"],
      ["added", "- three"],
      ["same", "![Diagram](images/flow.png)"],
    ]);
  });

  it("keeps frontmatter and reference links renderable per block", () => {
    const result = diffMarkdown(
      "---\ntitle: A\n---\nSee [docs][d].\n\n[d]: https://a.example\n",
      "---\ntitle: B\n---\nSee [docs][d].\n\n[d]: https://b.example\n",
    );
    expect(result.blocks.map((block) => block.kind)).toEqual([
      "removed",
      "added",
      "same",
    ]);
    expect(result.blocks[0].source).toContain("title: A");
    expect(result.definitions).toEqual({
      old: "[d]: https://a.example",
      new: "[d]: https://b.example",
    });
  });

  it("resolves repository relative paths", () => {
    expect(resolveRepoPath("docs/guide.md", "images/a.png")).toBe("docs/images/a.png");
    expect(resolveRepoPath("docs/guide.md", "../README.md#usage")).toBe("README.md");
    expect(resolveRepoPath("docs/guide.md", "/assets/a%20b.png")).toBe("assets/a b.png");
    expect(resolveRepoPath("guide.md", "../../etc/passwd")).toBeNull();
    expect(resolveRepoPath("guide.md", "https://example.com/a.png")).toBeNull();
    expect(resolveRepoPath("guide.md", "#section")).toBeNull();
  });

  it("renders the diff with repository images and links", async () => {
    const loadPatch = vi.fn().mockResolvedValue(patch);
    const loadImage = vi.fn().mockResolvedValue("data:image/png;base64,AAAA");
    const onOpenLink = vi.fn();
    const { container } = render(
      <MarkdownRenderedDiff
        cacheKey="render-test"
        oldPath="docs/guide.md"
        newPath="docs/guide.md"
        loadPatch={loadPatch}
        loadImage={loadImage}
        repoLinkBase="https://gitlab.example/group/project/-/blob/abc/"
        onOpenLink={onOpenLink}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeInTheDocument();
    expect(screen.getByText("Old intro.").closest("[data-kind]")).toHaveAttribute(
      "data-kind",
      "removed",
    );
    expect(screen.getByText("three").closest("[data-kind]")).toHaveAttribute(
      "data-kind",
      "added",
    );
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Diagram" })).toHaveAttribute(
        "src",
        "data:image/png;base64,AAAA",
      ),
    );
    expect(loadImage).toHaveBeenCalledWith("docs/images/flow.png", "new");
    await userEvent.click(screen.getByRole("link", { name: "link" }));
    expect(onOpenLink).toHaveBeenCalledWith(
      "https://gitlab.example/group/project/-/blob/abc/README.md#usage",
    );
    expect(container.querySelector(".md-rendered-partial")).toBeNull();
    expect(loadPatch).toHaveBeenCalledTimes(1);
  });

  it("renders Mermaid fenced blocks as diagrams", async () => {
    const loadPatch = vi.fn().mockResolvedValue(
      [
        "diff --git a/docs/diagram.md b/docs/diagram.md",
        "--- a/docs/diagram.md",
        "+++ b/docs/diagram.md",
        "@@ -1,4 +1,4 @@",
        " # Flow",
        " ",
        " ```mermaid",
        " graph TD",
        "     A[Start] --> B[Done]",
        " ```",
        "",
      ].join("\n"),
    );

    render(
      <MarkdownRenderedDiff
        cacheKey="mermaid-test"
        oldPath="docs/diagram.md"
        newPath="docs/diagram.md"
        loadPatch={loadPatch}
      />,
    );

    expect(await screen.findByRole("img", { name: "Mermaid diagram" })).toBeInTheDocument();
    expect(screen.getByTestId("mermaid-svg")).toBeInTheDocument();
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: "strict", startOnLoad: false }),
    );
    expect(mermaidMock.render).toHaveBeenCalledWith(
      expect.stringMatching(/^miaogit-mermaid-/),
      expect.stringContaining("graph TD"),
    );

    const viewport = screen.getByTestId("mermaid-svg").parentElement?.parentElement;
    expect(viewport).toHaveAttribute("data-zoom", "1");
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(viewport).toHaveAttribute("data-zoom", "1.25");
    fireEvent.wheel(viewport!, { ctrlKey: true, deltaY: -40 });
    expect(Number(viewport?.getAttribute("data-zoom"))).toBeGreaterThan(1.25);
    await userEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    expect(viewport).toHaveAttribute("data-zoom", "1");
  });

  it("shows a Mermaid rendering error instead of leaving a blank block", async () => {
    mermaidMock.render.mockRejectedValueOnce(new Error("invalid diagram"));
    const loadPatch = vi.fn().mockResolvedValue(
      [
        "diff --git a/docs/diagram.md b/docs/diagram.md",
        "--- a/docs/diagram.md",
        "+++ b/docs/diagram.md",
        "@@ -1,2 +1,5 @@",
        " # Flow",
        " ",
        "+```mermaid",
        "+this is invalid",
        "+```",
        "",
      ].join("\n"),
    );

    render(
      <MarkdownRenderedDiff
        cacheKey="mermaid-error-test"
        oldPath="docs/diagram.md"
        newPath="docs/diagram.md"
        loadPatch={loadPatch}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Mermaid diagram failed to render: invalid diagram",
    );
    expect(screen.getByText("this is invalid")).toBeInTheDocument();
  });
});

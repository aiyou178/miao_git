import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));
vi.mock("mermaid", () => ({ default: mermaidMock }));

import {
  isMarkdownDiffFile,
  MarkdownRenderedDiff,
  resolveRepoPath,
} from "../../features/review/MarkdownDiff";
import type { MarkdownBlock, MarkdownDiff } from "../../features/review/types";
import type { SplitDiffLineSelection } from "../../features/review/ReviewSplitDiff";

const model: MarkdownDiff = {
  blocks: [
    {
      kind: "same",
      side: "new",
      source: "# Guide",
      oldRange: { startLine: 1, endLine: 1 },
      newRange: { startLine: 1, endLine: 1 },
      anchor: { side: "new", oldLine: 1, newLine: 1 },
    },
    {
      kind: "removed",
      side: "old",
      source: "Old intro with [old link](../old.md).",
      oldRange: { startLine: 3, endLine: 3 },
      newRange: null,
      anchor: { side: "old", oldLine: 3 },
    },
    {
      kind: "added",
      side: "new",
      source: "New intro with [link](../README.md#usage).",
      oldRange: null,
      newRange: { startLine: 3, endLine: 3 },
      anchor: { side: "new", newLine: 3 },
    },
    {
      kind: "same",
      side: "new",
      source: "- one",
      oldRange: { startLine: 5, endLine: 5 },
      newRange: { startLine: 5, endLine: 5 },
      anchor: { side: "new", oldLine: 5, newLine: 5 },
    },
    {
      kind: "same",
      side: "new",
      source: "- two",
      oldRange: { startLine: 6, endLine: 6 },
      newRange: { startLine: 6, endLine: 6 },
      anchor: { side: "new", oldLine: 6, newLine: 6 },
    },
    {
      kind: "added",
      side: "new",
      source: "- three",
      oldRange: null,
      newRange: { startLine: 7, endLine: 7 },
      anchor: { side: "new", newLine: 7 },
    },
    {
      kind: "same",
      side: "new",
      source: "![Diagram](images/flow.png)",
      oldRange: { startLine: 8, endLine: 8 },
      newRange: { startLine: 9, endLine: 9 },
      anchor: { side: "new", oldLine: 8, newLine: 9 },
    },
  ],
};
const props = {
  cacheKey: "snapshot",
  oldPath: "docs/guide.md",
  newPath: "docs/guide.md",
  loadDiff: async () => model,
};

describe("Markdown review interaction", () => {
  beforeEach(() => {
    mermaidMock.initialize.mockClear();
    mermaidMock.render
      .mockReset()
      .mockResolvedValue({
        svg: '<svg data-testid="mermaid-svg" viewBox="0 0 1200 100"><path /></svg>',
      });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("detects Markdown text files and resolves repository relative paths", () => {
    expect(isMarkdownDiffFile({ oldPath: "a.md", newPath: "a.md" })).toBe(true);
    expect(
      isMarkdownDiffFile({ oldPath: "a.MARKDOWN", newPath: "a.MARKDOWN" }),
    ).toBe(true);
    expect(isMarkdownDiffFile({ oldPath: "a.ts", newPath: "a.ts" })).toBe(
      false,
    );
    expect(
      isMarkdownDiffFile({ oldPath: "a.md", newPath: "a.md", binary: true }),
    ).toBe(false);
    expect(resolveRepoPath("docs/guide.md", "images/a.png")).toBe(
      "docs/images/a.png",
    );
    expect(resolveRepoPath("docs/guide.md", "../README.md#usage")).toBe(
      "README.md",
    );
    expect(resolveRepoPath("docs/guide.md", "/assets/a%20b.png")).toBe(
      "assets/a b.png",
    );
    expect(resolveRepoPath("guide.md", "../../etc/passwd")).toBeNull();
    expect(resolveRepoPath("guide.md", "https://example.com/a.png")).toBeNull();
    expect(resolveRepoPath("guide.md", "#section")).toBeNull();
  });

  it("renders the native model and opens relative links at the correct revision", async () => {
    const loadImage = vi.fn().mockResolvedValue("data:image/png;base64,AAAA");
    const onOpenLink = vi.fn();
    render(
      <MarkdownRenderedDiff
        {...props}
        loadImage={loadImage}
        onOpenLink={onOpenLink}
        repoLinkBase={{
          old: "https://gitlab.example/project/-/blob/base/",
          new: "https://gitlab.example/project/-/blob/head/",
        }}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeVisible();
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
    expect(onOpenLink).toHaveBeenLastCalledWith(
      "https://gitlab.example/project/-/blob/head/README.md#usage",
    );
    await userEvent.click(screen.getByRole("link", { name: "old link" }));
    expect(onOpenLink).toHaveBeenLastCalledWith(
      "https://gitlab.example/project/-/blob/base/old.md",
    );
  });

  it("uses native comment coordinates for changed and context blocks", async () => {
    const onSelectLine = vi.fn();
    render(
      <MarkdownRenderedDiff
        {...props}
        commentable
        onSelectLine={onSelectLine}
      />,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 3" }),
    );
    expect(onSelectLine).toHaveBeenLastCalledWith(
      { side: "new", newLine: 3 },
      false,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Comment on old line 3" }),
    );
    expect(onSelectLine).toHaveBeenLastCalledWith(
      { side: "old", oldLine: 3 },
      false,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Comment on new line 5" }),
      { shiftKey: true },
    );
    expect(onSelectLine).toHaveBeenLastCalledWith(
      { side: "new", oldLine: 5, newLine: 5 },
      true,
    );
  });

  it("keeps one editor and its draft while extending a range and displays old-side context discussions", async () => {
    function Draft() {
      const [text, setText] = useState("");
      return (
        <input
          aria-label="Draft"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      );
    }
    function Harness() {
      const [selection, setSelection] = useState<SplitDiffLineSelection | null>(
        null,
      );
      return (
        <MarkdownRenderedDiff
          {...props}
          commentable
          selection={selection}
          onSelectLine={(point, extend) =>
            setSelection((current) =>
              extend && current?.start.side === point.side
                ? { start: current.start, end: point }
                : { start: point, end: point },
            )
          }
          inlineEditor={<Draft />}
          inlineThreads={[
            {
              key: "existing",
              side: "old",
              line: 5,
              content: (
                <section aria-label="Old discussion">
                  Existing discussion
                </section>
              ),
            },
          ]}
        />
      );
    }
    const { container } = render(<Harness />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Comment on new line 3" }),
    );
    await userEvent.type(screen.getByLabelText("Draft"), "Keep this draft");
    fireEvent.click(
      screen.getByRole("button", { name: "Comment on new line 7" }),
      { shiftKey: true },
    );
    expect(screen.getByLabelText("Draft")).toHaveValue("Keep this draft");
    expect(container.querySelector(".md-rendered-inline-editor")).toHaveStyle({
      order: "11",
    });
    expect(container.querySelectorAll(".is-selected").length).toBe(4);
    expect(
      screen.getByRole("region", { name: "Old discussion" }),
    ).toBeVisible();
  });

  it("keeps historical previews read-only and retries failed native requests", async () => {
    const loadDiff = vi
      .fn()
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValue(model);
    render(
      <MarkdownRenderedDiff
        {...props}
        loadDiff={loadDiff}
        onSelectLine={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Temporary failure",
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Comment on/ }),
    ).not.toBeInTheDocument();
    expect(loadDiff).toHaveBeenCalledTimes(2);
  });

  it("does not let an old snapshot response replace the current model", async () => {
    let resolve!: (data: MarkdownDiff) => void;
    const pending = new Promise<MarkdownDiff>((done) => {
      resolve = done;
    });
    const view = render(
      <MarkdownRenderedDiff {...props} loadDiff={() => pending} />,
    );
    view.rerender(
      <MarkdownRenderedDiff
        {...props}
        cacheKey="next"
        loadDiff={async () => ({
          blocks: [{ ...model.blocks[0], source: "# Current" }],
        })}
      />,
    );
    expect(
      await screen.findByRole("heading", { name: "Current" }),
    ).toBeVisible();
    await act(async () => {
      resolve(model);
    });
    expect(
      screen.queryByRole("heading", { name: "Guide" }),
    ).not.toBeInTheDocument();
  });

  it("defers offscreen Markdown rendering and releases observers on unmount", async () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const targets: Element[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          callbacks.push(callback);
        }
        observe(target: Element) {
          targets.push(target);
        }
        unobserve() {}
        disconnect = disconnect;
      },
    );
    const blocks: MarkdownBlock[] = Array.from(
      { length: 24 },
      (_, index) => ({
        ...model.blocks[0],
        source: `Paragraph ${index}`,
        oldRange: null,
        newRange: { startLine: index + 1, endLine: index + 1 },
      }),
    );
    const view = render(
      <MarkdownRenderedDiff {...props} loadDiff={async () => ({ blocks })} />,
    );
    expect(await screen.findByText("Paragraph 11")).toBeVisible();
    expect(screen.queryByText("Paragraph 23")).not.toBeInTheDocument();
    expect(callbacks).toHaveLength(1);
    act(() => {
      callbacks[0](
        [
          {
            isIntersecting: true,
            target: targets.at(-1),
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
    });
    expect(screen.getByText("Paragraph 23")).toBeVisible();
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("renders Mermaid once while comments change and handles wheel and WebKit pinch gestures", async () => {
    const loadDiff = async (): Promise<MarkdownDiff> => ({
      blocks: [
        { ...model.blocks[0], source: "```mermaid\ngraph LR\nA --> B\n```" },
      ],
    });
    const view = render(
      <MarkdownRenderedDiff {...props} loadDiff={loadDiff} />,
    );
    expect(
      await screen.findByRole("img", { name: "Mermaid diagram" }),
    ).toBeVisible();
    const viewport =
      screen.getByTestId("mermaid-svg").parentElement!.parentElement!;
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(viewport).toHaveAttribute("data-zoom", "1.25");
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -40,
    });
    fireEvent(viewport, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(Number(viewport.getAttribute("data-zoom"))).toBeGreaterThan(1.25);
    await userEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    fireEvent(viewport, new Event("gesturestart", { cancelable: true }));
    const gesture = new Event("gesturechange", { cancelable: true });
    Object.defineProperty(gesture, "scale", { value: 2 });
    fireEvent(viewport, gesture);
    expect(viewport).toHaveAttribute("data-zoom", "2");
    expect(screen.getByRole("img", { name: "Mermaid diagram" })).toHaveStyle({
      width: "200%",
    });
    view.rerender(
      <MarkdownRenderedDiff
        {...props}
        loadDiff={loadDiff}
        commentable
        selection={{
          start: { side: "new", newLine: 1 },
          end: { side: "new", newLine: 1 },
        }}
        inlineEditor={<textarea aria-label="Comment" />}
      />,
    );
    await userEvent.type(screen.getByLabelText("Comment"), "Diagram comment");
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: "strict", startOnLoad: false }),
    );
  });

  it("shows diagram failures with source instead of leaving an empty diagram", async () => {
    mermaidMock.render.mockRejectedValueOnce(new Error("invalid diagram"));
    render(
      <MarkdownRenderedDiff
        {...props}
        loadDiff={async () => ({
          blocks: [
            { ...model.blocks[0], source: "```mermaid\ninvalid diagram\n```" },
          ],
        })}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "invalid diagram",
    );
  });
});

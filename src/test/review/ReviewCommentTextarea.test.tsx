import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import { ReviewCommentTextarea } from "../../features/review/ReviewCommentTextarea";

function setup(initial = "", client = new FakeReviewClient()) {
  vi.spyOn(client, "listReviewProjectUsers").mockResolvedValue([
    { id: "1", username: "alice", name: "Alice", state: "active" },
    { id: "2", username: "bob", name: "Bob", state: "active" },
  ]);
  function Editor() {
    const [body, setBody] = useState(initial);
    return (
      <ReviewCommentTextarea
        connectionId="gitlab-1"
        projectId="42"
        value={body}
        onValueChange={setBody}
        aria-label="Comment"
      />
    );
  }
  const view = render(<Editor />);
  return {
    client,
    unmount: view.unmount,
    input: screen.getByRole("textbox", {
      name: "Comment",
    }) as HTMLTextAreaElement,
  };
}

describe("Review comment completion", () => {
  it("opens for bare @ and supports keyboard selection without submitting", async () => {
    const { input, client } = setup();
    await userEvent.type(input, "@");
    await screen.findByRole("option", { name: "@alice Alice" });
    expect(client.listReviewProjectUsers).toHaveBeenCalledWith(
      "gitlab-1",
      "42",
      "",
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(input).toHaveValue("@bob ");
    expect(input).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("replaces the token at the caret, preserves following prose and restores caret", async () => {
    const { input } = setup("Review @alic tomorrow please");
    input.focus();
    input.setSelectionRange(9, 9); // @al|ic
    fireEvent.select(input);
    await userEvent.click(
      await screen.findByRole("option", { name: "@alice Alice" }),
    );
    expect(input).toHaveValue("Review @alice tomorrow please");
    await waitFor(() => expect(input.selectionStart).toBe(13));
  });

  it("dismisses with Escape and permits ordinary typing and Tab", async () => {
    const { input } = setup();
    await userEvent.type(input, "@a");
    await screen.findByRole("option", { name: "@alice Alice" });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await userEvent.type(input, "l");
    await screen.findByRole("option", { name: "@alice Alice" });
    await userEvent.keyboard("{Tab}");
    expect(input).toHaveValue("@alice ");
  });

  it("ignores email addresses and suppresses completion during IME composition", async () => {
    const { input, client } = setup();
    await userEvent.type(input, "alice@example.com");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(client.listReviewProjectUsers).not.toHaveBeenCalled();
    await userEvent.clear(input);
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "@a", selectionStart: 2 } });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(input).toHaveValue("@a");
    fireEvent.compositionEnd(input);
    await screen.findByRole("option", { name: "@alice Alice" });
  });

  it("ignores stale network responses and shows current request failure", async () => {
    const { input, client } = setup();
    let resolveOld!: (
      items: Awaited<ReturnType<typeof client.listReviewProjectUsers>>,
    ) => void;
    vi.mocked(client.listReviewProjectUsers).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    await userEvent.type(input, "@a");
    await waitFor(() => expect(resolveOld).toBeDefined());
    vi.mocked(client.listReviewProjectUsers).mockRejectedValueOnce(
      new Error("offline"),
    );
    await userEvent.type(input, "b");
    await screen.findByText("Could not load Review suggestions");
    await act(async () =>
      resolveOld([
        { id: "9", username: "stale", name: "Stale", state: "active" },
      ]),
    );
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(input).toHaveValue("@ab");
  });
});

describe("Review comment focus", () => {
  afterEach(() => vi.restoreAllMocks());

  function recovery() {
    let next = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      frames.set(++next, callback);
      return next;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input, unmount } = setup("Keep this draft");
    vi.spyOn(input, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const flush = () => act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback(0));
    });
    return { input, hasFocus, flush, unmount };
  }

  it("recovers an unexpected document blur with the caret, selection and scroll intact", async () => {
    const { input, flush } = recovery();
    await userEvent.click(input);
    input.setSelectionRange(5, 9, "backward");
    input.scrollTop = 37;
    input.scrollLeft = 14;
    act(() => input.blur());
    expect(document.activeElement).toBe(document.body);
    flush();
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Keep this draft");
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([5, 9, "backward"]);
    expect([input.scrollTop, input.scrollLeft]).toEqual([37, 14]);
    await userEvent.keyboard("the");
    expect(input).toHaveValue("Keep the draft");
  });

  it.each(["body", "html"])("continues typing at the selection before paint after a blur to %s", async tag => {
    const { input, flush } = recovery();
    const target = tag === "html" ? document.documentElement : document.body;
    const original = target.getAttribute("tabindex");
    target.tabIndex = -1;
    try {
      await userEvent.type(input, " first");
      input.setSelectionRange(5, 9, "backward");
      act(() => target.focus());
      expect(target).toHaveFocus();
      await act(async () => {});
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([5, 9, "backward"]);
      await userEvent.keyboard("new");
      flush();
      expect(input).toHaveValue("Keep new draft first");
      expect(input.selectionStart).toBe(8);
    } finally {
      if (original === null) target.removeAttribute("tabindex");
      else target.setAttribute("tabindex", original);
    }
  });

  it("accepts the first editing key when native focus returns without a window focus event", async () => {
    const { input, hasFocus, flush } = recovery();
    await userEvent.click(input);
    input.setSelectionRange(5, 9);
    hasFocus.mockReturnValue(false);
    act(() => input.blur());
    flush();
    hasFocus.mockReturnValue(true);
    await userEvent.keyboard("next");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Keep next draft");
    expect(input.selectionStart).toBe(9);
  });

  it("does not reclaim focus after a deliberate click outside the editor", async () => {
    const { input, flush } = recovery();
    await userEvent.click(input);
    await userEvent.click(document.body);
    flush();
    expect(input).not.toHaveFocus();
    fireEvent(window, new FocusEvent("focus"));
    flush();
    expect(input).not.toHaveFocus();
  });

  it.each(["Tab", "Escape", "shortcut"])("respects a %s handoff before a null-target blur", async key => {
    const { input, flush } = recovery();
    await userEvent.click(input);
    fireEvent.keyDown(input, key === "shortcut" ? { key: "2", metaKey: true } : { key });
    act(() => input.blur());
    flush();
    expect(input).not.toHaveFocus();
    expect(input).toHaveValue("Keep this draft");
  });

  it("leaves another control focused when it wins a pending recovery", async () => {
    const { input, flush } = recovery();
    const other = document.createElement("input");
    document.body.append(other);
    try {
      await userEvent.click(input);
      act(() => { input.blur(); other.focus(); });
      flush();
      expect(other).toHaveFocus();
    } finally { other.remove(); }
  });

  it("waits for native window focus before restoring the original caret", async () => {
    const { input, hasFocus, flush } = recovery();
    await userEvent.click(input);
    input.setSelectionRange(5, 9);
    fireEvent.select(input);
    hasFocus.mockReturnValue(false);
    fireEvent(window, new FocusEvent("blur"));
    act(() => input.blur());
    flush();
    expect(input).not.toHaveFocus();
    hasFocus.mockReturnValue(true);
    fireEvent(window, new FocusEvent("focus"));
    flush();
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([5, 9]);
  });

  it("does not recover a cached editor while its tab is hidden", async () => {
    const { input, flush } = recovery();
    await userEvent.click(input);
    act(() => input.blur());
    input.parentElement!.hidden = true;
    flush();
    expect(input).not.toHaveFocus();
  });

  it("cancels recovery when the composer is removed", async () => {
    const { input, flush, unmount } = recovery();
    await userEvent.click(input);
    act(() => input.blur());
    unmount();
    flush();
    expect(input).not.toHaveFocus();
  });

  it("keeps the textarea ref attached throughout ordinary typing", async () => {
    const ref = vi.fn();
    function Editor() {
      const [body, setBody] = useState("");
      return <ReviewCommentTextarea ref={ref} connectionId="site" projectId="42"
        value={body} onValueChange={setBody} aria-label="Comment" />;
    }
    render(<Editor />);
    const input = screen.getByRole("textbox", { name: "Comment" });
    await userEvent.type(input, "Continuous typing");
    expect(ref.mock.calls).toEqual([[input]]);
    expect(input).toHaveFocus();
  });
});

import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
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
  render(<Editor />);
  return {
    client,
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

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewFileTitle } from "../../features/review/ReviewFileTitle";
import type { DiffFile } from "../../features/review/types";

const file: DiffFile = {
  oldPath: "old/file name.ts", newPath: "src/nested/file name.ts", changeKind: "modified",
  additions: 1, deletions: 1, binary: false, tooLarge: false,
};
afterEach(() => vi.unstubAllGlobals());

describe("file title path copying", () => {
  it.each(["modified", "renamed", "deleted"])("copies the repository path for %s files", async changeKind => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const toggle = vi.fn();
    render(<div onClick={toggle}><ReviewFileTitle file={{ ...file, changeKind }} /></div>);
    const path = changeKind === "deleted" ? file.oldPath : file.newPath;
    const button = screen.getByRole("button", { name: `Copy file path ${path}` });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("title", "Copied"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(path);
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
  });

  it("reports a clipboard failure and permits retry", async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error("Clipboard unavailable")).mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ReviewFileTitle file={file} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard unavailable");
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(writeText).toHaveBeenCalledTimes(2);
  });
});

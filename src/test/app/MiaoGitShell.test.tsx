import { useEffect } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import type { Connection } from "../../features/review/types";
import { MiaoGitShell } from "../../app/MiaoGitShell";
const connection: Connection = {
  id: "site",
  displayName: "Code",
  baseUrl: "https://gitlab.example.test",
  apiBaseUrl: "https://gitlab.example.test/api/v4/",
  normalizedOrigin: "https://gitlab.example.test",
  authState: "ready",
  enabled: true,
  hasToken: false,
  createdAt: "",
  updatedAt: "",
};
vi.mock("../../features/review/ReviewPanel", () => ({
  ReviewPanel: ({
    onConnectionChange,
  }: {
    onConnectionChange: (connection: Connection, all: Connection[]) => void;
  }) => {
    useEffect(
      () => onConnectionChange(connection, [connection]),
      [onConnectionChange],
    );
    return <div>Native reviews</div>;
  },
}));
describe("MiaoGit shell", () => {
  it("shows native reviews and opens the site in the default browser without starting an embedded browser", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const external = vi.spyOn(client, "openReviewExternal");
    render(<MiaoGitShell />);
    await screen.findByText("Native reviews");
    expect(screen.getByText("MiaoGit")).toBeInTheDocument();
    expect(show).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Open site in browser" }),
    );
    await waitFor(() =>
      expect(external).toHaveBeenCalledWith("site", connection.baseUrl),
    );
    expect(
      screen.queryByRole("navigation", { name: "Review pages" }),
    ).not.toBeInTheDocument();
  });
  it("uses the native resolver for a pasted URL and reports an unknown host", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const resolve = vi.spyOn(client, "resolveLocation");
    render(<MiaoGitShell />);
    await screen.findByText("Native reviews");
    fireEvent.change(screen.getByLabelText("Review URL"), {
      target: { value: "https://unknown.example.test/a/b/pull/1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open review" }));
    await screen.findByRole("alert");
    expect(resolve).toHaveBeenCalledWith(
      "https://unknown.example.test/a/b/pull/1",
      "site",
    );
  });
});

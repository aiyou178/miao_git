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
    onConnectionChange: (
      connection: Connection,
      all: Connection[],
    ) => void;
  }) => {
    useEffect(
      () => onConnectionChange(connection, [connection]),
      [onConnectionChange],
    );
    return <div>Native reviews</div>;
  },
}));

describe("MiaoGit shell", () => {
  it("keeps the website and aggregate review workspaces side by side", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 56,
        width: 1200,
        height: 740,
        left: 0,
        top: 56,
        right: 1200,
        bottom: 796,
        toJSON: () => ({}),
      });
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      expect(screen.getByRole("button", { name: "Web tabs" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
      expect(await screen.findByText("Native reviews")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.getByRole("button", { name: "Web tabs" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    } finally {
      rect.mockRestore();
    }
  });

  it("opens the current website explicitly in the system browser", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const external = vi.spyOn(client, "openReviewExternal");
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 56,
        width: 1200,
        height: 740,
        left: 0,
        top: 56,
        right: 1200,
        bottom: 796,
        toJSON: () => ({}),
      });
    try {
      render(<MiaoGitShell />);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Open in system browser" }),
        ).toBeInTheDocument(),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Open in system browser" }),
      );
      await waitFor(() =>
        expect(external).toHaveBeenCalledWith("site", connection.baseUrl),
      );
    } finally {
      rect.mockRestore();
    }
  });

  it("keeps pasted URL resolution in the aggregate workspace", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const resolve = vi.spyOn(client, "resolveLocation");
    render(<MiaoGitShell />);
    fireEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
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

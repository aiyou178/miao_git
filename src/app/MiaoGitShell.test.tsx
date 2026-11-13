import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { FakeGitLabClient } from "../test/fakeGitLabClient";
import type { GitLabConnection } from "../features/gitlab/types";
import { MiaoGitShell } from "./MiaoGitShell";

const connection: GitLabConnection = {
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
vi.mock("../features/gitlab/GitLabPanel", () => ({
  GitLabPanel: ({
    onConnectionChange,
    onOverlayChange,
  }: {
    onConnectionChange: (v: GitLabConnection, all: GitLabConnection[]) => void;
    onOverlayChange: (v: boolean) => void;
  }) => {
    useEffect(
      () => onConnectionChange(connection, [connection]),
      [onConnectionChange],
    );
    return <button onClick={() => onOverlayChange(true)}>Connections</button>;
  },
}));

describe("MiaoGit shell", () => {
  it("shows the native browser without requesting accounts, models or an agent snapshot", async () => {
    const client = new FakeGitLabClient();
    const show = vi.spyOn(client, "showGitLabWebPanel");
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
        expect(show).toHaveBeenCalledWith(
          "site",
          "main",
          expect.objectContaining({ x: 48, y: 56, width: 1152 }),
          undefined,
        ),
      );
      expect(screen.getByText("MiaoGit")).toBeInTheDocument();
      expect(screen.queryByText("Please sign in")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(
        screen.getByRole("navigation", { name: "GitLab pages" }),
      ).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(
        screen.getByRole("navigation", { name: "GitLab pages" }),
      ).toHaveAttribute("aria-expanded", "false");
      const hide = vi.spyOn(client, "hideGitLabWebPanel");
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Connections" })),
      );
      await waitFor(() => expect(hide).toHaveBeenCalled());
    } finally {
      rect.mockRestore();
    }
  });
});

import { githubRequest } from "../fixtures/github";
import type { WebsiteReview } from "../../features/review/types";
import { useEffect, useRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import type { Connection } from "../../features/review/types";
import { MiaoGitShell } from "../../app/MiaoGitShell";
import { restoreTabs } from "../../app/browserTabs";
import { TAB_LAYOUT_KEY, TABS_OPEN_KEY } from "../../app/ShellSettings";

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

vi.mock("../../features/review/ReviewPanel", async importOriginal => ({
  ...await importOriginal<typeof import("../../features/review/ReviewPanel")>(),
  ReviewPanel: ({
    active = true, onConnectionChange, routeRequest, onOpenWebUrl, onDraftChange,
  }: {
    active?: boolean;
    onConnectionChange?: (
      connection: Connection,
      all: Connection[],
    ) => void;
    routeRequest?: { pageId: string };
    onOpenWebUrl?: (connectionId: string, url: string, newTab?: boolean) => void;
    onDraftChange?: (dirty: boolean) => void;
  }) => {
    const [draft, setDraft] = useState("");
    const onDraftChangeRef = useRef(onDraftChange);
    onDraftChangeRef.current = onDraftChange;
    useEffect(
      () => onConnectionChange?.(connection, [connection]),
      [onConnectionChange],
    );
    useEffect(() => {
      onDraftChangeRef.current?.(draft.length > 0);
    }, [draft]);
    useEffect(() => () => { onDraftChangeRef.current?.(false); }, []);
    const viewFile = <button onClick={() => onOpenWebUrl?.("site", `https://gitlab.example.test/team/repo/-/blob/${"b".repeat(40)}/src/main.ts`, true)}>View native file</button>;
    if (routeRequest) return <section aria-label={`Native diff for ${routeRequest.pageId}`}><input aria-label="Native draft" value={draft} onChange={event => setDraft(event.target.value)} />{viewFile}</section>;
    return <div data-active={active}>Native reviews{viewFile}</div>;
  },
}));

function storedPages() {
  localStorage.setItem("miaogit.web-pages", JSON.stringify({ site: {
    pages: [{ id: "main", title: "GitLab" }, { id: "github", title: "GitHub", initialUrl: "https://github.com/" }, { id: "work", title: "Work" }],
    activePageId: "main",
  } }));
}

describe("MiaoGit shell", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("hands off only live origins, activates a website tab and keeps native review edits", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection, {...connection, id:"unused", baseUrl:"https://unused.example.test"}];
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const external = vi.spyOn(client, "openReviewExternal");
    const publishSites = vi.spyOn(client, "dshSites");
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    try {
      const {unmount} = render(<MiaoGitShell />);
      await waitFor(() => expect(client.dshScope?.origins).toEqual([connection.baseUrl]));
      expect(publishSites).toHaveBeenCalledTimes(1);
      const generation = client.dshScope!.generation;
      const diff = connection.baseUrl + "/team/repo/-/merge_requests/4/diffs";
      const issue = connection.baseUrl + "/team/repo/-/issues/2";
      const deliver = (ticket:string, url:string, revision=generation) => {
        act(() => client.dshOpen!({ticket, generation:revision,url}));
      };
      // Canonical root URL reuses the initial homepage tab even when baseUrl lacks a trailing slash.
      deliver("home-reuse", connection.baseUrl + "/");
      expect(restoreTabs("site").pages).toHaveLength(1);
      expect(restoreTabs("site").activePageId).toBe("main");
      expect(client.dshReplies.slice(-1)).toEqual([["home-reuse",true]]);
      act(() => client.gitlabLocalDiffListeners.forEach(report => report({
        requestId:"native-main", connectionId:"site", pageId:"main", url:diff
      })));
      await userEvent.type(await screen.findByRole("textbox", { name: "Native draft" }), "Do not lose");
      await userEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
      deliver("other", "https://unused.example.test/repo");
      deliver("expired", issue, "a-different-window");
      expect(client.dshReplies.slice(-2)).toEqual([["other",false],["expired",false]]);
      deliver("new", issue);
      deliver("existing", issue);
      const tab = restoreTabs("site").activePageId;
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("site",tab,issue,false));
      expect(restoreTabs("site").pages).toHaveLength(2);
      expect(client.dshReplies.slice(-2)).toEqual([["new",true],["existing",true]]);
      // Even after pending navigation finishes before a location event arrives, a repeat
      // handoff reuses the new tab instead of opening a duplicate.
      deliver("repeat-after-nav", issue);
      expect(restoreTabs("site").pages).toHaveLength(2);
      expect(client.dshReplies.slice(-1)).toEqual([["repeat-after-nav",true]]);
      deliver("review", diff);
      expect(await screen.findByRole("textbox", { name: "Native draft" })).toHaveValue("Do not lose");
      expect(external).not.toHaveBeenCalled();
      unmount();
      await waitFor(() => expect(client.dshScope?.origins).toEqual([]));
      expect(client.dshOpen).toBeUndefined();
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
      localStorage.clear();
    }
  });
  it("selects the website address on entry and leaves caret placement and dragging native", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const user = userEvent.setup();
    render(<MiaoGitShell />);
    const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Website address" });
    const selection = () => [input.selectionStart, input.selectionEnd];

    await user.pointer({ target: input, offset: 6, keys: "[MouseLeft]" });
    expect(selection()).toEqual([0, input.value.length]);
    await user.pointer({ target: input, offset: 12, keys: "[MouseLeft]" });
    expect(selection()).toEqual([12, 12]);
    // The website takes native focus, but the shell still reports this input as active.
    fireEvent.blur(window);
    fireEvent.focus(window);
    expect(input).toHaveFocus();
    await user.pointer({ target: input, offset: 7, keys: "[MouseLeft>]" });
    input.select(); // WebKit still reports its old selection during the click.
    // Simulate the browser collapsing it after the input's click handler, before paint.
    window.addEventListener("click", () => input.setSelectionRange(7, 7), { once: true });
    await user.pointer({ keys: "[/MouseLeft]" });
    await waitFor(() => expect(selection()).toEqual([0, input.value.length]));
    await user.pointer({ target: input, offset: 12, keys: "[MouseLeft]" });
    expect(selection()).toEqual([12, 12]);
    const original = input.value;
    await user.keyboard("x");
    expect(input.value).toBe(original.slice(0, 12) + "x" + original.slice(12));

    await user.tab();
    await user.pointer([
      { target: input, offset: 8, coords: { clientX: 52, clientY: 20 }, keys: "[MouseLeft>]" },
      { target: input, offset: 14, coords: { clientX: 94, clientY: 20 } },
      { keys: "[/MouseLeft]" },
    ]);
    expect(selection()).toEqual([8, 14]);
    await user.tab();
    await user.tab({ shift: true });
    expect(input).toHaveFocus();
    expect(selection()).toEqual([0, input.value.length]);

    // Returning from a child WebView, a press inside the old selection would
    // otherwise start dragging that text instead of selecting a new range.
    fireEvent.blur(window);
    fireEvent.focus(window);
    let oldTextDraggable = false;
    input.addEventListener("mousedown", () => { oldTextDraggable = input.selectionStart !== input.selectionEnd; }, { once: true });
    await user.pointer([
      { target: input, offset: 14, coords: { clientX: 94, clientY: 20 }, keys: "[MouseLeft>]" },
      { target: input, offset: 8, coords: { clientX: 52, clientY: 20 } },
      { keys: "[/MouseLeft]" },
    ]);
    expect(oldTextDraggable).toBe(false);
    expect(selection()).toEqual([8, 14]);
    const beforeDragEdit = input.value;
    await user.keyboard("z");
    expect(input.value).toBe(beforeDragEdit.slice(0, 8) + "z" + beforeDragEdit.slice(14));
  });

  it("confirms completed URL copies, restarts the feedback on repeat and reports a failed copy", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    let finish!: () => void;
    write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<MiaoGitShell />);
    const button = await screen.findByRole("button", { name: "Copy URL" });
    const address = screen.getByRole<HTMLInputElement>("textbox", { name: "Website address" });
    const currentUrl = address.value;
    fireEvent.change(address, { target: { value: "https://unsubmitted.example/" } });
    vi.useFakeTimers();
    try {
      fireEvent.click(button);
      expect(write).toHaveBeenCalledWith(currentUrl);
      expect(screen.queryByText("Copied")).toBeNull();
      await act(async () => finish());
      expect(screen.getByText("Copied")).toBeVisible();
      act(() => vi.advanceTimersByTime(1500));
      write.mockResolvedValueOnce();
      await act(async () => { fireEvent.click(button); });
      act(() => vi.advanceTimersByTime(1500));
      expect(screen.getByText("Copied")).toBeVisible();
      act(() => vi.advanceTimersByTime(500));
      expect(screen.queryByText("Copied")).toBeNull();

      write.mockRejectedValueOnce(new Error("Clipboard unavailable"));
      await act(async () => { fireEvent.click(button); });
      expect(screen.getByRole("alert")).toHaveTextContent("Clipboard unavailable");
      expect(screen.queryByText("Copied")).toBeNull();
    } finally {
      vi.useRealTimers();
      write.mockRestore();
    }
  });

  it("defaults to horizontal tabs below the header, collapses via the top-left icon and handles numbered shortcuts", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const resize = vi.spyOn(client, "resizeReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    let contentTop = 96;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, contentTop, 1024, 800 - contentTop));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      expect(screen.queryByRole("navigation", { name: "Workspaces" })).not.toBeInTheDocument();
      const header = screen.getByRole("banner");
      expect(within(header).queryByText("MiaoGit")).not.toBeInTheDocument();
      const logoToggle = within(header).getByRole("button", { name: "Web tabs" });
      expect(logoToggle).toHaveAttribute("aria-expanded", "true");
      const tabBar = screen.getByRole("region", { name: "Website tabs" });
      expect(within(tabBar).getByRole("tablist", { name: "Web pages" })).toHaveAttribute("aria-orientation", "horizontal");
      expect(header.compareDocumentPosition(tabBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(tabBar).getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
      expect(screen.queryByRole("complementary", { name: "Website tabs" })).not.toBeInTheDocument();
      await userEvent.click(within(tabBar).getByRole("tab", { name: "Work" }));
      expect(within(tabBar).getByRole("tab", { name: "Work" })).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(screen.getByLabelText("Website address"), { key: "2", metaKey: true });
      expect(within(tabBar).getByRole("tab", { name: "GitHub" })).toHaveAttribute("aria-selected", "true");
      act(() => client.webTabShortcutListeners.forEach(report => report(1)));
      expect(within(tabBar).getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
      act(() => client.gitlabWebPageShortcutListeners.forEach(report => report({ connectionId: "site", sourcePageId: "main", shortcutNumber: 3 })));
      expect(within(tabBar).getByRole("tab", { name: "Work" })).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(window, { key: "1", metaKey: true, altKey: true });
      fireEvent.keyDown(window, { key: "1", metaKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: "1", metaKey: true, repeat: true });
      act(() => client.webTabShortcutListeners.forEach(report => report(9)));
      expect(within(tabBar).getByRole("tab", { name: "Work" })).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(window, { key: "1", ctrlKey: true });
      expect(within(tabBar).getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
      await waitFor(() => expect(show).toHaveBeenLastCalledWith("site", "main", { x: 0, y: 96, width: 1024, height: 704 }, undefined));
      contentTop = 56;
      await userEvent.click(logoToggle);
      expect(logoToggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("region", { name: "Website tabs" })).not.toBeInTheDocument();
      expect(localStorage.getItem(TABS_OPEN_KEY)).toBe("false");
      await waitFor(() => expect(resize).toHaveBeenLastCalledWith("site", "main", { x: 0, y: 56, width: 1024, height: 744 }));
      // Shortcuts still switch tabs while collapsed.
      act(() => client.webTabShortcutListeners.forEach(report => report(2)));
      expect(restoreTabs("site").activePageId).toBe("github");
      contentTop = 96;
      await userEvent.click(logoToggle);
      expect(logoToggle).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("region", { name: "Website tabs" })).toBeVisible();
      expect(screen.getByRole("tab", { name: "GitHub" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("button", { name: "Rename GitHub" })).toBeVisible();
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
    }
  });

  it("switches between horizontal and vertical web tabs in Settings, suspends the website and persists the layout", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const hide = vi.spyOn(client, "hideReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 96, 1024, 704));
    storedPages();
    try {
      const view = render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("region", { name: "Website tabs" })).toBeVisible();

      // Collapse first, then switch to Vertical in Settings; layout change re-expands tabs.
      await userEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.queryByRole("region", { name: "Website tabs" })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Settings" }));
      const dialog = screen.getByRole("dialog", { name: "Settings" });
      expect(dialog).toBeVisible();
      await waitFor(() => expect(hide).toHaveBeenCalledWith("site", "main"));
      expect(within(dialog).getByRole("radio", { name: "Horizontal" })).toBeChecked();
      // Tab shortcuts are ignored while the modal dialog is open.
      act(() => client.webTabShortcutListeners.forEach(report => report(2)));
      expect(restoreTabs("site").activePageId).toBe("main");

      await userEvent.click(within(dialog).getByRole("radio", { name: "Vertical" }));
      expect(localStorage.getItem(TAB_LAYOUT_KEY)).toBe("vertical");
      expect(within(dialog).getByRole("radio", { name: "Vertical" })).toBeChecked();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
      const sidebar = screen.getByRole("complementary", { name: "Website tabs" });
      expect(sidebar).toBeVisible();
      expect(within(sidebar).getByRole("tablist", { name: "Web pages" })).toHaveAttribute("aria-orientation", "vertical");
      expect(screen.queryByRole("region", { name: "Website tabs" })).not.toBeInTheDocument();
      await waitFor(() => expect(show).toHaveBeenCalledTimes(2));

      // Top-left icon collapses and expands the vertical sidebar too.
      await userEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.queryByRole("complementary", { name: "Website tabs" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.getByRole("complementary", { name: "Website tabs" })).toBeVisible();

      // Remounting preserves the vertical layout preference.
      view.unmount();
      render(<MiaoGitShell />);
      expect(await screen.findByRole("complementary", { name: "Website tabs" })).toBeVisible();

      // Switch back to Horizontal in Settings.
      await userEvent.click(screen.getByRole("button", { name: "Settings" }));
      const reopen = screen.getByRole("dialog", { name: "Settings" });
      await userEvent.click(within(reopen).getByRole("radio", { name: "Horizontal" }));
      await userEvent.click(within(reopen).getByRole("button", { name: "Close settings" }));
      expect(screen.getByRole("region", { name: "Website tabs" })).toBeVisible();
      expect(screen.queryByRole("complementary", { name: "Website tabs" })).not.toBeInTheDocument();
      expect(localStorage.getItem(TAB_LAYOUT_KEY)).toBe("horizontal");
    } finally {
      rect.mockRestore();
    }
  });

  it.each(["button", "middle click"])("closes horizontal tabs directly with %s and preserves the remaining page", async (method) => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const close = vi.spyOn(client, "closeReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 96, 1024, 704));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      const tabBar = screen.getByRole("region", { name: "Website tabs" });
      await userEvent.click(within(tabBar).getByRole("tab", { name: "Work" }));
      fireEvent.change(screen.getByLabelText("Website address"), { target: { value: "https://draft.example.test" } });
      if (method === "button") await userEvent.click(within(tabBar).getByRole("button", { name: "Close tab 2" }));
      else fireEvent(within(tabBar).getByRole("tab", { name: "GitHub" }), new MouseEvent("auxclick", { button: 1, bubbles: true }));
      expect(within(tabBar).getByRole("tab", { name: "Work" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByLabelText("Website address")).toHaveValue("https://draft.example.test");
      expect(within(tabBar).queryByRole("tab", { name: "GitHub" })).not.toBeInTheDocument();
      await userEvent.click(within(tabBar).getByRole("button", { name: "Close tab 2" }));
      expect(within(tabBar).getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
      expect(within(tabBar).queryByRole("button", { name: /Close tab/ })).not.toBeInTheDocument();
      await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(restoreTabs("site").pages).toHaveLength(1));
    } finally {
      rect.mockRestore();
    }
  });

  it("automatically retries a website blocked by storage maintenance", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel").mockRejectedValueOnce(new Error("Website storage maintenance is in progress; retry shortly"));
    const hide = vi.spyOn(client, "hideReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await screen.findByText(/Website storage maintenance is in progress/);
      act(() => client.storageReadyListeners.forEach(notify => notify()));
      await waitFor(() => expect(show).toHaveBeenCalledTimes(2));
      expect(screen.queryByText(/Website storage maintenance is in progress/)).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
      await act(async () => client.storageReadyListeners.forEach(notify => notify()));
      expect(show).toHaveBeenCalledTimes(2);
      expect(hide).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
      localStorage.removeItem("miaogit.web-pages");
    }
  });

  it("reveals an intercepted website and routes a committed diff return through the originating tab", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const history = vi.spyOn(client, "reviewWebPanelHistory");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    const url = `${connection.baseUrl}/team/repo/-/merge_requests/4/diffs?diff_id=42#abc`;
    const open = (committedNavigation: boolean) => act(() => client.gitlabLocalDiffListeners.forEach(report => report({
      connectionId: connection.id, pageId: "main", requestId: `diff-${committedNavigation}`, url, committedNavigation,
    })));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
      open(false);
      await screen.findByRole("textbox", { name: "Native draft" });
      fireEvent.click(screen.getByRole("button", { name: "Back to website" }));
      await waitFor(() => expect(show).toHaveBeenCalledTimes(2));
      expect(navigate).not.toHaveBeenCalled();

      open(true);
      await screen.findByRole("textbox", { name: "Native draft" });
      navigate.mockRejectedValueOnce(new Error("Website storage maintenance is in progress; retry shortly"));
      fireEvent.click(screen.getByRole("button", { name: "Back to website" }));
      await screen.findByText(/Website storage maintenance is in progress/);
      const command = [connection.id, "main", url, true, true];
      expect(navigate).toHaveBeenCalledExactlyOnceWith(...command);
      act(() => client.storageReadyListeners.forEach(notify => notify()));
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
      expect(navigate).toHaveBeenLastCalledWith(...command);
      expect(show).toHaveBeenCalledTimes(3);
      expect(history.mock.calls.every(([, , goBack]) => !goBack)).toBe(true);
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    } finally {
      rect.mockRestore();
      localStorage.removeItem("miaogit.web-pages");
    }
  });

  it.each(["website", "aggregate"])("opens View file in a new website tab and retains the %s review", async (workspace) => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const external = vi.spyOn(client, "openReviewExternal");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      if (workspace === "website") {
        act(() => client.gitlabLocalDiffListeners.forEach(report => report({ requestId: "view-file-main", connectionId: "site", pageId: "main", url: connection.baseUrl + "/team/repo/-/merge_requests/4/diffs" })));
        await userEvent.type(await screen.findByRole("textbox", { name: "Native draft" }), "Keep this draft");
      } else await userEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
      await userEvent.click(await screen.findByRole("button", { name: "View native file" }));
      await waitFor(() => expect(restoreTabs("site").pages).toHaveLength(4));
      const newPage = restoreTabs("site").activePageId;
      expect(newPage).not.toBe("main");
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("site", newPage,
        `https://gitlab.example.test/team/repo/-/blob/${"b".repeat(40)}/src/main.ts`, false));
      expect(external).not.toHaveBeenCalled();
      if (workspace === "website") {
        act(() => client.webTabShortcutListeners.forEach(report => report(1)));
        expect(await screen.findByRole("textbox", { name: "Native draft" })).toHaveValue("Keep this draft");
      } else {
        await userEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
        expect(await screen.findByText("Native reviews")).toBeVisible();
      }
    } finally { rect.mockRestore(); localStorage.clear(); }
  });

  it.each(["/diffs", "/diffs?diff_id=44"])("restores a native GitLab comparison after restart without another click (%s)", async (suffix) => {
    const client = new FakeReviewClient();
    const site = { ...connection, baseUrl: "https://gitlab.aiyou178.com", apiBaseUrl: "https://gitlab.aiyou178.com/api/v4/", normalizedOrigin: "https://gitlab.aiyou178.com" };
    client.gitlabConnections = [site];
    const url = `${site.baseUrl}/mdt/datamap_v2/-/merge_requests/251${suffix}`;
    const showPanel = client.showReviewWebPanel.bind(client);
    const show = vi.spyOn(client, "showReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    try {
      const first = render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      act(() => {
        client.gitlabLocalDiffListeners.forEach(report => report({
          requestId: "before-restart", connectionId: site.id, pageId: "main", url,
          versionId: suffix.includes("diff_id") ? "44" : undefined,
        }));
        client.gitlabWebPanelListeners.forEach(report => report({
          connectionId: site.id, pageId: "main", kind: "location", url: site.baseUrl,
        }));
      });
      await screen.findByRole("textbox", { name: "Native draft" });
      await waitFor(() => expect(restoreTabs(site.id).pages[0].initialUrl).toBe(url));
      first.unmount();
      show.mockImplementation(async (...args) => {
        await showPanel(...args);
        if (args[3] === url) client.gitlabLocalDiffListeners.forEach(report => report({
          requestId: "after-restart", connectionId: site.id, pageId: args[1], url,
          committedNavigation: true, versionId: suffix.includes("diff_id") ? "44" : undefined,
        }));
      });
      render(<MiaoGitShell />);
      expect(await screen.findByRole("textbox", { name: "Native draft" })).toBeVisible();
      expect(show).toHaveBeenLastCalledWith(site.id, "main", { x: 48, y: 56, width: 1024, height: 740 }, url);
      expect(screen.getByRole("textbox", { name: "Website address" })).toHaveValue(url);
      expect(navigate).not.toHaveBeenCalled();
    } finally { rect.mockRestore(); localStorage.clear(); }
  });

  it("retains the native diff and its draft while switching website tabs with the tab bar open or collapsed", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const hide = vi.spyOn(client, "hideReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 96, 1024, 704));
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      act(() => client.gitlabLocalDiffListeners.forEach(report => report({ requestId: "native-main", connectionId: "site", pageId: "main", url: connection.baseUrl + "/team/repo/-/merge_requests/4/diffs" })));
      const editor = await screen.findByRole("textbox", { name: "Native draft" });
      await userEvent.type(editor, "Preserve my review");
      act(() => client.storageReadyListeners.forEach(notify => notify()));
      expect(screen.getByRole("textbox", { name: "Native draft" })).toBe(editor);
      expect(editor).toHaveValue("Preserve my review");
      expect(editor).toHaveFocus();
      await waitFor(() => expect(hide).toHaveBeenCalledWith("site", "main"));
      expect(screen.getByRole("region", { name: "Website tabs" })).toBeVisible();
      fireEvent.keyDown(editor, { key: "2", metaKey: true });
      expect(screen.queryByRole("textbox", { name: "Native draft" })).not.toBeInTheDocument();
      act(() => client.webTabShortcutListeners.forEach(report => report(1)));
      expect(await screen.findByRole("textbox", { name: "Native draft" })).toBe(editor);
      expect(editor).toHaveValue("Preserve my review");
      await userEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.queryByRole("region", { name: "Website tabs" })).not.toBeInTheDocument();
      act(() => client.webTabShortcutListeners.forEach(report => report(3)));
      expect(screen.queryByRole("textbox", { name: "Native draft" })).not.toBeInTheDocument();
      act(() => client.webTabShortcutListeners.forEach(report => report(1)));
      expect(await screen.findByRole("textbox", { name: "Native draft" })).toBe(editor);
      expect(editor).toHaveValue("Preserve my review");
      expect(restoreTabs("site").activePageId).toBe("main");
      await userEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      const tabBar = screen.getByRole("region", { name: "Website tabs" });
      expect(within(tabBar).getByRole("tab", { name: "GitLab" })).toHaveAttribute("aria-selected", "true");
    } finally {
      rect.mockRestore();
    }
  });

  it("waits for the website to release input and ignores its late events while typing in the diff", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    let finishHide!: () => void;
    const hide = vi.spyOn(client, "hideReviewWebPanel").mockImplementationOnce(() => new Promise<void>(resolve => { finishHide = resolve; }));
    const reload = vi.spyOn(client, "reloadReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    const route = { connectionId: connection.id, pageId: "main", url: `${connection.baseUrl}/team/repo/-/merge_requests/4/diffs` };
    storedPages();
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      act(() => client.gitlabLocalDiffListeners.forEach(report => report({ ...route, requestId: "click" })));
      await waitFor(() => expect(hide).toHaveBeenCalledWith(connection.id, "main"));
      expect(screen.queryByRole("textbox", { name: "Native draft" })).toBeNull();
      await act(async () => finishHide());
      const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Native draft" });
      await userEvent.type(input, "Review text");
      input.setSelectionRange(2, 6, "backward");
      act(() => {
        client.gitlabWebPanelListeners.forEach(report => report({ ...route, kind: "location", url: connection.baseUrl }));
        client.gitlabWebPanelListeners.forEach(report => report({ ...route, kind: "refresh" }));
        client.gitlabLocalDiffListeners.forEach(report => report({ ...route, requestId: "late-navigation" }));
      });
      expect(screen.getByRole("textbox", { name: "Native draft" })).toBe(input);
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([2, 6, "backward"]);
      await userEvent.keyboard("ad");
      expect(input).toHaveValue("Read text");
      expect(input.selectionStart).toBe(4);
      expect(reload).not.toHaveBeenCalled();
      expect(restoreTabs(connection.id).pages[0].initialUrl).toBe(route.url);
    } finally {
      rect.mockRestore();
      localStorage.removeItem("miaogit.web-pages");
    }
  });

  it("can retry a failed handoff and open the requested diff", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const hide = vi.spyOn(client, "hideReviewWebPanel").mockRejectedValueOnce(new Error("Could not hide website"));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      act(() => client.gitlabLocalDiffListeners.forEach(report => report({ requestId: "diff", connectionId: connection.id, pageId: "main", url: `${connection.baseUrl}/team/repo/-/merge_requests/4/diffs` })));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not hide website");
      expect(screen.queryByRole("textbox", { name: "Native draft" })).toBeNull();
      await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      expect(await screen.findByRole("textbox", { name: "Native draft" })).toBeVisible();
      expect(hide).toHaveBeenCalledTimes(2);
    } finally { rect.mockRestore(); }
  });

  it("shows website tabs without an account filter and persists a new tab's renamed label", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 1024, 740));
    localStorage.removeItem("miaogit.web-pages");
    try {
      const view = render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      expect(screen.queryByRole("combobox", { name: "Website account" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add connection" })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "New tab" }));
      const original = restoreTabs(connection.id);
      const pageId = original.activePageId;
      await userEvent.click(screen.getByRole("button", { name: "Rename Page 2" }));
      const name = screen.getByRole("textbox", { name: "Tab name" });
      expect(name).toHaveFocus();
      expect(name).toHaveValue("Page 2");
      await userEvent.clear(name);
      await userEvent.type(name, "  GitHub work  {Enter}");
      expect(screen.getByRole("tab", { name: "GitHub work" })).toHaveAttribute("aria-selected", "true");
      const renamed = restoreTabs(connection.id);
      expect(renamed.activePageId).toBe(pageId);
      expect(renamed.pages).toEqual(original.pages.map(page => page.id === pageId ? { ...page, title: "GitHub work" } : page));
      expect(navigate).not.toHaveBeenCalled();
      view.unmount();
      render(<MiaoGitShell />);
      expect(await screen.findByRole("tab", { name: "GitHub work" })).toHaveAttribute("aria-selected", "true");
    } finally {
      rect.mockRestore();
    }
  });

  it("keeps double-click renaming, cancels with Escape and saves on blur without changing tabs", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 1024, 740));
    localStorage.removeItem("miaogit.web-pages");
    try {
      render(<MiaoGitShell />);
      await screen.findByRole("button", { name: "Copy URL" });
      await userEvent.dblClick(screen.getByRole("tab", { name: "Code" }));
      await userEvent.clear(screen.getByRole("textbox", { name: "Tab name" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Tab name" }), "Cancelled{Escape}");
      expect(screen.getByRole("tab", { name: "Code" })).toBeVisible();
      expect(restoreTabs(connection.id).pages[0].title).toBeUndefined();
      await userEvent.click(screen.getByRole("button", { name: "New tab" }));
      const active = restoreTabs(connection.id).activePageId;
      await userEvent.click(screen.getByRole("button", { name: "Rename Code" }));
      await userEvent.clear(screen.getByRole("textbox", { name: "Tab name" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Tab name" }), "GitLab work");
      await userEvent.tab();
      expect(screen.getByRole("tab", { name: "GitLab work" })).toHaveAttribute("aria-selected", "false");
      expect(restoreTabs(connection.id).activePageId).toBe(active);
      expect(restoreTabs(connection.id).pages[0].title).toBe("GitLab work");
    } finally {
      rect.mockRestore();
      localStorage.removeItem("miaogit.web-pages");
    }
  });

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
      expect(screen.getByText("Native reviews")).toHaveAttribute("data-active", "true");
      fireEvent.click(screen.getByRole("button", { name: "Web tabs" }));
      expect(screen.getByText("Native reviews")).toHaveAttribute("data-active", "false");
      expect(screen.getByRole("button", { name: "Web tabs" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.click(screen.getByRole("button", { name: "Aggregated reviews" }));
      expect(screen.getByText("Native reviews")).toHaveAttribute("data-active", "true");
    } finally {
      rect.mockRestore();
    }
  });

  it.each([false, true])("reads the GitHub tab without native auth and discards stale results (navigated: %s)", async (navigated) => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection]; // The Github tab lives in a legacy GitLab profile.
    const url = "https://github.com/owner/repo/pull/4/changes";
    HTMLElement.prototype.scrollIntoView ??= () => {};
    const files: WebsiteReview = {history:["web:1"],links:null, detail:{...githubRequest,connectionId:"site",iid:"4",webUrl:url},diff:{source:"github_website",completeness:"complete",commentable:false,refs:{baseSha:"",headSha:"",startSha:""},selection:{mode:"target",versionId:"web:1"},files:[{oldPath:"docs/example.md",newPath:"docs/example.md",changeKind:"modified",binary:false,tooLarge:false,patch:"@@ -1 +1 @@\n-old\n+new\n",additions:1,deletions:1}]}};
    let resolve!: (value: typeof files) => void;
    const load = vi.spyOn(client, "websitePatch").mockImplementation(() => new Promise(r => {resolve = r;}));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 1024, 740));
    const show = vi.spyOn(client, "showReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const location = (url: string) => act(() => client.gitlabWebPanelListeners.forEach(report => report({kind: "location", pageId: "main", connectionId: connection.id, url})));
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      location(url);
      await waitFor(() => expect(load).toHaveBeenCalledWith(connection.id, "main", url), {timeout: 3000});
      if (navigated) location(connection.baseUrl);
      await act(async () => resolve(files));
      if (navigated) {
        expect(screen.queryByLabelText("Local GitHub diff")).not.toBeInTheDocument();
        expect(screen.getByLabelText("Website address")).toHaveValue(connection.baseUrl + "/");
      } else {
        expect(await screen.findByLabelText("Local GitHub diff")).toHaveTextContent("Read-only");
        expect(screen.getByLabelText("Continuous file diffs")).toBeInTheDocument();
        expect(screen.getByLabelText("Rendered markdown")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Diff view mode"), {target:{value:"unified"}});
        fireEvent.click(screen.getByLabelText("Find in diff"));
        fireEvent.change(screen.getByLabelText("Find text in diff"),{target:{value:"new"}});
        expect(await screen.findByText("1/1")).toBeVisible();
        const refresh = vi.spyOn(client, "websiteResource").mockResolvedValue(files);
        fireEvent.click(screen.getByLabelText("Refresh diff"));
        await waitFor(() => expect(refresh).toHaveBeenCalledWith({connectionId:"site",pageId:"main",version:"web:1"}, "refresh", {}));
        expect(screen.getByLabelText("Find text in diff")).toHaveValue("new");
        fireEvent.click(screen.getByLabelText("View diff on website"));
        await waitFor(() => expect(navigate).toHaveBeenCalledWith(connection.id, "main", url, true));
        expect(screen.queryByLabelText("Local GitHub diff")).not.toBeInTheDocument();
      }
    } finally { rect.mockRestore(); localStorage.removeItem("miaogit.web-pages"); }
  });

  it("renders website image diffs even when one side fails", async () => {
    const client=new FakeReviewClient();client.gitlabConnections=[connection];
    const review:WebsiteReview={history:["web:image"],links:null,detail:{...githubRequest,connectionId:"site"},diff:{source:"github_website",completeness:"complete",commentable:false,refs:{baseSha:"",startSha:"",headSha:""},selection:{mode:"target",versionId:"web:image"},files:[{oldPath:"old.png",newPath:"new.png",binary:true,tooLarge:false,changeKind:"renamed"}]}};
    vi.spyOn(client,"websitePatch").mockResolvedValue(review);
    const load=vi.spyOn(client,"websiteResource").mockImplementation(async (_snapshot,kind,args)=>{
      if(kind!=="image")throw Error("unexpected resource");
      if((args as {side:string}).side==="old")throw Error("Previous image is unavailable");
      return {side:"new",path:"new.png",mediaType:"image/png",size:4,dataUrl:"data:image/png;base64,AA=="} as never;
    });
    const rect=vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(new DOMRect(0,56,1024,740));
    const show=vi.spyOn(client,"showReviewWebPanel");
    try{render(<MiaoGitShell/>);await waitFor(()=>expect(show).toHaveBeenCalled());
      act(()=>client.gitlabWebPanelListeners.forEach(report=>report({kind:"location",connectionId:"site",pageId:"main",url:"https://github.com/owner/repo/pull/7/changes"})));
      expect(await screen.findByRole("img",{name:"new version of new.png"},{timeout:3000})).toBeVisible();
      expect(screen.getByText("Previous image is unavailable")).toBeVisible();expect(load).toHaveBeenCalledTimes(2);
    }finally{rect.mockRestore();localStorage.removeItem("miaogit.web-pages");}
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

  it("evicts clean inactive diff tabs beyond the warm limit while preserving dirty drafts and remounting on return", async () => {
    const client = new FakeReviewClient();
    client.gitlabConnections = [connection];
    const show = vi.spyOn(client, "showReviewWebPanel");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    localStorage.setItem("miaogit.web-pages", JSON.stringify({
      site: {
        pages: [
          { id: "p1", title: "Tab 1" },
          { id: "p2", title: "Tab 2" },
          { id: "p3", title: "Tab 3" },
          { id: "p4", title: "Tab 4" },
          { id: "p5", title: "Tab 5" },
        ],
        activePageId: "p1",
      },
    }));
    const openDiff = async (tabNumber: number, pageId: string) => {
      act(() => client.webTabShortcutListeners.forEach(report => report(tabNumber)));
      await waitFor(() => expect(restoreTabs("site").activePageId).toBe(pageId));
      act(() => client.gitlabLocalDiffListeners.forEach(report => report({
        requestId: `req-${pageId}`,
        connectionId: "site",
        pageId,
        url: `${connection.baseUrl}/team/repo/-/merge_requests/${tabNumber}/diffs`,
      })));
      return screen.findByRole("region", { name: `Native diff for ${pageId}` });
    };
    try {
      render(<MiaoGitShell />);
      await waitFor(() => expect(show).toHaveBeenCalled());
      await openDiff(1, "p1");
      const p2 = await openDiff(2, "p2");
      await userEvent.type(within(p2).getByRole("textbox", { name: "Native draft" }), "Keep unsaved draft");
      await openDiff(3, "p3");
      await openDiff(4, "p4");
      await openDiff(5, "p5");
      await waitFor(() => expect(screen.queryByRole("region", { name: "Native diff for p1" })).not.toBeInTheDocument());
      expect(within(screen.getByRole("region", { name: "Native diff for p2", hidden: true })).getByRole("textbox", { name: "Native draft", hidden: true })).toHaveValue("Keep unsaved draft");
      act(() => client.webTabShortcutListeners.forEach(report => report(1)));
      expect(await screen.findByRole("region", { name: "Native diff for p1" })).toBeVisible();
      act(() => client.webTabShortcutListeners.forEach(report => report(2)));
      expect(within(await screen.findByRole("region", { name: "Native diff for p2" })).getByRole("textbox", { name: "Native draft" })).toHaveValue("Keep unsaved draft");
    } finally {
      rect.mockRestore();
      localStorage.clear();
    }
  });
});

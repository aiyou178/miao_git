import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebsiteWorkspace } from "../../app/WebsiteWorkspace";
import { restoreTabs } from "../../app/browserTabs";
import type { Connection } from "../../features/review/types";
import { FakeReviewClient } from "../support/fakeReviewClient";

const owner: Connection = {
  id: "browser-owner", forge: "gitlab", displayName: "Owner GitLab", baseUrl: "https://owner.example.test",
  apiBaseUrl: "https://owner.example.test/api/v4/", normalizedOrigin: "https://owner.example.test", authState: "ready",
  enabled: true, hasToken: true, createdAt: "", updatedAt: "",
};
const target = { ...owner, id: "target-site", displayName: "Target GitLab", baseUrl: "https://target.example.test", normalizedOrigin: "https://target.example.test" };
const destination = target.baseUrl + "/group/repo/-/merge_requests/7?view=parallel";
const profiles = { supported: true, profiles: [{ id: "Default", name: "Personal" }] };
function workspace(connections: Connection[], onRefresh = vi.fn(async () => {})) {
  return <WebsiteWorkspace active owner={owner} connections={connections} ready catalogError="" onRefresh={onRefresh} tabsOpen tabRail={null} onActivate={() => {}} onOwner={() => {}} target={null} onTargetHandled={() => {}} />;
}
function storedPages(url: string | undefined = destination) {
  localStorage.setItem("miaogit.web-pages", JSON.stringify({ [owner.id]: {
    pages: [{ id: "main", title: "Current page", initialUrl: url }, { id: "other", title: "Other page", initialUrl: owner.baseUrl + "/other" }], activePageId: "main",
  } }));
}
afterEach(() => { localStorage.removeItem("miaogit.web-pages"); vi.restoreAllMocks(); });

describe("website Chrome login entry", () => {
  it("imports into the registered site at the current URL and reloads only its original browser tab", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    client.gitlabConnections = [owner, target];
    storedPages();
    const before = restoreTabs(owner.id);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 56, 1024, 740));
    const show = vi.spyOn(client, "showReviewWebPanel");
    const hide = vi.spyOn(client, "hideReviewWebPanel");
    const reload = vi.spyOn(client, "reloadReviewWebPanel");
    const navigate = vi.spyOn(client, "navigateReviewWebPanel");
    const importLogin = vi.spyOn(client, "importChromeSession");
    const refresh = vi.fn(async () => {});
    try {
      render(workspace([owner, target], refresh));
      await waitFor(() => expect(show).toHaveBeenCalledWith(owner.id, "main", expect.anything(), destination));
      await userEvent.click(await screen.findByRole("button", { name: "Import Chrome login" }));
      await waitFor(() => expect(hide).toHaveBeenCalledWith(owner.id, "main"));
      expect(screen.getByRole("dialog", { name: "Import Chrome login" })).toHaveTextContent(target.baseUrl);
      fireEvent.keyDown(window, { key: "2", metaKey: true });
      act(() => client.webTabShortcutListeners.forEach(report => report(2)));
      act(() => client.gitlabWebPageShortcutListeners.forEach(report => report({ connectionId: owner.id, sourcePageId: "main", shortcutNumber: 2 })));
      expect(screen.getByRole("tab", { name: "Current page" })).toHaveAttribute("aria-selected", "true");
      await waitFor(() => expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled());
      await userEvent.click(screen.getByRole("button", { name: "Import login" }));
      expect(importLogin).toHaveBeenCalledWith(target.id, "Default", { browserConnectionId: owner.id, pageId: "main" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import Chrome login" })).not.toBeInTheDocument());
      expect(refresh).toHaveBeenCalledOnce();
      expect(reload).toHaveBeenCalledExactlyOnceWith(owner.id, "main");
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Website address")).toHaveValue(destination);
      expect(restoreTabs(owner.id)).toEqual(before);
    } finally { rect.mockRestore(); }
  });

  it.each([
    ["https://github.com/team/repo", "GitHub"],
    ["https://unregistered.example.test/", "an unregistered origin"],
    ["https://target.example.test.evil.test/", "a lookalike origin"],
  ])("does not offer import for %s", async (url) => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    storedPages(url);
    const supported = vi.spyOn(client, "chromeSessionSupported");
    const list = vi.spyOn(client, "chromeSessionProfiles");
    render(workspace([owner, target]));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Import Chrome login" })).not.toBeInTheDocument();
    expect(supported).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("uses the owner connection only when the page has no URL yet", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    client.gitlabConnections = [owner];
    storedPages(undefined);
    // The default parameter above normally supplies a URL; explicitly remove it.
    localStorage.setItem("miaogit.web-pages", JSON.stringify({ [owner.id]: { pages: [{ id: "main" }], activePageId: "main" } }));
    const importLogin = vi.spyOn(client, "importChromeSession");
    render(workspace([owner]));
    await userEvent.click(await screen.findByRole("button", { name: "Import Chrome login" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    expect(importLogin).toHaveBeenCalledWith(owner.id, "Default", { browserConnectionId: owner.id, pageId: "main" });
  });

  it("hides the website entry when the native capability is unsupported", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = { supported: false, profiles: [] };
    storedPages();
    const supported = vi.spyOn(client, "chromeSessionSupported");
    const list = vi.spyOn(client, "chromeSessionProfiles");
    render(workspace([owner, target]));
    await waitFor(() => expect(supported).toHaveBeenCalledOnce());
    expect(list).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Import Chrome login" })).not.toBeInTheDocument();
  });

  it("keeps the website entry available when Chrome profile discovery fails and shows the error after opening it", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    storedPages();
    const supported = vi.spyOn(client, "chromeSessionSupported");
    const list = vi.spyOn(client, "chromeSessionProfiles").mockRejectedValue(new Error("Chrome profiles could not be read"));
    const importLogin = vi.spyOn(client, "importChromeSession");
    render(workspace([owner, target]));
    const entry = await screen.findByRole("button", { name: "Import Chrome login" });
    expect(supported).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    await userEvent.click(entry);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read Chrome profiles. Choose a profile folder to continue.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Chrome profiles could not be read");
    expect(list).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Import login" })).toBeDisabled();
    expect(importLogin).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Import Chrome login" })).toBeVisible();
  });
});

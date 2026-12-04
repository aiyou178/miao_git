import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChromeSessionImportDialog } from "../../features/review/ChromeSessionImportDialog";
import { ConnectionDialog } from "../../features/review/ConnectionDialog";
import type { ChromeSessionProfile, Connection } from "../../features/review/types";
import { FakeReviewClient } from "../support/fakeReviewClient";

const connection: Connection = {
  id: "gitlab-site", forge: "gitlab", displayName: "Company GitLab",
  baseUrl: "https://gitlab.example.test", apiBaseUrl: "https://gitlab.example.test/api/v4/",
  normalizedOrigin: "https://gitlab.example.test", authState: "unverified", enabled: true,
  hasToken: false, createdAt: "", updatedAt: "",
};
const profiles = { supported: true, profiles: [
  { id: "Profile 1", name: "Work" }, { id: "Default", name: "Personal" },
] };
const accessRequiredProfiles = { supported: true, accessRequired: true, profiles: [{ id: "Default", name: "Default" }] };

describe("Chrome login import", () => {
  it("selects Default and imports only after the explicit button, forwarding the captured browser context", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    client.gitlabConnections = [connection];
    const choose = vi.spyOn(client, "selectChromeSessionProfile");
    const importLogin = vi.spyOn(client, "importChromeSession");
    const imported = vi.fn(async () => {});
    const close = vi.fn();
    const browserContext = { browserConnectionId: "browser-owner", pageId: "page-2" };
    render(<ChromeSessionImportDialog connection={connection} browserContext={browserContext} onImported={imported} onClose={close} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default"));
    expect(screen.queryByRole("button", { name: "Choose Chrome profile folder" })).not.toBeInTheDocument();
    expect(choose).not.toHaveBeenCalled();
    expect(importLogin).not.toHaveBeenCalled();
    await userEvent.selectOptions(screen.getByLabelText("Chrome profile"), "Profile 1");
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    expect(importLogin).toHaveBeenCalledWith(connection.id, "Profile 1", browserContext);
    await waitFor(() => expect(imported).toHaveBeenCalledWith(expect.objectContaining({ id: connection.id, authState: "ready" })));
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps the import busy during a system prompt and lets the user retry a denied request", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    client.gitlabConnections = [connection];
    let reject!: (reason: Error) => void;
    const importLogin = vi.spyOn(client, "importChromeSession").mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const imported = vi.fn(async () => {});
    const close = vi.fn();
    render(<ChromeSessionImportDialog connection={connection} onImported={imported} onClose={close} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default"));
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    expect(screen.getByRole("status")).toHaveTextContent("Importing login");
    expect(screen.getByLabelText("Chrome profile")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close Chrome login import" })).toBeDisabled();
    await act(async () => reject(new Error("Chrome Keychain access denied")));
    expect(screen.getByRole("alert")).toHaveTextContent("Chrome Keychain access denied");
    expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled();
    expect(imported).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(importLogin).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ supported: false, profiles: [] }, "not supported"],
    [{ supported: true, profiles: [] }, "No Chrome profiles found"],
  ])("keeps import disabled when Chrome profiles are unavailable", async (catalog, message) => {
    const client = new FakeReviewClient();
    client.chromeProfiles = catalog;
    const importLogin = vi.spyOn(client, "importChromeSession");
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(message));
    expect(screen.getByRole("button", { name: "Import login" })).toBeDisabled();
    expect(importLogin).not.toHaveBeenCalled();
  });

  it("uses the first profile when Default is absent and reports profile discovery errors", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = { supported: true, profiles: [profiles.profiles[0]] };
    const view = render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Profile 1"));
    view.unmount();
    vi.spyOn(client, "chromeSessionProfiles").mockRejectedValueOnce(new Error("Profile discovery failed"));
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read Chrome profiles. Choose a profile folder to continue.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Profile discovery failed");
    expect(screen.getByRole("button", { name: "Import login" })).toBeDisabled();
  });

  it("opens system access once on entry and requires a separate explicit import after access is granted", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = accessRequiredProfiles;
    client.gitlabConnections = [connection];
    const list = vi.spyOn(client, "chromeSessionProfiles");
    let resolve!: (profile: ChromeSessionProfile | null) => void;
    const choose = vi.spyOn(client, "selectChromeSessionProfile").mockImplementation(() => new Promise(done => { resolve = done; }));
    const importLogin = vi.spyOn(client, "importChromeSession");
    const imported = vi.fn(async () => {});
    const close = vi.fn();
    render(<ChromeSessionImportDialog connection={connection} onImported={imported} onClose={close} />);
    await waitFor(() => expect(choose).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default");
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for Chrome access");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import login" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose Chrome profile folder" })).not.toBeInTheDocument();
    expect(importLogin).not.toHaveBeenCalled();
    await act(async () => resolve({ id: "Default", name: "Default" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled());
    expect(choose).toHaveBeenCalledWith();
    expect(list).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(importLogin).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    expect(importLogin).toHaveBeenCalledWith(connection.id, "Default", undefined);
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(imported).toHaveBeenCalledWith(expect.objectContaining({ id: connection.id, authState: "ready" }));
    expect(list).toHaveBeenCalledOnce();
  });

  it("opens access even when blocked discovery has no Default and enables import for the selected profile", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = { supported: true, accessRequired: true, profiles: [] };
    const list = vi.spyOn(client, "chromeSessionProfiles");
    const choose = vi.spyOn(client, "selectChromeSessionProfile").mockResolvedValue({ id: "Profile 1", name: "Work" });
    const importLogin = vi.spyOn(client, "importChromeSession");
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Profile 1"));
    expect(screen.queryByText("No Chrome profiles found.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled();
    expect(choose).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledOnce();
    expect(importLogin).not.toHaveBeenCalled();
  });

  it("disables duplicate and close actions during automatic access and retries only after a user click when cancelled", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = accessRequiredProfiles;
    const list = vi.spyOn(client, "chromeSessionProfiles");
    let resolve!: (profile: ChromeSessionProfile | null) => void;
    const choose = vi.spyOn(client, "selectChromeSessionProfile").mockImplementation(() => new Promise(done => { resolve = done; }));
    const importLogin = vi.spyOn(client, "importChromeSession");
    const close = vi.fn();
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={close} />);
    await waitFor(() => expect(choose).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Grant Chrome access" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close Chrome login import" })).toBeDisabled();
    expect(screen.getByLabelText("Chrome profile")).toBeDisabled();
    await act(async () => resolve(null));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Allow MiaoGit to read the selected Chrome profile.");
    expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default");
    expect(screen.getByRole("button", { name: "Grant Chrome access" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Import login" })).not.toBeInTheDocument();
    expect(choose).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledOnce();
    expect(importLogin).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Grant Chrome access" }));
    expect(choose).toHaveBeenCalledTimes(2);
    await act(async () => resolve(null));
    expect(choose).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Grant Chrome access" })).toBeEnabled();
  });

  it("allows retry after a native folder permission error without repeating profile discovery", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = accessRequiredProfiles;
    const list = vi.spyOn(client, "chromeSessionProfiles");
    const choose = vi.spyOn(client, "selectChromeSessionProfile")
      .mockRejectedValueOnce(new Error("Selected folder access denied"))
      .mockResolvedValueOnce({ id: "Profile 1", name: "Work" });
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Selected folder access denied");
    expect(choose).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Grant Chrome access" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Grant Chrome access" }));
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Profile 1"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled();
    expect(choose).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledOnce();
  });

  it("offers folder recovery after an import read failure and merges the chosen profile without duplicates", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    const list = vi.spyOn(client, "chromeSessionProfiles");
    const choose = vi.spyOn(client, "selectChromeSessionProfile")
      .mockResolvedValueOnce({ id: "Profile 2", name: "Selected work" })
      .mockResolvedValueOnce({ id: "Profile 2", name: "Renamed work" });
    vi.spyOn(client, "importChromeSession").mockRejectedValue(new Error("Chrome's cookie database could not be opened read-only"));
    render(<ChromeSessionImportDialog connection={connection} onImported={async () => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default"));
    expect(screen.queryByRole("button", { name: "Choose Chrome profile folder" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    await userEvent.click(screen.getByRole("button", { name: "Choose Chrome profile folder" }));
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Profile 2"));
    expect(screen.queryByRole("button", { name: "Choose Chrome profile folder" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    await userEvent.click(screen.getByRole("button", { name: "Choose Chrome profile folder" }));
    expect(screen.getByRole("option", { name: "Renamed work" })).toHaveValue("Profile 2");
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(choose).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledOnce();
  });

  it("does not report a late import result to a dialog that has unmounted", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    let resolve!: (value: { connection: Connection; importedCookies: number }) => void;
    vi.spyOn(client, "importChromeSession").mockImplementation(() => new Promise(done => { resolve = done; }));
    const imported = vi.fn(async () => {});
    const view = render(<ChromeSessionImportDialog connection={connection} onImported={imported} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default"));
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    view.unmount();
    await act(async () => resolve({ connection, importedCookies: 2 }));
    expect(imported).not.toHaveBeenCalled();
  });

  it("adds a GitLab connection and imports without an OAuth client ID or starting OAuth", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    const save = vi.spyOn(client, "saveReviewConnection");
    const start = vi.spyOn(client, "startOAuth");
    const importLogin = vi.spyOn(client, "importChromeSession");
    const saved = vi.fn(async () => {});
    render(<ConnectionDialog onSaved={saved} onClose={() => {}} />);
    await userEvent.clear(screen.getByLabelText("Site URL"));
    await userEvent.type(screen.getByLabelText("Site URL"), connection.baseUrl);
    await userEvent.type(screen.getByLabelText("OAuth client ID"), "unsubmitted-public-client");
    await userEvent.click(await screen.findByRole("radio", { name: "Import from Chrome" }));
    expect(screen.queryByLabelText("OAuth client ID")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in with GitLab" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue with Chrome" }));
    await waitFor(() => expect(screen.getByLabelText("Chrome profile")).toHaveValue("Default"));
    expect(save).not.toHaveBeenCalled();
    expect(importLogin).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ forge: "gitlab", baseUrl: connection.baseUrl, oauthClientId: undefined }));
    expect(save.mock.calls[0][0]).not.toHaveProperty("useWebSession");
    expect(save.mock.calls[0][0]).not.toHaveProperty("token");
    expect(importLogin).toHaveBeenCalledWith("gitlab-1", "Default", undefined);
    await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: "gitlab-1", authState: "ready" })));
    expect(start).not.toHaveBeenCalled();
  });

  it("preserves an existing OAuth connection when importing its website login", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    const oauth = { ...connection, authMethod: "oauth", hasToken: true, oauthClientId: "existing-public-client" };
    client.gitlabConnections = [oauth];
    const start = vi.spyOn(client, "startOAuth");
    const save = vi.spyOn(client, "saveReviewConnection");
    const saved = vi.fn(async () => {});
    render(<ConnectionDialog existing={oauth} onSaved={saved} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole("radio", { name: "Import from Chrome" }));
    await userEvent.click(screen.getByRole("button", { name: "Continue with Chrome" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Import login" }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: oauth.id, authMethod: "oauth", hasToken: true, oauthClientId: oauth.oauthClientId })));
    expect(save.mock.calls[0][0]).not.toHaveProperty("useWebSession");
    expect(save.mock.calls[0][0].oauthClientId).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it("keeps the draft editable after cancelling Chrome profile selection", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = accessRequiredProfiles;
    const choose = vi.spyOn(client, "selectChromeSessionProfile").mockResolvedValue(null);
    const save = vi.spyOn(client, "saveReviewConnection");
    const importLogin = vi.spyOn(client, "importChromeSession");
    const close = vi.fn();
    const user = userEvent.setup();
    render(<ConnectionDialog onSaved={async () => {}} onClose={close} />);
    await user.clear(screen.getByLabelText("Site URL"));
    await user.type(screen.getByLabelText("Site URL"), connection.baseUrl);
    await user.click(await screen.findByRole("radio", { name: "Import from Chrome" }));
    await user.click(screen.getByRole("button", { name: "Continue with Chrome" }));
    await waitFor(() => expect(choose).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(close).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(importLogin).not.toHaveBeenCalled();
    expect(client.gitlabConnections).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Add connection" })).toBeVisible();
    expect(screen.getByLabelText("Service")).toBeEnabled();
    expect(screen.getByLabelText("Site URL")).toHaveValue(connection.baseUrl);
    expect(screen.getByRole("radio", { name: "Import from Chrome" })).toBeChecked();

    const updatedSite = "https://other-gitlab.example.test";
    await user.clear(screen.getByLabelText("Site URL"));
    await user.type(screen.getByLabelText("Site URL"), updatedSite);
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Updated GitLab");
    client.chromeProfiles = profiles;
    await user.click(screen.getByRole("button", { name: "Continue with Chrome" }));
    expect(screen.getByText(updatedSite)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Import login" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Import login" }));

    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: updatedSite, displayName: "Updated GitLab" }));
    expect(importLogin).toHaveBeenCalledWith("gitlab-1", "Default", undefined);
    expect(client.gitlabConnections).toHaveLength(1);
  });

  it("keeps the import entry hidden for GitHub and unsupported platforms", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    render(<ConnectionDialog onSaved={async () => {}} onClose={() => {}} />);
    await screen.findByRole("group", { name: "Sign-in method" });
    await userEvent.selectOptions(screen.getByLabelText("Service"), "github");
    expect(screen.queryByRole("group", { name: "Sign-in method" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("OAuth client ID")).toBeVisible();
    expect(screen.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
    client.chromeProfiles = { supported: false, profiles: [] };
    await userEvent.selectOptions(screen.getByLabelText("Service"), "gitlab");
    await act(async () => {});
    expect(screen.queryByRole("group", { name: "Sign-in method" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("OAuth client ID")).toBeVisible();
  });

  it("keeps the connection entry available despite a profile discovery failure and reads profiles only after the user opens it", async () => {
    const client = new FakeReviewClient();
    client.chromeProfiles = profiles;
    const list = vi.spyOn(client, "chromeSessionProfiles").mockRejectedValue(new Error("Chrome profiles could not be read"));
    const start = vi.spyOn(client, "startOAuth");
    const importLogin = vi.spyOn(client, "importChromeSession");
    render(<ConnectionDialog onSaved={async () => {}} onClose={() => {}} />);
    const entry = await screen.findByRole("radio", { name: "Import from Chrome" });
    expect(list).not.toHaveBeenCalled();
    await userEvent.click(entry);
    await userEvent.click(screen.getByRole("button", { name: "Continue with Chrome" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read Chrome profiles. Choose a profile folder to continue.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Chrome profiles could not be read");
    expect(list).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Import login" })).toBeDisabled();
    expect(start).not.toHaveBeenCalled();
    expect(importLogin).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("radio", { name: "Import from Chrome" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Continue with Chrome" })).toBeVisible();
  });
});

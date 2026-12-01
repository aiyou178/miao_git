import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import { ConnectionDialog } from "../../features/review/ConnectionDialog";
it("uses a public OAuth client ID and completes GitHub sign-in without collecting a token", async () => {
  const client = new FakeReviewClient();
  const start = vi.spyOn(client, "startOAuth");
  const save = vi.spyOn(client, "saveReviewConnection");
  const saved = vi.fn(async () => {});
  render(<ConnectionDialog onSaved={saved} onClose={() => {}} />);
  await userEvent.selectOptions(screen.getByLabelText("Service"), "github");
  await userEvent.type(
    screen.getByLabelText("OAuth client ID"),
    "public-client",
  );
  expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Sign-in method" })).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitHub" }),
  );
  expect(await screen.findByLabelText("Authorization code")).toHaveTextContent(
    "CODE-1234",
  );
  await waitFor(() => expect(saved).toHaveBeenCalled(), { timeout: 2000 });
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      forge: "github",
      baseUrl: "https://github.com",
      oauthClientId: "public-client",
    }),
  );
  expect(start).toHaveBeenCalledOnce();
});
it("cancels an outstanding OAuth request when the dialog closes", async () => {
  const client = new FakeReviewClient();
  client.chromeProfiles = { supported: true, profiles: [{ id: "Default", name: "Default" }] };
  client.oauthState = "waiting";
  const cancel = vi.spyOn(client, "cancelOAuth");
  const close = vi.fn();
  render(<ConnectionDialog onSaved={async () => {}} onClose={close} />);
  await userEvent.type(screen.getByLabelText("OAuth client ID"), "client");
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitLab" }),
  );
  await screen.findByLabelText("Authorization code");
  expect(screen.getByRole("radio", { name: "OAuth" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "Import from Chrome" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledWith("oauth-flow");
  expect(close).toHaveBeenCalledOnce();
});

it("keeps OAuth selected by default and restores the typed client ID when switching back from Chrome", async () => {
  const client = new FakeReviewClient();
  client.chromeProfiles = { supported: true, profiles: [{ id: "Default", name: "Default" }] };
  client.oauthState = "waiting";
  const save = vi.spyOn(client, "saveReviewConnection");
  const start = vi.spyOn(client, "startOAuth");
  const list = vi.spyOn(client, "chromeSessionProfiles");
  render(<ConnectionDialog onSaved={async () => {}} onClose={() => {}} />);
  const oauth = await screen.findByRole("radio", { name: "OAuth" });
  expect(oauth).toBeChecked();
  expect(screen.getByRole("group", { name: "Sign-in method" }).tagName).toBe("FIELDSET");
  await userEvent.type(screen.getByLabelText("OAuth client ID"), "public-client-draft");
  await userEvent.click(screen.getByRole("radio", { name: "Import from Chrome" }));
  expect(screen.queryByLabelText("OAuth client ID")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sign in with GitLab" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue with Chrome" })).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  await userEvent.click(oauth);
  expect(screen.getByLabelText("OAuth client ID")).toHaveValue("public-client-draft");
  expect(screen.queryByRole("button", { name: "Continue with Chrome" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Sign in with GitLab" }));
  await screen.findByLabelText("Authorization code");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ oauthClientId: "public-client-draft" }));
  expect(start).toHaveBeenCalledOnce();
});

it("submits the Chrome route with Enter and never saves an unselected OAuth client ID", async () => {
  const client = new FakeReviewClient();
  client.chromeProfiles = { supported: true, profiles: [{ id: "Default", name: "Default" }] };
  const save = vi.spyOn(client, "saveReviewConnection");
  const start = vi.spyOn(client, "startOAuth");
  const importLogin = vi.spyOn(client, "importChromeSession");
  render(<ConnectionDialog onSaved={async () => {}} onClose={() => {}} />);
  await screen.findByRole("radio", { name: "Import from Chrome" });
  await userEvent.type(screen.getByLabelText("OAuth client ID"), "do-not-save-in-chrome-mode");
  await userEvent.click(screen.getByRole("radio", { name: "Import from Chrome" }));
  await userEvent.click(screen.getByLabelText("Name"));
  await userEvent.keyboard("{Enter}");
  await screen.findByRole("dialog", { name: "Import Chrome login" });
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0].oauthClientId).toBeUndefined();
  expect(start).not.toHaveBeenCalled();
  expect(importLogin).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("radio", { name: "Import from Chrome" })).toBeChecked();
  await userEvent.click(screen.getByRole("radio", { name: "OAuth" }));
  expect(screen.getByLabelText("OAuth client ID")).toHaveValue("do-not-save-in-chrome-mode");
});

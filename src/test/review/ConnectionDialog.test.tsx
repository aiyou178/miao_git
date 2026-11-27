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
  client.oauthState = "waiting";
  const cancel = vi.spyOn(client, "cancelOAuth");
  const close = vi.fn();
  render(<ConnectionDialog onSaved={async () => {}} onClose={close} />);
  await userEvent.type(screen.getByLabelText("OAuth client ID"), "client");
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitLab" }),
  );
  await screen.findByLabelText("Authorization code");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledWith("oauth-flow");
  expect(close).toHaveBeenCalledOnce();
});

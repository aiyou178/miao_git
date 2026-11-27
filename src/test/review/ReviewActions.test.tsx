import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import { githubRequest } from "../fixtures/github";
import { GitHubReviewActions } from "../../features/review/ReviewActions";
it("submits request changes with the displayed head and retains the summary after a rejected submission", async () => {
  const client = new FakeReviewClient();
  const submit = vi
    .spyOn(client, "submitReview")
    .mockRejectedValue(new Error("PR changed"));
  render(
    <GitHubReviewActions
      detail={githubRequest}
      onOperate={async () => githubRequest}
      onRefresh={() => {}}
    />,
  );
  await userEvent.type(
    screen.getByLabelText("Review summary"),
    "Please adjust",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Request changes" }),
  );
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Review summary")).toHaveValue("Please adjust");
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "REQUEST_CHANGES",
      expectedHeadSha: githubRequest.sha,
      projectId: "owner/repo",
    }),
  );
});
it("limits merge choices to repository settings and leaves branch deletion unchecked", async () => {
  new FakeReviewClient();
  const operate = vi.fn(async () => githubRequest);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(
    <GitHubReviewActions
      detail={githubRequest}
      onOperate={operate}
      onRefresh={() => {}}
    />,
  );
  expect(screen.getByLabelText("Delete source branch")).not.toBeChecked();
  expect(screen.getByRole("combobox", { name: "Merge method" })).toHaveValue(
    "squash",
  );
  expect(
    screen.queryByRole("option", { name: "merge" }),
  ).not.toBeInTheDocument();
  await userEvent.selectOptions(
    screen.getByLabelText("Merge method"),
    "rebase",
  );
  await userEvent.click(screen.getByRole("button", { name: "Merge PR" }));
  await waitFor(() =>
    expect(operate).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedHeadSha: githubRequest.sha,
        mergeMethod: "rebase",
        removeSourceBranch: false,
      }),
    ),
  );
});

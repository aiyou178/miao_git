import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import { githubConnection, githubRequest } from "../fixtures/github";
import { ReviewPanel } from "../../features/review/ReviewPanel";
it("reuses the review workspace without requesting GitLab-only metadata or showing unsupported actions", async () => {
  const client = new FakeReviewClient();
  client.gitlabConnections = [structuredClone(githubConnection)];
  client.gitlabMergeRequests = [structuredClone(githubRequest)];
  vi.spyOn(client, "listReviewPipelines").mockResolvedValue({
    items: [
      {
        id: "1",
        iid: "1",
        projectId: "owner/repo",
        sha: "a".repeat(40),
        ref: "topic",
        status: "success",
        source: "CI",
        webUrl: "https://github.com/owner/repo/actions/runs/1",
      },
    ],
    pageInfo: { page: 1, perPage: 50, nextPage: null, previousPage: null },
  });
  const list = vi.spyOn(client, "listReviewMergeRequestPage");
  const time = vi.spyOn(client, "getReviewMergeRequestTimeStats");
  const trains = vi.spyOn(client, "listReviewMergeTrains");
  const todo = vi.spyOn(client, "getReviewTodoState");
  render(<ReviewPanel />);
  await screen.findByRole("heading", { name: "Update guide" });
  expect(
    await screen.findByRole("button", { name: "Submit review" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Add to merge train" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Attach" }),
  ).not.toBeInTheDocument();
  expect(list.mock.calls).toEqual([
    ["github", expect.objectContaining({
      scope: "all",
      perPage: 50,
      statuses: ["opened", "draft"],
    })],
  ]);
  expect(time).not.toHaveBeenCalled();
  expect(trains).not.toHaveBeenCalled();
  expect(todo).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
  await screen.findByRole("button", { name: "Artifacts" });
  expect(
    screen.queryByRole("button", { name: "Run pipeline" }),
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(list.mock.calls[1]).toEqual([
    "github",
    expect.objectContaining({ scope: "all", perPage: 50 }),
  ]);
});

it("sends the selected GitHub statuses when refreshing the first page", async () => {
  const client = new FakeReviewClient();
  client.gitlabConnections = [structuredClone(githubConnection)];
  client.gitlabMergeRequests = [structuredClone(githubRequest)];
  const list = vi.spyOn(client, "listReviewMergeRequestPage");
  render(<ReviewPanel />);
  await screen.findByRole("heading", { name: "Update guide" });

  await userEvent.click(screen.getByLabelText("Filter merge requests"));
  await userEvent.click(screen.getByRole("checkbox", { name: "Draft" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Merged" }));
  await waitFor(() => expect(list).toHaveBeenLastCalledWith(
    "github",
    expect.objectContaining({ statuses: ["opened", "merged"], page: 1 }),
  ));
});

import { render, screen } from "@testing-library/react";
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
  expect(list).toHaveBeenCalledWith(
    "github",
    expect.objectContaining({ scope: "all" }),
  );
  expect(time).not.toHaveBeenCalled();
  expect(trains).not.toHaveBeenCalled();
  expect(todo).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("tab", { name: "Pipelines" }));
  await screen.findByRole("button", { name: "Artifacts" });
  expect(
    screen.queryByRole("button", { name: "Run pipeline" }),
  ).not.toBeInTheDocument();
});

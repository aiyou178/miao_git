import { githubRequest } from "../fixtures/github";
import type { WebsiteReview } from "../../features/review/types";
import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

vi.mock("../../features/review/ReviewPanel", async importOriginal => ({
  ...await importOriginal<typeof import("../../features/review/ReviewPanel")>(),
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
});

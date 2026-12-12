import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebsitePatch } from "../../features/review/WebsitePatch";
import type { WebsiteReview } from "../../features/review/types";
import { githubRequest } from "../fixtures/github";
import { FakeReviewClient } from "../support/fakeReviewClient";

const review: WebsiteReview = {
  history:["web:current"],links:null,detail:{...githubRequest,connectionId:"site",projectId:"github.com/owner/repo",iid:"4"},
  diff:{source:"github_website",completeness:"complete",commentable:true,refs:{baseSha:"a".repeat(40),startSha:"",headSha:"b".repeat(40)},selection:{mode:"target",versionId:"web:current"},files:[{
    oldPath:"guide.md",newPath:"guide.md",changeKind:"modified",binary:false,tooLarge:false,patch:"@@ -1,2 +1,3 @@\n-old\n+new\n+second\n context\n",additions:2,deletions:1,
  }]},
};
afterEach(()=>localStorage.clear());
function setup(source = structuredClone(review)) {
  const client = new FakeReviewClient();
  const nativeComment = vi.spyOn(client,"createReviewComment");
  const resource = vi.spyOn(client,"websiteResource");
  const website = vi.fn();
  HTMLElement.prototype.scrollIntoView ??= ()=>{};
  render(<WebsitePatch review={source} pageId="main" onExit={()=>{}} onWebsite={website}/>);
  return {client,resource,nativeComment,website};
}
describe("GitHub website comments",()=>{
  it("reads preceding context from the originating website snapshot", async () => {
    const source = structuredClone(review);
    source.diff.files[0].patch = "@@ -3 +3 @@\n-old\n+new";
    const {client, resource} = setup(source);
    const native = vi.spyOn(client, "getReviewDiffFileContext");
    resource.mockResolvedValue({ oldStart: 1, newStart: 1, totalLines: 3, lines: ["first", "second"] });
    fireEvent.click(await screen.findByRole("button", {name: "Show 20 lines before this hunk"}));
    expect((await screen.findAllByText("first"))[0]).toBeVisible();
    expect(resource).toHaveBeenCalledWith({connectionId:"site", pageId:"main", version:"web:current"},
      "context_page", {path:"guide.md", gap:{direction:"before", oldStart:1, newStart:1, length:2}});
    expect(native).not.toHaveBeenCalled();
  });
  it("keeps inactive tab diffs from consuming the active tab's keyboard shortcuts", async () => {
    const client = new FakeReviewClient();
    const resource = vi.spyOn(client, "websiteResource");
    const exit = vi.fn();
    const source = structuredClone(review);
    const view = render(<WebsitePatch active={false} review={source} pageId="main" onExit={exit} onWebsite={()=>{}} />);
    await screen.findByRole("button", { name: "Find in diff" });
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    fireEvent.keyDown(window, { key: "r", metaKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("search", { name: "Find in diff" })).not.toBeInTheDocument();
    expect(exit).not.toHaveBeenCalled();
    expect(resource).not.toHaveBeenCalled();
    view.rerender(<WebsitePatch active review={source} pageId="main" onExit={exit} onWebsite={()=>{}} />);
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(screen.getByRole("search", { name: "Find in diff" })).toBeVisible();
  });
  it("opens the snapshot's changed file in a new website tab without native authorization", async () => {
    const source = structuredClone(review);
    source.links = { old: `https://github.com/owner/repo/blob/${source.diff.refs.baseSha}/`,
      new: `https://github.com/owner/repo/blob/${source.diff.refs.headSha}/` };
    const { client, website } = setup(source);
    const links = vi.spyOn(client, "getFileLinks");
    fireEvent.click(await screen.findByRole("button", { name: "View file guide.md" }));
    await waitFor(() => expect(website).toHaveBeenCalledWith(`${source.links!.new}guide.md`, true));
    expect(links).not.toHaveBeenCalled();
  });
  it("folds viewed website files and invalidates flags when the snapshot changes", async () => {
    const { resource } = setup();
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Mark viewed" }));
    await screen.findByRole("button", { name: "Viewed locally" });
    expect(screen.getByRole("button", { name: "Expand diff for guide.md" })).toBeVisible();
    resource.mockResolvedValue(structuredClone(review) as never);
    fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh diff" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Viewed locally" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Expand diff for guide.md" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Expand all files" }));
    expect(screen.getByRole("button", { name: "Collapse diff for guide.md" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Collapse all files" }));
    expect(screen.getByRole("button", { name: "Expand diff for guide.md" })).toBeVisible();
    const fresh = structuredClone(review);
    fresh.diff.refs.headSha = "c".repeat(40);
    fresh.diff.selection.versionId = "web:new";
    fresh.history.unshift("web:new");
    resource.mockResolvedValue(fresh as never);
    fireEvent.click(screen.getByRole("button", { name: "Refresh diff" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark viewed" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Viewed locally" })).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse diff for guide.md" })).toBeVisible();
  });
  it("writes a multiline comment using the website snapshot and displays the saved thread",async()=>{
    const {resource,nativeComment}=setup();
    resource.mockResolvedValue({id:"website:thread",individualNote:false,notes:[{id:"website:note",body:"Needs an example",author:{username:"reviewer"},position:{old_path:"guide.md",new_path:"guide.md",new_line:2}}]} as never);
    fireEvent.click(await screen.findByRole("button",{name:"Comment on new line 1"}));
    fireEvent.click(screen.getByRole("button",{name:"Comment on new line 2"}),{shiftKey:true});
    fireEvent.change(screen.getByLabelText("Inline comment"),{target:{value:"Needs an example"}});
    fireEvent.click(screen.getByRole("button",{name:"Add comment now"}));
    await waitFor(()=>expect(resource).toHaveBeenCalledWith({connectionId:"site",pageId:"main",version:"web:current"},"comment",{input:expect.objectContaining({path:"guide.md",side:"new",start:1,end:2,body:"Needs an example",draft:false,requestId:expect.stringMatching(/^[0-9a-f-]{36}$/)})}));
    expect(await screen.findByRole("region",{name:"Discussion on new line 2"})).toHaveTextContent("Needs an example");
    expect(screen.queryByLabelText("Inline comment")).not.toBeInTheDocument();
    expect(nativeComment).not.toHaveBeenCalled();
  });
  it("preserves a rejected comment and its delivery identifier for an explicit retry",async()=>{
    const {resource}=setup();resource.mockRejectedValue(Error("PR changed; refresh before commenting"));
    fireEvent.click(await screen.findByRole("button",{name:"Comment on old line 1"}));
    fireEvent.change(screen.getByLabelText("Inline comment"),{target:{value:"Keep this draft"}});
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("PR changed");
    expect(screen.getByLabelText("Inline comment")).toHaveValue("Keep this draft");
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    await waitFor(()=>expect(resource).toHaveBeenCalledTimes(2));
    expect(resource.mock.calls[1]).toEqual(resource.mock.calls[0]);
  });
  it("allows selecting and commenting in unified mode without native OAuth",async()=>{
    const {resource}=setup();resource.mockRejectedValue(Error("Fixture rejection"));
    fireEvent.change(screen.getByLabelText("Diff view mode"),{target:{value:"unified"}});
    fireEvent.click(await screen.findByRole("button",{name:"Comment on new line 2"}));
    fireEvent.change(screen.getByLabelText("Inline comment"),{target:{value:"Unified draft"}});
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    await waitFor(()=>expect(resource).toHaveBeenCalledWith(expect.anything(),"comment",{input:expect.objectContaining({start:2,end:2,draft:true,body:"Unified draft"})}));
  });
  it("keeps the draft when moving from source to rendered Markdown",async()=>{
    const {resource,client}=setup();
    resource.mockImplementation(async(_snapshot,kind)=>{
      if(kind==="markdown")return structuredClone(client.gitlabMarkdownDiff) as never;
      throw Error("Fixture comment rejected");
    });
    fireEvent.click(await screen.findByRole("button",{name:"Comment on new line 1"}));
    fireEvent.change(screen.getByLabelText("Inline comment"),{target:{value:"Markdown draft"}});
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("Fixture comment rejected");
    fireEvent.click(screen.getByRole("button",{name:"Rendered markdown"}));
    expect(await screen.findByRole("heading",{name:"Guide"})).toBeVisible();
    expect(screen.getByLabelText("Inline comment")).toHaveValue("Markdown draft");
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    await waitFor(()=>expect(resource).toHaveBeenCalledWith(expect.anything(),"comment",{input:expect.objectContaining({path:"guide.md",side:"new",start:1,end:1,body:"Markdown draft"})}));
    await waitFor(()=>expect(resource.mock.calls.filter(call=>call[1]==="comment")).toHaveLength(2));
    const calls=resource.mock.calls.filter(call=>call[1]==="comment");
    expect(calls[1]).toEqual(calls[0]);
  });
  it("shows a saved comment beside its line in unified mode",async()=>{
    const {resource}=setup();
    resource.mockResolvedValue({id:"website:unified",individualNote:false,notes:[{id:"website:note",body:"Saved unified comment",author:{username:"reviewer"},position:{old_path:"guide.md",new_path:"guide.md",new_line:2}}]} as never);
    fireEvent.change(screen.getByLabelText("Diff view mode"),{target:{value:"unified"}});
    fireEvent.click(await screen.findByRole("button",{name:"Comment on new line 2"}));
    fireEvent.change(screen.getByLabelText("Inline comment"),{target:{value:"Saved unified comment"}});
    fireEvent.click(screen.getByRole("button",{name:"Add to review"}));
    expect(await screen.findByRole("region",{name:"Discussion on new line 2"})).toHaveTextContent("Saved unified comment");
  });
  it("keeps historical snapshots read-only",async()=>{
    const source=structuredClone(review);source.history.unshift("web:newer");source.diff.commentable=false;
    const {resource}=setup(source);
    expect(await screen.findByText("Historical comparison · comments disabled")).toBeVisible();
    expect(screen.queryByRole("button",{name:"Add comment now"})).not.toBeInTheDocument();
    expect(resource).not.toHaveBeenCalled();
  });
});

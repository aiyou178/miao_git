import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(resolve("src-tauri/src/gitlab/webview/github_comment.js"),"utf8");
const expected = "https://github.com/owner/repo/pull/4/changes";
const AsyncFunction = Object.getPrototypeOf(async()=>{}).constructor;
async function run({pending=null,payload={submitBatch:false,text:"literal <script> and __COMMENT_PAYLOAD__"},status=200,reject=false,url=expected,nonce=true}:{pending?:unknown;payload?:Record<string,unknown>;status?:number;reject?:boolean;url?:string;nonce?:boolean}={}) {
  const doc = new DOMParser().parseFromString(`<html><head><meta name="user-login" content="fixture-user">${nonce?'<meta name="fetch-nonce" content="fixture-nonce">':''}<meta name="release" content="fixture-release"></head><body></body></html>`,"text/html");
  const data=doc.createElement("script");data.setAttribute("data-target","react-app.embeddedData");data.textContent=JSON.stringify({payload:{viewerPendingReview:pending}});doc.body.append(data);
  const fetch=vi.fn().mockImplementation(async()=>{
    if(reject)throw Error("network");
    return {ok:status===200,status,json:async()=>({thread:{id:123},comment:{databaseId:456,author:{login:"reviewer"},createdAt:"2026-11-27T00:00:00Z"},token:"must-not-leave-WebKit"})};
  });
  const win:{top?:unknown}={};win.top=win;
  const fn=new AsyncFunction("window","location","document","expected","payload","fetch",script);
  const result=JSON.parse(await fn(win,new URL(url),doc,expected,payload,fetch));
  return {fetch,result};
}
describe("GitHub website comment transport",()=>{
  it("uses a fixed same-origin endpoint and keeps website credentials and responses out of the native result",async()=>{
    const {fetch,result}=await run();
    expect(fetch).toHaveBeenCalledOnce();
    const [url,request]=fetch.mock.calls[0];
    expect(url).toBe("/owner/repo/pull/4/page_data/create_review_comment");
    expect(request).toMatchObject({method:"POST",credentials:"same-origin",mode:"same-origin",redirect:"error",headers:{"X-Fetch-Nonce":"fixture-nonce","GitHub-Verified-Fetch":"true","GitHub-Is-React":"true"}});
    expect(JSON.parse(request.body).text).toBe("literal <script> and __COMMENT_PAYLOAD__");
    expect(result).toEqual({ok:true,threadId:"123",comment:{id:"456",login:"reviewer",createdAt:"2026-11-27T00:00:00Z"}});
    expect(JSON.stringify(result)).not.toContain("fixture-nonce");
    expect(JSON.stringify(result)).not.toContain("must-not-leave-WebKit");
  });
  it("does not submit an existing pending review as a side effect of a single comment",async()=>{
    const {fetch,result}=await run({pending:{id:"existing",comments:[{}]},payload:{submitBatch:true}});
    expect(result).toMatchObject({ok:false,rejected:true});expect(fetch).not.toHaveBeenCalled();
    const immediate=await run({payload:{submitBatch:true}});expect(immediate.result.ok).toBe(true);
  });
  it.each([{url:"https://github.com/other/repo/pull/4/changes"},{url:"https://github.com.evil.test/owner/repo/pull/4/changes"},{nonce:false}])("rejects a navigated or unauthenticated tab (%j)",async options=>{
    const {fetch,result}=await run(options);expect(result).toMatchObject({ok:false,rejected:true});expect(fetch).not.toHaveBeenCalled();
  });
  it("distinguishes a definite rejection from uncertain delivery and never retries a write",async()=>{
    for(const [options,rejected] of [[{status:422},true],[{status:500},false],[{reject:true},false]] as const){
      const {fetch,result}=await run(options);expect(fetch).toHaveBeenCalledOnce();expect(result).toMatchObject({ok:false,rejected});
    }
  });
});

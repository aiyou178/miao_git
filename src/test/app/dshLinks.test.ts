import { describe, expect, it, vi } from "vitest";
import { liveSites, routeToTab } from "../../app/dshLinks";

describe("MiaoGit desktop handoff", () => {
  it("never evicts a tab, interrupts an address edit or expands the live origin scope", () => {
    const pages = Array.from({length:32}, (_,i) => ({id:String(i),url:"https://git.test/repo/"+i}));
    const options = { pages, select:vi.fn(),create:vi.fn(),activate:vi.fn(),busy:false,enabled:true };
    expect(liveSites([...pages,{id:"cb",url:"https://auth.test/users/sign_in"}])).toEqual(["https://git.test"]);
    for (const url of ["https://git.test/new","https://git.test:4040/repo/1","https://git.test.evil.test/repo/1"]) {
      expect(routeToTab(url,options)).toBe(false);
    }
    expect(routeToTab(pages[0].url,{...options,busy:true})).toBe(false);
    expect(routeToTab(pages[0].url,{...options,enabled:false})).toBe(false);
    expect(options.activate).not.toHaveBeenCalled();
    expect(routeToTab(pages[0].url,options)).toBe(true);
    expect(options.select).toHaveBeenCalledWith("0");
    expect(options.create).not.toHaveBeenCalled();
  });
});

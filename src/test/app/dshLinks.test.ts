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

  it("matches canonical homepages and excludes auth paths, backslashes and secrets", () => {
    const pages = [
      { id: "home", url: "https://git.test" },
      { id: "search", url: "https://search.test/issues?q=hello world" },
      { id: "oauth", url: "https://auth.test/oauth2/authorize" },
      { id: "saml", url: "https://saml.test/saml/callback" },
      { id: "logout", url: "https://out.test/logout" },
      { id: "escaped", url: "https://esc.test/a%5Clogin" },
      { id: "apikey", url: "https://key.test/repo?api_key=1" },
      { id: "hashSecret", url: "https://hash.test/repo#x?private_token=1" },
    ];
    expect(liveSites(pages)).toEqual(["https://git.test", "https://search.test"]);
    expect(liveSites(pages)).toEqual(["https://git.test", "https://search.test"]);

    const options = {
      pages,
      select: vi.fn(),
      create: vi.fn(),
      activate: vi.fn(),
      busy: false,
      enabled: true,
    };
    expect(routeToTab("https://git.test/", options)).toBe(true);
    expect(options.select).toHaveBeenCalledWith("home");
    expect(options.create).not.toHaveBeenCalled();
    for (const blocked of [
      "https://git.test/oauth2/authorize",
      "https://git.test/saml/callback",
      "https://git.test/a%5Clogin",
      "https://git.test/logout",
      "https://git.test/?api_key=1",
      "https://git.test/#a?private_token=1",
    ]) {
      expect(routeToTab(blocked, options)).toBe(false);
    }
  });
});

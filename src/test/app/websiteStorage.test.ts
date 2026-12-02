// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it } from "vitest";

// Keep JSDOM's real Storage implementation, separate from the shell test mock.
type TestPage = { window: Window & typeof globalThis };
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: { url: string; runScripts: string }) => TestPage;
};
const source = readFileSync("src-tauri/src/storage/web_storage.js", "utf8");
const pages: InstanceType<typeof JSDOM>[] = [];
const cacheKey = "gl-snowplow-pseudonymized-urls";
function page(before?: (window: Window) => void) {
  const dom = new JSDOM("", { url: "https://gitlab.example.test/project", runScripts: "outside-only" });
  pages.push(dom);
  const window = dom.window;
  let time = Date.now();
  Object.defineProperty(window.performance, "now", { value: () => time });
  window.Date.now = () => time;
  before?.(window as unknown as Window);
  const original = window.Storage.prototype.setItem;
  let writes = 0;
  window.Storage.prototype.setItem = function (...args: [string, string]) { writes++; return original.apply(this, args); };
  window.eval(source.replace("__MIAOGIT_STORAGE_PAUSED__", "false"));
  return {
    window, storage: window.localStorage, writes: () => writes,
    advance: (ms: number) => { time += ms; },
    pause: (value: boolean) => window.eval(`window.__miaogitStorageBudget.pause(${value})`),
  };
}
function entry(url: string, timestamp: number) {
  return { url: "/masked", referrer: "", originalUrl: url, timestamp };
}
afterEach(() => pages.splice(0).forEach(page => page.window.close()));

it("compacts the legacy multi-megabyte telemetry value while preserving other site data", () => {
  const now = Date.now();
  const test = page(window => {
    window.localStorage.setItem(cacheKey, JSON.stringify(Array.from({ length: 12000 }, (_, i) => entry(`https://gitlab.example.test/project/${i % 8}`, now))));
    window.localStorage.setItem("draft-comment", "Do not lose this draft");
    window.localStorage.setItem("session-marker", "synthetic-state");
    window.document.cookie = "signed_in=synthetic; Secure";
  });
  expect(JSON.parse(test.storage.getItem(cacheKey)!)).toHaveLength(8);
  expect(test.storage.getItem(cacheKey)!.length * 2).toBeLessThanOrEqual(64 * 1024);
  expect(test.storage.getItem("draft-comment")).toBe("Do not lose this draft");
  expect(test.storage.getItem("session-marker")).toBe("synthetic-state");
  expect(test.window.document.cookie).toContain("signed_in=synthetic");
  expect(test.writes()).toBe(1);
});

it("bounds repeated telemetry writes over hours and caps unique URLs", () => {
  const test = page();
  for (let i = 0; i < 10000; i++) {
    const previous = JSON.parse(test.storage.getItem(cacheKey) ?? "[]");
    test.storage.setItem(cacheKey, JSON.stringify([entry("https://gitlab.example.test/project", test.window.Date.now()), ...previous]));
    test.advance(2000);
  }
  expect(JSON.parse(test.storage.getItem(cacheKey)!)).toHaveLength(1);
  expect(test.writes()).toBeLessThanOrEqual(334);
  for (let i = 0; i < 1000; i++) {
    const previous = JSON.parse(test.storage.getItem(cacheKey)!);
    test.storage.setItem(cacheKey, JSON.stringify([entry(`https://gitlab.example.test/project/${i}`, test.window.Date.now()), ...previous]));
    test.advance(2000);
  }
  expect(JSON.parse(test.storage.getItem(cacheKey)!)).toHaveLength(64);
  expect(test.storage.getItem(cacheKey)!.length * 2).toBeLessThanOrEqual(64 * 1024);
});

it("deduplicates normal writes and enforces atomic quota failures for methods and named properties", () => {
  const test = page();
  for (let i = 0; i < 10000; i++) test.storage.setItem("draft", "keep");
  expect(test.writes()).toBe(1);
  test.storage.named = "property";
  expect(test.storage.getItem("named")).toBe("property");
  test.pause(true);
  expect(() => test.storage.setItem("draft", "replace")).toThrow(/budget/);
  expect(() => { test.storage.named = "replace"; }).toThrow(/budget/);
  expect(() => { delete test.storage.named; }).toThrow(/budget/);
  expect(() => test.storage.clear()).toThrow(/budget/);
  expect(test.storage.getItem("draft")).toBe("keep");
  expect(test.storage.named).toBe("property");
  test.window.sessionStorage.setItem("draft", "independent");
  expect(test.window.sessionStorage.getItem("draft")).toBe("independent");
  test.pause(false);
  test.storage.setItem("draft", "resumed");
  expect(test.storage.getItem("draft")).toBe("resumed");
  expect(Object.keys(test.storage)).toContain("named");
});

it("limits high-frequency writes without turning synchronous calls into deferred writes", () => {
  const test = page();
  let accepted = 0;
  for (let i = 0; i < 3000; i++) {
    try { test.storage.setItem("draft", String(i)); accepted++; }
    catch (error) { expect((error as Error).name).toBe("QuotaExceededError"); }
  }
  expect(accepted).toBe(2048);
  expect(test.storage.getItem("draft")).toBe("2047");
  expect(() => test.storage.setItem("huge", "x".repeat(4 * 1024 * 1024))).toThrow(/budget/);
  expect(test.storage.getItem("huge")).toBeNull();
  test.advance(60000);
  test.storage.setItem("draft", "after refill");
  expect(test.storage.getItem("draft")).toBe("after refill");
});

it("preserves Storage method receivers, extracted methods and prototype getters", () => {
  const test = page();
  test.storage.setItem("draft", "local");
  test.window.sessionStorage.setItem("draft", "session");
  expect(test.storage.getItem.call(test.window.sessionStorage, "draft")).toBe("session");
  expect(test.window.Storage.prototype.getItem.call(test.storage, "draft")).toBe("local");
  expect(test.window.Storage.prototype.key.call(test.storage, 0)).toBe("draft");
  const length = Object.getOwnPropertyDescriptor(test.window.Storage.prototype, "length")!.get!;
  expect(length.call(test.storage)).toBe(1);
  const detached = test.storage.getItem;
  expect(() => detached("draft")).toThrow(test.window.TypeError);
});

it("preserves storage-event identity and construction for local and session storage", () => {
  const test = page();
  const local = new test.window.StorageEvent("storage", { key: "draft", storageArea: test.storage });
  const session = new test.window.StorageEvent("storage", { storageArea: test.window.sessionStorage });
  expect(local.storageArea).toBe(test.storage);
  expect(local).toBeInstanceOf(test.window.StorageEvent);
  expect(local.constructor).toBe(test.window.StorageEvent);
  expect(session.storageArea).toBe(test.window.sessionStorage);
  const legacy = new test.window.StorageEvent("unused");
  legacy.initStorageEvent("storage", false, false, "draft", "", "value", test.window.location.href, test.storage);
  expect(legacy.storageArea).toBe(test.storage);
});

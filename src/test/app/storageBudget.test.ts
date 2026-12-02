import { afterEach, expect, it, vi } from "vitest";
import { URL as NativeURL } from "node:url";
import { emptyTabs, persistTabs, restoreTabs } from "../../app/browserTabs";
import { flushPreferences, schedulePreference, SHELL_STORAGE_BYTES, TAB_STORAGE_BYTES, writePreference } from "../../app/persistence";

afterEach(() => {
  flushPreferences();
  localStorage.clear();
  delete (globalThis as { __miaogitStorageReadOnly?: boolean }).__miaogitStorageReadOnly;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("deduplicates preferences, rejects oversized state atomically and survives storage failures", () => {
  localStorage.clear();
  const set = vi.spyOn(localStorage, "setItem");
  for (let i = 0; i < 10000; i++) writePreference("miaogit.theme", "dark");
  expect(set).toHaveBeenCalledTimes(1);
  expect(writePreference("miaogit.theme", "x".repeat(4096))).toBe(false);
  expect(localStorage.getItem("miaogit.theme")).toBe("dark");
  expect(writePreference("website-draft", "untouched")).toBe(false);
  (globalThis as { __miaogitStorageReadOnly?: boolean }).__miaogitStorageReadOnly = true;
  expect(writePreference("miaogit.theme", "light")).toBe(false);
  expect(localStorage.getItem("miaogit.theme")).toBe("dark");
  delete (globalThis as { __miaogitStorageReadOnly?: boolean }).__miaogitStorageReadOnly;
  set.mockImplementation(() => { throw new Error("quota"); });
  expect(writePreference("miaogit.theme", "light")).toBe(false);
});

it("coalesces scroll writes and flushes the latest position on page hide", () => {
  localStorage.clear();
  vi.useFakeTimers();
  const set = vi.spyOn(localStorage, "setItem");
  for (let i = 0; i < 10000; i++) schedulePreference("miaogit.scroll", String(i));
  expect(set).not.toHaveBeenCalled();
  vi.advanceTimersByTime(250);
  expect(set).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem("miaogit.scroll")).toBe("9999");
  schedulePreference("miaogit.scroll", "10000");
  window.dispatchEvent(new Event("pagehide"));
  expect(localStorage.getItem("miaogit.scroll")).toBe("10000");
});

it("keeps owner/tab state within its aggregate budget through a long navigation history", () => {
  localStorage.clear();
  // Exercise the real URL implementation without JSDOM's per-character DOM
  // wrapper overhead on this deliberately large navigation history.
  vi.stubGlobal("URL", NativeURL);
  for (let owner = 0; owner < 100; owner++) {
    persistTabs(`owner-${owner}`, {
      activePageId: "page-39",
      pages: Array.from({ length: 40 }, (_, i) => ({
        id: `page-${i}`, title: "t".repeat(500),
        initialUrl: `https://example.test/path/${i}?value=${"x".repeat(3800)}`,
      })),
    });
  }
  const text = localStorage.getItem("miaogit.web-pages")!;
  expect(("miaogit.web-pages".length + text.length) * 2).toBeLessThanOrEqual(TAB_STORAGE_BYTES);
  expect(Object.keys(JSON.parse(text)).length).toBeLessThanOrEqual(16);
  expect(restoreTabs("owner-99").pages).toHaveLength(32);
  expect(restoreTabs("owner-99").pages[0].title).toHaveLength(120);
  expect(restoreTabs("owner-99").activePageId).toBe("page-0");
  expect(restoreTabs("owner-0")).toEqual(emptyTabs());
  const set = vi.spyOn(localStorage, "setItem");
  const session = restoreTabs("owner-99");
  for (let i = 0; i < 100; i++) persistTabs("owner-99", session);
  expect(set).not.toHaveBeenCalled();
});

it("enforces the total preference budget without evicting existing values", () => {
  localStorage.clear();
  for (let i = 0; i < 400; i++) writePreference(`miaogit.preference-${i}`, "x".repeat(1900));
  let bytes = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    bytes += (key.length + localStorage.getItem(key)!.length) * 2;
  }
  expect(bytes).toBeLessThanOrEqual(SHELL_STORAGE_BYTES);
  expect(localStorage.getItem("miaogit.preference-0")).toHaveLength(1900);
  expect(localStorage.getItem("miaogit.preference-399")).toBeNull();
});

import { TAB_STORAGE_BYTES, writePreference } from "./persistence";

export interface BrowserTab { id: string; initialUrl?: string; title?: string }
export interface BrowserTabs { pages: BrowserTab[]; activePageId: string }

const key = "miaogit.web-pages";
export const ownerKey = "miaogit.browser-owner";
export const emptyTabs = (): BrowserTabs => ({ pages: [{ id: "main" }], activePageId: "main" });

export function webAddress(value: unknown, base?: string): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > 4096) return;
  try {
    const input = value.trim();
    const url = new URL(base && !/^[a-z][a-z\d+.-]*:/i.test(input) && !input.startsWith("/") ? `https://${input}` : input, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || /^(tauri|ipc|asset)\.localhost\.?$/i.test(url.hostname) || url.hash.startsWith("#__miaogit_")) return;
    return url.href;
  } catch { return; }
}

export function restorableAddress(value?: string) {
  const safe = webAddress(value);
  if (!safe) return;
  const url = new URL(safe);
  if (/\/(?:users\/(?:sign_in|auth)|login|session|oauth\/authorize)\/?$/.test(url.pathname) || ["code", "access_token", "id_token", "refresh_token", "state", "SAMLResponse", "SAMLRequest"].some(key => url.searchParams.has(key)) || /(?:^#|&)(?:access_token|code|id_token|refresh_token)=/i.test(url.hash)) return;
  return safe;
}

function storedTabs(): Record<string, BrowserTabs> {
  try {
    const text = localStorage.getItem(key);
    if (!text || text.length * 2 > TAB_STORAGE_BYTES) return {};
    const stored = JSON.parse(text);
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  }
  catch { return {}; }
}

function normalizedTabs(saved: BrowserTabs | undefined): BrowserTabs {
  if (!Array.isArray(saved?.pages)) return emptyTabs();
  const seen = new Set<string>();
  const pages = saved.pages.slice(0, 32).flatMap(page => {
    if (!page || typeof page.id !== "string" || !/^[a-z\d_-]{1,96}$/i.test(page.id) || seen.has(page.id)) return [];
    seen.add(page.id);
    return [{ id: page.id, initialUrl: restorableAddress(page.initialUrl), title: typeof page.title === "string" ? page.title.slice(0, 120) : undefined }];
  });
  return pages.length ? { pages, activePageId: seen.has(saved.activePageId) ? saved.activePageId : pages[0].id } : emptyTabs();
}

export function restoreTabs(owner: string): BrowserTabs {
  return normalizedTabs(storedTabs()[owner]);
}

export function persistTabs(owner: string, session: BrowserTabs) {
  if (!owner || owner.length > 160 || ["__proto__", "prototype", "constructor"].includes(owner)) return;
  const saved = storedTabs();
  const entries = Object.entries(saved).filter(([id]) => id !== owner && id.length <= 160).slice(-15)
    .map(([id, tabs]) => [id, normalizedTabs(tabs)] as const);
  entries.push([owner, normalizedTabs(session)]);
  let text = JSON.stringify(Object.fromEntries(entries));
  while ((key.length + text.length) * 2 > TAB_STORAGE_BYTES && entries.length > 1) {
    entries.shift();
    text = JSON.stringify(Object.fromEntries(entries));
  }
  writePreference(key, text);
}

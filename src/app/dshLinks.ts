import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { reviewClient } from "../features/review/client";

type Page = { id: string; url: string };
const authPath = /(?:\/|\\)(?:login|logout|oauth2?|auth|sign_in|sign_out|saml|sessions?|callback)(?:\/|\\|$)/i;
const secret = /token|password|secret|^(?:code|state|samlrequest|samlresponse|signature|x-amz-signature|key|ticket|auth|authorization|api_key)$/i;
const blockedHost = /^(?:tauri|ipc|asset)\.localhost\.?$/i;
const MAX_URL_CACHE = 256;
const canonicalCache = new Map<string, { href: string; origin: string } | null>();

function decodeKey(raw: string): string {
  if (raw.indexOf("%") === -1 && raw.indexOf("+") === -1) return raw;
  const spaced = raw.indexOf("+") === -1 ? raw : raw.replaceAll("+", " ");
  if (spaced.indexOf("%") === -1) return spaced;
  try {
    return decodeURIComponent(spaced);
  } catch {
    return new URLSearchParams(raw + "=").keys().next().value ?? spaced;
  }
}

function hasSecretParams(text: string, start: number, splitOnQuery: boolean): boolean {
  const len = text.length;
  let pos = start;
  while (pos < len) {
    let end = len;
    let eq = -1;
    for (let i = pos; i < len; i++) {
      const code = text.charCodeAt(i);
      if (code === 38 || (splitOnQuery && code === 63)) {
        end = i;
        break;
      }
      if (eq === -1 && code === 61) eq = i;
    }
    if (end > pos) {
      const keyEnd = eq === -1 ? end : eq;
      if (keyEnd > pos && secret.test(decodeKey(text.slice(pos, keyEnd)))) return true;
    }
    pos = end + 1;
  }
  return false;
}

function parseSafeDshUrl(value: string): { href: string; origin: string } | null {
  const cached = canonicalCache.get(value);
  if (cached !== undefined) return cached;
  let parsed: { href: string; origin: string } | null = null;
  const trimmed = value.trim();
  const len = trimmed.length;
  if (len >= 8 && len <= 4096) {
    const c0 = trimmed.charCodeAt(0) | 32;
    let authStart = 0;
    if (c0 === 104 && (trimmed.charCodeAt(1) | 32) === 116 &&
        (trimmed.charCodeAt(2) | 32) === 116 && (trimmed.charCodeAt(3) | 32) === 112) {
      const c4 = trimmed.charCodeAt(4);
      if (c4 === 58 && trimmed.charCodeAt(5) === 47 && trimmed.charCodeAt(6) === 47) authStart = 7;
      else if ((c4 | 32) === 115 && trimmed.charCodeAt(5) === 58 &&
          trimmed.charCodeAt(6) === 47 && trimmed.charCodeAt(7) === 47) authStart = 8;
    }
    if (authStart > 0) {
      let ok = true;
      let inAuthority = true;
      for (let i = authStart; i < len; i++) {
        const code = trimmed.charCodeAt(i);
        if (code < 32 || (code >= 127 && code <= 159)) { ok = false; break; }
        if (inAuthority) {
          if (code === 64 || code === 92) { ok = false; break; }
          if (code === 47 || code === 63 || code === 35) inAuthority = false;
        }
      }
      if (ok) {
        try {
          const url = new URL(trimmed);
          const host = url.hostname;
          const pathname = url.pathname;
          const decodedPath = pathname.indexOf("%") === -1 ? pathname : decodeURIComponent(pathname);
          if (!url.username && !url.password && url.href.length <= 4096 && url.origin.length <= 512 &&
              !((host.endsWith("localhost") || host.endsWith("localhost.")) && blockedHost.test(host)) &&
              !authPath.test(decodedPath) &&
              !(url.search.length > 1 && hasSecretParams(url.search, 1, false)) &&
              !(url.hash.length > 1 && (url.hash.startsWith("#__miaogit_") || hasSecretParams(url.hash, 1, true)))) {
            parsed = { href: url.href, origin: url.origin };
          }
        } catch {
          parsed = null;
        }
      }
    }
  }
  if (canonicalCache.size >= MAX_URL_CACHE) {
    canonicalCache.delete(canonicalCache.keys().next().value!);
  }
  canonicalCache.set(value, parsed);
  return parsed;
}

type Options = {
  enabled: boolean;
  busy: boolean;
  pages: Page[];
  select: (id: string) => void;
  create: (url: string) => void;
  activate: () => void;
};

// Only origins of live tabs, never all configured accounts or saved history.
export function liveSites(pages: Page[]) {
  const origins = new Set<string>();
  for (const page of pages) {
    const parsed = parseSafeDshUrl(page.url);
    if (parsed) origins.add(parsed.origin);
  }
  return [...origins].sort();
}

export function routeToTab(url: string, options: Options) {
  if (!options.enabled || options.busy) return false;
  const target = parseSafeDshUrl(url);
  if (!target || target.href !== url) return false;
  let inScope = false;
  let existing: Page | undefined;
  for (const page of options.pages) {
    const parsed = parseSafeDshUrl(page.url);
    if (!parsed) continue;
    if (parsed.origin === target.origin) inScope = true;
    if (!existing && (page.url === url || parsed.href === url)) existing = page;
  }
  if (!inScope) return false;
  if (existing) options.select(existing.id);
  else if (options.pages.length < 32) options.create(url);
  else return false;
  options.activate();
  return true;
}

// Serialise publications, including unmount of one owner before another subscribes.
let publications = Promise.resolve();
function publish(generation: string, origins: string[]) {
  publications = publications.then(() => reviewClient.dshSites(generation, origins))
    .catch(() => { console.warn("MIAOGIT_DSH_SITES_FAILED"); });
}

export function useDshLinks(options: Options) {
  const current = useRef(options);
  const generation = useRef("");
  const published = useRef(false);
  const [listening, setListening] = useState(false);
  useLayoutEffect(() => { current.current = options; });
  const key = useMemo(
    () => options.enabled ? liveSites(options.pages).join("\n") : "",
    [options.enabled, options.pages],
  );
  useLayoutEffect(() => {
    if (!listening) return;
    if (!options.enabled && !published.current) return;
    published.current = true;
    const next = generation.current = crypto.randomUUID();
    publish(next, key ? key.split("\n") : []);
    return () => { generation.current = ""; };
  }, [listening, options.enabled, key]);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let stopped = false;
    let off: (() => void) | undefined;
    const subscription = reviewClient.onDshOpen(request => {
      if (stopped) return;
      // Commit before acknowledging: two rapid clicks must see the same tab/capacity.
      let opened = false;
      if (generation.current && request.generation === generation.current) {
        flushSync(() => { opened = routeToTab(request.url, current.current); });
      }
      void reviewClient.acknowledgeDsh(request.ticket, opened)
        .catch(() => { console.warn("MIAOGIT_DSH_ACK_FAILED"); });
    });
    void subscription.then(dispose => {
      if (stopped) dispose();
      else { off = dispose; setListening(true); }
    }).catch(() => { console.warn("MIAOGIT_DSH_LISTEN_FAILED"); });
    return () => {
      stopped = true;
      off?.();
      if (off && published.current) publish(crypto.randomUUID(), []);
    };
  }, []);
}

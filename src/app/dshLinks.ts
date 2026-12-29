import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { reviewClient } from "../features/review/client";
import { restorableAddress } from "./browserTabs";

type Page = { id: string; url: string };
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
    const address = restorableAddress(page.url);
    if (address) {
      const origin = new URL(address).origin;
      if (origin.length <= 512) origins.add(origin);
    }
  }
  return [...origins].sort();
}

export function routeToTab(url: string, options: Options) {
  if (!options.enabled || options.busy || restorableAddress(url) !== url ||
      !liveSites(options.pages).includes(new URL(url).origin)) return false;
  const existing = options.pages.find(page => page.url === url);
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
  const [listening, setListening] = useState(false);
  useLayoutEffect(() => { current.current = options; });
  const key = options.enabled ? liveSites(options.pages).join("\n") : "";
  useLayoutEffect(() => {
    if (!listening) return;
    const next = generation.current = crypto.randomUUID();
    publish(next, key ? key.split("\n") : []);
    return () => { generation.current = ""; };
  }, [listening, key]);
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
      if (off) publish(crypto.randomUUID(), []);
    };
  }, []);
}

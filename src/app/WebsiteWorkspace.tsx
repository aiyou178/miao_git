import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Copy, ExternalLink, Globe, Loader2, Pencil, Plus, RotateCw, X } from "lucide-react";
import { ConnectionDialog } from "../features/review/ConnectionDialog";
import { ChromeSessionImportDialog, useChromeSessionImportSupported } from "../features/review/ChromeSessionImportDialog";
import { reviewClient } from "../features/review/client";
import type { Connection, ReviewLocalDiffRequest, ReviewWebPanelBounds, ReviewWebPanelEvent, WebsiteReview } from "../features/review/types";
import { emptyTabs, persistTabs, restorableAddress, restoreTabs, webAddress } from "./browserTabs";
import { ShellHeader, type ShellNavigationProps } from "./ShellHeader";
import type { WebTabLayout } from "./ShellSettings";
import { useDshLinks } from "./dshLinks";

const WebsitePatch = lazy(() => import("../features/review/WebsitePatch").then(m => ({ default: m.WebsitePatch })));
const ReviewPanel = lazy(() => import("../features/review/ReviewPanel").then(m => ({ default: m.ReviewPanel })));
const CommitPanel = lazy(() => import("../features/review/ReviewCommitDiffPanel").then(m => ({ default: m.ReviewCommitDiffPanel })));
const MAX_WARM_INACTIVE_DIFF_TABS = 2;
export interface WebsiteTarget { id: string; owner: string; url: string; newTab?: boolean }

type PatchView = { url: string; review: WebsiteReview };
function matchingPatch(view: PatchView | undefined, url: string | undefined) {
  return view && view.url === url ? view : undefined;
}

let panelOperations = Promise.resolve();
function enqueue(operation: () => Promise<void>) {
  const pending = panelOperations.then(operation);
  panelOperations = pending.catch(() => {});
  return pending;
}

function WebsiteAddressInput({ value, onDraft }: { value: string; onDraft: (value: string | null) => void }) {
  const press = useRef<{ x: number; y: number } | null>(null);
  const leftWindow = useRef(false);
  const frame = useRef(0);
  const cancelIfDragged = (x: number, y: number) => {
    if (press.current && Math.hypot(x - press.current.x, y - press.current.y) > 3) press.current = null;
  };
  useEffect(() => {
    const leave = () => { leftWindow.current = true; window.cancelAnimationFrame(frame.current); };
    window.addEventListener("blur", leave);
    return () => { window.removeEventListener("blur", leave); window.cancelAnimationFrame(frame.current); };
  }, []);
  return <input className="field h-9 min-w-0 flex-1 text-sm" aria-label="Website address" spellCheck={false} value={value}
    onPointerDown={event => {
      window.cancelAnimationFrame(frame.current);
      const input = event.currentTarget;
      const entering = leftWindow.current || document.activeElement !== input || !document.hasFocus();
      press.current = entering && event.button === 0 && !event.shiftKey ? { x: event.clientX, y: event.clientY } : null;
      leftWindow.current = false;
      if (press.current) {
        // A sibling WebView can leave this field's old selection in place.
        // Let the ensuing mousedown start a fresh selection at the pointer.
        input.focus({ preventScroll: true });
        if (input.selectionStart !== input.selectionEnd) input.setSelectionRange(input.selectionStart, input.selectionStart);
      }
    }}
    onPointerMove={event => { if (event.buttons & 1) cancelIfDragged(event.clientX, event.clientY); }}
    onPointerUp={event => cancelIfDragged(event.clientX, event.clientY)}
    onPointerCancel={() => { press.current = null; }}
    onFocus={event => { if (!press.current) event.currentTarget.select(); }}
    onBlur={() => { press.current = null; window.cancelAnimationFrame(frame.current); }}
    onClick={event => {
      if (!press.current) return;
      press.current = null;
      const input = event.currentTarget;
      input.select();
      // After returning from a sibling WebView, WebKit can still collapse the old
      // selection *after* click. Finish the gesture before the next paint.
      frame.current = window.requestAnimationFrame(() => {
        if (document.activeElement === input && document.hasFocus() && input.value === value &&
          (input.selectionStart !== 0 || input.selectionEnd !== value.length)) input.select();
      });
    }}
    onKeyDown={event => {
      window.cancelAnimationFrame(frame.current);
      leftWindow.current = false;
      if (event.key === "Escape") onDraft(null);
    }}
    onChange={event => onDraft(event.target.value)} />;
}

function CopyUrlButton({ url, onError }: { url: string; onError: (reason: unknown) => void }) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number>();
  const attempt = useRef(0);
  useEffect(() => () => {
    attempt.current++;
    window.clearTimeout(resetTimer.current);
  }, []);

  const copy = async () => {
    const current = ++attempt.current;
    try {
      await navigator.clipboard.writeText(url);
      if (current !== attempt.current) return;
      setCopied(true);
      window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (reason) {
      if (current !== attempt.current) return;
      setCopied(false);
      onError(reason);
    }
  };
  return <button type="button" className={`icon-button shrink-0 ${copied ? "w-auto gap-1 px-2" : ""}`}
    aria-label="Copy URL" title={copied ? "Copied" : "Copy URL"} onClick={copy}>
    {copied ? <Check aria-hidden="true" className="h-4 w-4 text-primary" /> : <Copy aria-hidden="true" className="h-4 w-4" />}
    <span role="status" className={copied ? "text-xs" : "sr-only"}>{copied ? "Copied" : ""}</span>
  </button>;
}

export function WebsiteWorkspace({
  active,
  owner,
  connections,
  tabsOpen,
  tabLayout = "horizontal",
  settingsOpen = false,
  shellNavigation,
  onActivate,
  ready,
  catalogError,
  onOwner,
  onRefresh,
  target,
  onTargetHandled,
}: {
  active: boolean; owner?: Connection; connections: Connection[]; tabsOpen: boolean; ready: boolean; catalogError: string;
  tabLayout?: WebTabLayout; settingsOpen?: boolean; shellNavigation?: ShellNavigationProps; onActivate: () => void;
  onOwner: (id: string) => void; onRefresh: () => Promise<void>; target: WebsiteTarget | null; onTargetHandled: (id: string) => void;
}) {
  const ownerId = owner?.id;
  const [tabs, setTabs] = useState(() => owner ? restoreTabs(owner.id) : emptyTabs());
  const page = tabs.activePageId;
  const tab = tabs.pages.find(item => item.id === page)!;
  const [editingTab, setEditingTab] = useState("");
  const renameCancelled = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(false);
  const [chromeImport, setChromeImport] = useState<{ connection: Connection; ownerId: string; pageId: string } | null>(null);
  const modalOpen = dialog || Boolean(chromeImport) || settingsOpen;
  const [routes, setRoutes] = useState<Record<string, ReviewLocalDiffRequest | undefined>>({});
  const [patchViews, setPatchViews] = useState<Record<string, PatchView | undefined>>({});
  const [diffTabOrder, setDiffTabOrder] = useState<string[]>([]);
  const [dirtyDiffTabs, setDirtyDiffTabs] = useState<Record<string, true>>({});
  const observed = useRef({ page: "", url: "" });
  const bypass = useRef(new Map<string, string>());
  const patch = matchingPatch(patchViews[page], tab.initialUrl);
  const route = routes[page];
  const [routeSites, setRouteSites] = useState<Record<string, Connection | undefined>>({});
  const [subscribed, setSubscribed] = useState(false);
  const [history, setHistory] = useState({ page: "", back: false });
  const [navigation, setNavigation] = useState<Record<string, number>>({});
  const pending = useRef(new Map<string, { url: string; bypass: boolean; returnFromDiff?: boolean }>());
  const retryWebsite = useRef<{ page: string; run: () => void } | null>(null);
  const content = useRef<HTMLElement>(null);
  const syncPanel = useRef<(() => void) | null>(null);
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const alive = useRef(true);
  const [panelHidden, setPanelHidden] = useState(true);
  const panelGeneration = useRef(0);
  const [hideFailure, setHideFailure] = useState<{ message: string; retry: () => void } | null>(null);
  const current = useRef({ active, dialog: modalOpen, route, patch, routes, patchViews, page, tabs, connections, onActivate });
  current.current = { active, dialog: modalOpen, route, patch, routes, patchViews, page, tabs, connections, onActivate };
  const pageUrl = route?.url || patch?.url || tab.initialUrl;
  const url = pageUrl || owner?.baseUrl || "";
  const matchingSites = connections.filter(connection => {
    if ((connection.forge ?? "gitlab") !== "gitlab") return false;
    try { return new URL(connection.baseUrl).origin === new URL(url).origin; }
    catch { return false; }
  });
  const currentSite = pageUrl ? matchingSites.find(connection => connection.id === ownerId) ?? matchingSites[0]
    : owner && (owner.forge ?? "gitlab") === "gitlab" ? owner : undefined;
  const chromeImportSupported = useChromeSessionImportSupported(Boolean(currentSite));
  const visible = Boolean(active && subscribed && owner && !route && !patch && !modalOpen);
  const report = (reason: unknown) => { if (alive.current) setError(String(reason)); };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (ownerId) persistTabs(ownerId, tabs); }, [ownerId, tabs]);
  const touchDiffTab = useCallback((id: string) => {
    setDiffTabOrder(order => order[0] === id ? order : [id, ...order.filter(item => item !== id)]);
  }, []);
  const clearDiffTabState = useCallback((id: string) => {
    setDiffTabOrder(order => order.includes(id) ? order.filter(item => item !== id) : order);
    setDirtyDiffTabs(current => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);
  const setDiffTabDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyDiffTabs(current => {
      if (Boolean(current[id]) === dirty) return current;
      if (dirty) return { ...current, [id]: true };
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);
  const activeHasDiff = Boolean(route || patch);
  useEffect(() => {
    if (activeHasDiff) touchDiffTab(page);
  }, [activeHasDiff, page, touchDiffTab]);

  const select = (id: string) => {
    setTabs(session => session.activePageId !== id && session.pages.some(item => item.id === id) ? { ...session, activePageId: id } : session);
    setDraft(null); setError(""); setEditingTab("");
  };
  const renameTab = (id: string) => {
    renameCancelled.current = false;
    setEditingTab(id);
  };
  const newTab = (initialUrl?: string, id = `page-${crypto.randomUUID()}`) => {
    if (current.current.tabs.pages.length >= 32) return;
    const restorable = initialUrl ? restorableAddress(initialUrl) : undefined;
    if (initialUrl) pending.current.set(id, { url: initialUrl, bypass: false });
    setTabs(session => ({ pages: [...session.pages, restorable ? { id, initialUrl: restorable } : { id }], activePageId: id }));
    setDraft(null); setError("");
  };
  const dshPages = useMemo(() => tabs.pages.map(item => ({
    id: item.id,
    url: routes[item.id]?.url || matchingPatch(patchViews[item.id], item.initialUrl)?.url ||
      pending.current.get(item.id)?.url || item.initialUrl || owner?.baseUrl || "",
  })), [tabs.pages, routes, patchViews, owner?.baseUrl, navigation]);
  useDshLinks({
    enabled: Boolean(owner?.enabled && subscribed && ready),
    busy: modalOpen || Boolean(target || editingTab || draft !== null),
    pages: dshPages,
    select,
    create: newTab,
    activate: onActivate,
  });
  const navigate = useCallback((address: string, useWebsite = false, returnFromDiff = false, selected = current.current.page) => {
    const destination = webAddress(address);
    if (!destination) { setError("Invalid website URL"); return; }
    if (useWebsite) bypass.current.set(selected, destination);
    else bypass.current.delete(selected);
    setPatchViews(values => ({ ...values, [selected]: undefined }));
    pending.current.set(selected, { url: destination, bypass: useWebsite, returnFromDiff });
    setRoutes(values => ({ ...values, [selected]: undefined }));
    clearDiffTabState(selected);
    setError(""); setDraft(null); setNavigation(versions => ({ ...versions, [selected]: (versions[selected] ?? 0) + 1 }));
  }, [clearDiffTabState]);
  useEffect(() => {
    if (!active || modalOpen || !target || target.owner !== ownerId) return;
    if (target.newTab) newTab(target.url);
    else navigate(target.url);
    onTargetHandled(target.id);
  }, [active, modalOpen, navigate, onTargetHandled, ownerId, target]);

  useEffect(() => {
    if (!ownerId) return;
    let stopped = false;
    const removers: (() => void)[] = [];
    const listen = async (subscription: Promise<() => void>) => {
      const off = await subscription;
      if (stopped) off(); else removers.push(off);
    };
    const ownsWebsite = (source: string) => {
      const { tabs, routes, patchViews } = current.current;
      const item = tabs.pages.find(item => item.id === source);
      return item && !routes[source] && !matchingPatch(patchViews[source], item.initialUrl);
    };
    const relevant = (id: string, source: string) => !stopped && current.current.active && !current.current.dialog && id === ownerId && current.current.page === source && ownsWebsite(source);
    const panelEvent = (event: ReviewWebPanelEvent) => {
      if (stopped || event.connectionId !== ownerId || !ownsWebsite(event.pageId)) return;
      if (event.kind === "location") {
        const next = webAddress(event.url);
        if (!next) return;
        if (event.pageId === current.current.page && (observed.current.page !== event.pageId || observed.current.url !== next)) {
          observed.current = { page: event.pageId, url: next };
          if (!pending.current.has(event.pageId) && bypass.current.get(event.pageId) !== next) bypass.current.delete(event.pageId);
        }
        setTabs(session => session.pages.some(item => item.id === event.pageId && item.initialUrl !== next)
          ? { ...session, pages: session.pages.map(item => item.id === event.pageId ? { ...item, initialUrl: next } : item) } : session);
      } else if (event.kind === "refresh" && relevant(ownerId, event.pageId)) {
        void reviewClient.reloadReviewWebPanel(ownerId, event.pageId).catch(report);
      }
    };
    void Promise.all([
      listen(reviewClient.onWebsiteStorageReady(() => {
        if (stopped) return;
        const retry = retryWebsite.current;
        if (retry && relevant(ownerId, retry.page)) {
          retry.run();
        }
      })),
      listen(reviewClient.onReviewWebPanelEvent(panelEvent)),
      listen(reviewClient.onReviewLocalDiffRequest(async request => {
        const applies = () => relevant(request.browserConnectionId ?? request.connectionId, request.pageId);
        if (!applies() || !webAddress(request.url)) return;
        let site = current.current.connections.find(c => c.id === request.connectionId);
        if (!site) site = (await reviewClient.listReviewConnections().catch(() => [])).find(c => c.id === request.connectionId);
        if (!applies() || !site) return;
        // Claim the page before React commits so late website locations cannot
        // replace the native destination saved for restart.
        current.current = { ...current.current, route: request,
          routes: { ...current.current.routes, [request.pageId]: request } };
        setDraft(null); setError(""); setRouteSites(values => ({ ...values, [request.pageId]: site }));
        setTabs(session => ({ ...session, pages: session.pages.map(item => item.id === request.pageId
          ? { ...item, initialUrl: request.url } : item) }));
        setRoutes(values => values[request.pageId] ? values : { ...values, [request.pageId]: request });
      })),
      listen(reviewClient.onReviewWebPageOpenRequest(request => {
        const next = webAddress(request.url);
        if (next && relevant(request.connectionId, request.sourcePageId)) newTab(next);
      })),
      listen(reviewClient.onReviewWebPageShortcutRequest(request => {
        const next = current.current.tabs.pages[request.shortcutNumber - 1];
        if (next && relevant(request.connectionId, request.sourcePageId)) select(next.id);
      })),
      listen(reviewClient.onWebTabShortcut(number => {
        if (stopped || current.current.dialog || !Number.isInteger(number)) return;
        const next = current.current.tabs.pages[number - 1];
        if (next) {
          select(next.id);
          current.current.onActivate();
        }
      })),
    ]).then(() => { if (!stopped) setSubscribed(true); }).catch(report);
    return () => { stopped = true; removers.forEach(off => off()); };
  }, [ownerId]);

  useEffect(() => {
    if (!visible || !ownerId || !content.current) return;
    const generation = ++panelGeneration.current;
    setPanelHidden(false);
    setHideFailure(null);
    let stopped = false;
    let shown = false;
    let needsInitialShow = false;
    let lastRect: ReviewWebPanelBounds | null = null;
    let attempted: typeof observed.current | undefined;
    const element = content.current;
    const bounds = (): ReviewWebPanelBounds | null => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return width >= 1 && height >= 1 ? { x, y, width, height } : null;
    };
    const sameBounds = (a: ReviewWebPanelBounds | null, b: ReviewWebPanelBounds) =>
      Boolean(a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
    const resizeOnly = () => {
      void enqueue(async () => {
        const rect = bounds();
        if (stopped || !rect) return;
        if (!shown) {
          if (needsInitialShow && !retryWebsite.current) sync();
          return;
        }
        if (sameBounds(lastRect, rect)) return;
        await reviewClient.resizeReviewWebPanel(ownerId, page, rect);
        if (!stopped) lastRect = rect;
      }).catch(report);
    };
    const sync = () => {
      void enqueue(async () => {
        const rect = bounds();
        if (stopped) return;
        if (!rect) {
          needsInitialShow = true;
          return;
        }
        needsInitialShow = false;
        if (shown) {
          if (!pending.current.has(page) && sameBounds(lastRect, rect)) {
            return;
          }
          await reviewClient.resizeReviewWebPanel(ownerId, page, rect);
          if (!stopped) lastRect = rect;
        } else {
          const initial = current.current.tabs.pages.find(item => item.id === page)?.initialUrl;
          await reviewClient.showReviewWebPanel(ownerId, page, rect, initial);
          if (!stopped) {
            shown = true;
            lastRect = rect;
          }
        }
        if (stopped) return;
        const command = pending.current.get(page);
        if (command) {
          if (command.returnFromDiff) {
            await reviewClient.navigateReviewWebPanel(ownerId, page, command.url, true, true);
          } else {
            await reviewClient.navigateReviewWebPanel(ownerId, page, command.url, command.bypass);
          }
          if (pending.current.get(page) === command) pending.current.delete(page);
        }
        if (!stopped && retryWebsite.current?.run === sync) {
          retryWebsite.current = null;
          setError(previous => previous.includes("Website storage") ? "" : previous);
        }
      }).catch(reason => {
        if (stopped) return;
        if (String(reason).includes("Website storage")) retryWebsite.current = { page, run: sync };
        report(reason);
      });
    };
    syncPanel.current = resizeOnly;
    sync();
    const resize = new ResizeObserver(resizeOnly);
    resize.observe(element);
    window.addEventListener("resize", resizeOnly);
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (stopped) return;
      if (shown) {
        const back = await reviewClient.reviewWebPanelHistory(ownerId, page, false).catch(() => false);
        if (stopped) return;
        const location = observed.current;
        if (location.page === page && location !== attempted && bypass.current.get(page) !== location.url && location.url.startsWith("https://github.com/")) {
          attempted = location;
          void reviewClient.websitePatch(ownerId, page, location.url).then(review => {
            if (review && !stopped && current.current.active && !current.current.route && current.current.page === page && observed.current === location && !pending.current.has(page) && !bypass.current.has(page)) {
              setPatchViews(values => ({ ...values, [page]: { url: location.url, review } }));
            }
          }).catch(() => {}); // The original website stays available on failure.
        }
        setHistory(previous => previous.page === page && previous.back === back ? previous : { page, back });
      }
      timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      stopped = true; clearTimeout(timer); resize.disconnect(); window.removeEventListener("resize", resizeOnly);
      if (syncPanel.current === resizeOnly) syncPanel.current = null;
      if (retryWebsite.current?.run === sync) retryWebsite.current = null;
      // A pending show can still take native keyboard focus. Expose the editor
      // only after this page's hide has finished behind it in the same queue.
      const currentHandoff = () => alive.current && generation === panelGeneration.current;
      const hide = () => enqueue(() => reviewClient.hideReviewWebPanel(ownerId, page)).then(() => {
        if (currentHandoff()) setPanelHidden(true);
      }).catch(reason => {
        if (currentHandoff()) setHideFailure({ message: String(reason), retry: () => {
          if (!currentHandoff()) return;
          setHideFailure(null);
          void hide();
        } });
      });
      void hide();
    };
  }, [ownerId, page, visible, navigation[page]]);
  const hasAlert = Boolean(hideFailure || error || catalogError);
  useLayoutEffect(() => {
    syncPanel.current?.();
  }, [tabsOpen, tabLayout, hasAlert]);
  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [page, tabLayout, tabsOpen]);

  const exit = (selected = page) => {
    const selectedPatch = patchViews[selected];
    const selectedRoute = routes[selected];
    if (selectedPatch) { navigate(selectedPatch.url, true, true, selected); return; }
    if (!selectedRoute) return;
    if (selectedRoute.committedNavigation) navigate(selectedRoute.url, true, true, selected);
    else {
      setRoutes(values => ({ ...values, [selected]: undefined }));
      clearDiffTabState(selected);
    }
    setDraft(null);
  };
  const result = ({ request, ok }: { request: ReviewLocalDiffRequest; ok: boolean }) => {
    if (ok || current.current.routes[request.pageId]?.requestId !== request.requestId) return;
    navigate(request.url, true, false, request.pageId);
  };
  useEffect(() => {
    if (!active || modalOpen || !ownerId) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.metaKey && !event.ctrlKey || event.altKey || event.shiftKey) return;
      if (/^[1-9]$/.test(event.key)) {
        const next = current.current.tabs.pages[Number(event.key) - 1];
        if (next) { event.preventDefault(); event.stopPropagation(); if (!event.repeat) select(next.id); }
      } else if (!current.current.route && event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (!current.current.patch) void reviewClient.reloadReviewWebPanel(ownerId, current.current.page).catch(report);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, modalOpen, navigate, ownerId]);
  const openLink = (_id: string, destination: string, inNewTab = false) => {
    if (inNewTab) newTab(destination);
    else navigate(destination);
  };
  const closeTab = (id: string) => {
    if (!ownerId || tabs.pages.length <= 1) return;
    const remaining = tabs.pages.filter(item => item.id !== id);
    setTabs({ pages: remaining, activePageId: page === id ? remaining[Math.max(0, tabs.pages.findIndex(item => item.id === id) - 1)].id : page });
    setRoutes(values => ({ ...values, [id]: undefined }));
    if (page === id) setDraft(null);
    setPatchViews(values => ({ ...values, [id]: undefined }));
    setRouteSites(values => ({ ...values, [id]: undefined }));
    clearDiffTabState(id);
    pending.current.delete(id);
    void enqueue(() => reviewClient.closeReviewWebPanel(ownerId, id)).catch(report);
  };
  const saved = async (connection: Connection) => { await onRefresh(); onOwner(connection.id); setDialog(false); };
  const tabLabel = (item: typeof tab, index: number) => item.title || (item.id === "main" ? owner?.displayName || "Page 1" : item.initialUrl ? new URL(item.initialUrl).pathname.split("/").filter(Boolean).slice(-2).join(" / ") || `Page ${index + 1}` : `Page ${index + 1}`);
  const commitRename = (id: string, raw: string) => {
    if (!renameCancelled.current) {
      const title = raw.trim().slice(0, 120);
      setTabs(session => ({ ...session, pages: session.pages.map(p => p.id === id ? { ...p, title } : p) }));
    }
    setEditingTab("");
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      renameCancelled.current = true;
      setEditingTab("");
    }
  };
  const headerNavigation: ShellNavigationProps = shellNavigation ?? {
    mode: "website",
    tabsOpen,
    settingsOpen,
    onWebTabsClick: onActivate,
    onSelectReviews: () => {},
    onOpenSettings: () => {},
  };
  const mountedDiffTabs = new Set<string>();
  if (route || patch) mountedDiffTabs.add(page);
  for (const item of tabs.pages) {
    if (dirtyDiffTabs[item.id] && (routes[item.id] || matchingPatch(patchViews[item.id], item.initialUrl))) {
      mountedDiffTabs.add(item.id);
    }
  }
  let warmInactive = 0;
  for (const id of diffTabOrder) {
    if (id === page || dirtyDiffTabs[id]) continue;
    const item = tabs.pages.find(candidate => candidate.id === id);
    if (!item) continue;
    if (!routes[id] && !matchingPatch(patchViews[id], item.initialUrl)) continue;
    if (warmInactive < MAX_WARM_INACTIVE_DIFF_TABS) {
      mountedDiffTabs.add(id);
      warmInactive += 1;
    }
  }
  return <div className="flex h-full min-h-0 flex-col">
    <ShellHeader {...headerNavigation}>
      {owner && <>
        <button className="icon-button" aria-label={(route || patch) ? "Back to website" : "Go back"} title={(route || patch) ? "Back to website" : "Go back"} disabled={!patch && !route && (history.page !== page || !history.back)}
          onClick={() => (route || patch) ? exit() : void reviewClient.reviewWebPanelHistory(owner.id, page, true).catch(report)}><ArrowLeft className="h-4 w-4" /></button>
        <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={event => {
          event.preventDefault(); const address = webAddress(draft ?? url, url || owner.baseUrl);
          if (address) navigate(address); else setError("Invalid website URL");
        }}>
          <WebsiteAddressInput value={draft ?? url} onDraft={setDraft} />
          <button className="icon-button" title="Go to URL" aria-label="Go to URL"><ArrowRight className="h-4 w-4" /></button>
        </form>
        <CopyUrlButton key={`${page}:${url}`} url={url} onError={report} />
        {route || patch ? <button className="icon-button" aria-label="View diff on website" title="View diff on website" onClick={() => navigate(url, true)}><Globe className="h-4 w-4" /></button>
          : <button className="icon-button" aria-label="Reload website" title="Reload website" onClick={() => void reviewClient.reloadReviewWebPanel(owner.id, page).catch(report)}><RotateCw className="h-4 w-4" /></button>}
        <button className="icon-button" aria-label="Open in system browser" title="Open in system browser" onClick={() => void reviewClient.openReviewExternal(owner.id, url).catch(report)}><ExternalLink className="h-4 w-4" /></button>
        {chromeImportSupported && currentSite && <button className="secondary-button shrink-0 text-xs" onClick={() => setChromeImport({ connection: currentSite, ownerId: owner.id, pageId: page })}>Import Chrome login</button>}
      </>}
      {!owner && <span className="flex-1" />}
    </ShellHeader>
    {tabsOpen && owner && tabLayout === "horizontal" && <div role="region" aria-label="Website tabs" className="flex h-10 shrink-0 items-center gap-1.5 border-b bg-card px-2">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <div role="tablist" aria-label="Web pages" aria-orientation="horizontal"
          className="scrollbar-thin flex min-w-0 items-center gap-1 overflow-x-auto py-1"
          onWheel={event => {
            const list = event.currentTarget;
            if (list.scrollWidth > list.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              list.scrollLeft += event.deltaY;
            }
          }}>
          {tabs.pages.map((item, index) => {
            const label = tabLabel(item, index);
            const selected = page === item.id;
            return <div key={item.id} ref={selected ? activeTabRef : undefined}
              className={`group flex h-7 max-w-[14rem] shrink-0 items-center gap-0.5 rounded-md border px-1 text-xs transition-colors ${selected ? "border-border bg-accent text-foreground" : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}>
              {editingTab === item.id ? <input
                className="field h-6 w-32 min-w-0 px-1.5 text-xs"
                aria-label="Tab name"
                autoFocus
                maxLength={120}
                defaultValue={label.slice(0, 120)}
                onFocus={event => event.currentTarget.select()}
                onBlur={event => commitRename(item.id, event.currentTarget.value)}
                onKeyDown={handleRenameKeyDown}
              /> : <>
                <button type="button" className="min-w-0 flex-1 truncate px-1.5 py-0.5 text-left" role="tab" aria-selected={selected}
                  title={item.initialUrl ?? owner.baseUrl} onClick={() => select(item.id)}
                  onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeTab(item.id); } }}
                  onDoubleClick={() => renameTab(item.id)}>{label}</button>
                <button type="button" className="icon-button h-5 w-5 shrink-0 opacity-70 hover:opacity-100"
                  aria-label={`Rename ${label}`} title={`Rename ${label}`} onClick={() => renameTab(item.id)}><Pencil className="h-3 w-3" /></button>
              </>}
              {tabs.pages.length > 1 && <button type="button" className="icon-button h-5 w-5 shrink-0 opacity-70 hover:opacity-100"
                aria-label={`Close tab ${index + 1}`} title={`Close ${label}`} onClick={() => closeTab(item.id)}><X className="h-3 w-3" /></button>}
            </div>;
          })}
        </div>
        <button type="button" className="icon-button h-7 w-7 shrink-0" aria-label="New tab" title="New tab" disabled={tabs.pages.length >= 32} onClick={() => newTab()}><Plus className="h-3.5 w-3.5" /></button>
      </div>
      <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <button type="button" className="secondary-button h-7 shrink-0 gap-1 px-2 text-xs" aria-label="Add connection" title="Add connection" onClick={() => setDialog(true)}><Plus className="h-3.5 w-3.5" />Add connection</button>
    </div>}
    {hasAlert && <div role="alert" className="px-3 py-1 text-sm text-destructive">
      {hideFailure?.message || error || catalogError}
      {hideFailure && <button className="ml-2 underline" onClick={hideFailure.retry}>Retry</button>}
    </div>}
    <div className="flex min-h-0 flex-1">
      {tabsOpen && owner && tabLayout === "vertical" && <aside className="flex w-56 flex-none flex-col gap-2 border-r bg-card p-2" aria-label="Website tabs">
        <div className="flex items-center gap-1"><span className="min-w-0 flex-1 px-2 text-xs font-medium">Web tabs</span>
          <button type="button" className="icon-button" aria-label="Add connection" title="Add connection" onClick={() => setDialog(true)}><Plus className="h-4 w-4" /></button></div>
        <div role="tablist" aria-label="Web pages" aria-orientation="vertical" className="min-h-0 overflow-auto">{tabs.pages.map((item, index) => {
          const label = tabLabel(item, index);
          const selected = page === item.id;
          return <div key={item.id} ref={selected ? activeTabRef : undefined} className="flex min-h-8 items-center gap-1">
            {editingTab === item.id ? <input
              className="field h-8 min-w-0 flex-1 text-sm"
              aria-label="Tab name"
              autoFocus
              maxLength={120}
              defaultValue={label.slice(0, 120)}
              onFocus={event => event.currentTarget.select()}
              onBlur={event => commitRename(item.id, event.currentTarget.value)}
              onKeyDown={handleRenameKeyDown}
            /> : <>
              <button type="button" className={`min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm ${selected ? "bg-accent" : ""}`} role="tab" aria-selected={selected} title={item.initialUrl ?? owner.baseUrl} onClick={() => select(item.id)} onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeTab(item.id); } }} onDoubleClick={() => renameTab(item.id)}>{label}</button>
              <button type="button" className="icon-button h-6 w-6 shrink-0" aria-label={`Rename ${label}`} title={`Rename ${label}`} onClick={() => renameTab(item.id)}><Pencil className="h-3 w-3" /></button>
            </>}
            {tabs.pages.length > 1 && <button type="button" className="icon-button h-6 w-6 shrink-0" aria-label={`Close tab ${index + 1}`} onClick={() => closeTab(item.id)}><X className="h-3 w-3" /></button>}
          </div>;
        })}</div>
        <button type="button" className="secondary-button text-xs" disabled={tabs.pages.length >= 32} onClick={() => newTab()}><Plus className="h-3.5 w-3.5" />New tab</button>
      </aside>}
      <section ref={content} className="relative min-h-0 min-w-0 flex-1" aria-label="Website workspace">
        {!owner && ready && <div className="grid h-full place-items-center"><button className="primary-button" onClick={() => setDialog(true)}>Add connection</button></div>}
        {catalogError && !owner && <button className="secondary-button" onClick={() => void onRefresh().catch(report)}>Retry</button>}
        {tabs.pages.map(item => {
          const itemRoute = routes[item.id];
          const itemSite = routeSites[item.id];
          const itemPatch = matchingPatch(patchViews[item.id], item.initialUrl);
          const itemActive = active && page === item.id && !modalOpen && panelHidden;
          if ((!itemRoute && !itemPatch) || !mountedDiffTabs.has(item.id)) return null;
          return <div key={item.id} hidden={!itemActive} className="relative h-full min-h-0">
            <Suspense fallback={<Loader2 className="animate-spin" />}>
              {itemRoute && itemSite ? itemRoute.commit
                ? <CommitPanel key={itemRoute.requestId} active={itemActive} request={itemRoute} onOpenWebUrl={openLink} onExit={() => exit(item.id)} onRouteHandled={result} />
                : <ReviewPanel key={itemRoute.requestId} preferredConnection={connections.find(connection => connection.id === itemRoute.connectionId) ?? itemSite} routeRequest={itemRoute}
                    webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0, active: itemActive }} onOpenWebUrl={openLink} onRouteHandled={result} onExitLocalDiff={() => exit(item.id)} onDraftChange={dirty => setDiffTabDirty(item.id, dirty)} />
                : itemPatch && <WebsitePatch key={itemPatch.review.diff.selection.versionId} active={itemActive} review={itemPatch.review} pageId={item.id} onExit={() => exit(item.id)} onDraftChange={dirty => setDiffTabDirty(item.id, dirty)} onWebsite={(target, inNewTab) => inNewTab ? newTab(target) : navigate(target, true, false, item.id)} />}
            </Suspense>
          </div>;
        })}
      </section>
    </div>
    {dialog && <ConnectionDialog onClose={() => setDialog(false)} onSaved={saved} />}
    {chromeImport && <ChromeSessionImportDialog connection={chromeImport.connection} browserContext={{ browserConnectionId: chromeImport.ownerId, pageId: chromeImport.pageId }} onClose={() => setChromeImport(null)} onImported={async () => {
      const imported = chromeImport;
      await onRefresh();
      if (alive.current && current.current.tabs.pages.some(item => item.id === imported.pageId)) {
        await enqueue(() => reviewClient.reloadReviewWebPanel(imported.ownerId, imported.pageId));
      }
    }} />}
  </div>;
}

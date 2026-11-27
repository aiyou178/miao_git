import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Globe, Loader2, Plus, RotateCw, X } from "lucide-react";
import { ConnectionDialog } from "../features/review/ConnectionDialog";
import { reviewClient } from "../features/review/client";
import type { Connection, ReviewLocalDiffRequest, ReviewWebPanelBounds, ReviewWebPanelEvent, WebsiteReview } from "../features/review/types";
import { emptyTabs, persistTabs, restoreTabs, webAddress } from "./browserTabs";
import { ShellHeader } from "./ShellHeader";

const WebsitePatch = lazy(() => import("../features/review/WebsitePatch").then(m => ({ default: m.WebsitePatch })));
const ReviewPanel = lazy(() => import("../features/review/ReviewPanel").then(m => ({ default: m.ReviewPanel })));
const CommitPanel = lazy(() => import("../features/review/ReviewCommitDiffPanel").then(m => ({ default: m.ReviewCommitDiffPanel })));
export interface WebsiteTarget { id: string; owner: string; url: string }

let panelOperations = Promise.resolve();
function enqueue(operation: () => Promise<void>) {
  const pending = panelOperations.then(operation);
  panelOperations = pending.catch(() => {});
  return pending;
}

export function WebsiteWorkspace({ active, owner, connections, tabsOpen, ready, catalogError, onOwner, onRefresh, target, onTargetHandled }: {
  active: boolean; owner?: Connection; connections: Connection[]; tabsOpen: boolean; ready: boolean; catalogError: string;
  onOwner: (id: string) => void; onRefresh: () => Promise<void>; target: WebsiteTarget | null; onTargetHandled: (id: string) => void;
}) {
  const ownerId = owner?.id;
  const [tabs, setTabs] = useState(() => owner ? restoreTabs(owner.id) : emptyTabs());
  const page = tabs.activePageId;
  const tab = tabs.pages.find(item => item.id === page)!;
  const [editingTab, setEditingTab] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(false);
  const [routes, setRoutes] = useState<Record<string, ReviewLocalDiffRequest | undefined>>({});
  const [patchView, setPatchView] = useState<{ page: string; url: string; review: WebsiteReview } | null>(null);
  const observed = useRef({ page: "", url: "" });
  const bypass = useRef(new Map<string, string>());
  const patch = patchView?.page === page && patchView.url === tab.initialUrl ? patchView : null;
  const route = routes[page];
  const [routeSite, setRouteSite] = useState<Connection>();
  const [subscribed, setSubscribed] = useState(false);
  const [history, setHistory] = useState({ page: "", back: false });
  const [navigation, setNavigation] = useState(0);
  const pending = useRef<{ page: string; url: string; bypass: boolean; back?: boolean } | null>(null);
  const content = useRef<HTMLElement>(null);
  const alive = useRef(true);
  const current = useRef({ active, dialog, route, patch, page, tabs, connections });
  current.current = { active, dialog, route, patch, page, tabs, connections };
  const url = route?.url || patch?.url || tab.initialUrl || owner?.baseUrl || "";
  const visible = Boolean(active && subscribed && owner && !route && !patch && !dialog);
  const report = (reason: unknown) => { if (alive.current) setError(String(reason)); };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (ownerId) persistTabs(ownerId, tabs); }, [ownerId, tabs]);

  const select = (id: string) => {
    setTabs(session => session.pages.some(item => item.id === id) ? { ...session, activePageId: id } : session);
    setDraft(null); setError(""); setEditingTab("");
  };
  const newTab = (initialUrl?: string, id = `page-${crypto.randomUUID()}`) => {
    if (current.current.tabs.pages.length >= 32) return;
    if (initialUrl) pending.current = { page: id, url: initialUrl, bypass: false };
    setTabs(session => ({ pages: [...session.pages, { id }], activePageId: id }));
    setDraft(null); setError("");
  };
  const navigate = useCallback((address: string, useWebsite = false, back = false) => {
    const selected = current.current.page;
    const destination = webAddress(address);
    if (!destination) { setError("Invalid website URL"); return; }
    if (useWebsite) bypass.current.set(selected, destination);
    else bypass.current.delete(selected);
    setPatchView(null);
    pending.current = { page: selected, url: destination, bypass: useWebsite, back };
    setRoutes(values => ({ ...values, [selected]: undefined }));
    setError(""); setDraft(null); setNavigation(version => version + 1);
  }, []);
  useEffect(() => {
    if (!active || !target || target.owner !== ownerId) return;
    navigate(target.url);
    onTargetHandled(target.id);
  }, [active, navigate, onTargetHandled, ownerId, target]);

  useEffect(() => {
    if (!ownerId) return;
    let stopped = false;
    const removers: (() => void)[] = [];
    const listen = async (subscription: Promise<() => void>) => {
      const off = await subscription;
      if (stopped) off(); else removers.push(off);
    };
    const relevant = (id: string, source: string) => !stopped && current.current.active && !current.current.dialog && id === ownerId && current.current.page === source;
    const panelEvent = (event: ReviewWebPanelEvent) => {
      if (stopped || event.connectionId !== ownerId) return;
      if (event.kind === "location") {
        const next = webAddress(event.url);
        if (!next) return;
        if (event.pageId === current.current.page && (observed.current.page !== event.pageId || observed.current.url !== next)) {
          observed.current = { page: event.pageId, url: next };
          if (bypass.current.get(event.pageId) !== next) bypass.current.delete(event.pageId);
        }
        setTabs(session => session.pages.some(item => item.id === event.pageId && item.initialUrl !== next)
          ? { ...session, pages: session.pages.map(item => item.id === event.pageId ? { ...item, initialUrl: next } : item) } : session);
      } else if (event.kind === "refresh" && relevant(ownerId, event.pageId) && !current.current.route) {
        void reviewClient.reloadReviewWebPanel(ownerId, event.pageId).catch(report);
      }
    };
    void Promise.all([
      listen(reviewClient.onReviewWebPanelEvent(panelEvent)),
      listen(reviewClient.onReviewLocalDiffRequest(async request => {
        const applies = () => relevant(request.browserConnectionId ?? request.connectionId, request.pageId);
        if (!applies() || !webAddress(request.url)) return;
        let site = current.current.connections.find(c => c.id === request.connectionId);
        if (!site) site = (await reviewClient.listReviewConnections().catch(() => [])).find(c => c.id === request.connectionId);
        if (!applies() || !site) return;
        setDraft(null); setError(""); setRouteSite(site);
        setRoutes(values => ({ ...values, [request.pageId]: request }));
      })),
      listen(reviewClient.onReviewWebPageOpenRequest(request => {
        const next = webAddress(request.url);
        if (next && relevant(request.connectionId, request.sourcePageId) && !current.current.route) newTab(next);
      })),
      listen(reviewClient.onReviewWebPageShortcutRequest(request => {
        const next = current.current.tabs.pages[request.shortcutNumber - 1];
        if (next && relevant(request.connectionId, request.sourcePageId)) select(next.id);
      })),
    ]).then(() => { if (!stopped) setSubscribed(true); }).catch(report);
    return () => { stopped = true; removers.forEach(off => off()); };
  }, [ownerId]);

  useEffect(() => {
    if (!visible || !ownerId || !content.current) return;
    let stopped = false;
    let shown = false;
    let attempted: typeof observed.current | undefined;
    const element = content.current;
    const bounds = (): ReviewWebPanelBounds | null => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return width >= 1 && height >= 1 ? { x, y, width, height } : null;
    };
    const sync = () => {
      void enqueue(async () => {
        const rect = bounds();
        if (stopped || !rect) return;
        if (shown) return reviewClient.resizeReviewWebPanel(ownerId, page, rect);
        const initial = current.current.tabs.pages.find(item => item.id === page)?.initialUrl;
        await reviewClient.showReviewWebPanel(ownerId, page, rect, initial);
        if (stopped) return;
        shown = true;
        const command = pending.current;
        if (command?.page === page) {
          pending.current = null;
          if (command.back && await reviewClient.reviewWebPanelHistory(ownerId, page, true)) return;
          await reviewClient.navigateReviewWebPanel(ownerId, page, command.url, command.bypass);
        }
      }).catch(reason => { if (!stopped) report(reason); });
    };
    sync();
    const resize = new ResizeObserver(sync);
    resize.observe(element);
    window.addEventListener("resize", sync);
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
            if (review && !stopped && current.current.active && !current.current.route && current.current.page === page && observed.current === location && !pending.current && !bypass.current.has(page)) {
              setPatchView({ page, url: location.url, review });
            }
          }).catch(() => {}); // The original website stays available on failure.
        }
        setHistory(previous => previous.page === page && previous.back === back ? previous : { page, back });
      }
      timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      stopped = true; clearTimeout(timer); resize.disconnect(); window.removeEventListener("resize", sync);
      void enqueue(() => reviewClient.hideReviewWebPanel(ownerId, page)).catch(() => {});
    };
  }, [ownerId, page, visible, navigation, tabsOpen]);

  const exit = () => {
    if (patch) { navigate(patch.url, true, true); return; }
    if (!route) return;
    if (route.committedNavigation) navigate(route.url, true, true);
    else setRoutes(values => ({ ...values, [page]: undefined }));
    setDraft(null);
  };
  const result = ({ request, ok }: { request: ReviewLocalDiffRequest; ok: boolean }) => {
    if (ok || current.current.route?.requestId !== request.requestId) return;
    navigate(request.url, true);
  };
  useEffect(() => {
    if (!active || dialog || !ownerId) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.metaKey && !event.ctrlKey || event.altKey || event.shiftKey) return;
      if (/^[1-9]$/.test(event.key)) {
        const next = current.current.tabs.pages[Number(event.key) - 1];
        if (next) { event.preventDefault(); select(next.id); }
      } else if (!current.current.route && event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (!current.current.patch) void reviewClient.reloadReviewWebPanel(ownerId, current.current.page).catch(report);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, dialog, navigate, ownerId]);
  const openLink = (_id: string, destination: string) => navigate(destination);
  const closeTab = (id: string) => {
    if (!ownerId || tabs.pages.length <= 1) return;
    const remaining = tabs.pages.filter(item => item.id !== id);
    setTabs({ pages: remaining, activePageId: page === id ? remaining[Math.max(0, tabs.pages.findIndex(item => item.id === id) - 1)].id : page });
    setRoutes(values => ({ ...values, [id]: undefined })); setDraft(null);
    void enqueue(() => reviewClient.closeReviewWebPanel(ownerId, id)).catch(report);
  };
  const saved = async (connection: Connection) => { await onRefresh(); onOwner(connection.id); setDialog(false); };
  return <div className="flex h-full min-h-0 flex-col">
    <ShellHeader>
      {owner && <>
        <button className="icon-button" aria-label={(route || patch) ? "Back to website" : "Go back"} title={(route || patch) ? "Back to website" : "Go back"} disabled={!patch && !route && (history.page !== page || !history.back)}
          onClick={() => (route || patch) ? exit() : void reviewClient.reviewWebPanelHistory(owner.id, page, true).catch(report)}><ArrowLeft className="h-4 w-4" /></button>
        <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={event => {
          event.preventDefault(); const address = webAddress(draft ?? url, url || owner.baseUrl);
          if (address) navigate(address); else setError("Invalid website URL");
        }}>
          <input className="field h-9 min-w-0 flex-1 text-sm" aria-label="Website address" spellCheck={false} value={draft ?? url} onFocus={event => event.target.select()} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setDraft(null); }} />
          <button className="icon-button" title="Go to URL" aria-label="Go to URL"><ArrowRight className="h-4 w-4" /></button>
        </form>
        <button className="icon-button" aria-label="Copy URL" title="Copy URL" onClick={() => void navigator.clipboard.writeText(url).catch(report)}><Copy className="h-4 w-4" /></button>
        {route || patch ? <button className="icon-button" aria-label="View diff on website" title="View diff on website" onClick={() => navigate(url, true)}><Globe className="h-4 w-4" /></button>
          : <button className="icon-button" aria-label="Reload website" title="Reload website" onClick={() => void reviewClient.reloadReviewWebPanel(owner.id, page).catch(report)}><RotateCw className="h-4 w-4" /></button>}
        <button className="icon-button" aria-label="Open in system browser" title="Open in system browser" onClick={() => void reviewClient.openReviewExternal(owner.id, url).catch(report)}><ExternalLink className="h-4 w-4" /></button>
      </>}
      {!owner && <span className="flex-1" />}
    </ShellHeader>
    {(error || catalogError) && <div role="alert" className="ml-12 px-3 py-1 text-sm text-destructive">{error || catalogError}</div>}
    <div className="ml-12 flex min-h-0 flex-1">
      {tabsOpen && owner && <aside className="flex w-56 flex-none flex-col gap-2 border-r bg-card p-2" aria-label="Website tabs">
        <div className="flex items-center gap-1"><select className="field h-8 min-w-0 flex-1 text-sm" aria-label="Website account" value={owner.id} onChange={event => onOwner(event.target.value)}>{connections.map(c => <option key={c.id} value={c.id}>{c.displayName}</option>)}</select>
          <button className="icon-button" aria-label="Add connection" title="Add connection" onClick={() => setDialog(true)}><Plus className="h-4 w-4" /></button></div>
        <div role="tablist" aria-label="Web pages" className="min-h-0 overflow-auto">{tabs.pages.map((item, index) => <div key={item.id} className="flex items-center gap-1">
          {editingTab === item.id ? <input className="field h-8 min-w-0 flex-1" aria-label="Tab name" autoFocus maxLength={120} defaultValue={item.title ?? ""} onBlur={event => { const title = event.target.value.trim(); setTabs(s => ({ ...s, pages: s.pages.map(p => p.id === item.id ? { ...p, title } : p) })); setEditingTab(""); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); else if (event.key === "Escape") setEditingTab(""); }} /> :
            <button className={`min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm ${page === item.id ? "bg-accent" : ""}`} role="tab" aria-selected={page === item.id} title={item.initialUrl ?? owner.baseUrl} onClick={() => select(item.id)} onDoubleClick={() => setEditingTab(item.id)}>{item.title || (item.id === "main" ? owner.displayName : item.initialUrl ? new URL(item.initialUrl).pathname.split("/").filter(Boolean).slice(-2).join(" / ") || `Page ${index + 1}` : `Page ${index + 1}`)}</button>}
          {tabs.pages.length > 1 && <button className="icon-button h-6 w-6" aria-label={`Close tab ${index + 1}`} onClick={() => closeTab(item.id)}><X className="h-3 w-3" /></button>}
        </div>)}</div>
        <button className="secondary-button text-xs" disabled={tabs.pages.length >= 32} onClick={() => newTab()}><Plus className="h-3.5 w-3.5" />New tab</button>
      </aside>}
      <section ref={content} className="relative min-h-0 min-w-0 flex-1" aria-label="Website workspace">
        {!owner && ready && <div className="grid h-full place-items-center"><button className="primary-button" onClick={() => setDialog(true)}>Add connection</button></div>}
        {catalogError && !owner && <button className="secondary-button" onClick={() => void onRefresh().catch(report)}>Retry</button>}
        {active && patch && !route && <Suspense fallback={<Loader2 className="animate-spin"/>}><WebsitePatch key={patch.review.diff.selection.versionId} review={patch.review} pageId={page} onExit={exit} onWebsite={target => navigate(target, true)} /></Suspense>}
        {route && routeSite && <Suspense fallback={<Loader2 className="animate-spin" />}>{route.commit ? <CommitPanel key={route.requestId} request={route} onExit={exit} onRouteHandled={result} /> :
          <ReviewPanel key={route.requestId} preferredConnection={connections.find(item => item.id === route.connectionId) ?? routeSite} routeRequest={route} webLayout={{ listVisible: false, localDiffVisible: true, listWidth: 0 }} onOpenWebUrl={openLink} onRouteHandled={result} onExitLocalDiff={exit} />}</Suspense>}
      </section>
    </div>
    {dialog && <ConnectionDialog onClose={() => setDialog(false)} onSaved={saved} />}
  </div>;
}

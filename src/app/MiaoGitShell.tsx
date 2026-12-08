import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { GitPullRequest, PanelsTopLeft } from "lucide-react";
import { reviewClient } from "../features/review/client";
import type { Connection } from "../features/review/types";
import { WebsiteWorkspace, type WebsiteTarget } from "./WebsiteWorkspace";
import { ownerKey } from "./browserTabs";
import { writePreference } from "./persistence";

const AggregateWorkspace = lazy(() => import("./AggregateWorkspace").then(m => ({ default: m.AggregateWorkspace })));

export function MiaoGitShell() {
  const [mode, setMode] = useState<"website" | "reviews">("website");
  const [visitedReviews, setVisitedReviews] = useState(false);
  const [tabsOpen, setTabsOpen] = useState(false);
  const [tabRail, setTabRail] = useState<HTMLDivElement | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [ownerId, setOwnerId] = useState(() => localStorage.getItem(ownerKey));
  const [target, setTarget] = useState<WebsiteTarget | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setConnections(await reviewClient.listReviewConnections());
    setReady(true);
    setError("");
  }, []);
  useEffect(() => { void refresh().catch(reason => setError(String(reason))); }, [refresh]);
  const owner = connections.find(c => c.id === ownerId) ?? connections[0];
  useEffect(() => { if (owner) writePreference(ownerKey, owner.id); }, [owner?.id]);
  const openWebsite = useCallback((id: string, url: string, newTab = false) => {
    setOwnerId(id);
    setMode("website");
    setTarget({ id: crypto.randomUUID(), owner: id, url, newTab });
  }, []);
  const consumeTarget = useCallback((id: string) => setTarget(pending => pending?.id === id ? null : pending), []);
  const updateCatalog = useCallback((values: Connection[]) => setConnections(values), []);
  return <div className="relative h-screen min-h-0 bg-background text-foreground">
    <nav className="absolute bottom-0 left-0 top-shell-header z-40 flex w-12 flex-col items-center gap-2 border-r bg-card py-2" aria-label="Workspaces">
      <button className={`icon-button ${mode === "website" ? "bg-accent" : ""}`} aria-label="Web tabs" title="Web tabs" aria-pressed={mode === "website"} aria-expanded={mode === "website" && tabsOpen}
        onClick={() => { if (mode === "website") setTabsOpen(open => !open); else void refresh().catch(reason => setError(String(reason))); setMode("website"); }}><PanelsTopLeft className="h-4 w-4" /></button>
      <div ref={setTabRail} className="flex min-h-0 w-full flex-1 flex-col" />
      <button className={`icon-button shrink-0 ${mode === "reviews" ? "bg-accent" : ""}`} aria-label="Aggregated reviews" title="Aggregated reviews" aria-pressed={mode === "reviews"}
        onClick={() => { setVisitedReviews(true); setMode("reviews"); }}><GitPullRequest className="h-4 w-4" /></button>
    </nav>
    <div hidden={mode !== "website"} className="h-full">
      <WebsiteWorkspace key={owner?.id ?? "empty"} active={mode === "website"} owner={owner} connections={connections} ready={ready} catalogError={error} onRefresh={refresh} tabsOpen={tabsOpen} tabRail={tabRail} onActivate={() => setMode("website")} onOwner={setOwnerId} target={target} onTargetHandled={consumeTarget} />
    </div>
    {visitedReviews && <div hidden={mode !== "reviews"} className="h-full"><Suspense><AggregateWorkspace active={mode === "reviews"} onOpenWebsite={openWebsite} onCatalogChange={updateCatalog} /></Suspense></div>}
  </div>;
}

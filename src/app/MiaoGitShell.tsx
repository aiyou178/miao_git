import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { reviewClient } from "../features/review/client";
import type { Connection } from "../features/review/types";
import { WebsiteWorkspace, type WebsiteTarget } from "./WebsiteWorkspace";
import { ownerKey } from "./browserTabs";
import { writePreference } from "./persistence";
import type { ShellNavigationProps } from "./ShellHeader";
import { ShellSettingsDialog, useWebTabLayout, useWebTabsOpen, type WebTabLayout } from "./ShellSettings";

const AggregateWorkspace = lazy(() => import("./AggregateWorkspace").then(m => ({ default: m.AggregateWorkspace })));

export function MiaoGitShell() {
  const [mode, setMode] = useState<"website" | "reviews">("website");
  const [visitedReviews, setVisitedReviews] = useState(false);
  const [tabsOpen, setTabsOpen] = useWebTabsOpen();
  const [tabLayout, setTabLayout] = useWebTabLayout();
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const handleWebTabsClick = useCallback(() => {
    if (mode === "website") setTabsOpen(open => !open);
    else void refresh().catch(reason => setError(String(reason)));
    setMode("website");
  }, [mode, refresh, setTabsOpen]);
  const handleSelectReviews = useCallback(() => {
    setVisitedReviews(true);
    setMode("reviews");
  }, []);
  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);
  const handleTabLayoutChange = useCallback((next: WebTabLayout) => {
    setTabLayout(next);
    setTabsOpen(true);
  }, [setTabLayout, setTabsOpen]);
  const shellNavigation = useMemo<ShellNavigationProps>(() => ({
    mode,
    tabsOpen,
    settingsOpen,
    onWebTabsClick: handleWebTabsClick,
    onSelectReviews: handleSelectReviews,
    onOpenSettings: handleOpenSettings,
  }), [handleOpenSettings, handleSelectReviews, handleWebTabsClick, mode, settingsOpen, tabsOpen]);
  return <div className="relative h-screen min-h-0 bg-background text-foreground">
    <div hidden={mode !== "website"} className="h-full">
      <WebsiteWorkspace key={owner?.id ?? "empty"} active={mode === "website"} owner={owner} connections={connections} ready={ready} catalogError={error} onRefresh={refresh} tabsOpen={tabsOpen} tabLayout={tabLayout} settingsOpen={settingsOpen} shellNavigation={shellNavigation} onActivate={() => setMode("website")} onOwner={setOwnerId} target={target} onTargetHandled={consumeTarget} />
    </div>
    {visitedReviews && <div hidden={mode !== "reviews"} className="h-full"><Suspense><AggregateWorkspace active={mode === "reviews"} shellNavigation={shellNavigation} onOpenWebsite={openWebsite} onCatalogChange={updateCatalog} /></Suspense></div>}
    {settingsOpen && <ShellSettingsDialog tabLayout={tabLayout} onTabLayoutChange={handleTabLayoutChange} onClose={() => setSettingsOpen(false)} />}
  </div>;
}

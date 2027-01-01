import { lazy, Suspense, useCallback, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Loader2 } from "lucide-react";
import { reviewClient } from "../features/review/client";
import type {
  Connection,
  ReviewLocalDiffRequest,
} from "../features/review/types";
import { ShellHeader, type ShellNavigationProps } from "./ShellHeader";
const ReviewPanel = lazy(() =>
  import("../features/review/ReviewPanel").then((m) => ({
    default: m.ReviewPanel,
  })),
);
const CommitDiff = lazy(() =>
  import("../features/review/ReviewCommitDiffPanel").then((m) => ({
    default: m.ReviewCommitDiffPanel,
  })),
);
export function AggregateWorkspace({ active, shellNavigation, onOpenWebsite, onCatalogChange }: {
  active: boolean;
  shellNavigation: ShellNavigationProps;
  onOpenWebsite: (id: string, url: string, newTab?: boolean) => void;
  onCatalogChange: (connections: Connection[]) => void;
}) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [route, setRoute] = useState<ReviewLocalDiffRequest | null>(null);
  const [commit, setCommit] = useState(false);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleConnectionChange = useCallback(
    (selected: Connection | null, catalog: Connection[]) => {
      if (catalog.length || selected) onCatalogChange(catalog);
      setConnection((current) =>
        current?.id === selected?.id &&
        current?.updatedAt === selected?.updatedAt
          ? current
          : selected,
      );
    },
    [onCatalogChange],
  );
  const navigate = useCallback(async () => {
    if (!address.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await reviewClient.resolveLocation(
        address.trim(),
        connection?.id,
      );
      setConnection(result.connection);
      setCommit(result.kind === "commit");
      setRoute({
        requestId: crypto.randomUUID(),
        connectionId: result.connection.id,
        pageId: "native",
        url: result.url,
      });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }, [address, connection?.id]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <ShellHeader {...shellNavigation}>
        {route && (
          <button
            className="icon-button"
            aria-label="Back to reviews"
            onClick={() => {
              setRoute(null);
              setCommit(false);
            }}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        )}
        <form
          className="flex min-w-0 flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void navigate();
          }}
        >
          <input
            className="field h-9 min-w-0 flex-1 text-sm"
            aria-label="Review URL"
            placeholder="GitLab / GitHub URL"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
          <button
            className="icon-button"
            aria-label="Open review"
            disabled={busy}
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
          </button>
        </form>
        {connection && (
          <button
            className="icon-button"
            aria-label="Open website"
            title="Open website"
            onClick={() => onOpenWebsite(connection.id, connection.baseUrl)}
          >
            <ExternalLink className="h-4 w-4" />
          </button>
        )}
      </ShellHeader>
      {error && (
        <div
          role="alert"
          className="border-b px-4 py-2 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <Suspense
          fallback={
            <div className="grid h-full place-items-center">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          }
        >
          {commit && route ? (
            <CommitDiff
              request={route}
              onRouteHandled={(result) => {
                setBusy(false);
                if (!result.ok) setError(result.error ?? null);
              }}
              onOpenWebUrl={onOpenWebsite}
              onExit={() => {
                setRoute(null);
                setCommit(false);
              }}
            />
          ) : (
            <ReviewPanel
              active={active}
              routeRequest={route}
              onConnectionChange={handleConnectionChange}
              onOpenWebUrl={onOpenWebsite}
              onRouteHandled={(result) => {
                setBusy(false);
                if (!result.ok)
                  setError(result.error ?? "Could not open review");
              }}
            />
          )}
        </Suspense>
      </div>
    </div>
  );
}

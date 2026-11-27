import { lazy, Suspense, useCallback, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Loader2 } from "lucide-react";
import { reviewClient } from "../features/review/client";
import type {
  Connection,
  ReviewLocalDiffRequest,
} from "../features/review/types";
import { ThemeControl, useTheme } from "./ThemeControl";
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
export function MiaoGitShell() {
  const { preference, setPreference } = useTheme();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [route, setRoute] = useState<ReviewLocalDiffRequest | null>(null);
  const [commit, setCommit] = useState(false);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleConnectionChange = useCallback(
    (selected: Connection | null) =>
      setConnection((current) =>
        current?.id === selected?.id &&
        current?.updatedAt === selected?.updatedAt
          ? current
          : selected,
      ),
    [],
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
    <div className="flex h-screen min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <img src="/branding/logo-192.png" width="30" height="30" alt="" />
        <span className="font-semibold">MiaoGit</span>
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
            aria-label="Open site in browser"
            onClick={() =>
              void reviewClient.openReviewExternal(
                connection.id,
                connection.baseUrl,
              )
            }
          >
            <ExternalLink className="h-4 w-4" />
          </button>
        )}
        <ThemeControl
          preference={preference}
          onPreferenceChange={setPreference}
        />
      </header>
      {error && (
        <div
          role="alert"
          className="border-b px-4 py-2 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      <div className="min-h-0 flex-1">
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
              onExit={() => {
                setRoute(null);
                setCommit(false);
              }}
            />
          ) : (
            <ReviewPanel
              preferredConnection={connection}
              routeRequest={route}
              onConnectionChange={handleConnectionChange}
              onOpenWebUrl={(id, url) =>
                reviewClient.openReviewExternal(id, url)
              }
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

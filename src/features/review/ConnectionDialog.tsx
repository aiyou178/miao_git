import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Loader2, X } from "lucide-react";
import { reviewClient } from "./client";
import { ChromeSessionImportDialog, useChromeSessionImportSupported } from "./ChromeSessionImportDialog";
import type { Connection, ForgeKind, OAuthStatus } from "./types";
export function ConnectionDialog({
  existing,
  onClose,
  onSaved,
}: {
  existing?: Connection;
  onClose: () => void;
  onSaved: (value: Connection) => Promise<void>;
}) {
  const [forge, setForge] = useState<ForgeKind>(existing?.forge ?? "gitlab");
  const [name, setName] = useState(existing?.displayName ?? "GitLab");
  const [base, setBase] = useState(existing?.baseUrl ?? "https://gitlab.com");
  const [clientId, setClientId] = useState(existing?.oauthClientId ?? "");
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chromeConnection, setChromeConnection] = useState<Connection | null>(null);
  const chromeImportSupported = useChromeSessionImportSupported(forge === "gitlab");
  const persisted = useRef(existing);
  const active = useRef<string | null>(null);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  useEffect(
    () => () => {
      if (active.current)
        void reviewClient.cancelOAuth(active.current).catch(() => undefined);
    },
    [],
  );
  useEffect(() => {
    if (!status || !["waiting", "exchanging"].includes(status.state)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await reviewClient.oauthStatus(status.id);
        if (stopped) return;
        setStatus(next);
        if (next.state === "ready") {
          active.current = null;
          const values = await reviewClient.listReviewConnections();
          const connection = values.find((v) => v.id === next.connectionId);
          if (connection) await saved.current(connection);
          return;
        }
        if (["waiting", "exchanging"].includes(next.state))
          timer = setTimeout(() => void poll(), 1000);
        else {
          active.current = null;
          setBusy(false);
          setError(
            next.error ??
              (next.state === "expired" ? "Authorization expired" : null),
          );
        }
      } catch (reason) {
        if (!stopped) {
          setError(String(reason));
          setBusy(false);
        }
      }
    };
    timer = setTimeout(() => void poll(), 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [status?.id]);
  const close = () => {
    if (active.current) void reviewClient.cancelOAuth(active.current);
    active.current = null;
    onClose();
  };
  const saveConnection = async () => {
    const connection = await reviewClient.saveReviewConnection({
      id: persisted.current?.id,
      displayName: name,
      baseUrl: base,
      forge,
      oauthClientId: clientId || undefined,
      enabled: existing?.enabled ?? true,
    });
    persisted.current = connection;
    return connection;
  };
  if (chromeConnection) return <ChromeSessionImportDialog connection={chromeConnection} onClose={() => setChromeConnection(null)} onImported={value => saved.current(value)} />;
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Connection"
    >
      <form
        className="modal-card max-w-lg"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const connection = await saveConnection();
            const next = await reviewClient.startOAuth(connection.id);
            active.current = next.id;
            setStatus(next);
          } catch (reason) {
            setError(String(reason));
            setBusy(false);
          }
        }}
      >
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">
            {persisted.current ? "Edit connection" : "Add connection"}
          </h2>
          <button
            type="button"
            className="icon-button ml-auto"
            aria-label="Close connection"
            onClick={close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 space-y-4">
          <label className="block text-sm font-medium">
            Service
            <select
              className="field mt-1"
              value={forge}
              disabled={busy || Boolean(persisted.current)}
              onChange={(event) => {
                const value = event.target.value as ForgeKind;
                setForge(value);
                setName(value === "github" ? "GitHub" : "GitLab");
                setBase(
                  value === "github"
                    ? "https://github.com"
                    : "https://gitlab.com",
                );
                setClientId("");
              }}
            >
              <option value="gitlab">GitLab</option>
              <option value="github">GitHub</option>
            </select>
          </label>
          <label className="block text-sm font-medium">
            Name
            <input
              className="field mt-1"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            Site URL
            <input
              className="field mt-1"
              type="url"
              value={base}
              disabled={busy || forge === "github" || Boolean(persisted.current)}
              onChange={(event) => setBase(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            OAuth client ID
            <input
              className="field mt-1"
              value={clientId}
              autoComplete="off"
              disabled={busy}
              onChange={(event) => setClientId(event.target.value)}
            />
          </label>
          {status?.userCode && (
            <div className="flex items-center justify-between rounded-lg border p-3">
              <code
                className="text-xl font-semibold tracking-wider"
                aria-label="Authorization code"
              >
                {status.userCode}
              </code>
              <button
                type="button"
                className="icon-button"
                aria-label="Copy authorization code"
                onClick={() =>
                  void navigator.clipboard.writeText(status.userCode!)
                }
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
          )}
          {status && ["waiting", "exchanging"].includes(status.state) && (
            <div className="flex items-center gap-2 text-sm" role="status">
              <Loader2 className="h-4 w-4 animate-spin" />
              Waiting for authorization
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="secondary-button" onClick={close}>
            Cancel
          </button>
          {chromeImportSupported && <button type="button" className="secondary-button" disabled={busy || !name.trim() || !base.trim()} onClick={async () => {
            setBusy(true); setError(null);
            try { setChromeConnection(await saveConnection()); }
            catch (reason) { setError(String(reason)); }
            finally { setBusy(false); }
          }}>Import Chrome login</button>}
          <button
            className="primary-button"
            disabled={busy || !name.trim() || !base.trim()}
          >
            <ExternalLink className="h-4 w-4" />
            Sign in with {forge === "github" ? "GitHub" : "GitLab"}
          </button>
        </div>
      </form>
    </div>
  );
}

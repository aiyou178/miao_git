import { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { reviewClient } from "./client";
import type { ChromeSessionBrowserContext, ChromeSessionProfiles, Connection } from "./types";

export function useChromeSessionImportSupported(enabled: boolean) {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let stopped = false;
    setSupported(false);
    if (enabled) void reviewClient.chromeSessionSupported().then(result => {
      if (!stopped) setSupported(result);
    }).catch(() => {});
    return () => { stopped = true; };
  }, [enabled]);
  return enabled && supported;
}

export function ChromeSessionImportDialog({ connection, browserContext, onClose, onImported }: {
  connection: Connection;
  browserContext?: ChromeSessionBrowserContext;
  onClose: () => void;
  onImported: (connection: Connection) => Promise<void>;
}) {
  const [catalog, setCatalog] = useState<ChromeSessionProfiles | null>(null);
  const [profile, setProfile] = useState("");
  const [busy, setBusy] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState("");
  const working = busy || selecting;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void reviewClient.chromeSessionProfiles().then(result => {
      if (!alive.current) return;
      setCatalog(result);
      setProfile(result.profiles.find(item => item.id === "Default")?.id ?? result.profiles[0]?.id ?? "");
    }).catch(reason => { if (alive.current) setError(String(reason)); });
    return () => { alive.current = false; };
  }, []);
  return <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Import Chrome login">
    <form className="modal-card max-w-lg" onSubmit={async event => {
      event.preventDefault();
      if (working || !catalog?.supported || !profile) return;
      setBusy(true); setError("");
      try {
        const result = await reviewClient.importChromeSession(connection.id, profile, browserContext);
        if (!alive.current) return;
        await onImported(result.connection);
        if (alive.current) onClose();
      } catch (reason) {
        if (alive.current) { setError(String(reason)); setBusy(false); }
      }
    }}>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">Import Chrome login</h2>
        <button type="button" className="icon-button ml-auto" aria-label="Close Chrome login import" disabled={working} onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <div className="mt-5 space-y-4">
        <div className="truncate text-sm text-muted-foreground">{connection.baseUrl}</div>
        <label className="block text-sm font-medium">Chrome profile
          <select className="field mt-1" value={profile} disabled={working || !catalog?.profiles.length} onChange={event => setProfile(event.target.value)}>
            {!catalog?.profiles.length && <option value="">Select a profile</option>}
            {catalog?.profiles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {(catalog?.supported || !catalog && Boolean(error)) && <button type="button" className="secondary-button" disabled={working} onClick={async () => {
          if (working) return;
          setSelecting(true);
          try {
            const selected = await reviewClient.selectChromeSessionProfile();
            if (!alive.current || !selected) return;
            setCatalog(current => ({ supported: true, profiles: current?.profiles.some(item => item.id === selected.id)
              ? current.profiles.map(item => item.id === selected.id ? selected : item)
              : [...(current?.profiles ?? []), selected] }));
            setProfile(selected.id);
            setError("");
          } catch (reason) {
            if (alive.current) setError(String(reason));
          } finally {
            if (alive.current) setSelecting(false);
          }
        }}>Choose Chrome profile folder</button>}
        {!catalog && !error && <div role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Loading Chrome profiles</div>}
        {catalog && !catalog.supported && <p role="status" className="text-sm">Chrome login import is not supported on this platform.</p>}
        {catalog?.supported && !catalog.profiles.length && <p role="status" className="text-sm">No Chrome profiles found.</p>}
        {busy && <div role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Importing login…</div>}
        {selecting && <div role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Choosing Chrome profile…</div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="secondary-button" disabled={working} onClick={onClose}>Cancel</button>
        <button className="primary-button" disabled={working || !catalog?.supported || !profile}>Import login</button>
      </div>
    </form>
  </div>;
}

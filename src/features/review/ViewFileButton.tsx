import { useState } from "react";
import { reviewClient } from "./client";
import type { DiffFile, DiffRefs } from "./types";

export function ViewFileButton({ file, connectionId, projectId, refs, links, onOpen }: {
  file: DiffFile;
  connectionId: string;
  projectId: string;
  refs: DiffRefs;
  links?: { new: string } | Promise<{ new: string }> | null;
  onOpen: (url: string) => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (file.changeKind === "deleted") return null;
  return <>
    <button
      className="secondary-button h-7 shrink-0 text-xs"
      aria-label={`View file ${file.newPath}`}
      title={`View file at ${refs.headSha.slice(0, 8)}`}
      disabled={busy || !refs.headSha || links === null}
      onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          const base = await (links ?? reviewClient.getFileLinks(connectionId, projectId, refs));
          await onOpen(`${base.new}${file.newPath.split("/").map(encodeURIComponent).join("/")}`);
        } catch (reason) {
          setError(String(reason));
        } finally {
          setBusy(false);
        }
      }}
    >View file</button>
    {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
  </>;
}

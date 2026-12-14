import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { diffFileLabel, diffFilePath } from "./reviewFileChange";
import type { DiffFile } from "./types";

function CopyFilePathButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return <>
    <button
      type="button"
      className="icon-button h-7 w-7 shrink-0"
      aria-label={`Copy file path ${path}`}
      title={copied ? "Copied" : "Copy file path"}
      onClick={async () => {
        setError(null);
        try {
          await navigator.clipboard.writeText(path);
          setCopied(true);
        } catch (reason) {
          setCopied(false);
          setError(String(reason));
        }
      }}
    >
      {copied ? <Check className="h-4 w-4" aria-hidden="true" />
        : <Copy className="h-4 w-4" aria-hidden="true" />}
      {copied && <span role="status" className="sr-only">Copied</span>}
    </button>
    {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
  </>;
}

export function ReviewFileTitle({ file }: { file: DiffFile }) {
  const path = diffFilePath(file);
  return <div className="flex min-w-0 flex-1 items-center gap-1">
    <span className="gitlab-diff-file-title min-w-0 cursor-text select-text truncate" title={diffFileLabel(file)}>
      {diffFileLabel(file)}
    </span>
    <CopyFilePathButton key={path} path={path} />
  </div>;
}

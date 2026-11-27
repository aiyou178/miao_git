import { useState } from "react";
import { ReviewSplitDiff } from "./ReviewSplitDiff";
import type { WebsitePatchFile } from "./types";

export function WebsitePatch({ files }: { files: WebsitePatchFile[] }) {
  const [index, setIndex] = useState(0);
  const file = files[index];
  return (
    <section aria-label="Local GitHub diff" className="flex h-full min-w-0 text-sm">
      <nav aria-label="Changed files" className="w-64 flex-none overflow-auto border-r p-2">
        <h2 className="mb-2 font-semibold">Files changed ({files.length})</h2>
        {files.map(({ path }, i) => (
          <button key={path} title={path} aria-current={i === index || undefined}
            className={`block w-full truncate rounded px-2 py-1 text-left ${i === index ? "bg-accent" : ""}`}
            onClick={() => setIndex(i)}>{path}</button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2">
          <strong className="min-w-0 flex-1 truncate">{file.path}</strong>
          <span>+{file.added} −{file.removed}</span><span>Read-only</span>
        </header>
        <div className="min-h-0 flex-1 overflow-auto">
          {file.added || file.removed ? <ReviewSplitDiff key={file.path} path={file.path} patch={file.patch} /> : <pre className="p-2">{file.patch}</pre>}
        </div>
      </div>
    </section>
  );
}

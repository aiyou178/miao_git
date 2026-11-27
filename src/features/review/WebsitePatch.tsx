import { useEffect, useRef, useState } from "react";
import { reviewClient } from "./client";
import { Changes } from "./ReviewPanel";
import type { ReviewDiffSelection, WebsiteReview } from "./types";

export function WebsitePatch({ review: initial, pageId, onExit, onWebsite }: {
  review: WebsiteReview; pageId: string; onExit: () => void; onWebsite: (url: string) => void;
}) {
  const [review, setReview] = useState(initial);
  const [diff, setDiff] = useState(initial.diff);
  const [busy, setBusy] = useState<"refresh" | "selection" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const version = review.diff.selection.versionId!;
  const snapshot = {connectionId: review.detail.connectionId, pageId, version};
  const historical = version !== review.history[0];
  const change = async (selection: ReviewDiffSelection, refresh = false) => {
    const id = ++generation.current;
    setError(null); setBusy(refresh ? "refresh" : "selection");
    try {
      const wanted = selection.mode === "version" ? selection.versionId! : review.history[0];
      const source = refresh ? await reviewClient.websiteResource(snapshot, "refresh", {}) :
        wanted === version ? review : await reviewClient.websiteResource({...snapshot, version:wanted}, "version", {});
      if (generation.current !== id) return;
      // Retain the actual React file objects and view state on an unchanged refresh.
      if (refresh && source.diff.selection.versionId === version && !historical) return;
      const files = selection.ignoreWhitespace ? await reviewClient.websiteResource({...snapshot,version:source.diff.selection.versionId!}, "files", {ignore:true}) : source.diff.files;
      if (generation.current !== id) return;
      setReview(source); setDiff({...source.diff, files, selection:{...source.diff.selection, ignoreWhitespace:!!selection.ignoreWhitespace,
        mode: source.diff.selection.versionId === source.history[0] ? "target" : "version"}});
    } catch (reason) { if (generation.current === id) setError(String(reason)); }
    finally { if (generation.current === id) setBusy(null); }
  };
  return <Changes website={{snapshot, historical, links:review.links, open:onWebsite}} continuous detail={review.detail} diff={diff}
    selection={diff.selection} selectedFile={diff.files[0] ?? null} patch={diff.files[0]?.patch ?? ""}
    discussions={[]} commits={[]} versions={review.history.slice(1).map(id => ({id, headCommitSha:id.replace(/^web:/,""), baseCommitSha:"", startCommitSha:"", current:false}))}
    expandRequestId={null} canExpandContext={false} busy={busy ? "diff" : null} refreshing={busy === "refresh"} refreshEnabled refreshError={error}
    onRefresh={() => void change(diff.selection,true)} onExit={onExit} onSelectionChange={selection => void change(selection)}
    onExpandContext={() => {}} onSelect={() => {}} onPublished={() => {}} />;
}

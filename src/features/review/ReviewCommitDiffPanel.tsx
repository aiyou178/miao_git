import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';

import { reviewClient } from "./client";
import type { ReviewCommitDiff, ReviewDiffBlob, DiffFile, ReviewLocalDiffRequest } from './types';
import { ViewFileButton } from "./ViewFileButton";
import { ReviewFileTree } from './ReviewFileTree';
import { UnifiedDiff, type ReviewPanelRouteResult } from './ReviewPanel';
import { ImageDiffPreview as BinaryDiffPreview, ImagePreviewToggle, imageDiffSides, isImageDiffFile, type ImageErrors } from "./ImageDiffPreview";
import { ReviewSplitDiff } from './ReviewSplitDiff';
import { contextProps, useDiffContext } from "./DiffContext";
import { diffFindFileKey } from "./reviewDiffFind";
import { useDiffPreparation } from './useDiffPreparation';
import { diffFileLabel, FileChangeBadge, isUnchangedRename } from './reviewFileChange';
import {
  isMarkdownDiffFile, MarkdownRenderedDiff, RenderedMarkdownToggle,
  type RenderedMarkdownSide,
} from './MarkdownDiff';

export function ReviewCommitDiffPanel({ request, onRouteHandled, onExit, onOpenWebUrl, active = true }: {
  request: ReviewLocalDiffRequest;
  onRouteHandled: (result: ReviewPanelRouteResult) => void;
  onExit: () => void;
  onOpenWebUrl?: (connectionId: string, url: string, newTab?: boolean) => Promise<void> | void;
  active?: boolean;
}) {
  const handled = useRef(onRouteHandled);
  handled.current = onRouteHandled;
  const [data, setData] = useState<ReviewCommitDiff | null>(null);
  const [initialSelected, setSelected] = useState<DiffFile | null>(null);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [mode, setMode] = useState<'side-by-side' | 'unified'>('side-by-side');
  const [query, setQuery] = useState('');
  const [context, setContext] = useState(3);
  const [patch, setPatch] = useState('');
  const [blobs, setBlobs] = useState<{ old?: ReviewDiffBlob; new?: ReviewDiffBlob }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [renderedImage, setRenderedImage] = useState(true);
  const [imageErrors, setImageErrors] = useState<ImageErrors>({});
  const [renderedMarkdown, setRenderedMarkdown] = useState(false);
  const patchCache = useRef(new Map<string, string>());
  const preparation = useDiffPreparation({
    connectionId: request.connectionId, projectId: data?.projectId ?? "",
    commitSha: data?.commit.id, diff: data?.diff ?? null, active, preload: false,
  });
  const selected = initialSelected && (preparation.files.find(file =>
    file.oldPath === initialSelected.oldPath && file.newPath === initialSelected.newPath) ?? initialSelected);
  const { opened, expand } = useDiffContext(request.connectionId, data?.projectId ?? "", data?.diff ?? null, undefined, context);
  const fileContext = selected ? contextProps(selected, expand, opened[diffFindFileKey(selected.oldPath, selected.newPath)]) : {};
  const keyFor = (value: ReviewCommitDiff, file: DiffFile, lines: number) => JSON.stringify([
    value.commit.id, value.diff.selection.ignoreWhitespace, file.oldPath, file.newPath, lines,
  ]);

  const [repoLinks, setRepoLinks] = useState<{old:string;new:string} | null>(null);
  const [repoLinksRequest, setRepoLinksRequest] = useState<Promise<{old:string;new:string}>>();
  useLayoutEffect(() => {
    setRepoLinks(null);
    if (!data) {
      setRepoLinksRequest(undefined);
      return;
    }
    let stopped = false;
    const pending = reviewClient.getFileLinks(request.connectionId, data.projectId, data.diff.refs);
    setRepoLinksRequest(pending);
    void pending.then(value => { if (!stopped) setRepoLinks(value); }).catch(() => {
      if (!stopped) setRepoLinksRequest(undefined);
    });
    return () => { stopped = true; };
  }, [request.connectionId, data]);
  useEffect(() => {
    let stopped = false;
    setData(null);
    setError(null);
    patchCache.current.clear();
    void (async () => {
      try {
        const value = await reviewClient.getReviewCommitDiff(request.connectionId, request.url, ignoreWhitespace);
        const first = value.diff.files[0] ?? null;
        if (stopped) return;
        setData(value);
        setSelected(first);
        setContext(3);
        handled.current({ request, ok: true });
      } catch (reason) {
        if (!stopped) handled.current({ request, ok: false, error: String(reason) });
      }
    })();
    return () => { stopped = true; };
  }, [request, ignoreWhitespace]);

  useEffect(() => {
    let stopped = false;
    setPatch('');
    setBlobs({});
    setImageErrors({});
    setError(null);
    setBusy(false);
    if (!data || !selected || selected.tooLarge || (isUnchangedRename(selected) && !(renderedImage && isImageDiffFile(selected)))) return;
    setBusy(true);
    void (async () => {
      try {
        if (selected.binary || (renderedImage && isImageDiffFile(selected))) {
          const sides = (['old', 'new'] as const).filter((side) => side === 'old'
            ? selected.changeKind !== 'added' : selected.changeKind !== 'deleted');
          const values = await Promise.allSettled(sides.map((side) => reviewClient.getReviewCommitFileBlob(
            request.connectionId, data.projectId, data.commit.id,
            side === 'old' ? selected.oldPath : selected.newPath, side,
          )));
          if (!stopped) {
            const next:{old?:ReviewDiffBlob;new?:ReviewDiffBlob}={};const errors:ImageErrors={};
            values.forEach((result,index)=>{if(result.status==="fulfilled")next[result.value.side]=result.value;else errors[sides[index]]=String(result.reason);});
            setBlobs(next);setImageErrors(errors);
          }
        } else {
          const key = keyFor(data, selected, context);
          const text = patchCache.current.get(key) ?? (context === 3 ? selected.patch : null) ?? await reviewClient.getReviewCommitFilePatch(
            request.connectionId, data.projectId, data.commit.id, selected.oldPath, selected.newPath, context, ignoreWhitespace,
          );
          if (!stopped) { patchCache.current.set(key, text); setPatch(text); }
        }
      } catch (reason) {
        if (!stopped) setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (!stopped) setBusy(false);
      }
    })();
    return () => { stopped = true; };
  }, [request.connectionId, data, selected, context, ignoreWhitespace, revision, renderedImage]);

  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onExit(); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [active, onExit]);

  const loadMarkdown = useCallback(() => {
    if (!data || !selected) return Promise.reject(new Error('No file selected'));
    return reviewClient.getReviewCommitFileMarkdown(
      request.connectionId, data.projectId, data.commit.id, selected.oldPath, selected.newPath,
    );
  }, [request.connectionId, data, selected]);
  const loadMarkdownImage = useCallback(async (path: string, side: RenderedMarkdownSide) => {
    if (!data) throw new Error('No commit loaded');
    return (await reviewClient.getReviewCommitFileBlob(request.connectionId, data.projectId, data.commit.id, path, side)).dataUrl;
  }, [request.connectionId, data]);
  const openMarkdownLink = useCallback((url: string) => {
    void reviewClient.openReviewExternal(request.connectionId, url).catch(() => {});
  }, [request.connectionId]);

  if (!data) return <div className="absolute inset-0 z-20 grid place-items-center bg-card text-sm" role="status">
    <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Loading commit diff…</span>
  </div>;

  return <section className="gitlab-local-workspace absolute inset-0 z-20 flex min-h-0 flex-col bg-card" aria-label="Local commit diff">
    <header className="flex min-w-0 flex-wrap items-center gap-2 border-b px-3 py-2">
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-medium" title={data.commit.message}>{data.commit.title}</h2>
        <p className="truncate text-xs text-muted-foreground">{data.projectPath} · <span className="font-mono" title={data.commit.id}>{data.commit.shortId}</span> · {data.commit.authorName}</p>
      </div>
      <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={ignoreWhitespace} onChange={(event) => setIgnoreWhitespace(event.target.checked)} />Ignore whitespace</label>
      <select className="field h-8 w-auto py-1 text-xs" aria-label="Diff view mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
        <option value="side-by-side">Split view</option><option value="unified">Unified</option>
      </select>
      <button className="icon-button h-8 w-8" aria-label="Close commit diff" title="Back to Review (Esc)" onClick={onExit}><X className="h-4 w-4" /></button>
    </header>
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-64 min-w-40 max-w-[35%] flex-shrink-0 flex-col border-r">
        <div className="border-b p-2"><input className="field h-8 text-xs" placeholder="Filter files" aria-label="Filter commit files" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-auto"><ReviewFileTree files={preparation.files} statsPending={preparation.statsPending} selectedFile={selected} query={query} onSelect={(file) => { setSelected(file); setContext(3); }} /></div>
      </aside>
      <main className="gitlab-diff-file gitlab-diff-single flex min-h-0 min-w-0 flex-1 flex-col bg-[color:var(--diff-background)] text-[color:var(--diff-code)]">
        {selected && <header className="gitlab-diff-file-header flex min-w-0 shrink-0 items-center gap-2 px-3 py-1.5">
          <span className="gitlab-diff-file-title min-w-0 flex-1 cursor-text select-text truncate" title={diffFileLabel(selected)}>{diffFileLabel(selected)}</span><FileChangeBadge file={selected} />
          <ViewFileButton file={selected} connectionId={request.connectionId} projectId={data.projectId} refs={data.diff.refs} links={repoLinks ?? repoLinksRequest}
            onOpen={url => onOpenWebUrl ? onOpenWebUrl(request.connectionId, url, true) : reviewClient.openReviewExternal(request.connectionId, url)} />
          {!selected.binary && !selected.tooLarge && !isUnchangedRename(selected) && <button className="secondary-button h-7 text-xs" disabled={busy || context >= 10_000} onClick={() => setContext((value) => Math.min(10_000, value + 20))}>More context</button>}
          {isImageDiffFile(selected) && !selected.binary && <ImagePreviewToggle active={renderedImage} onToggle={()=>setRenderedImage(v=>!v)} /> }
          {isMarkdownDiffFile(selected) && !isUnchangedRename(selected) && <RenderedMarkdownToggle active={renderedMarkdown} onToggle={() => setRenderedMarkdown((value) => !value)} />}
        </header>}
        {error && <div role="alert" className="flex gap-2 p-3 text-sm text-destructive"><span>{error}</span><button className="underline" onClick={() => setRevision((value) => value + 1)}>Retry</button></div>}
        <div className="min-h-0 flex-1">
          {!selected ? <p className="p-6 text-sm text-muted-foreground">No changed files.</p>
            : isUnchangedRename(selected) && !(renderedImage && isImageDiffFile(selected)) ? <p className="p-6 text-sm text-muted-foreground">File renamed without content changes.</p>
            : selected.tooLarge ? <p className="p-6 text-sm text-muted-foreground">This file exceeds the display limit.</p>
            : selected.binary || (renderedImage && isImageDiffFile(selected)) ? <BinaryDiffPreview key={selected.newPath+revision} blobs={blobs} error={error} errors={imageErrors} sides={imageDiffSides(selected)} onRetry={()=>setRevision(v=>v+1)} />
            : renderedMarkdown && isMarkdownDiffFile(selected) ? <div className="scrollbar-thin h-full overflow-auto">
              <MarkdownRenderedDiff
                cacheKey={JSON.stringify(['commit', request.connectionId, data.projectId, data.commit.id, selected.oldPath, selected.newPath])}
                oldPath={selected.oldPath}
                newPath={selected.newPath}
                loadDiff={loadMarkdown}
                loadImage={loadMarkdownImage}
                repoLinkBase={repoLinks}
                onOpenLink={openMarkdownLink}
              />
            </div>
            : busy ? <p className="p-6 text-sm text-muted-foreground" role="status">Loading exact local file…</p>
            : mode === 'unified' ? <UnifiedDiff {...fileContext} contextLines={context} patch={patch} />
            : <ReviewSplitDiff {...fileContext} contextLines={context} key={`${data.commit.id}:${selected.oldPath}:${selected.newPath}`} path={selected.newPath} patch={patch} />}
        </div>
      </main>
    </div>
  </section>;
}

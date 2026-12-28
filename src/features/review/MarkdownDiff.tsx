import {
  Children,
  isValidElement,
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BookOpen,
  MessageSquare,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import type {
  SplitDiffInlineThread,
  SplitDiffLinePoint,
  SplitDiffLineSelection,
} from "./ReviewSplitDiff";
import type { MarkdownDiff, MarkdownRange } from "./types";

export type RenderedMarkdownSide = "old" | "new";
const MARKDOWN_PATH = /\.(md|markdown|mdown|mkd|mkdn)$/i;
const MAX_ZOOM = 3;
const EMPTY_THREADS: SplitDiffInlineThread[] = [];
const visibleBlocks = new Map<Element, () => void>();
let blockObserver: IntersectionObserver | null = null;
let mermaidQueue = Promise.resolve();

function observeBlock(element: Element, show: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    show();
    return;
  }
  blockObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          visibleBlocks.get(entry.target)?.();
          visibleBlocks.delete(entry.target);
          blockObserver?.unobserve(entry.target);
        }
      }
    },
    { rootMargin: "600px" },
  );
  visibleBlocks.set(element, show);
  blockObserver.observe(element);
  return () => {
    visibleBlocks.delete(element);
    blockObserver?.unobserve(element);
    if (!visibleBlocks.size) {
      blockObserver?.disconnect();
      blockObserver = null;
    }
  };
}

type MermaidRenderState =
  | { status: "loading" }
  | { status: "ready"; svg: string }
  | { status: "error"; message: string };

const darkModeListeners = new Set<(dark: boolean) => void>();
let darkModeObserver: MutationObserver | null = null;

function subscribeDarkMode(listener: (dark: boolean) => void) {
  darkModeListeners.add(listener);
  if (!darkModeObserver && typeof MutationObserver !== "undefined") {
    const root = document.documentElement;
    darkModeObserver = new MutationObserver(() => {
      const dark = root.classList.contains("dark");
      for (const notify of darkModeListeners) notify(dark);
    });
    darkModeObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
  }
  return () => {
    darkModeListeners.delete(listener);
    if (!darkModeListeners.size && darkModeObserver) {
      darkModeObserver.disconnect();
      darkModeObserver = null;
    }
  };
}

function MermaidDiagram({ source }: { source: string }) {
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const renderId = `miaogit-mermaid-${generatedId}`;
  const viewport = useRef<HTMLDivElement>(null);
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  const [zoom, setZoom] = useState(1);
  const currentZoom = useRef(zoom);
  currentZoom.current = zoom;
  const [state, setState] = useState<MermaidRenderState>({ status: "loading" });

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
    return subscribeDarkMode(setDark);
  }, []);

  useEffect(() => {
    let stopped = false;
    setState({ status: "loading" });
    const render = mermaidQueue.then(async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        if (stopped) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
        });
        const rendered = await mermaid.render(renderId, source.trim());
        if (!stopped) setState({ status: "ready", svg: rendered.svg });
      } catch (reason) {
        if (!stopped)
          setState({
            status: "error",
            message: reason instanceof Error ? reason.message : String(reason),
          });
      }
    });
    mermaidQueue = render.catch(() => {});
    return () => {
      stopped = true;
    };
  }, [dark, renderId, source]);

  useEffect(() => {
    setZoom(1);
  }, [source]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((value) =>
        Math.min(MAX_ZOOM, Math.max(1, value * Math.exp(-event.deltaY * 0.01))),
      );
    };
    let gestureZoom = 1;
    const gestureStart = (event: Event) => {
      event.preventDefault();
      gestureZoom = currentZoom.current;
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      const scale = (event as Event & { scale: number }).scale;
      if (Number.isFinite(scale))
        setZoom(Math.min(MAX_ZOOM, Math.max(1, gestureZoom * scale)));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("gesturestart", gestureStart, { passive: false });
    element.addEventListener("gesturechange", gestureChange, {
      passive: false,
    });
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("gesturestart", gestureStart);
      element.removeEventListener("gesturechange", gestureChange);
    };
  }, [state.status]);

  if (state.status === "loading")
    return (
      <div className="md-mermaid md-mermaid-loading" role="status">
        Rendering Mermaid diagram…
      </div>
    );
  if (state.status === "error")
    return (
      <div className="md-mermaid md-mermaid-error" role="alert">
        <span>Mermaid diagram failed to render: {state.message}</span>
        <pre>{source}</pre>
      </div>
    );
  return (
    <div className="md-mermaid" data-mermaid="true">
      <div className="md-mermaid-toolbar" aria-label="Mermaid diagram controls">
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={zoom <= 1}
          onClick={() => setZoom((value) => Math.max(1, value - 0.25))}
        >
          <ZoomOut aria-hidden="true" />
        </button>
        <span aria-live="polite">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={zoom >= MAX_ZOOM}
          onClick={() => setZoom((value) => Math.min(MAX_ZOOM, value + 0.25))}
        >
          <ZoomIn aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Reset zoom"
          title="Reset zoom"
          onClick={() => setZoom(1)}
        >
          <RotateCcw aria-hidden="true" />
        </button>
      </div>
      <div
        ref={viewport}
        className="md-mermaid-viewport"
        data-zoom={zoom}
        onDoubleClick={() => setZoom((value) => (value === 1 ? 2 : 1))}
      >
        <div
          className="md-mermaid-canvas"
          role="img"
          aria-label="Mermaid diagram"
          style={{ width: `${zoom * 100}%` }}
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
      </div>
    </div>
  );
}

function MarkdownCode({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
  const language = className
    ?.match(/(?:^|\s)language-([^\s]+)/)?.[1]
    ?.toLowerCase();
  if (language === "mermaid")
    return <MermaidDiagram source={String(children).replace(/\n$/, "")} />;
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

function MarkdownPre({
  children,
  ...props
}: React.HTMLAttributes<HTMLPreElement>) {
  const child = Children.toArray(children).find(isValidElement);
  if (
    isValidElement(child) &&
    (child.props as { className?: string }).className
      ?.split(/\s+/)
      .includes("language-mermaid")
  )
    return child;
  return <pre {...props}>{children}</pre>;
}

export function isMarkdownDiffFile(file: {
  oldPath: string;
  newPath: string;
  binary?: boolean;
  tooLarge?: boolean;
}) {
  return (
    !file.binary &&
    !file.tooLarge &&
    (MARKDOWN_PATH.test(file.newPath) || MARKDOWN_PATH.test(file.oldPath))
  );
}

export function resolveRepoPath(baseFile: string, target: string) {
  if (
    !target ||
    target.startsWith("#") ||
    target.startsWith("//") ||
    /^[a-z][a-z0-9+.-]*:/i.test(target)
  )
    return null;
  let clean = target.split(/[?#]/)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    return null;
  }
  const parts = clean.startsWith("/") ? [] : baseFile.split("/").slice(0, -1);
  for (const segment of clean.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.length ? parts.join("/") : null;
}

export function RenderedMarkdownToggle({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border ${active ? "border-[color:var(--diff-focus)] bg-[color:var(--diff-hover)] text-[color:var(--diff-focus)]" : "border-[color:var(--diff-border)] text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-code)]"}`}
      aria-label="Rendered markdown"
      aria-pressed={active}
      title={active ? "Show source diff" : "Show rendered markdown"}
      onClick={onToggle}
    >
      <BookOpen className="h-3.5 w-3.5" />
    </button>
  );
}

type ImageLoader = (
  path: string,
  side: RenderedMarkdownSide,
) => Promise<string>;

function MarkdownImage({
  src,
  alt,
  side,
  basePath,
  imageKey,
  loadImage,
}: {
  src?: string;
  alt?: string;
  side: RenderedMarkdownSide;
  basePath: string;
  imageKey: string;
  loadImage?: ImageLoader;
}) {
  const path = src ? resolveRepoPath(basePath, src) : null;
  const key = JSON.stringify([imageKey, side, path]);
  const [state, setState] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (!path || !loadImage) return;
    let stopped = false;
    void loadImage(path, side)
      .then((url) => {
        if (!stopped) setState({ key, url });
      })
      .catch(() => {});
    return () => {
      stopped = true;
    };
  }, [key, path, side, loadImage]);
  if (!path && src && /^https:\/\//i.test(src))
    return <img loading="lazy" src={src} alt={alt ?? ""} />;
  if (path && state?.key === key)
    return <img src={state.url} alt={alt ?? ""} />;
  return (
    <span className="md-rendered-image-placeholder" title={path ?? src}>
      {alt || path || src}
    </span>
  );
}

const MarkdownContent = memo(function MarkdownContent({
  source,
  components,
  eager,
  selected,
  height,
  prefix,
}: {
  source: string;
  components: Components;
  eager: boolean;
  selected: boolean;
  height: number;
  prefix: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  useEffect(() => {
    if (!visible && host.current)
      return observeBlock(host.current, () => setVisible(true));
  }, [visible]);
  return (
    <div ref={host} className="gitlab-markdown min-w-0 flex-1">
      {visible || selected ? (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={components}
          remarkRehypeOptions={{ clobberPrefix: prefix }}
        >
          {source}
        </ReactMarkdown>
      ) : (
        <div aria-hidden="true" style={{ minHeight: height }} />
      )}
    </div>
  );
});

interface BlockRange extends MarkdownRange {
  index: number;
}
function findBlock(ranges: BlockRange[], line: number) {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle].startLine <= line) low = middle + 1;
    else high = middle;
  }
  const range = ranges[low - 1];
  return range && range.endLine >= line ? range.index : -1;
}

export function MarkdownRenderedDiff({
  cacheKey,
  oldPath,
  newPath,
  loadDiff,
  loadImage,
  repoLinkBase,
  onOpenLink,
  commentable = false,
  selection,
  onSelectLine,
  inlineEditor,
  inlineThreads = EMPTY_THREADS,
}: {
  cacheKey: string;
  oldPath: string;
  newPath: string;
  loadDiff: () => Promise<MarkdownDiff>;
  loadImage?: ImageLoader;
  repoLinkBase?: { old: string; new: string } | null;
  onOpenLink?: (url: string) => void;
  commentable?: boolean;
  selection?: SplitDiffLineSelection | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
}) {
  const loader = useRef(loadDiff);
  loader.current = loadDiff;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [state, setState] = useState<{
    key: string;
    data?: MarkdownDiff;
    error?: string;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let stopped = false;
    setState(null);
    void loader
      .current()
      .then((data) => {
        if (!stopped) setState({ key: cacheKey, data });
      })
      .catch((reason) => {
        if (!stopped)
          setState({
            key: cacheKey,
            error: reason instanceof Error ? reason.message : String(reason),
          });
      });
    return () => {
      stopped = true;
    };
  }, [cacheKey, revision]);
  const data = state?.key === cacheKey ? state.data : undefined;
  const error = state?.key === cacheKey ? state.error : undefined;
  const ranges = useMemo(() => {
    const result: Record<RenderedMarkdownSide, BlockRange[]> = {
      old: [],
      new: [],
    };
    data?.blocks.forEach((block, index) => {
      if (block.oldRange) result.old.push({ ...block.oldRange, index });
      if (block.newRange) result.new.push({ ...block.newRange, index });
    });
    result.old.sort((left, right) => left.startLine - right.startLine);
    result.new.sort((left, right) => left.startLine - right.startLine);
    return result;
  }, [data]);
  const attachments = useMemo(() => {
    const result = new Map<number, SplitDiffInlineThread[]>();
    for (const thread of inlineThreads) {
      const index = findBlock(ranges[thread.side], thread.line);
      if (index >= 0) {
        const existing = result.get(index);
        if (existing) existing.push(thread);
        else result.set(index, [thread]);
      }
    }
    return result;
  }, [ranges, inlineThreads]);
  const endPoint = selection?.end;
  const endLine =
    endPoint?.side === "old" ? endPoint.oldLine : endPoint?.newLine;
  const editorIndex =
    endPoint && endLine != null
      ? findBlock(ranges[endPoint.side], endLine)
      : -1;
  useEffect(() => {
    if (editorIndex >= 0)
      editor.current?.scrollIntoView?.({ block: "nearest" });
  }, [editorIndex, endLine]);
  const components = useMemo(() => {
    const build = (side: RenderedMarkdownSide): Components => {
      const basePath = side === "old" ? oldPath : newPath;
      return {
        a: ({ href, children }) => (
          <a
            href={href}
            title={href}
            onClick={(event) => {
              event.preventDefault();
              if (!href) return;
              if (href.startsWith("#")) {
                const target = document.getElementById(href.slice(1));
                if (target && host.current?.contains(target))
                  target.scrollIntoView?.({ block: "nearest" });
                return;
              }
              if (/^https?:\/\//i.test(href)) {
                onOpenLink?.(href);
                return;
              }
              const path = resolveRepoPath(basePath, href);
              if (path && repoLinkBase) {
                const hash = href.includes("#")
                  ? href.slice(href.indexOf("#"))
                  : "";
                onOpenLink?.(
                  `${repoLinkBase[side]}${path.split("/").map(encodeURIComponent).join("/")}${hash}`,
                );
              }
            }}
          >
            {children}
          </a>
        ),
        img: ({ src, alt }) => (
          <MarkdownImage
            src={typeof src === "string" ? src : undefined}
            alt={alt}
            side={side}
            basePath={basePath}
            imageKey={cacheKey}
            loadImage={loadImage}
          />
        ),
        code: MarkdownCode,
        pre: MarkdownPre,
      };
    };
    return { old: build("old"), new: build("new") };
  }, [
    oldPath,
    newPath,
    cacheKey,
    loadImage,
    repoLinkBase?.old,
    repoLinkBase?.new,
    onOpenLink,
  ]);

  if (error)
    return (
      <div
        role="alert"
        className="flex gap-2 p-3 text-sm text-[color:var(--diff-removed)]"
      >
        <span>{error}</span>
        <button
          className="underline"
          onClick={() => setRevision((value) => value + 1)}
        >
          Retry
        </button>
      </div>
    );
  if (!data)
    return (
      <div className="p-4 text-sm text-[color:var(--diff-muted)]" role="status">
        Rendering markdown…
      </div>
    );
  return (
    <div
      ref={host}
      className="md-rendered-diff"
      aria-label={`Rendered markdown for ${newPath}`}
    >
      {data.blocks.map((block, index) => {
        const range = block.side === "old" ? block.oldRange : block.newRange;
        const selectedRange =
          selection?.start.side === "old" ? block.oldRange : block.newRange;
        const startLine =
          selection?.start.side === "old"
            ? selection.start.oldLine
            : selection?.start.newLine;
        const selected = Boolean(
          selectedRange &&
            startLine != null &&
            endLine != null &&
            selection?.start.side === selection?.end.side &&
            selectedRange.startLine <= Math.max(startLine, endLine) &&
            selectedRange.endLine >= Math.min(startLine, endLine),
        );
        const point = block.anchor;
        return (
          <div key={`${index}:${block.kind}`} style={{ order: index * 2 }}>
            <div
              className={`md-rendered-block md-rendered-${block.kind} ${selected ? "is-selected" : ""}`}
              data-kind={block.kind}
              data-start-line={range?.startLine}
              data-end-line={range?.endLine}
            >
              <span className="md-rendered-marker" aria-hidden="true">
                {block.kind === "added"
                  ? "+"
                  : block.kind === "removed"
                    ? "−"
                    : ""}
              </span>
              {commentable && onSelectLine && point ? (
                <button
                  type="button"
                  className="md-rendered-comment"
                  aria-label={`Comment on ${point.side} line ${point.side === "new" ? point.newLine : point.oldLine}`}
                  title={`Comment on line ${point.side === "new" ? point.newLine : point.oldLine}`}
                  onClick={(event) => onSelectLine(point, event.shiftKey)}
                >
                  <MessageSquare aria-hidden="true" />
                </button>
              ) : null}
              <MarkdownContent
                source={block.source}
                components={components[block.side]}
                eager={index < 12}
                selected={selected || attachments.has(index)}
                height={Math.max(
                  32,
                  Math.min(
                    240,
                    ((range?.endLine ?? 1) - (range?.startLine ?? 1) + 1) * 24,
                  ),
                )}
                prefix={`md-${generatedId}-${index}-`}
              />
            </div>
            {attachments.get(index)?.map((thread) => (
              <div key={thread.key} className="md-rendered-inline-thread">
                {thread.content}
              </div>
            ))}
          </div>
        );
      })}
      {editorIndex >= 0 && inlineEditor ? (
        <div
          ref={editor}
          className="md-rendered-inline-editor"
          style={{ order: editorIndex * 2 + 1 }}
        >
          {inlineEditor}
        </div>
      ) : null}
    </div>
  );
}

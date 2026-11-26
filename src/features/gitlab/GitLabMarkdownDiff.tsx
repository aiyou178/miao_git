import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { diffArrays } from "diff";
import { BookOpen, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export const RENDERED_MARKDOWN_CONTEXT_LINES = 10_000;

const MARKDOWN_PATH = /\.(md|markdown|mdown|mkd|mkdn)$/i;
const PATCH_CACHE_LIMIT = 32;
const IMAGE_CACHE_LIMIT = 128;
const MERMAID_MIN_ZOOM = 1;
const MERMAID_MAX_ZOOM = 3;
const MERMAID_ZOOM_STEP = 0.25;
const patchCache = new Map<string, Promise<string>>();
const imageCache = new Map<string, Promise<string>>();
const parser = unified().use(remarkParse).use(remarkGfm);

type MermaidRenderState =
  | { status: "loading" }
  | { status: "ready"; svg: string }
  | { status: "error"; message: string };

function mermaidTheme() {
  return document.documentElement.classList.contains("dark") ? "dark" : "default";
}

function clampMermaidZoom(value: number) {
  return Math.min(MERMAID_MAX_ZOOM, Math.max(MERMAID_MIN_ZOOM, value));
}

function MermaidDiagram({ source }: { source: string }) {
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const renderId = useRef(`miaogit-mermaid-${generatedId}`).current;
  const [dark, setDark] = useState(() => mermaidTheme() === "dark");
  const [zoom, setZoom] = useState(MERMAID_MIN_ZOOM);
  const [state, setState] = useState<MermaidRenderState>({ status: "loading" });

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      setDark(mermaidTheme() === "dark");
    });
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let stopped = false;
    setState({ status: "loading" });
    void (async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
        });
        const rendered = await mermaid.render(renderId, source.trim());
        if (!stopped) setState({ status: "ready", svg: rendered.svg });
      } catch (reason) {
        if (!stopped) {
          setState({
            status: "error",
            message: reason instanceof Error ? reason.message : String(reason),
          });
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [dark, renderId, source]);

  useEffect(() => {
    setZoom(MERMAID_MIN_ZOOM);
  }, [source]);

  const zoomIn = () => setZoom((value) => clampMermaidZoom(value + MERMAID_ZOOM_STEP));
  const zoomOut = () => setZoom((value) => clampMermaidZoom(value - MERMAID_ZOOM_STEP));
  const resetZoom = () => setZoom(MERMAID_MIN_ZOOM);
  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setZoom((value) => clampMermaidZoom(value * Math.exp(-event.deltaY * 0.01)));
  };

  if (state.status === "loading") {
    return (
      <div className="md-mermaid md-mermaid-loading" role="status">
        Rendering Mermaid diagram…
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="md-mermaid md-mermaid-error" role="alert">
        <span>Mermaid diagram failed to render: {state.message}</span>
        <pre>{source}</pre>
      </div>
    );
  }
  return (
    <div className="md-mermaid" data-mermaid="true">
      <div className="md-mermaid-toolbar" aria-label="Mermaid diagram controls">
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={zoom <= MERMAID_MIN_ZOOM}
          onClick={zoomOut}
        >
          <ZoomOut aria-hidden="true" />
        </button>
        <span aria-live="polite">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={zoom >= MERMAID_MAX_ZOOM}
          onClick={zoomIn}
        >
          <ZoomIn aria-hidden="true" />
        </button>
        <button type="button" aria-label="Reset zoom" title="Reset zoom" onClick={resetZoom}>
          <RotateCcw aria-hidden="true" />
        </button>
      </div>
      <div
        className="md-mermaid-viewport"
        data-zoom={zoom}
        onDoubleClick={() => setZoom((value) => (value === MERMAID_MIN_ZOOM ? 2 : MERMAID_MIN_ZOOM))}
        onWheel={handleWheel}
      >
        <div
          className="md-mermaid-canvas"
          role="img"
          aria-label="Mermaid diagram"
          style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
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
  const language = className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]?.toLowerCase();
  const source = String(children).replace(/\n$/, "");
  if (language === "mermaid") return <MermaidDiagram source={source} />;
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

function MarkdownPre({ children, ...props }: React.HTMLAttributes<HTMLPreElement>) {
  const child = Children.toArray(children).find((value) => isValidElement(value));
  if (isValidElement(child) && child.props["data-mermaid"] === "true") return child;
  return <pre {...props}>{children}</pre>;
}

export type RenderedMarkdownSide = "old" | "new";
export type RenderedMarkdownKind = "same" | "added" | "removed";

export interface RenderedMarkdownBlock {
  kind: RenderedMarkdownKind;
  side: RenderedMarkdownSide;
  source: string;
}

export interface PatchSides {
  oldText: string;
  newText: string;
  complete: boolean;
}

export function isMarkdownPath(path: string | null | undefined) {
  return Boolean(path && MARKDOWN_PATH.test(path));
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
    (isMarkdownPath(file.newPath) || isMarkdownPath(file.oldPath))
  );
}

export function patchSides(patch: string): PatchSides {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  const lines = patch.split("\n");
  let hunks = 0;
  let complete = true;
  let inHunk = false;
  let last: "old" | "new" | "both" | null = null;
  let oldNoNewline = false;
  let newNoNewline = false;
  lines.forEach((line, index) => {
    if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      hunks += 1;
      if (
        !match ||
        hunks > 1 ||
        Number(match[1]) > 1 ||
        Number(match[2]) > 1
      )
        complete = false;
      inHunk = true;
      return;
    }
    if (!inHunk) return;
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      return;
    }
    const marker = line[0];
    const text = line.slice(1);
    if (marker === " ") {
      oldLines.push(text);
      newLines.push(text);
      last = "both";
    } else if (marker === "-") {
      oldLines.push(text);
      last = "old";
    } else if (marker === "+") {
      newLines.push(text);
      last = "new";
    } else if (marker === "\\") {
      if (last === "old" || last === "both") oldNoNewline = true;
      if (last === "new" || last === "both") newNoNewline = true;
    } else if (line === "" && index < lines.length - 1) {
      oldLines.push("");
      newLines.push("");
      last = "both";
    }
  });
  const join = (values: string[], noNewline: boolean) =>
    values.length === 0 ? "" : values.join("\n") + (noNewline ? "" : "\n");
  return {
    oldText: join(oldLines, oldNoNewline),
    newText: join(newLines, newNoNewline),
    complete: complete && hunks > 0,
  };
}

export function markdownBlocks(text: string) {
  const blocks: string[] = [];
  let body = text;
  const frontmatter =
    /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (frontmatter) {
    blocks.push(`~~~~yaml\n${frontmatter[1]}\n~~~~`);
    body = text.slice(frontmatter[0].length);
  }
  const definitions: string[] = [];
  const lineStart = (offset: number) => body.lastIndexOf("\n", offset - 1) + 1;
  const slice = (node: {
    position?: { start: { offset?: number }; end: { offset?: number } };
  }) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start == null || end == null) return null;
    const value = body.slice(lineStart(start), end);
    return value.trim() ? value : null;
  };
  for (const node of parser.parse(body).children) {
    if (node.type === "definition") {
      const value = slice(node);
      if (value) definitions.push(value.trim());
    } else if (node.type === "list") {
      for (const item of node.children) {
        const value = slice(item);
        if (value) blocks.push(value);
      }
    } else {
      const value = slice(node);
      if (value) blocks.push(value);
    }
  }
  return { blocks, definitions: definitions.join("\n") };
}

function normalizeBlock(value: string) {
  return value.replace(/[ \t]+$/gm, "").trim();
}

export function diffMarkdown(oldText: string, newText: string) {
  const before = markdownBlocks(oldText);
  const after = markdownBlocks(newText);
  const changes = diffArrays(before.blocks, after.blocks, {
    comparator: (left, right) => normalizeBlock(left) === normalizeBlock(right),
  });
  const blocks: RenderedMarkdownBlock[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  for (let index = 0; index < changes.length; index += 1) {
    const change = changes[index];
    const next = changes[index + 1];
    const count = change.count ?? change.value.length;
    if (change.removed && next?.added && (next.count ?? next.value.length) === count) {
      for (let offset = 0; offset < count; offset += 1) {
        blocks.push({
          kind: "removed",
          side: "old",
          source: before.blocks[oldIndex + offset],
        });
        blocks.push({
          kind: "added",
          side: "new",
          source: after.blocks[newIndex + offset],
        });
      }
      oldIndex += count;
      newIndex += count;
      index += 1;
    } else if (change.removed) {
      for (let offset = 0; offset < count; offset += 1)
        blocks.push({
          kind: "removed",
          side: "old",
          source: before.blocks[oldIndex + offset],
        });
      oldIndex += count;
    } else if (change.added) {
      for (let offset = 0; offset < count; offset += 1)
        blocks.push({
          kind: "added",
          side: "new",
          source: after.blocks[newIndex + offset],
        });
      newIndex += count;
    } else {
      for (let offset = 0; offset < count; offset += 1)
        blocks.push({
          kind: "same",
          side: "new",
          source: after.blocks[newIndex + offset],
        });
      oldIndex += count;
      newIndex += count;
    }
  }
  return {
    blocks,
    definitions: { old: before.definitions, new: after.definitions },
  };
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
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.length ? parts.join("/") : null;
}

function remember<T>(cache: Map<string, Promise<T>>, limit: number, key: string, load: () => Promise<T>) {
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const value = load();
  cache.set(key, value);
  value.catch(() => {
    if (cache.get(key) === value) cache.delete(key);
  });
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest == null) break;
    cache.delete(oldest);
  }
  return value;
}

export function RenderedMarkdownToggle({
  active,
  onToggle,
  className = "",
}: {
  active: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border ${
        active
          ? "border-[color:var(--diff-focus)] bg-[color:var(--diff-hover)] text-[color:var(--diff-focus)]"
          : "border-[color:var(--diff-border)] text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-code)]"
      } ${className}`}
      aria-label="Rendered markdown"
      aria-pressed={active}
      title={active ? "Show source diff" : "Show rendered markdown"}
      onClick={onToggle}
    >
      <BookOpen className="h-3.5 w-3.5" />
    </button>
  );
}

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
  loadImage?: (path: string, side: RenderedMarkdownSide) => Promise<string>;
}) {
  const path = src ? resolveRepoPath(basePath, src) : null;
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({});
  useEffect(() => {
    if (!path || !loadImage) return;
    let stopped = false;
    setState({});
    remember(imageCache, IMAGE_CACHE_LIMIT, JSON.stringify([imageKey, side, path]), () =>
      loadImage(path, side),
    )
      .then((url) => {
        if (!stopped) setState({ url });
      })
      .catch(() => {
        if (!stopped) setState({ failed: true });
      });
    return () => {
      stopped = true;
    };
  }, [path, side, imageKey, loadImage]);
  if (!path) return src ? <img src={src} alt={alt ?? ""} /> : null;
  if (state.url) return <img src={state.url} alt={alt ?? ""} />;
  return (
    <span className="md-rendered-image-placeholder" title={path}>
      {alt || path}
    </span>
  );
}

export function MarkdownRenderedDiff({
  cacheKey,
  oldPath,
  newPath,
  loadPatch,
  loadImage,
  repoLinkBase,
  onOpenLink,
}: {
  cacheKey: string;
  oldPath: string;
  newPath: string;
  loadPatch: () => Promise<string>;
  loadImage?: (path: string, side: RenderedMarkdownSide) => Promise<string>;
  repoLinkBase?: string | null;
  onOpenLink?: (url: string) => void;
}) {
  const loader = useRef(loadPatch);
  loader.current = loadPatch;
  const [patch, setPatch] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let stopped = false;
    setPatch(null);
    setError(null);
    remember(patchCache, PATCH_CACHE_LIMIT, cacheKey, () => loader.current())
      .then((value) => {
        if (!stopped) setPatch(value);
      })
      .catch((reason) => {
        if (!stopped)
          setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      stopped = true;
    };
  }, [cacheKey, revision]);
  const rendered = useMemo(() => {
    if (patch == null) return null;
    const sides = patchSides(patch);
    return { complete: sides.complete, ...diffMarkdown(sides.oldText, sides.newText) };
  }, [patch]);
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
              if (!href || !onOpenLink) return;
              if (/^https?:\/\//i.test(href)) {
                onOpenLink(href);
                return;
              }
              const path = resolveRepoPath(basePath, href);
              if (path && repoLinkBase) {
                const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
                onOpenLink(`${repoLinkBase}${path.split("/").map(encodeURIComponent).join("/")}${hash}`);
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
  }, [oldPath, newPath, cacheKey, loadImage, repoLinkBase, onOpenLink]);

  if (error)
    return (
      <div role="alert" className="flex gap-2 p-3 text-sm text-[color:var(--diff-removed)]">
        <span>{error}</span>
        <button className="underline" onClick={() => setRevision((value) => value + 1)}>
          Retry
        </button>
      </div>
    );
  if (!rendered)
    return (
      <div className="p-4 text-sm text-[color:var(--diff-muted)]" role="status">
        Rendering markdown…
      </div>
    );
  return (
    <div className="md-rendered-diff" aria-label={`Rendered markdown for ${newPath}`}>
      {!rendered.complete && (
        <div className="md-rendered-partial" role="status">
          Partial file
        </div>
      )}
      {rendered.blocks.map((block, index) => {
        const definitions = rendered.definitions[block.side];
        return (
          <div
            key={`${index}:${block.kind}`}
            className={`md-rendered-block md-rendered-${block.kind}`}
            data-kind={block.kind}
          >
            <span className="md-rendered-marker" aria-hidden="true">
              {block.kind === "added" ? "+" : block.kind === "removed" ? "−" : ""}
            </span>
            <div className="gitlab-markdown min-w-0 flex-1">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={components[block.side]}>
                {definitions ? `${block.source}\n\n${definitions}` : block.source}
              </ReactMarkdown>
            </div>
          </div>
        );
      })}
    </div>
  );
}

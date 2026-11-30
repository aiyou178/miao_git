import { useEffect, useRef, useState } from "react";
import {
  Image as ImageIcon,
  ImageOff,
  Loader2,
  Maximize,
  Scan,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { DiffFile, ReviewDiffBlob } from "./types";

export type ImageSide = "old" | "new";
export type ImageErrors = Partial<Record<ImageSide, string>>;
export function isImageDiffFile(file: DiffFile) {
  return /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(
    file.newPath || file.oldPath,
  );
}
export function imageDiffSides(file: DiffFile): ImageSide[] {
  return file.changeKind === "added"
    ? ["new"]
    : file.changeKind === "deleted"
      ? ["old"]
      : ["old", "new"];
}
export function ImagePreviewToggle({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`icon-button h-7 w-7 border ${active ? "text-primary" : ""}`}
      aria-label="Rendered image"
      aria-pressed={active}
      title={active ? "Show source diff" : "Show rendered image"}
      onClick={onToggle}
    >
      <ImageIcon className="h-3.5 w-3.5" />
    </button>
  );
}
export function ImageDiffPreview({
  blobs,
  error = null,
  errors = {},
  sides,
  onRetry,
}: {
  blobs: Partial<Record<ImageSide, ReviewDiffBlob>>;
  error?: string | null;
  errors?: ImageErrors;
  sides?: ImageSide[];
  onRetry?: () => void;
}) {
  const present =
    sides ?? (["old", "new"] as const).filter((side) => blobs[side]);
  return (
    <div
      className={`grid h-full min-h-0 min-w-0 ${present.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}
      aria-label="Image diff"
    >
      {(present.length ? present : ["new" as const]).map((side) => (
        <ImagePane
          key={`${side}:${blobs[side]?.path}`}
          side={side}
          blob={blobs[side]}
          error={errors[side] ?? error}
          onRetry={onRetry}
        />
      ))}
    </div>
  );
}
function ImagePane({
  blob,
  side,
  error,
  onRetry,
}: {
  blob?: ReviewDiffBlob;
  side: ImageSide;
  error?: string | null;
  onRetry?: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const current = useRef(zoom);
  current.current = zoom;
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [decodeError, setDecodeError] = useState(false);
  useEffect(() => {
    setDecodeError(false);
    setDimensions({ width: 0, height: 0 });
    setZoom(null);
  }, [blob?.dataUrl]);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const scale = (n: number) => setZoom(Math.min(8, Math.max(0.1, n)));
  const fitScale = () => {
    const el = viewport.current;
    return el && dimensions.width
      ? Math.min(
          1,
          (el.clientWidth - 32) / dimensions.width,
          (el.clientHeight - 32) / dimensions.height,
        )
      : 1;
  };
  const base = () => current.current ?? fitScale();
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      scale(base() * Math.exp(-e.deltaY * 0.01));
    };
    let initial = 1;
    const start = (e: Event) => {
      e.preventDefault();
      initial = base();
    };
    const change = (e: Event) => {
      e.preventDefault();
      const value = (e as Event & { scale: number }).scale;
      if (Number.isFinite(value)) scale(initial * value);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", start, { passive: false });
    el.addEventListener("gesturechange", change, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", start);
      el.removeEventListener("gesturechange", change);
    };
  }, [blob, dimensions.width, dimensions.height]);
  const failure = decodeError ? "Image could not be decoded." : error;
  return (
    <figure className="flex min-h-0 min-w-0 flex-col border-r border-[color:var(--diff-border)]">
      <figcaption className="flex min-h-9 flex-wrap items-center gap-2 border-b border-[color:var(--diff-border)] px-3 py-1 text-[11px] text-[color:var(--diff-muted)]">
        <span className="font-medium capitalize">{side}</span>
        <span className="min-w-0 flex-1 truncate" title={blob?.path}>
          {blob?.path}
        </span>
        {blob && (
          <span>
            {blob.size < 1024
              ? `${blob.size} B`
              : `${(blob.size / 1024).toFixed(1)} KiB`}
          </span>
        )}
        {dimensions.width > 0 && (
          <span>
            {dimensions.width} × {dimensions.height}
          </span>
        )}
      </figcaption>
      {blob && !decodeError && (
        <div
          className="flex h-8 flex-none items-center justify-end gap-1 border-b border-[color:var(--diff-border)] px-2"
          role="group"
          aria-label={`${side} image controls`}
        >
          <button
            className="icon-button h-6 w-6"
            aria-label={`Zoom out ${side} image`}
            onClick={() => scale(base() / 1.25)}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span
            className="min-w-10 text-center text-[11px] tabular-nums"
            aria-live="polite"
          >
            {zoom === null ? "Fit" : `${Math.round(zoom * 100)}%`}
          </span>
          <button
            className="icon-button h-6 w-6"
            aria-label={`Zoom in ${side} image`}
            onClick={() => scale(base() * 1.25)}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            className="icon-button h-6 w-6"
            aria-label={`Actual size ${side} image`}
            title="Actual size"
            onClick={() => setZoom(1)}
          >
            <Scan className="h-3.5 w-3.5" />
          </button>
          <button
            className="icon-button h-6 w-6"
            aria-label={`Fit ${side} image`}
            title="Fit image"
            onClick={() => setZoom(null)}
          >
            <Maximize className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div
        ref={viewport}
        className="relative min-h-0 flex-1 overflow-auto"
        tabIndex={0}
        aria-label={`${side} image viewport`}
        data-zoom={zoom ?? "fit"}
        style={{
          backgroundColor: "var(--diff-background)",
          backgroundImage:
            "conic-gradient(var(--diff-surface) 25%,transparent 0 50%,var(--diff-surface) 0 75%,transparent 0)",
          backgroundSize: "16px 16px",
          cursor: zoom !== null ? "grab" : undefined,
        }}
        onDoubleClick={() => setZoom((value) => (value === null ? 1 : null))}
        onPointerDown={(e) => {
          if (e.button !== 0 || zoom === null) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          drag.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            left: e.currentTarget.scrollLeft,
            top: e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d?.id !== e.pointerId) return;
          e.currentTarget.scrollLeft = d.left - (e.clientX - d.x);
          e.currentTarget.scrollTop = d.top - (e.clientY - d.y);
        }}
        onPointerUp={(e) => {
          drag.current = null;
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {blob && !decodeError ? (
          <div
            className={
              zoom === null
                ? "absolute inset-0 p-4"
                : "grid min-h-full min-w-full place-items-center p-4"
            }
            style={
              zoom !== null && dimensions.width
                ? {
                    width: dimensions.width * zoom + 32,
                    height: dimensions.height * zoom + 32,
                  }
                : undefined
            }
          >
            <img
              src={blob.dataUrl}
              alt={`${side} version of ${blob.path}`}
              draggable={false}
              onLoad={(e) =>
                setDimensions({
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                })
              }
              onError={() => setDecodeError(true)}
              className={
                zoom === null
                  ? "h-full w-full object-scale-down"
                  : "max-w-none shadow-lg"
              }
              style={
                zoom !== null && dimensions.width
                  ? {
                      width: dimensions.width * zoom,
                      height: dimensions.height * zoom,
                    }
                  : undefined
              }
            />
          </div>
        ) : (
          <div
            className="grid h-full place-items-center p-4 text-center text-xs text-[color:var(--diff-muted)]"
            role={failure ? "alert" : "status"}
          >
            {failure ? (
              <div>
                <ImageOff className="mx-auto mb-2 h-6 w-6" />
                {failure}
                {onRetry && (
                  <button className="block w-full underline" onClick={onRetry}>
                    Retry image
                  </button>
                )}
              </div>
            ) : (
              <Loader2
                className="h-5 w-5 animate-spin"
                aria-label={`Loading ${side} image`}
              />
            )}
          </div>
        )}
      </div>
    </figure>
  );
}

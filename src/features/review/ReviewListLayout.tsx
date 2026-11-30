import { useEffect, useRef, useState, type ReactNode } from "react";

const WIDTH_KEY = "miaogit.review-list-width";
const VISIBILITY_KEY = "miaogit.review-list-visible";
const MIN_WIDTH = 272;
const MAX_WIDTH = 720;
const MIN_DETAIL_WIDTH = 480;
const HANDLE_WIDTH = 8;

function readWidth() {
  try {
    const value = localStorage.getItem(WIDTH_KEY);
    const width = value === null ? NaN : Number(value);
    return Number.isFinite(width)
      ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))
      : null;
  } catch {
    return null;
  }
}

function persistWidth(width: number | null) {
  try {
    if (width === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // Resizing remains available when persistent storage is unavailable.
  }
}

export function useReviewListVisibility() {
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(VISIBILITY_KEY) !== "false";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(VISIBILITY_KEY, String(visible));
    } catch {
      // The list can still be toggled without persistent storage.
    }
  }, [visible]);
  return [visible, () => setVisible((value) => !value)] as const;
}

export function ReviewListLayout({
  embedded,
  listVisible,
  children,
}: {
  embedded: boolean;
  listVisible: boolean;
  children: [ReactNode, ReactNode];
}) {
  const root = useRef<HTMLDivElement>(null);
  const [preferredWidth, setPreferredWidth] = useState(readWidth);
  const [containerWidth, setContainerWidth] = useState(0);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    width: number;
  } | null>(null);
  const maximum =
    containerWidth > 0
      ? Math.max(
          MIN_WIDTH,
          Math.min(MAX_WIDTH, containerWidth - HANDLE_WIDTH - MIN_DETAIL_WIDTH),
        )
      : MAX_WIDTH;
  const clamp = (value: number) =>
    Math.round(Math.max(MIN_WIDTH, Math.min(maximum, value)));
  const width = clamp(
    preferredWidth ?? (containerWidth > 0 ? containerWidth * 0.3 : 360),
  );
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => {
    if (embedded || !root.current) return;
    const element = root.current;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setContainerWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [embedded]);

  const finish = () => {
    if (!drag.current) return;
    persistWidth(widthRef.current);
    drag.current = null;
    setResizing(false);
  };
  useEffect(() => {
    if (!listVisible) finish();
  }, [listVisible]);
  useEffect(() => {
    if (!resizing) return;
    const previousCursor = document.body.style.cursor;
    const previousSelection = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("blur", finish);
    return () => {
      if (drag.current) {
        persistWidth(widthRef.current);
        drag.current = null;
      }
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelection;
      window.removeEventListener("blur", finish);
    };
  }, [resizing]);

  const resize = (requested: number) => {
    const next = clamp(requested);
    widthRef.current = next;
    setPreferredWidth(next);
    return next;
  };

  return (
    <div
      ref={root}
      className={embedded ? "contents" : "grid min-h-0 min-w-0 flex-1"}
      style={
        embedded
          ? undefined
          : {
              gridTemplateColumns: listVisible
                ? `${width}px ${HANDLE_WIDTH}px minmax(0, 1fr)`
                : "minmax(0, 1fr)",
            }
      }
    >
      {children[0]}
      {!embedded && listVisible && (
        <div
          role="separator"
          aria-label="Resize merge request list"
          aria-orientation="vertical"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={maximum}
          aria-valuenow={width}
          tabIndex={0}
          title="Drag to resize the merge request list. Double-click to reset."
          className={`group relative z-10 cursor-col-resize touch-none outline-none hover:bg-primary/10 focus-visible:bg-primary/10 ${resizing ? "bg-primary/10" : "bg-border/20"}`}
          onPointerDown={(event) => {
            if (event.button !== 0 || event.isPrimary === false) return;
            event.preventDefault();
            drag.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              width,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setResizing(true);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || start.pointerId !== event.pointerId) return;
            resize(start.width + event.clientX - start.startX);
          }}
          onPointerUp={(event) => {
            const start = drag.current;
            if (!start || start.pointerId !== event.pointerId) return;
            resize(start.width + event.clientX - start.startX);
            finish();
            if (event.currentTarget.hasPointerCapture?.(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={finish}
          onLostPointerCapture={finish}
          onDoubleClick={() => {
            setPreferredWidth(null);
            persistWidth(null);
          }}
          onKeyDown={(event) => {
            let requested: number;
            if (event.key === "ArrowLeft") requested = width - 24;
            else if (event.key === "ArrowRight") requested = width + 24;
            else if (event.key === "Home") requested = MIN_WIDTH;
            else if (event.key === "End") requested = maximum;
            else return;
            event.preventDefault();
            persistWidth(resize(requested));
          }}
        >
          <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border group-hover:bg-primary/60 group-focus-visible:bg-primary" />
        </div>
      )}
      {children[1]}
    </div>
  );
}

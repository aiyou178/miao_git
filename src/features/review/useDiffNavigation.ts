import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

// Keep a requested file/occurrence in place while lazy files change the layout.
// A deliberate interaction with the diff hands scrolling back to the reader.
export function useDiffNavigation(
  viewport: RefObject<HTMLElement>,
  request: string | number | null,
  reveal: () => void,
) {
  const latest = useRef(reveal);
  const pending = useRef(false);
  const frame = useRef<number | null>(null);
  const schedule = useCallback(() => {
    if (!pending.current || frame.current != null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      if (pending.current && !viewport.current?.closest("[hidden]")) latest.current();
    });
  }, [viewport]);
  useLayoutEffect(() => {
    latest.current = reveal;
    schedule();
  });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (request == null || !element) return;
    pending.current = true;
    const root = element.closest<HTMLElement>("[data-diff-scroll-root]") ?? element;
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(element);
    Array.from(root.children).forEach(child => {
      if (!(child instanceof HTMLElement && "diffSpacer" in child.dataset)) {
        observer.observe(child);
      }
    });
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    const cancel = () => {
      pending.current = false;
      observer.disconnect();
      events.forEach(event => root.removeEventListener(event, cancel));
      if (frame.current != null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
    events.forEach(event => root.addEventListener(event, cancel, { passive: true }));
    schedule();
    return cancel;
  }, [viewport, request, schedule]);
}

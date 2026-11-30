import { useEffect, type RefObject } from "react";

// WebKit can blur an editor to the document during native focus handoffs or
// layout updates. Recover only focus the user has not deliberately handed off.
export function useCommentInputFocus(input: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const document = element.ownerDocument;
    const window = document.defaultView;
    if (!window) return;
    let retained = document.activeElement === element;
    let frame: number | null = null;
    let selection = {
      start: element.selectionStart,
      end: element.selectionEnd,
      direction: element.selectionDirection,
      scrollTop: element.scrollTop,
      scrollLeft: element.scrollLeft,
    };
    const remember = () => {
      selection = {
        start: element.selectionStart,
        end: element.selectionEnd,
        direction: element.selectionDirection,
        scrollTop: element.scrollTop,
        scrollLeft: element.scrollLeft,
      };
    };
    const cancel = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
    };
    const release = () => { retained = false; cancel(); };
    const recover = () => {
      cancel();
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const active = document.activeElement;
        if (!retained || !element.isConnected || element.disabled ||
          element.closest("[hidden], [inert]") ||
          window.getComputedStyle(element).visibility === "hidden" ||
          !element.getClientRects().length || !document.hasFocus() ||
          document.visibilityState === "hidden" ||
          (active && active !== document.body && active !== document.documentElement && active !== element))
          return;
        // A native window blur can leave the DOM's activeElement unchanged.
        // Refocusing that element also restores WebKit's input selection.
        const saved = selection;
        element.focus({ preventScroll: true });
        element.setSelectionRange(saved.start, saved.end, saved.direction);
        element.scrollTop = saved.scrollTop;
        element.scrollLeft = saved.scrollLeft;
      });
    };
    const focus = () => { retained = true; remember(); };
    const blur = (event: FocusEvent) => {
      remember();
      if (event.relatedTarget) release();
      else if (retained) recover();
    };
    const pointer = (event: Event) => {
      if (event.target !== element) release();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Tab" || event.key === "Escape" ||
        ((event.metaKey || event.ctrlKey) && /^[1-9fr]$/i.test(event.key) && !event.isComposing))
        release();
    };
    const windowBlur = (event: FocusEvent) => {
      if (event.target === event.currentTarget) { remember(); cancel(); }
    };
    const windowFocus = (event: FocusEvent) => {
      if (event.target === event.currentTarget && retained) recover();
    };
    element.addEventListener("focus", focus);
    element.addEventListener("blur", blur);
    element.addEventListener("select", remember);
    element.addEventListener("input", remember);
    element.addEventListener("keyup", remember);
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("mousedown", pointer, true);
    document.addEventListener("touchstart", pointer, true);
    document.addEventListener("keydown", keyboard, true);
    window.addEventListener("blur", windowBlur);
    window.addEventListener("focus", windowFocus);
    return () => {
      release();
      element.removeEventListener("focus", focus);
      element.removeEventListener("blur", blur);
      element.removeEventListener("select", remember);
      element.removeEventListener("input", remember);
      element.removeEventListener("keyup", remember);
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("mousedown", pointer, true);
      document.removeEventListener("touchstart", pointer, true);
      document.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("blur", windowBlur);
      window.removeEventListener("focus", windowFocus);
    };
  }, [input]);
}

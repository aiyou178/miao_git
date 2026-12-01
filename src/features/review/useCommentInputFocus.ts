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
    const documentTarget = (target: EventTarget | null) =>
      !target || target === document || target === document.body || target === document.documentElement;
    const recover = () => {
      if (!retained || !documentTarget(document.activeElement) ||
        !document.hasFocus() || document.visibilityState === "hidden" ||
        !element.isConnected || element.disabled || element.closest("[hidden], [inert]") ||
        !element.getClientRects().length || window.getComputedStyle(element).visibility === "hidden")
        return;
      const saved = selection;
      element.focus({ preventScroll: true });
      if (document.activeElement !== element) return;
      element.setSelectionRange(saved.start, saved.end, saved.direction);
      element.scrollTop = saved.scrollTop;
      element.scrollLeft = saved.scrollLeft;
      remember();
    };
    const scheduleRecovery = () => {
      if (!retained || frame !== null) return;
      // Let the current focus transition finish, but do not wait for paint
      // before accepting another keystroke. Layout can settle a frame later.
      const scheduled = window.requestAnimationFrame(() => {
        frame = null;
        recover();
      });
      frame = scheduled;
      queueMicrotask(() => { if (frame === scheduled) recover(); });
    };
    const focus = () => { cancel(); retained = true; remember(); };
    const blur = (event: FocusEvent) => {
      remember();
      if (documentTarget(event.relatedTarget)) scheduleRecovery();
      else release();
    };
    const focusEntered = (event: FocusEvent) => {
      if (event.target !== element && !documentTarget(event.target)) release();
    };
    const pointer = (event: Event) => {
      if (event.target !== element) release();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Tab" || event.key === "Escape" ||
        ((event.metaKey || event.ctrlKey) && /^[1-9fr]$/i.test(event.key))) {
        release();
      } else if (documentTarget(event.target)) {
        recover();
      }
    };
    const windowBlur = (event: FocusEvent) => {
      if (event.target === event.currentTarget) { remember(); cancel(); }
    };
    const windowFocus = (event: FocusEvent) => {
      if (event.target === event.currentTarget) scheduleRecovery();
    };
    element.addEventListener("focus", focus);
    element.addEventListener("blur", blur);
    element.addEventListener("select", remember);
    element.addEventListener("input", remember);
    element.addEventListener("keyup", remember);
    document.addEventListener("focusin", focusEntered, true);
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
      document.removeEventListener("focusin", focusEntered, true);
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("mousedown", pointer, true);
      document.removeEventListener("touchstart", pointer, true);
      document.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("blur", windowBlur);
      window.removeEventListener("focus", windowFocus);
    };
  }, [input]);
}

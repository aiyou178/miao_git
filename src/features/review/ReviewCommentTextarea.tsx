import { forwardRef, useCallback, useEffect, useLayoutEffect, useId, useRef, useState, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { reviewClient } from "./client";
import { useCommentInputFocus } from "./useCommentInputFocus";

type Suggestion = { iid: string; title: string; reference: string };
type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  connectionId: string;
  projectId: string;
  value: string;
  onValueChange: (value: string) => void;
  suggestionsEnabled?: boolean;
};

export const ReviewCommentTextarea = forwardRef<HTMLTextAreaElement, Props>(function ReviewCommentTextarea(
  { connectionId, projectId, value, onValueChange, suggestionsEnabled = true, onKeyDown, onSelect, onBlur, onFocus, onCompositionStart, onCompositionEnd, ...props }, forwardedRef,
) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  useCommentInputFocus(input);
  const setInput = useCallback((element: HTMLTextAreaElement | null) => {
    input.current = element;
    if (typeof forwardedRef === "function") forwardedRef(element);
    else if (forwardedRef) forwardedRef.current = element;
  }, [forwardedRef]);
  const pendingCaret = useRef<number | null>(null);
  const composing = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  const id = useId();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState(0);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 300 });
  const prefix = value.slice(0, caret);
  const match = suggestionsEnabled && focused && !isComposing ? prefix.match(/(?:^|[\s(\[])([@~#!])([^\s@~#!]{0,80})$/) : null;
  const marker = match?.[1];
  const query = match?.[2] ?? "";
  const key = marker ? `${connectionId}:${projectId}:${caret}:${prefix}` : "";
  const open = !!marker && dismissed !== key;
  // The suffix belongs to the same token when editing in the middle of it.
  const start = caret - query.length - 1;
  const end = caret + (value.slice(caret).match(/^[^\s@~#!)\],;]*/)?.[0].length ?? 0);

  useEffect(() => {
    let active = true;
    setItems([]);
    setSelected(0);
    setError(false);
    if (!open) { setLoading(false); return; }
    setLoading(true);
    const timer = window.setTimeout(() => {
      const request: Promise<Suggestion[]> = marker === "@"
        ? reviewClient.listReviewProjectUsers(connectionId, projectId, query).then(users => {
            const normalized = query.toLocaleLowerCase();
            return [...users].sort((a, b) => {
              const rank = (u: typeof a) => Number(!(u.username.toLocaleLowerCase().startsWith(normalized) || u.name.toLocaleLowerCase().startsWith(normalized)));
              return rank(a) - rank(b);
            }).slice(0, 10).map(user => ({ iid: user.id, title: user.name || user.username, reference: `@${user.username}` }));
          })
        : marker === "~"
          ? reviewClient.listReviewProjectLabels(connectionId, projectId, query).then(labels => labels.slice(0, 10).map(label => ({ iid: label.id, title: label.name, reference: label.name.includes(" ") ? `~"${label.name}"` : `~${label.name}` })))
          : query ? reviewClient.searchReviewReferences(connectionId, projectId, marker === "#" ? "issue" : "merge_request", query) : Promise.resolve([]);
      void request.then(result => { if (active) setItems(result); })
        .catch(() => { if (active) setError(true); })
        .finally(() => { if (active) setLoading(false); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, marker, query, connectionId, projectId]);

  useEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = input.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(420, window.innerWidth - 16);
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + 240 < window.innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - 244), width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${id}-${selected}`)?.scrollIntoView?.({ block: "nearest" });
  }, [id, selected, open]);

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    const next = pendingCaret.current;
    pendingCaret.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(next, next);
    setCaret(next);
  }, [value]);

  const insert = (item: Suggestion) => {
    const suffix = value.slice(end);
    const insertion = item.reference + (suffix.startsWith(" ") ? "" : " ");
    pendingCaret.current = start + insertion.length;
    onValueChange(value.slice(0, start) + insertion + suffix);
    setDismissed(key);

  };
  return <>
    <textarea {...props} value={value} ref={setInput}
      aria-autocomplete="list" aria-controls={open ? id : undefined} aria-expanded={open}
      aria-activedescendant={open && items[selected] ? `${id}-${selected}` : undefined}
      onFocus={event => { setFocused(true); setCaret(event.currentTarget.selectionStart); onFocus?.(event); }}
      onBlur={event => { setFocused(false); onBlur?.(event); }}
      onChange={event => { onValueChange(event.currentTarget.value); setCaret(event.currentTarget.selectionStart); setDismissed(null); }}
      onSelect={event => { setCaret(event.currentTarget.selectionStart); onSelect?.(event); }}
      onCompositionStart={event => { composing.current = true; setIsComposing(true); onCompositionStart?.(event); }}
      onCompositionEnd={event => { composing.current = false; setIsComposing(false); setCaret(event.currentTarget.selectionStart); setDismissed(null); onCompositionEnd?.(event); }}
      onKeyDown={event => {
        if (!composing.current && !event.nativeEvent.isComposing && open) {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDismissed(key); return; }
          if (items.length && !loading && ["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key) && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault(); event.stopPropagation();
            if (event.key === "ArrowDown" || event.key === "ArrowUp") setSelected(index => (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
            else insert(items[selected]);
            return;
          }
        }
        onKeyDown?.(event);
      }} />
    {open && createPortal(<div id={id} role="listbox" aria-label="Review reference suggestions" style={{ position: "fixed", ...position, zIndex: 10000, maxHeight: 240, overflowY: "auto" }} className="rounded-lg border border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] text-[color:var(--diff-code)] shadow-xl">
      {loading || error || !items.length ? <div role="status" className="px-3 py-2 text-xs">{loading ? "Searching Review…" : error ? "Could not load Review suggestions" : "No matching Review references"}</div> : items.map((item, index) => <button key={item.iid} id={`${id}-${index}`} type="button" role="option" aria-selected={index === selected} className={`flex w-full items-center gap-3 px-3 py-2 text-left text-xs hover:bg-[color:var(--diff-hover)] ${index === selected ? "bg-[color:var(--diff-hover)]" : ""}`}
        onMouseDown={event => event.preventDefault()} onClick={() => insert(item)}><span className="font-mono font-semibold">{item.reference}</span><span className="truncate">{item.title}</span></button>)}
    </div>, document.body)}
  </>;
});

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { useDiffNavigation } from "../../features/review/useDiffNavigation";

function Navigation({ request, reveal }: { request: number; reveal: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useDiffNavigation(root, request, reveal);
  return <div ref={root} data-testid="diff-navigation"><section /></div>;
}

describe("diff navigation", () => {
  it.each(["wheel", "touchstart", "pointerdown", "keydown"])("releases layout observation on %s and resumes for a new request", async (event) => {
    const observers: { notify: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
    const OriginalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      disconnect = vi.fn();
      constructor(notify: () => void) { observers.push({ notify, disconnect: this.disconnect }); }
      observe() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      const reveal = vi.fn();
      const view = render(<Navigation request={1} reveal={reveal} />);
      await waitFor(() => expect(reveal).toHaveBeenCalledTimes(1));
      fireEvent(screen.getByTestId("diff-navigation"), new Event(event, { bubbles: true }));
      expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
      act(() => observers[0].notify());
      view.rerender(<Navigation request={1} reveal={reveal} />);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(reveal).toHaveBeenCalledTimes(1);

      view.rerender(<Navigation request={2} reveal={reveal} />);
      await waitFor(() => expect(reveal).toHaveBeenCalledTimes(2));
      view.unmount();
      expect(observers[1].disconnect).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = OriginalObserver;
    }
  });
});

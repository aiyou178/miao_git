import { useCallback, useEffect, useState } from "react";
import { PanelLeft, PanelTop, X } from "lucide-react";
import { writePreference } from "./persistence";

export type WebTabLayout = "horizontal" | "vertical";

export const TAB_LAYOUT_KEY = "miaogit.tab-layout";
export const TABS_OPEN_KEY = "miaogit.web-tabs-open";

function parseTabLayout(value: string | null): WebTabLayout {
  return value === "vertical" ? "vertical" : "horizontal";
}

function readTabLayout(): WebTabLayout {
  try {
    return parseTabLayout(localStorage.getItem(TAB_LAYOUT_KEY));
  } catch {
    return "horizontal";
  }
}

function parseTabsOpen(value: string | null): boolean {
  return value !== "false";
}

function readTabsOpen(): boolean {
  try {
    return parseTabsOpen(localStorage.getItem(TABS_OPEN_KEY));
  } catch {
    return true;
  }
}

export function useWebTabLayout() {
  const [tabLayout, setLayoutState] = useState<WebTabLayout>(readTabLayout);

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === TAB_LAYOUT_KEY || event.key === null) {
        setLayoutState(parseTabLayout(event.newValue));
      }
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);

  const setTabLayout = useCallback((next: WebTabLayout) => {
    setLayoutState(next);
    writePreference(TAB_LAYOUT_KEY, next);
  }, []);

  return [tabLayout, setTabLayout] as const;
}

export function useWebTabsOpen() {
  const [tabsOpen, setOpenState] = useState<boolean>(readTabsOpen);

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === TABS_OPEN_KEY || event.key === null) {
        setOpenState(parseTabsOpen(event.newValue));
      }
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);

  const setTabsOpen = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    setOpenState((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      writePreference(TABS_OPEN_KEY, String(resolved));
      return resolved;
    });
  }, []);

  return [tabsOpen, setTabsOpen] as const;
}

export function ShellSettingsDialog({
  tabLayout,
  onTabLayoutChange,
  onClose,
}: {
  tabLayout: WebTabLayout;
  onTabLayoutChange: (layout: WebTabLayout) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop z-[80]"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card max-w-md">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">Settings</h2>
          <button
            type="button"
            className="icon-button ml-auto"
            aria-label="Close settings"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <fieldset className="mt-5">
          <legend className="mb-2 text-sm font-medium">Web tabs layout</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: "horizontal", label: "Horizontal", Icon: PanelTop },
                { value: "vertical", label: "Vertical", Icon: PanelLeft },
              ] as const
            ).map(({ value, label, Icon }) => (
              <label
                key={value}
                className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ${
                  tabLayout === value
                    ? "border-primary bg-primary/5 text-foreground"
                    : "border-border text-muted-foreground hover:bg-accent"
                }`}
              >
                <input
                  type="radio"
                  name="web-tabs-layout"
                  value={value}
                  checked={tabLayout === value}
                  className="h-4 w-4 accent-primary"
                  onChange={() => onTabLayoutChange(value)}
                />
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </div>
  );
}

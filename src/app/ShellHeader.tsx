import type { ReactNode } from "react";
import { GitPullRequest, Settings } from "lucide-react";
import { ThemeControl, useTheme } from "./ThemeControl";

export interface ShellNavigationProps {
  mode: "website" | "reviews";
  tabsOpen: boolean;
  settingsOpen: boolean;
  onWebTabsClick: () => void;
  onSelectReviews: () => void;
  onOpenSettings: () => void;
}

export function ShellHeader({
  mode,
  tabsOpen,
  settingsOpen,
  onWebTabsClick,
  onSelectReviews,
  onOpenSettings,
  children,
}: ShellNavigationProps & { children: ReactNode }) {
  const { preference, setPreference } = useTheme();
  return <header className="relative z-[70] flex h-shell-header shrink-0 items-center gap-2 border-b bg-card px-2.5">
    <button
      type="button"
      className={`icon-button h-9 w-9 shrink-0 p-0.5 ${mode === "website" && tabsOpen ? "bg-accent" : ""}`}
      aria-label="Web tabs"
      title={mode === "website" ? (tabsOpen ? "Collapse web tabs" : "Expand web tabs") : "Web tabs"}
      aria-pressed={mode === "website"}
      aria-expanded={mode === "website" && tabsOpen}
      onClick={onWebTabsClick}
    >
      <img src="/branding/logo-192.png" width="28" height="28" alt="" className="h-7 w-7 rounded" />
    </button>
    {children}
    <button
      type="button"
      className={`icon-button shrink-0 ${mode === "reviews" ? "bg-accent text-foreground" : ""}`}
      aria-label="Aggregated reviews"
      title="Aggregated reviews"
      aria-pressed={mode === "reviews"}
      onClick={onSelectReviews}
    >
      <GitPullRequest className="h-4 w-4" />
    </button>
    <button
      type="button"
      className={`icon-button shrink-0 ${settingsOpen ? "bg-accent text-foreground" : ""}`}
      aria-label="Settings"
      title="Settings"
      aria-haspopup="dialog"
      aria-expanded={settingsOpen}
      onClick={onOpenSettings}
    >
      <Settings className="h-4 w-4" />
    </button>
    <ThemeControl preference={preference} onPreferenceChange={setPreference} />
  </header>;
}

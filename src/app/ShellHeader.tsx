import type { ReactNode } from "react";
import { ThemeControl, useTheme } from "./ThemeControl";

export function ShellHeader({ children }: { children: ReactNode }) {
  const { preference, setPreference } = useTheme();
  return <header className="relative z-[70] flex h-shell-header shrink-0 items-center gap-3 border-b bg-card px-3">
    <img src="/branding/logo-192.png" width="32" height="32" alt="" />
    <span className="mr-1 font-semibold">MiaoGit</span>
    {children}
    <ThemeControl preference={preference} onPreferenceChange={setPreference} />
  </header>;
}

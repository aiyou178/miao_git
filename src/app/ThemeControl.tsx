import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { writePreference } from './persistence';

export type ThemePreference = 'system' | 'light' | 'dark';

const THEME_KEY = 'miaogit-theme';
const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

function themePreference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function readThemePreference(): ThemePreference {
  try {
    return themePreference(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

function systemTheme(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(SYSTEM_THEME_QUERY) : null;
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(readThemePreference);
  const [systemDark, setSystemDark] = useState(() => systemTheme()?.matches ?? false);
  const dark = preference === 'dark' || (preference === 'system' && systemDark);

  useEffect(() => {
    const media = systemTheme();
    if (!media) return;
    const update = () => setSystemDark(media.matches);
    update();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', update);
      return () => media.removeEventListener('change', update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, []);

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) {
        setPreference(themePreference(event.newValue));
      }
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  }, [dark]);

  useEffect(() => {
    try {
      writePreference(THEME_KEY, preference);
    } catch {
      // The current theme still works when persistent storage is unavailable.
    }
  }, [preference]);

  return { dark, preference, setPreference };
}

export function ThemeControl({ preference, onPreferenceChange }: {
  preference: ThemePreference;
  onPreferenceChange: (preference: ThemePreference) => void;
}) {
  const Icon = preference === 'system' ? Monitor : preference === 'dark' ? Moon : Sun;
  return (
    <label className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground">
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      <select
        aria-label="Theme"
        className="cursor-pointer bg-transparent py-0.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={preference}
        onChange={(event) => onPreferenceChange(themePreference(event.target.value))}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}

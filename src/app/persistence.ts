// Only small view preferences belong in the shell's LocalStorage. Review
// payloads, caches and credentials remain in the native stores.
export const SHELL_STORAGE_BYTES = 1024 * 1024;
export const TAB_STORAGE_BYTES = 512 * 1024;
const PREFERENCE_BYTES = 4096;
const pending = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function owned(key: string) {
  return key.startsWith("miaogit.") || key === "miaogit-theme";
}

export function writePreference(key: string, value: string | null): boolean {
  if (!owned(key) || (value !== null && (key.length + value.length) * 2 > (key === "miaogit.web-pages" ? TAB_STORAGE_BYTES : PREFERENCE_BYTES))) return false;
  pending.delete(key);
  try {
    if (localStorage.getItem(key) === value) return true;
    if ((globalThis as { __miaogitStorageReadOnly?: boolean }).__miaogitStorageReadOnly) return false;
    if (value === null) {
      localStorage.removeItem(key);
      return true;
    }
    let bytes = (key.length + value.length) * 2;
    for (let i = 0; i < localStorage.length; i++) {
      const other = localStorage.key(i);
      if (other && other !== key && owned(other)) bytes += (other.length + (localStorage.getItem(other)?.length ?? 0)) * 2;
      if (bytes > SHELL_STORAGE_BYTES) return false;
    }
    localStorage.setItem(key, value);
    return true;
  } catch {
    // A view remains usable when persistence is unavailable or at its quota.
    return false;
  }
}

export function flushPreferences() {
  clearTimeout(timer);
  timer = undefined;
  for (const [key, value] of pending) writePreference(key, value);
  pending.clear();
}

export function schedulePreference(key: string, value: string) {
  if (!owned(key) || (key.length + value.length) * 2 > PREFERENCE_BYTES) return;
  if (!pending.has(key) && pending.size >= 32) return;
  pending.set(key, value);
  if (!listening) {
    listening = true;
    window.addEventListener("pagehide", flushPreferences);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPreferences(); });
  }
  // Throttle rather than restart the timer on every scroll event.
  timer ??= setTimeout(flushPreferences, 250);
}

(() => {
  if (window.__miaogitGitLabLocationInstalled || window !== window.top) return;
  window.__miaogitGitLabLocationInstalled = true;
  let lastUrl;
  let scheduled = false;
  const report = () => {
    scheduled = false;
    if (!document.documentElement) return;
    const url = window.location.href;
    if (url === lastUrl) return;
    let target;
    try {
      target = new URL(url);
    } catch {
      return;
    }
    const host = target.hostname.replace(/\.+$/, '').toLowerCase();
    if (!['http:', 'https:'].includes(target.protocol) || !host || target.username || target.password
      || ['tauri.localhost', 'ipc.localhost', 'asset.localhost'].includes(host)
      || target.hash.startsWith('#__miaogit_gitlab_location=')) return;
    lastUrl = url;
    // The native navigation handler consumes and denies this frame before it
    // can request a page. This also works without popup or remote IPC access.
    target.hash = `__miaogit_gitlab_location=${encodeURIComponent(url)}`;
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('sandbox', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = target.href;
    document.documentElement.append(frame);
    setTimeout(() => frame.remove(), 1000);
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(report);
  };
  for (const name of ['pushState', 'replaceState']) {
    const original = window.history[name];
    window.history[name] = function (...args) {
      const result = Reflect.apply(original, this, args);
      schedule();
      return result;
    };
  }
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  window.addEventListener('pageshow', schedule);
  document.addEventListener('DOMContentLoaded', schedule, { once: true });
  schedule();
})();

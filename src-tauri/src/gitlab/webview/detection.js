(() => {
  if (window !== window.top || window.__miaogitGitLabDetectionInstalled) return;
  window.__miaogitGitLabDetectionInstalled = true;
  let lastReportedUrl;
  let scheduled = false;
  const safeUrl = (value, relativeTo) => {
    try {
      const url = new URL(value, relativeTo);
      const host = url.hostname.replace(/\.+$/, '').toLowerCase();
      return url.protocol === 'https:' && !url.username && !url.password && host
        && !['tauri.localhost', 'ipc.localhost', 'asset.localhost'].includes(host) ? url : null;
    } catch { return null; }
  };
  const report = () => {
    scheduled = false;
    if (!document.documentElement || !document.body) return;
    // A verified document only needs another report after its URL changes.
    // Vue rendering, highlighting and our own carrier frame mutate the DOM too.
    if (window.location.href === lastReportedUrl) return;
    const page = safeUrl(window.location.href);
    if (!page || page.hash.startsWith('#__miaogit_gitlab_')) return;
    const gon = window.gon && typeof window.gon === 'object' ? window.gon : {};
    const applicationName = document.querySelector('meta[name="application-name"]')?.getAttribute('content') || '';
    const pageType = document.body.getAttribute('data-page') || '';
    const gitlabPage = /^(?:projects|groups|dashboard|sessions|profiles|admin|users|explore|search|root)(?::|$)/.test(pageType);
    const configuredBase = typeof gon.gitlab_url === 'string' ? safeUrl(gon.gitlab_url, page.href) : null;
    if (typeof gon.gitlab_url === 'string' && !configuredBase) return;
    const identity = /^GitLab$/i.test(applicationName.trim()) || Boolean(configuredBase);
    // Neither a GitLab-looking hostname nor a generic framework CSRF tag is
    // evidence. Require product identity plus a GitLab page/asset contract.
    if (!identity) return;
    const assetUrls = Array.from(document.querySelectorAll('script[src],link[href]'))
      .map((node) => safeUrl(node.getAttribute('src') || node.getAttribute('href'), page.href))
      .filter((url) => url && url.origin === page.origin);
    const gitlabAsset = assetUrls.find((url) => /\/assets\/(?:webpack\/|(?:application|application_utilities|gitlab|page_bundles|common|favicon)[-./])/.test(url.pathname));
    if (!gitlabPage && !gitlabAsset) return;
    let base;
    if (configuredBase) {
      base = configuredBase;
    } else if (typeof gon.relative_url_root === 'string') {
      const root = gon.relative_url_root;
      if (root && (!root.startsWith('/') || root.startsWith('//') || /[?#\\]/.test(root))) return;
      base = safeUrl(`${page.origin}${root || '/'}`);
    } else {
      const assetPath = gitlabAsset?.pathname;
      const marker = assetPath?.indexOf('/assets/');
      base = safeUrl(`${page.origin}${marker >= 0 ? assetPath.slice(0, marker) : '/'}`);
    }
    if (!base || base.origin !== page.origin || base.search || base.hash) return;
    const basePath = base.pathname.replace(/\/+$/, '');
    if (basePath && page.pathname !== basePath && !page.pathname.startsWith(`${basePath}/`)) return;
    base.pathname = basePath || '/';
    const payload = JSON.stringify({ url: page.href, baseUrl: base.href });
    lastReportedUrl = page.href;
    const carrier = new URL(page.href);
    carrier.hash = `__miaogit_gitlab_detected=${encodeURIComponent(payload)}`;
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('sandbox', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = carrier.href;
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
  if (typeof MutationObserver === 'function') {
    new MutationObserver(schedule).observe(document, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-page', 'content', 'src', 'href'],
    });
  }
  schedule();
})();

(() => {
  if (window !== window.top || window.__miaogitGitLabDiffNavigationInstalled) return;
  const base = new URL(__MIAOGIT_GITLAB_BASE_URL__);
  const current = new URL(window.location.href);
  if (current.username || current.password) return;
  const basePath = base.pathname.replace(/\/$/, '');
  if (current.origin !== base.origin || (basePath && current.pathname !== basePath && !current.pathname.startsWith(`${basePath}/`))) return;
  window.__miaogitGitLabDiffNavigationInstalled = true;
  document.addEventListener('click', (event) => {
    // GitLab Rapid Diffs clicks its own links during setup. Leave those
    // actions to the website so its in-flight requests can finish.
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return;
    const target = event.target;
    const anchor = target instanceof Element ? target.closest('a[href]') : null;
    if (!anchor) return;
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    // GitLab's MR menu opens Web IDE through a new-window link. Navigate the
    // existing authenticated view directly rather than depending on a popup.
    if (anchor.target.toLowerCase() === '_blank'
      && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
      && !url.username && !url.password
      && url.pathname.startsWith(`${basePath}/-/ide/`)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.location.assign(url.href);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.open(url.href, '_blank');
      return;
    }
    // GitLab's MR commit list may link directly to the project's commit page.
    // Keep the MR context, but request the selected commit's parent diff.
    const current = new URL(window.location.href);
    const mr = current.pathname.match(/^(.*)\/-\/merge_requests\/(\d+)(?:\/|$)/);
    const commit = url.pathname.match(/^(.*)\/-\/commit\/([a-f0-9]{7,64})\/?$/i);
    if (mr && commit && mr[1] === commit[1] && !url.search && !url.hash) {
      url.pathname = `${mr[1]}/-/merge_requests/${mr[2]}/diffs`;
      url.search = '';
      url.searchParams.set('commit_id', commit[2]);
      url.hash = '';
    }
    const review = base.origin === 'https://github.com'
      ? /^\/[^/]+\/[^/]+\/(?:pull\/\d+\/(?:files|changes)|commit\/[a-f0-9]{7,40})\/?$/i.test(url.pathname)
      : commit || /\/-\/merge_requests\/\d+\/(?:diffs|changes)\/?$/.test(url.pathname);
    if (!review || url.username || url.password || anchor.hasAttribute('download') || event.metaKey || event.ctrlKey || event.altKey || anchor.target.toLowerCase() === '_blank') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.location.assign(url.href);
  }, true);
  document.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const refresh = event.key.toLowerCase() === 'r';
    if (!refresh && !/^[1-9]$/.test(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const url = new URL(window.location.href);
    url.hash = refresh ? '__miaogit_gitlab_refresh' : `__miaogit_gitlab_page_shortcut=${event.key}`;
    window.open(url.href, '_blank');
  }, true);
})();

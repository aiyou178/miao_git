import { describe, expect, it, vi } from 'vitest';
import script from '../../../src-tauri/src/gitlab/webview/detection.js?raw';

function setup(options: {
  url?: string; html?: string; gon?: Record<string, unknown>; child?: boolean;
} = {}) {
  const page = document.implementation.createHTMLDocument('GitLab');
  page.head.innerHTML = options.html ?? '<meta name="application-name" content="GitLab"><script src="/assets/webpack/main.abc.js"></script>';
  page.body.setAttribute('data-page', 'dashboard:projects:index');
  const frames: HTMLIFrameElement[] = [];
  vi.spyOn(page.documentElement, 'append').mockImplementation((...nodes) => {
    frames.push(...nodes as HTMLIFrameElement[]);
  });
  const tasks: Array<() => void> = [];
  const listeners = new Map<string, () => void>();
  const mutations: Array<() => void> = [];
  vi.spyOn(page, 'addEventListener').mockImplementation((name, handler) => {
    listeners.set(name, handler as () => void);
  });
  const browser = {
    location: { href: options.url ?? 'https://code.example.test/dashboard/projects' },
    gon: options.gon,
    history: {
      pushState: vi.fn(function (_state: unknown, _title: string, url?: string) {
        if (url === 'invalid') throw new Error('bad history');
        if (url) browser.location.href = new URL(url, browser.location.href).href;
        return 'pushed';
      }),
      replaceState: vi.fn(function (_state: unknown, _title: string, url?: string) {
        if (url) browser.location.href = new URL(url, browser.location.href).href;
        return 'replaced';
      }),
    },
    top: undefined as unknown,
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
  };
  browser.top = options.child ? {} : browser;
  const timers = vi.fn();
  class Observer {
    constructor(callback: () => void) { mutations.push(callback); }
    observe = vi.fn();
  }
  const install = () => new Function('document', 'window', 'queueMicrotask', 'setTimeout', 'MutationObserver', script)(
    page, browser, (task: () => void) => tasks.push(task), timers, Observer,
  );
  const flush = () => { while (tasks.length) tasks.shift()!(); };
  install();
  return { page, browser, frames, listeners, mutations, timers, install, flush };
}

function report(frame: HTMLIFrameElement): { url: string; baseUrl: string } {
  return JSON.parse(new URLSearchParams(new URL(frame.src).hash.slice(1)).get('__miaogit_gitlab_detected')!);
}

describe('automatic GitLab instance discovery', () => {
  it('identifies a GitLab page on any hostname without changing its current location', () => {
    const state = setup();
    const before = state.browser.location.href;
    state.flush();
    expect(state.frames).toHaveLength(1);
    expect(report(state.frames[0])).toEqual({ url: before, baseUrl: 'https://code.example.test/' });
    expect(state.browser.location.href).toBe(before);
    expect(state.frames[0].hidden).toBe(true);
    expect(state.frames[0].getAttribute('sandbox')).toBe('');
    expect(state.frames[0].getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(state.frames[0].getAttribute('aria-hidden')).toBe('true');
    expect(state.timers).toHaveBeenCalledWith(expect.any(Function), 1000);
  });

  it('does not rescan an identified page during repeated DOM rendering, but still detects SPA navigation', () => {
    const state = setup();
    const scan = vi.spyOn(state.page, 'querySelectorAll');
    state.flush();
    expect(scan).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 500; i++) {
      state.mutations[0]();
      state.flush();
    }
    expect(scan).toHaveBeenCalledTimes(1);
    expect(state.frames).toHaveLength(1);
    state.browser.history.pushState(null, '', '/team/app/-/merge_requests/3');
    state.flush();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(state.frames).toHaveLength(2);
    expect(report(state.frames[1]).url).toBe(state.browser.location.href);
  });

  it('does not scan the asset tree on unrelated websites', () => {
    const state = setup({ html: '<script src="/app.js"></script>', url: 'https://github.com/owner/repo' });
    const scan = vi.spyOn(state.page, 'querySelectorAll');
    state.flush();
    for (let i = 0; i < 50; i++) {
      state.mutations[0]();
      state.flush();
    }
    expect(scan).not.toHaveBeenCalled();
    expect(state.frames).toHaveLength(0);
  });

  it('does not infer GitLab from its hostname or generic Rails metadata alone', () => {
    for (const html of ['', '<meta name="csrf-token" content="synthetic">', '<script src="/assets/application.abc.js"></script>']) {
      const state = setup({ url: 'https://gitlab.example.test/', html });
      state.flush();
      expect(state.frames).toHaveLength(0);
    }
  });

  it('requires product identity plus a GitLab page or asset contract', () => {
    const state = setup({ html: '<meta name="application-name" content="GitLab">' });
    state.page.body.removeAttribute('data-page');
    state.flush();
    expect(state.frames).toHaveLength(0);
    state.page.body.setAttribute('data-page', 'projects:merge_requests:show');
    state.mutations[0]();
    state.flush();
    expect(state.frames).toHaveLength(1);
  });

  it('recognizes older asset-based pages without data-page metadata', () => {
    const state = setup();
    state.page.body.removeAttribute('data-page');
    state.flush();
    expect(state.frames).toHaveLength(1);
  });

  it.each([
    { gon: { gitlab_url: 'https://code.example.test/gitlab/' }, html: '<script src="/gitlab/assets/webpack/main.js"></script>' },
    { gon: { relative_url_root: '/gitlab' }, html: '<meta name="application-name" content="GitLab">' },
    { html: '<meta name="application-name" content="GitLab"><link href="/gitlab/assets/application.abc.css">' },
  ])('preserves a self-hosted base path from configuration or assets: %j', (options) => {
    const state = setup({ ...options, url: 'https://code.example.test/gitlab/team/app/-/merge_requests/3' });
    state.flush();
    expect(report(state.frames[0]).baseUrl).toBe('https://code.example.test/gitlab');
  });

  it.each([
    { gitlab_url: 'https://other.example.test/' },
    { gitlab_url: 'https://user:secret@code.example.test/' },
    { gitlab_url: 'https://code.example.test/not-this-page' },
    { gitlab_url: 'https://code.example.test/?token=x' },
    { relative_url_root: '//other.example.test' },
    { relative_url_root: '/gitlab?query=1' },
    { relative_url_root: '/gitlab\\escape' },
  ])('rejects an unsafe or mismatched configured base: %j', (gon) => {
    const state = setup({ gon });
    state.flush();
    expect(state.frames).toHaveLength(0);
  });

  it.each([
    'http://code.example.test/', 'https://user:secret@code.example.test/',
    'file:///tmp/page.html', 'https://tauri.localhost/', 'https://ipc.localhost/',
    'https://asset.localhost/', 'https://code.example.test/#__miaogit_gitlab_location=x',
  ])('does not report an unsafe top-level page %s', (url) => {
    const state = setup({ url });
    state.flush();
    expect(state.frames).toHaveLength(0);
  });

  it('ignores child frames and repeated installation', () => {
    const child = setup({ child: true });
    child.flush();
    expect(child.frames).toHaveLength(0);
    expect(child.listeners.size).toBe(0);
    const state = setup();
    state.flush();
    state.install();
    state.flush();
    expect(state.frames).toHaveLength(1);
    expect(state.mutations).toHaveLength(1);
  });

  it('coalesces SPA updates, deduplicates mutations and preserves history semantics', () => {
    const state = setup();
    state.flush();
    const history = state.browser.history;
    expect(history.pushState({ n: 1 }, '', '/team/app/-/merge_requests/3')).toBe('pushed');
    expect(history.replaceState(null, '', '?view=parallel#file')).toBe('replaced');
    state.mutations[0]();
    state.listeners.get('popstate')!();
    state.flush();
    expect(state.frames).toHaveLength(2);
    expect(report(state.frames[1]).url).toBe(state.browser.location.href);
    expect(() => history.pushState(null, '', 'invalid')).toThrow('bad history');
    state.mutations[0]();
    state.listeners.get('pageshow')!();
    state.flush();
    expect(state.frames).toHaveLength(2);
  });
});

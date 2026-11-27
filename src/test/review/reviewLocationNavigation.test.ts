import { describe, expect, it, vi } from 'vitest';
import script from '../../../src-tauri/src/gitlab/webview/navigation.js?raw';

function setup(child = false, initialUrl = 'https://gitlab.example.test/root/team/app/-/merge_requests/1?view=parallel#file-2') {
  const frames: HTMLIFrameElement[] = [];
  const tasks: Array<() => void> = [];
  const listeners = new Map<string, () => void>();
  const location = { href: initialUrl };
  const originalPush = vi.fn(function (_state: unknown, _title: string, next?: string) {
    if (next === 'invalid') throw new Error('Invalid history URL');
    if (next) location.href = new URL(next, location.href).href;
    return 'push result';
  });
  const originalReplace = vi.fn(function (_state: unknown, _title: string, next?: string) {
    if (next) location.href = new URL(next, location.href).href;
    return 'replace result';
  });
  const history = { pushState: originalPush, replaceState: originalReplace };
  const browser = {
    location, history, top: undefined as unknown,
    addEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
  };
  browser.top = child ? {} : browser;
  const page = {
    documentElement: { append: (frame: HTMLIFrameElement) => frames.push(frame) },
    createElement: document.createElement.bind(document),
    addEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
  };
  const install = () => new Function('document', 'window', 'queueMicrotask', 'setTimeout', script)(
    page, browser, (task: () => void) => tasks.push(task), vi.fn(),
  );
  const flush = () => { while (tasks.length) tasks.shift()!(); };
  install();
  return { frames, tasks, listeners, browser, history, originalPush, originalReplace, install, flush };
}

function reportedUrl(frame: HTMLIFrameElement): string {
  return new URLSearchParams(new URL(frame.src).hash.slice(1)).get('__miaogit_gitlab_location')!;
}

describe('embedded Review location reporting', () => {
  it('reports the initial full URL in a hidden frame without changing the current location', () => {
    const { frames, browser, flush } = setup();
    const before = browser.location.href;
    flush();
    expect(frames).toHaveLength(1);
    expect(reportedUrl(frames[0])).toBe(before);
    expect(new URL(frames[0].src).origin).toBe(new URL(before).origin);
    expect(frames[0].hidden).toBe(true);
    expect(frames[0].getAttribute('aria-hidden')).toBe('true');
    expect(browser.location.href).toBe(before);
  });

  it('preserves history arguments, receiver and return values while coalescing URL updates', () => {
    const { frames, history, originalPush, originalReplace, flush } = setup();
    flush();
    const state = { page: 'commits' };
    expect(history.pushState(state, '', '/root/team/app/-/merge_requests/1/commits')).toBe('push result');
    expect(originalPush).toHaveBeenCalledWith(state, '', '/root/team/app/-/merge_requests/1/commits');
    expect(originalPush.mock.contexts[0]).toBe(history);
    expect(history.replaceState(state, '', '?page=2#commit-a')).toBe('replace result');
    expect(originalReplace.mock.contexts[0]).toBe(history);
    flush();
    expect(frames).toHaveLength(2);
    expect(reportedUrl(frames[1])).toBe('https://gitlab.example.test/root/team/app/-/merge_requests/1/commits?page=2#commit-a');
    expect(() => history.pushState(null, '', 'invalid')).toThrow('Invalid history URL');
    flush();
    expect(frames).toHaveLength(2);
  });

  it('reports back/forward and hash changes and ignores repeated unchanged notifications', () => {
    const { frames, listeners, browser, flush, install } = setup();
    flush();
    browser.location.href = 'https://gitlab.example.test/root/team/app/-/issues/3#note_4';
    listeners.get('popstate')!();
    listeners.get('hashchange')!();
    flush();
    expect(frames).toHaveLength(2);
    expect(reportedUrl(frames[1])).toBe(browser.location.href);
    listeners.get('pageshow')!();
    listeners.get('DOMContentLoaded')!();
    install();
    flush();
    expect(frames).toHaveLength(2);
  });

  it.each([
    'https://docs.example.test/guide/intro?version=2#configuration',
    'http://docs.example.test/guide/intro?version=2#configuration',
  ])('reports the current external HTTP(S) URL and same-origin history updates for %s', (initialUrl) => {
    const { frames, browser, history, flush } = setup(false, initialUrl);
    flush();
    expect(frames).toHaveLength(1);
    expect(reportedUrl(frames[0])).toBe(initialUrl);
    expect(new URL(frames[0].src).origin).toBe(new URL(initialUrl).origin);
    expect(browser.location.href).toBe(initialUrl);

    history.pushState({ section: 'reference' }, '', '/reference?language=en#types');
    flush();
    expect(frames).toHaveLength(2);
    expect(reportedUrl(frames[1])).toBe(new URL('/reference?language=en#types', initialUrl).href);
    expect(new URL(frames[1].src).origin).toBe(new URL(initialUrl).origin);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'file:///tmp/private.html',
    'ftp://docs.example.test/file',
    'https://user:secret@docs.example.test/guide',
    'https://tauri.localhost/',
    'http://ipc.localhost/rpc',
    'http://asset.localhost/file',
  ])('does not report unsafe or application-internal address %s', (initialUrl) => {
    const { frames, flush } = setup(false, initialUrl);
    flush();
    expect(frames).toHaveLength(0);
  });

  it('does not install or report from an embedded child frame', () => {
    const { frames, listeners, history, originalPush, flush } = setup(true);
    flush();
    expect(frames).toHaveLength(0);
    expect(listeners.size).toBe(0);
    expect(history.pushState).toBe(originalPush);
  });
});

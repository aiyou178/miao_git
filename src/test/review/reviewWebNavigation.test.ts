import { describe, expect, it, vi } from 'vitest';
import scriptTemplate from '../../../src-tauri/src/gitlab/webview/review_navigation.js?raw';

type LinkClick = Pick<MouseEvent, 'isTrusted' | 'defaultPrevented' | 'button' | 'target' |
  'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopImmediatePropagation'>;

function userClick(target: Element): LinkClick {
  let prevented = false;
  return {
    target, isTrusted: true, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
    get defaultPrevented() { return prevented; },
    preventDefault() { prevented = true; },
    stopImmediatePropagation: vi.fn(),
  };
}

function setup(options: { href?: string; baseUrl?: string; child?: boolean } = {}) {
  type Listener = ((event: LinkClick) => void) | ((event: KeyboardEvent) => void);
  const listeners = new Map<string, Listener>();
  const open = vi.fn();
  const assign = vi.fn();
  const href = options.href ?? 'https://gitlab.example.test/team/app/-/merge_requests/1/diffs';
  const browser = { location: { href, origin: new URL(href).origin, assign }, open, top: undefined as unknown };
  browser.top = options.child ? {} : browser;
  const script = scriptTemplate.replace('__MIAOGIT_GITLAB_BASE_URL__', JSON.stringify(options.baseUrl ?? 'https://gitlab.example.test'));
  new Function('document', 'window', script)(
    { addEventListener: (name: string, listener: Listener) => listeners.set(name, listener) },
    browser,
  );
  return {
    open, assign, listeners,
    click: listeners.get('click')! as (event: LinkClick) => void,
    keydown: listeners.get('keydown')! as (event: KeyboardEvent) => void,
  };
}

describe('embedded Review keyboard navigation', () => {
  it('leaves GitLab Rapid Diffs synthetic clicks with the website', () => {
    const url = 'https://gitlab.example.test/team/app/-/merge_requests/418/diffs';
    const { assign, click } = setup({ href: url });
    const page = document.createElement('div');
    page.addEventListener('click', click, true);
    const anchor = document.createElement('a');
    anchor.href = url;
    page.append(anchor);
    const siteListener = vi.fn((event: Event) => event.preventDefault());
    anchor.addEventListener('click', siteListener);
    anchor.click();
    expect(siteListener).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  });

  it('lets GitLab activate its initial MR tab without reloading the document', () => {
    const page = document.implementation.createHTMLDocument('GitLab');
    page.body.innerHTML = '<a data-action="diffs" data-toggle="tabvue" href="https://gitlab.example.test/team/app/-/merge_requests/1/diffs">Changes</a>';
    const assign = vi.fn();
    const browser = {
      top: undefined as unknown,
      location: { href: 'https://gitlab.example.test/team/app/-/merge_requests/1/diffs', origin: 'https://gitlab.example.test', assign },
    };
    browser.top = browser;
    new Function('document', 'window', scriptTemplate.replace('__MIAOGIT_GITLAB_BASE_URL__', JSON.stringify(browser.location.origin)))(page, browser);
    const siteHandler = vi.fn((event: Event) => { event.preventDefault(); });
    const tab = page.querySelector<HTMLAnchorElement>('a')!;
    tab.addEventListener('click', siteHandler);
    // GitLab's MergeRequestTabs constructor calls the current tab's native click().
    tab.click();
    expect(siteHandler).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  });

  it('leaves programmatic navigation to the website without native click interception', () => {
    const { assign, open, click } = setup();
    const anchor = document.createElement('a');
    anchor.href = 'https://gitlab.example.test/team/app/-/commit/' + 'a'.repeat(40);
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: anchor });
    click(event);
    expect(event.defaultPrevented).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['files', 'changes'])('keeps GitHub PR %s links in the same authenticated website tab for native interception', (tab) => {
    const { assign, click } = setup({
      href: 'https://github.com/owner/repo/pull/42',
      baseUrl: 'https://github.com',
    });
    const anchor = document.createElement('a');
    anchor.href = `https://github.com/owner/repo/pull/42/${tab}`;
    const event = userClick(anchor);
    click(event);
    expect(event.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledExactlyOnceWith(anchor.href);
  });

  it('intercepts repository history commit links without inventing MR context', () => {
    const { assign, click } = setup({ href: 'https://gitlab.example.test/root/team/app/-/commits/main?ref_type=heads', baseUrl: 'https://gitlab.example.test/root' });
    const anchor = document.createElement('a');
    anchor.href = `https://gitlab.example.test/root/team/app/-/commit/${'a'.repeat(40)}`;
    const label = document.createElement('span');
    anchor.append(label);
    const event = userClick(label);
    click(event);
    expect(event.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith(anchor.href);
    expect(assign.mock.calls[0][0]).not.toContain('merge_requests');
  });

  it('does not inject Review actions into external sites, outside-base routes or child frames', () => {
    for (const options of [
      { href: 'https://example.com/team/app/-/merge_requests/1/diffs' },
      { href: 'http://gitlab.example.test/team/app/-/merge_requests/1/diffs' },
      { href: 'https://gitlab.example.test:444/team/app/-/merge_requests/1/diffs' },
      { href: 'https://gitlab.example.test/rooted/team/app/-/merge_requests/1/diffs', baseUrl: 'https://gitlab.example.test/root' },
      { href: 'https://gitlab.example.test/other/-/merge_requests/1/diffs', baseUrl: 'https://gitlab.example.test/root' },
      { href: 'https://user:password@gitlab.example.test/team/app/-/merge_requests/1/diffs' },
      { child: true },
    ]) {
      const { listeners, open, assign } = setup(options);
      expect(listeners.size).toBe(0);
      expect(open).not.toHaveBeenCalled();
      expect(assign).not.toHaveBeenCalled();
    }
  });

  it('allows saved-origin base paths including their exact root and nested routes', () => {
    for (const href of [
      'https://gitlab.example.test/root',
      'https://gitlab.example.test/root/',
      'https://gitlab.example.test/root/team/app/-/merge_requests/1/diffs',
    ]) {
      const { listeners } = setup({ href, baseUrl: 'https://gitlab.example.test/root/' });
      expect(listeners.has('click')).toBe(true);
      expect(listeners.has('keydown')).toBe(true);
    }
  });

  it('keeps MR commit context only for the same project, opening other commits independently', () => {
    const { assign, click } = setup();
    const sha = 'a'.repeat(40);
    const anchor = document.createElement('a');
    anchor.href = `https://gitlab.example.test/team/app/-/commit/${sha}`;
    const event = userClick(anchor);
    click(event);
    expect(event.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith(`https://gitlab.example.test/team/app/-/merge_requests/1/diffs?commit_id=${sha}`);
    anchor.href = `https://gitlab.example.test/team/other/-/commit/${sha}`;
    const other = userClick(anchor);
    click(other);
    expect(other.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenLastCalledWith(anchor.href);
    expect(assign.mock.calls[1][0]).not.toContain('merge_requests');
  });

  it.each([
    {
      href: 'https://gitlab.example.test/team/app/-/merge_requests/339',
      baseUrl: 'https://gitlab.example.test',
      ide: 'https://gitlab.example.test/-/ide/project/team/app/merge_requests/339',
    },
    {
      href: 'https://gitlab.example.test/root/team/app/-/merge_requests/339',
      baseUrl: 'https://gitlab.example.test/root/',
      ide: 'https://gitlab.example.test/root/-/ide/project/team/app/edit/feature%2Fchange/-/src/main.ts?view=editor#L12',
    },
  ])('opens the Web IDE menu link in the authenticated tab for $baseUrl', ({ href, baseUrl, ide }) => {
    const { assign, open, click } = setup({ href, baseUrl });
    const anchor = document.createElement('a');
    anchor.href = ide;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    const label = document.createElement('span');
    label.textContent = 'Open in Web IDE';
    anchor.append(label);
    const event = userClick(label);
    click(event);
    expect(event.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledExactlyOnceWith(ide);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    'https://external.example.test/-/ide/project/team/app/merge_requests/339',
    'https://gitlab.example.test/other/-/ide/project/team/app/merge_requests/339',
    'https://user:secret@gitlab.example.test/root/-/ide/project/team/app/merge_requests/339',
    'https://gitlab.example.test/root/team/app/-/issues/339',
  ])('leaves other new-window links to the browser: %s', (href) => {
    const { assign, open, click } = setup({
      href: 'https://gitlab.example.test/root/team/app/-/merge_requests/339',
      baseUrl: 'https://gitlab.example.test/root',
    });
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    const event = userClick(anchor);
    click(event);
    expect(event.defaultPrevented).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('routes Command+R and Control+R to a refresh request without navigating the page', () => {
    const { open, keydown } = setup();
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }]) {
      const event = new KeyboardEvent('keydown', { key: 'r', cancelable: true, ...modifiers });
      keydown(event);
      expect(event.defaultPrevented).toBe(true);
      expect(open).toHaveBeenLastCalledWith(
        'https://gitlab.example.test/team/app/-/merge_requests/1/diffs#__miaogit_gitlab_refresh', '_blank',
      );
    }
    const repeated = new KeyboardEvent('keydown', { key: 'r', metaKey: true, repeat: true, cancelable: true });
    keydown(repeated);
    expect(repeated.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('keeps numbered shortcuts and ignores unmodified or shifted refresh keys', () => {
    const { open, keydown } = setup();
    keydown(new KeyboardEvent('keydown', { key: '2', metaKey: true }));
    expect(open.mock.calls[0][0]).toContain('#__miaogit_gitlab_page_shortcut=2');
    keydown(new KeyboardEvent('keydown', { key: 'r' }));
    keydown(new KeyboardEvent('keydown', { key: 'r', metaKey: true, shiftKey: true }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// Exercise the actual script injected into the remote child webview.
const source = readFileSync('src-tauri/src/gitlab/mod.rs', 'utf8');
const scriptTemplate = source.match(/const GITLAB_DIFF_NAVIGATION_SCRIPT: &str = r#"([\s\S]*?)"#;/)![1];

function setup(options: { href?: string; baseUrl?: string; child?: boolean } = {}) {
  const listeners = new Map<string, (event: KeyboardEvent) => void>();
  const open = vi.fn();
  const assign = vi.fn();
  const href = options.href ?? 'https://gitlab.example.test/team/app/-/merge_requests/1/diffs';
  const browser = { location: { href, origin: new URL(href).origin, assign }, open, top: undefined as unknown };
  browser.top = options.child ? {} : browser;
  const script = scriptTemplate.replace('__MIAOGIT_GITLAB_BASE_URL__', JSON.stringify(options.baseUrl ?? 'https://gitlab.example.test'));
  new Function('document', 'window', script)(
    { addEventListener: (name: string, listener: (event: KeyboardEvent) => void) => listeners.set(name, listener) },
    browser,
  );
  return { open, assign, listeners, click: listeners.get('click')! as unknown as (event: MouseEvent) => void, keydown: listeners.get('keydown')! };
}

describe('embedded Review keyboard navigation', () => {
  it.each(['files', 'changes'])('keeps GitHub PR %s links in the same authenticated website tab for native interception', (tab) => {
    const { assign, click } = setup({
      href: 'https://github.com/owner/repo/pull/42',
      baseUrl: 'https://github.com',
    });
    const anchor = document.createElement('a');
    anchor.href = `https://github.com/owner/repo/pull/42/${tab}`;
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: anchor });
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
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: label });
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
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: anchor });
    click(event);
    expect(event.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith(`https://gitlab.example.test/team/app/-/merge_requests/1/diffs?commit_id=${sha}`);
    anchor.href = `https://gitlab.example.test/team/other/-/commit/${sha}`;
    const other = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(other, 'target', { value: anchor });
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
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: label });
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
    const event = new MouseEvent('click', { button: 0, cancelable: true });
    Object.defineProperty(event, 'target', { value: anchor });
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

import { afterEach, describe, expect, it, vi } from 'vitest';
import recorder from '../../../src-tauri/src/debug_tools/recorder.js?raw';
import fileTree from '../../../src-tauri/src/gitlab/webview/file_tree.js?raw';

type Capture = { drain: () => Record<string, any>; stop: () => Record<string, any> };
const capture = () => (window as unknown as { __miaogitDebugCapture: Capture }).__miaogitDebugCapture;

afterEach(() => {
  capture()?.stop();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('on-demand WebView diagnostics', () => {
  it('records structural scroll evidence with bounded buffers and strips URL secrets', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="tree">PRIVATE_PAGE_TEXT<input value="PRIVATE_VALUE"></div>';
    window.eval(recorder);
    const tree = document.getElementById('tree')!;
    tree.scrollTop = 42;
    tree.dispatchEvent(new Event('scroll', { bubbles: true }));
    for (let count = 0; count < 150; count++) {
      tree.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -10 }));
    }
    window.dispatchEvent(new ErrorEvent('error', {
      filename: 'https://user:PRIVATE_PASSWORD@example.test/script.js?token=PRIVATE_TOKEN#PRIVATE_FRAGMENT',
      message: 'PRIVATE_MESSAGE', lineno: 4,
    }));
    const sample = capture().drain();
    expect(sample.events).toHaveLength(60);
    expect(sample.dropped).toBeGreaterThan(0);
    expect(sample.eventCounts).toMatchObject({ scroll: 1, wheel: 150, error: 1 });
    expect(sample.events[0]).toMatchObject({ type: 'scroll', top: 42 });
    expect(sample.containers).toEqual(expect.arrayContaining([expect.objectContaining({ elementId: 'tree', top: 42 })]));
    expect(JSON.stringify(sample)).not.toContain('PRIVATE_');
    window.dispatchEvent(new ErrorEvent('error', { filename: 'https://user:pass@example.test/a.js?token=PRIVATE_TOKEN#secret', lineno: 4 }));
    expect(capture().drain().events[0]).toMatchObject({ file: 'https://example.test/a.js', line: 4 });
    expect(capture().drain().events).toEqual([]);
  });

  it('stops listeners and observers on manual stop, timeout and restart', () => {
    vi.useFakeTimers();
    window.eval(recorder);
    const original = capture();
    window.eval(recorder);
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }));
    expect(original.drain().events).toEqual([]);
    expect(capture().stop().stopped).toBe(true);
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }));
    expect(capture().drain().events).toEqual([]);
    expect(capture().drain().containers).toEqual([]);
    window.eval(recorder);
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 17 }));
    vi.advanceTimersByTime(31000);
    const final = capture().drain();
    expect(final.stopped).toBe(true);
    expect(final.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'wheel', y: 17 })]));
    expect(capture().drain().events).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('keeps the GitLab file-tree anchor override scoped and installs it once across SPA updates', () => {
  window.eval(fileTree);
  document.dispatchEvent(new Event('DOMContentLoaded'));
  window.eval(fileTree);
  expect(document.querySelectorAll('#miaogit-file-tree-style')).toHaveLength(1);
  const css = document.getElementById('miaogit-file-tree-style')?.textContent;
  expect(css).toContain('.repository-tree-list [role="tree"] { overflow-anchor: none !important; }');
  expect(css).toContain('.repository-tree-list [role="tree"] > li { min-height: var(--file-row-height, 32px); }');
  document.getElementById('miaogit-file-tree-style')?.remove();
});

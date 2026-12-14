import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import script from '../../../src-tauri/src/gitlab/webview/find.js?raw';

let frames: FrameRequestCallback[];
let listeners: Array<() => void>;
let observers: MutationObserver[];
const paint = () => { const pending = frames; frames = []; pending.forEach((callback) => callback(0)); };
const open = () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
  const host = document.getElementById('miaogit-page-find')!;
  return { host, root: host.shadowRoot!, input: host.shadowRoot!.querySelector('input')! };
};

beforeEach(() => {
  frames = []; listeners = []; observers = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  for (const target of [document, window]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, callback: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      add(type, callback, options);
      listeners.push(() => target.removeEventListener(type, callback, options));
    });
  }
  const Observer = window.MutationObserver;
  vi.stubGlobal('MutationObserver', class extends Observer {
    constructor(callback: MutationCallback) { super(callback); observers.push(this); }
  });
  // jsdom has no layout; individual regression cases supply Range geometry.
  if (!Range.prototype.getClientRects) Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
  if (!Range.prototype.getBoundingClientRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
});

afterEach(() => {
  listeners.forEach((remove) => remove());
  observers.forEach((observer) => observer.disconnect());
  document.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
  Reflect.deleteProperty(window, '__miaogitFindInstalled');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('handles Ctrl/Cmd+F, match counts, wrapping, missing results and Escape', () => {
  document.body.innerHTML = '<p>dispatcher</p><p>DISPATCHER</p>';
  window.eval(script);
  const { host, root, input } = open();
  expect(host.hidden).toBe(false);
  input.value = 'dispatcher'; input.dispatchEvent(new Event('input'));
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/2');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  expect(root.querySelector('[role=status]')).toHaveTextContent('2/2');
  root.querySelectorAll('button')[1].click();
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/2');
  input.value = 'absent'; input.dispatchEvent(new Event('input'));
  expect(root.querySelector('[role=status]')).toHaveTextContent('未找到匹配项');
  expect(root.querySelector('[role=status]')).toHaveAttribute('data-no-match');
  input.value = 'dispatcher'; input.dispatchEvent(new Event('input'));
  expect(root.querySelector('[role=status]')).not.toHaveAttribute('data-no-match');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(host.hidden).toBe(true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }));
  expect(host.hidden).toBe(false);
  expect(document.querySelectorAll('#miaogit-page-find')).toHaveLength(1);
  root.querySelectorAll('button')[2].click();
  expect(host.hidden).toBe(true);
});

it('reveals the substring in a long transparent Review chunk and keeps its highlight while Find is focused', () => {
  document.body.innerHTML = '<div style="overflow-y:auto"><pre><code data-testid="content" style="opacity:0.05;color:transparent">staging-postgres18\npostgres</code><code data-gfm-ignore>staging-postgres18\npostgres</code></pre></div>';
  const scroller = document.body.firstElementChild as HTMLElement;
  Object.defineProperties(scroller, { clientHeight: { value: 400 }, scrollHeight: { value: 30000 } });
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 800, 400));
  const text = document.querySelector('code')!.firstChild!;
  const ranges: Range[] = [];
  const geometry = (range: Range) => new DOMRect(200, 22000 + (range.startOffset > 18 ? 20 : 0) - scroller.scrollTop, 56, 20);
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) { return geometry(this); });
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) { ranges.push(this.cloneRange()); return [geometry(this)] as unknown as DOMRectList; });
  window.eval(script);
  const { host, input, root } = open();
  input.value = 'Postgre';
  input.dispatchEvent(new Event('input'));
  paint();
  const highlights = document.getElementById('miaogit-page-find-highlights')!.shadowRoot!;
  expect(scroller.scrollTop).toBe(21710);
  expect(highlights.querySelector('span')?.style.top).toBe('290px');
  expect(highlights.querySelector('span')?.style.width).toBe('56px');
  expect(root.activeElement).toBe(input);
  expect(ranges[0].toString()).toBe('postgre');
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/2');

  // Continue from the saved document Range while the search input stays focused.
  root.querySelectorAll('button')[1].click();
  paint();
  expect(ranges[1].startOffset).toBe(19);
  root.querySelectorAll('button')[0].click();
  paint();
  expect(ranges[2].startOffset).toBe(8);

  // A single key wraps past the entire syntax overlay, in both directions.
  root.querySelectorAll('button')[0].click(); paint();
  expect(ranges.at(-1)?.startContainer).toBe(text);
  expect(ranges.at(-1)?.startOffset).toBe(19);
  root.querySelectorAll('button')[1].click(); paint();
  expect(ranges.at(-1)?.startContainer).toBe(text);
  expect(ranges.at(-1)?.startOffset).toBe(8);

  scroller.scrollTop += 50;
  scroller.dispatchEvent(new Event('scroll'));
  paint();
  expect(highlights.querySelector('span')?.style.top).toBe('240px');
  scroller.scrollTop = 23000;
  scroller.dispatchEvent(new Event('scroll'));
  paint();
  expect(highlights.childElementCount).toBe(0);

  input.value = 'absent'; input.dispatchEvent(new Event('input')); paint();
  expect(highlights.childElementCount).toBe(0);
  expect(root.querySelector('[role=status]')).toHaveTextContent('未找到匹配项');
  expect(root.querySelector('[role=status]')).toHaveAttribute('data-no-match');
  input.value = 'Postgre'; input.dispatchEvent(new Event('input'));
  expect(root.querySelector('[role=status]')).not.toHaveAttribute('data-no-match');
  input.value = 'Postgre'; input.dispatchEvent(new Event('input')); paint();
  expect(ranges.at(-1)?.startOffset).toBe(8);
  expect(highlights.childElementCount).toBe(1);
  input.value = ''; input.dispatchEvent(new Event('input')); paint();
  expect(highlights.childElementCount).toBe(0);
  input.value = 'Postgre'; input.dispatchEvent(new Event('input')); paint();
  root.querySelectorAll('button')[2].click();
  expect(host.hidden).toBe(true);
  expect(highlights.childElementCount).toBe(0);
});

it('leaves the document selection untouched while typing so WebKit keeps the Find caret', () => {
  // WebKit shares one Selection between the document and the focused editor.
  // Clearing it inside the input handler drops the Find caret after the first
  // character and every later keystroke is discarded.
  document.body.innerHTML = '<p id="code">docker build</p>';
  window.eval(script);
  const { input, root } = open();
  const code = document.querySelector('#code')!.firstChild!;
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(code, 0); range.setEnd(code, 6);
  selection.removeAllRanges(); selection.addRange(range);

  for (const value of ['d', 'do', 'doc']) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    expect(window.getSelection()?.rangeCount).toBe(1);
    expect(window.getSelection()?.toString()).toBe('docker');
    expect(root.activeElement).toBe(input);
  }
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/1');
});

it('matches across inline syntax spans, treats punctuation literally and omits hidden text', () => {
  document.body.innerHTML = `
    <p><span>Post</span><em>gre</em> [a+b]</p>
    <p>Post</p><p>gre</p>
    <p hidden>Postgre [a+b]</p><p style="display:none">Postgre [a+b]</p>
    <p aria-hidden="true">Postgre [a+b]</p><p class="gl-sr-only">Postgre [a+b]</p>
    <script>Postgre [a+b]</script><style>/* Postgre [a+b] */</style>`;
  const painted: Range[] = [];
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    painted.push(this.cloneRange()); return [] as unknown as DOMRectList;
  });
  window.eval(script);
  const { root, input } = open();
  input.value = 'Postgre'; input.dispatchEvent(new Event('input')); paint();
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/1');
  expect(painted.at(-1)?.toString()).toBe('Postgre');
  expect(painted.at(-1)?.startContainer.parentElement?.tagName).toBe('SPAN');
  expect(painted.at(-1)?.endContainer.parentElement?.tagName).toBe('EM');
  input.value = '[a+b]'; input.dispatchEvent(new Event('input')); paint();
  expect(root.querySelector('[role=status]')).toHaveTextContent('1/1');
  expect(painted.at(-1)?.toString()).toBe('[a+b]');
});

(() => {
  if (window.__miaogitFindInstalled) return;
  window.__miaogitFindInstalled = true;
  let host, input, status, previousFocus, match, highlights, frame;
  const clearHighlight = () => highlights?.replaceChildren();
  const matchElement = () => match?.startContainer.nodeType === Node.ELEMENT_NODE
    ? match.startContainer : match?.startContainer.parentElement;
  const paintHighlight = () => {
    frame = null;
    clearHighlight();
    if (!match?.startContainer.isConnected || host.hidden) return;
    // GitLab searches a transparent raw-code layer underneath its syntax layer.
    // A selection/CSS Highlight on that layer is also transparent. Paint above
    // both layers without modifying GitLab's DOM or taking focus from Find.
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let element = matchElement(); element; element = element.parentElement) {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
        clip.left = Math.max(clip.left, rect.left + element.clientLeft);
        clip.right = Math.min(clip.right, rect.left + element.clientLeft + element.clientWidth);
      }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        clip.top = Math.max(clip.top, rect.top + element.clientTop);
        clip.bottom = Math.min(clip.bottom, rect.top + element.clientTop + element.clientHeight);
      }
    }
    for (const rect of match.getClientRects()) {
      const left = Math.max(rect.left, clip.left), top = Math.max(rect.top, clip.top);
      const right = Math.min(rect.right, clip.right), bottom = Math.min(rect.bottom, clip.bottom);
      if (right <= left || bottom <= top) continue;
      const mark = document.createElement('span');
      mark.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;background:#ffbf4780;outline:2px solid #f08800;border-radius:2px;`;
      highlights.append(mark);
    }
  };
  const scheduleHighlight = () => {
    if (host && !host.hidden && frame == null) frame = requestAnimationFrame(paintHighlight);
  };
  const revealMatch = () => {
    if (!match?.startContainer.isConnected) return;
    // scrollIntoView on a <code> node scrolls to the whole chunk (70+ lines),
    // not the matching substring. Use the Range for every nested scroller.
    for (let element = matchElement(); element; element = element.parentElement) {
      if (element === document.body || element === document.documentElement) continue;
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      const rect = match.getBoundingClientRect();
      if (/(auto|scroll|hidden)/.test(style.overflowY) && element.scrollHeight > element.clientHeight) {
        element.scrollTop += rect.top + rect.height / 2 - (bounds.top + element.clientTop + element.clientHeight / 2);
      }
      if (/(auto|scroll|hidden)/.test(style.overflowX) && element.scrollWidth > element.clientWidth
          && (rect.left < bounds.left || rect.right > bounds.left + element.clientWidth)) {
        element.scrollLeft += rect.left + rect.width / 2 - (bounds.left + element.clientLeft + element.clientWidth / 2);
      }
    }
    const rect = match.getBoundingClientRect();
    window.scrollBy({ top: rect.top + rect.height / 2 - innerHeight / 2, behavior: 'instant' });
    scheduleHighlight();
  };
  const close = () => {
    host.hidden = true;
    clearHighlight();
    previousFocus?.focus?.({ preventScroll: true });
  };
  const findRanges = (query) => {
    const entries = [];
    const blocks = new WeakMap();
    let text = '', previousBlock;
    const blockFor = (element) => {
      if (!element) return document.body;
      if (!blocks.has(element)) {
        const display = getComputedStyle(element).display;
        blocks.set(element, display && display !== 'inline' && display !== 'contents'
          ? element : blockFor(element.parentElement));
      }
      return blocks.get(element);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (node === host || node.id === 'miaogit-page-find-highlights'
            || node.matches('script,style,noscript,input,textarea,select,svg,canvas,iframe,[hidden],[inert],[aria-hidden="true"],.gl-sr-only,.sr-only,.visually-hidden')) return NodeFilter.FILTER_REJECT;
        // Keep the full raw text, including offscreen chunks, and omit only
        // GitLab's duplicate syntax layer. Native find sees both on older GitLab.
        if (node.matches('code[data-gfm-ignore]')
            && node.parentElement.querySelector('code[data-testid="content"]')) return NodeFilter.FILTER_REJECT;
        const style = getComputedStyle(node);
        return style.display === 'none' || style.visibility === 'hidden' || style.contentVisibility === 'hidden'
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      },
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue) continue;
      const block = blockFor(node.parentElement);
      if (previousBlock && block !== previousBlock) text += '\n';
      previousBlock = block;
      entries.push({ node, start: text.length, end: text.length + node.nodeValue.length });
      text += node.nodeValue;
    }
    // RegExp supplies offsets in the original text even when case folding
    // changes a character's length. Escape everything: Find is literal text.
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const ranges = [];
    let result, cursor = 0;
    while ((result = pattern.exec(text))) {
      while (cursor < entries.length && entries[cursor].end <= result.index) cursor++;
      const start = entries[cursor];
      let endIndex = cursor;
      const endOffset = result.index + result[0].length;
      while (endIndex < entries.length && entries[endIndex].end < endOffset) endIndex++;
      const end = entries[endIndex];
      if (!start || !end) continue;
      const range = document.createRange();
      range.setStart(start.node, result.index - start.start);
      range.setEnd(end.node, endOffset - end.start);
      ranges.push(range);
    }
    return ranges;
  };
  const search = (backwards = false, restart = false) => {
    const query = input.value;
    status.textContent = '';
    if (!query) { match = null; clearHighlight(); return; }
    const ranges = findRanges(query);
    const previous = !restart ? ranges.findIndex((range) => range.startContainer === match?.startContainer
      && range.startOffset === match.startOffset && range.endContainer === match.endContainer
      && range.endOffset === match.endOffset) : -1;
    const index = previous < 0 ? (backwards ? ranges.length - 1 : 0)
      : (previous + (backwards ? -1 : 1) + ranges.length) % ranges.length;
    match = ranges[index] || null;
    status.textContent = match ? `${index + 1}/${ranges.length}` : '未找到匹配项';
    status.style.color = match ? '#57606a' : '#cf222e';
    // WebKit shares one Selection between the document and the focused editor.
    // Clearing it while the input event is still inserting text also drops
    // the Find caret, and every later keystroke is discarded. Leave it alone.
    input.focus({ preventScroll: true });
    clearHighlight();
    revealMatch();
  };
  const open = () => {
    if (!document.body) return;
    if (!host) {
      host = document.createElement('div');
      host.id = 'miaogit-page-find';
      host.style.cssText = 'position:fixed;top:10px;right:16px;z-index:2147483647;';
      const layer = document.createElement('div');
      layer.id = 'miaogit-page-find-highlights';
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
      highlights = layer.attachShadow({ mode: 'open' });
      document.body.append(layer);
      document.addEventListener('scroll', scheduleHighlight, true);
      window.addEventListener('resize', scheduleHighlight);
      new MutationObserver(scheduleHighlight).observe(document.body, { childList: true, characterData: true, subtree: true });
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>
        :host([hidden]) { display:none!important }
        .bar { display:flex;align-items:center;gap:6px;padding:8px;background:#fff;color:#24292f;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 4px 20px #0003;font:13px system-ui;max-width:calc(100vw - 48px) }
        input { width:180px;min-width:50px;border:1px solid #8c959f;border-radius:5px;padding:6px;font:inherit;outline-color:#0969da }
        button { border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer;padding:6px;font:inherit;flex-shrink:0 }
        button:hover { background:#eaeef2 } button:focus-visible { outline:2px solid #0969da }
        [role=status] { font-size:12px;color:#cf222e }
      </style><div class="bar" role="search" aria-label="页内查找">
        <input type="text" aria-label="查找页面内容" placeholder="查找页面内容" autocomplete="off">
        <span role="status" aria-live="polite"></span>
        <button type="button" aria-label="上一个匹配项" title="上一个 (Shift+Enter)">↑</button>
        <button type="button" aria-label="下一个匹配项" title="下一个 (Enter)">↓</button>
        <button type="button" aria-label="关闭页内查找" title="关闭 (Esc)">×</button>
      </div>`;
      input = root.querySelector('input');
      status = root.querySelector('[role=status]');
      const buttons = root.querySelectorAll('button');
      buttons[0].onclick = () => search(true);
      buttons[1].onclick = () => search();
      buttons[2].onclick = close;
      input.addEventListener('input', (event) => { if (!event.isComposing) search(false, true); });
      input.addEventListener('compositionend', () => search(false, true));
      root.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); search(event.shiftKey); }
      });
      document.body.append(host);
    }
    if (document.activeElement !== host) previousFocus = document.activeElement;
    host.hidden = false;
    input.focus({ preventScroll: true });
    input.select();
    scheduleHighlight();
  };
  document.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      open();
    } else if (event.key === 'Escape' && host && !host.hidden) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
  }, true);
})();

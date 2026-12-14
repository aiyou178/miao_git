(() => {
  window.__miaogitDebugCapture?.stop();
  const started = performance.now();
  const events = [];
  const resources = [];
  let eventCounts = {};
  const containers = new Map();
  const removers = [];
  let mutations = 0, dropped = 0, frames = 0, longestFrameMs = 0, lastFrame;
  let frame, timer, stopped = false;
  const route = (value) => {
    try {
      const url = new URL(value, location.href);
      return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : null;
    } catch { return null; }
  };
  const identify = (element) => {
    if (!element || element === document || element === window) element = document.scrollingElement || document.documentElement;
    if (!(element instanceof Element)) return null;
    if (!containers.has(element) && containers.size < 24) containers.set(element, containers.size + 1);
    return containers.get(element) || null;
  };
  const push = (event) => {
    eventCounts[event.type] = (eventCounts[event.type] || 0) + 1;
    if (events.length >= 60) { dropped++; return; }
    events.push({ ms: Math.round(performance.now() - started), ...event });
  };
  const listen = (type, handler) => {
    window.addEventListener(type, handler, { capture: true, passive: true });
    removers.push(() => window.removeEventListener(type, handler, true));
  };
  identify(document.scrollingElement);
  // Bound both DOM traversal and tracked containers on very large pages.
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let count = 0; count < 5000 && containers.size < 24 && walker.nextNode(); count++) {
    const element = walker.currentNode;
    if (element.scrollHeight > element.clientHeight && element.clientHeight > 0
        && /auto|scroll/.test(getComputedStyle(element).overflowY)) identify(element);
  }
  listen('scroll', (event) => {
    const element = event.target === document ? document.scrollingElement : event.target;
    push({ type: 'scroll', container: identify(element), top: element?.scrollTop, left: element?.scrollLeft });
  });
  listen('wheel', (event) => {
    let element = event.target instanceof Element ? event.target : document.documentElement;
    while (element.parentElement && !containers.has(element)) element = element.parentElement;
    push({ type: 'wheel', container: identify(element), x: event.deltaX, y: event.deltaY, mode: event.deltaMode, trusted: event.isTrusted });
  });
  listen('resize', () => push({ type: 'resize', width: innerWidth, height: innerHeight }));
  listen('error', (event) => push({ type: 'error', file: route(event.filename), line: event.lineno, column: event.colno }));
  listen('unhandledrejection', () => push({ type: 'unhandledrejection' }));
  const observer = new MutationObserver((records) => { mutations += records.length; });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  let resourceObserver;
  try {
    resourceObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (resources.length >= 40) { dropped++; continue; }
        const url = route(entry.name);
        if (url) resources.push({ url, type: entry.initiatorType, startMs: entry.startTime, durationMs: entry.duration, transferBytes: entry.transferSize });
      }
    });
    resourceObserver.observe({ type: 'resource' });
  } catch { /* WebKit versions may omit resource observation. */ }
  const animate = (now) => {
    if (lastFrame !== undefined) longestFrameMs = Math.max(longestFrameMs, now - lastFrame);
    lastFrame = now;
    frames++;
    frame = requestAnimationFrame(animate);
  };
  frame = requestAnimationFrame(animate);
  const drain = () => {
    const sample = {
      route: route(location.href), readyState: document.readyState, elapsedMs: Math.round(performance.now() - started),
      visibility: document.visibilityState, viewport: { width: innerWidth, height: innerHeight },
      frames, longestFrameMs: Math.round(longestFrameMs), mutations, dropped, eventCounts,
      containers: [...containers].map(([element, id]) => ({ id, tag: element.tagName,
        // Structural names only. Page text, input values and HTML are excluded.
        elementId: element.id.slice(0, 120), classes: String(element.className).slice(0, 160),
        connected: element.isConnected, top: element.scrollTop, left: element.scrollLeft,
        height: element.clientHeight, scrollHeight: element.scrollHeight, width: element.clientWidth, scrollWidth: element.scrollWidth })),
      events: events.splice(0), resources: resources.splice(0), stopped,
    };
    frames = 0; longestFrameMs = 0; mutations = 0; dropped = 0; eventCounts = {};
    return sample;
  };
  let finalSample;
  const stop = () => {
    if (!stopped) {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer.disconnect();
      resourceObserver?.disconnect();
      removers.forEach((remove) => remove());
    }
    const sample = drain();
    containers.clear();
    return sample;
  };
  const read = () => {
    if (!finalSample) return drain();
    const sample = finalSample;
    finalSample = null;
    return sample;
  };
  window.__miaogitDebugCapture = { drain: read, stop: () => finalSample ? read() : stop() };
  timer = setTimeout(() => { finalSample = stop(); }, 31000);
  return { started: true };
})()

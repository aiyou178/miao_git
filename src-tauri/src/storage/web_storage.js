(() => {
  // This script runs in website documents, never handles credentials or IPC,
  // and preserves synchronous Storage writes (including named properties).
  if (window.__miaogitStorageBudget) return;
  const CACHE = 'gl-snowplow-pseudonymized-urls';
  const CACHE_BYTES = 64 * 1024;
  const ITEM_BYTES = 4 * 1024 * 1024;
  const BURST_BYTES = 8 * 1024 * 1024;
  const MIN_WRITE_BYTES = 4096;
  let paused = __MIAOGIT_STORAGE_PAUSED__;
  let tokens = BURST_BYTES;
  let last = performance.now();
  let storage;
  try { storage = window.localStorage; } catch { return; }
  const prototype = Storage.prototype;
  const get = prototype.getItem;
  const set = prototype.setItem;
  const remove = prototype.removeItem;
  const clear = prototype.clear;
  const keyAt = prototype.key;
  const lengthDescriptor = Object.getOwnPropertyDescriptor(prototype, 'length');
  const unwrap = receiver => receiver === proxy ? storage : receiver;
  const quota = () => { throw new DOMException('LocalStorage write budget exceeded', 'QuotaExceededError'); };
  const charge = bytes => {
    const now = performance.now();
    tokens = Math.min(BURST_BYTES, tokens + Math.max(0, now - last) * BURST_BYTES / 60000);
    last = now;
    bytes = Math.max(MIN_WRITE_BYTES, bytes);
    if (paused || tokens < bytes) quota();
    tokens -= bytes;
  };
  const compact = text => {
    let entries;
    try { entries = JSON.parse(text); } catch { return '[]'; }
    if (!Array.isArray(entries)) return '[]';
    const seen = new Set();
    const result = [];
    let bytes = 4;
    for (const entry of entries) {
      if (!entry || typeof entry.originalUrl !== 'string' || seen.has(entry.originalUrl)
        || !['url', 'originalUrl', 'referrer'].every(key => typeof entry[key] === 'string' && entry[key].length <= 4096)
        || !Number.isFinite(entry.timestamp) || entry.timestamp < Date.now() - 86400000) continue;
      seen.add(entry.originalUrl);
      const item = { url: entry.url, referrer: entry.referrer, originalUrl: entry.originalUrl, timestamp: entry.timestamp };
      const size = JSON.stringify(item).length * 2 + 2;
      if (bytes + size > CACHE_BYTES) continue;
      result.push(item);
      bytes += size;
      if (result.length === 64) break;
    }
    return JSON.stringify(result);
  };
  const stableCache = (next, previous) => {
    if (!previous) return false;
    try {
      const a = JSON.parse(next), b = JSON.parse(previous);
      return a.length === b.length && a.every((entry, i) =>
        entry.originalUrl === b[i].originalUrl && entry.url === b[i].url && entry.referrer === b[i].referrer
        && Math.abs(entry.timestamp - b[i].timestamp) < 60000);
    } catch { return false; }
  };
  const setItem = function (key, value) {
    const receiver = unwrap(this);
    if (receiver !== storage) return Reflect.apply(set, receiver, [key, value]);
    if (arguments.length < 2) throw new TypeError('Storage.setItem requires two arguments');
    key = String(key); value = String(value);
    const previous = Reflect.apply(get, storage, [key]);
    if (key === CACHE) value = compact(value);
    if (value === previous || (key === CACHE && stableCache(value, previous))) return;
    if ((key.length + value.length) * 2 > ITEM_BYTES) quota();
    charge((key.length + value.length + (previous?.length ?? 0)) * 2);
    return Reflect.apply(set, storage, [key, value]);
  };
  const removeItem = function (key) {
    const receiver = unwrap(this);
    if (receiver !== storage) return Reflect.apply(remove, receiver, [key]);
    key = String(key);
    const value = Reflect.apply(get, storage, [key]);
    if (value === null) return;
    charge((key.length + value.length) * 2);
    return Reflect.apply(remove, storage, [key]);
  };
  const clearItems = function () {
    const receiver = unwrap(this);
    if (receiver !== storage) return Reflect.apply(clear, receiver, []);
    let bytes = 0;
    for (let i = 0; i < storage.length; i++) {
      const key = Reflect.apply(keyAt, storage, [i]);
      bytes += ((key?.length ?? 0) + (Reflect.apply(get, storage, [key])?.length ?? 0)) * 2;
    }
    if (!bytes) return;
    charge(bytes);
    return Reflect.apply(clear, storage, []);
  };
  const proxy = new Proxy(storage, {
    get(target, key) {
      if (key === 'setItem') return setItem;
      if (key === 'removeItem') return removeItem;
      if (key === 'clear') return clearItems;
      return Reflect.get(target, key, target);
    },
    set(_target, key, value) { setItem.call(storage, key, value); return true; },
    deleteProperty(_target, key) { removeItem.call(storage, key); return true; },
    defineProperty(_target, key, descriptor) {
      if (!('value' in descriptor)) return false;
      setItem.call(storage, key, descriptor.value);
      return true;
    },
  });
  Object.defineProperties(prototype, {
    getItem: { configurable: true, writable: true, value: function (key) { return Reflect.apply(get, unwrap(this), arguments); } },
    key: { configurable: true, writable: true, value: function (index) { return Reflect.apply(keyAt, unwrap(this), arguments); } },
    setItem: { configurable: true, writable: true, value: setItem },
    removeItem: { configurable: true, writable: true, value: removeItem },
    clear: { configurable: true, writable: true, value: clearItems },
  });
  if (lengthDescriptor?.get) Object.defineProperty(prototype, 'length', {
    ...lengthDescriptor, get() { return Reflect.apply(lengthDescriptor.get, unwrap(this), []); },
  });
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => proxy });
  // Storage events use native Storage receivers too. Preserve cross-tab
  // identity checks and synthetic/legacy event construction with the proxy.
  if (typeof window.StorageEvent === 'function') {
    const NativeEvent = window.StorageEvent;
    const eventPrototype = NativeEvent.prototype;
    const areaDescriptor = Object.getOwnPropertyDescriptor(eventPrototype, 'storageArea');
    if (areaDescriptor?.get) Object.defineProperty(eventPrototype, 'storageArea', {
      ...areaDescriptor, get() {
        const area = Reflect.apply(areaDescriptor.get, this, []);
        return area === storage ? proxy : area;
      },
    });
    const init = eventPrototype.initStorageEvent;
    if (init) eventPrototype.initStorageEvent = function (...args) {
      if (args.length > 7) args[7] = unwrap(args[7]);
      return Reflect.apply(init, this, args);
    };
    window.StorageEvent = new Proxy(NativeEvent, {
      construct(target, args, newTarget) {
        if (args[1]?.storageArea === proxy) {
          const options = Object.create(args[1]);
          Object.defineProperty(options, 'storageArea', { value: storage });
          args[1] = options;
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(eventPrototype, 'constructor', {
      configurable: true, writable: true, value: window.StorageEvent,
    });
  }
  const pause = value => {
    paused = Boolean(value);
    for (let i = 0; i < window.frames.length; i++) {
      window.frames[i].postMessage({ type: '__miaogit_storage_pause', paused }, '*');
    }
  };
  Object.defineProperty(window, '__miaogitStorageBudget', { value: { pause } });
  window.addEventListener('message', event => {
    if (event.source === window.parent && window !== window.top
      && event.data?.type === '__miaogit_storage_pause' && typeof event.data.paused === 'boolean') pause(event.data.paused);
  });
  document.addEventListener('load', event => {
    if (event.target instanceof HTMLIFrameElement) event.target.contentWindow?.postMessage({ type: '__miaogit_storage_pause', paused }, '*');
  }, true);
  // Compact only this disposable telemetry key; keep drafts, preferences,
  // authentication storage and all other website values intact.
  const previous = Reflect.apply(get, storage, [CACHE]);
  if (previous !== null) {
    const bounded = compact(previous);
    if (bounded !== previous && !paused) {
      // One migration write is allowed for a legacy value larger than the
      // normal write-rate burst. Its next writes use the normal limits.
      Reflect.apply(set, storage, [CACHE, bounded]);
    }
  }
})();

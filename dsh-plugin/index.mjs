import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { linkTarget } from './links.mjs';

export const name = 'miaogit-desktop';
export function apply(ctx) {
  ctx.provide('miaogitDesktop', { createHandoff });
}

const MAX_LINE_BYTES = 20_000;
const MAX_ORIGINS = 32;
const MAX_ORIGIN_CACHE = 128;
const RESOLVED_FALSE = Promise.resolve(false);
const RESOLVED_TRUE = Promise.resolve(true);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const supportedPlatform = process.platform === 'darwin' || process.platform === 'linux';
const processUid = supportedPlatform && typeof process.getuid === 'function' ? process.getuid() : -1;
const validatedOrigins = new Set();

// The executable comes from the host's installer, never from the peer or a web page.
// Connecting an inactive plugin must neither start a GUI nor create a data directory.
async function endpoint() {
  if (!supportedPlatform || processUid < 0) return;
  const root = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  if (!isAbsolute(root)) return;
  const dir = join(root, 'app.aiyou178.miaogit');
  const path = join(dir, 'dsh-v1.sock');
  const [folder, file] = await Promise.all([lstat(dir), lstat(path)]);
  if (!folder.isDirectory() || folder.uid !== processUid || (folder.mode & 0o022) ||
      !file.isSocket() || file.uid !== processUid || (file.mode & 0o077)) return;
  return path;
}

function isValidOrigin(site) {
  if (typeof site !== 'string' || site.length < 8 || site.length > 512) return false;
  if (validatedOrigins.has(site)) return true;
  if (linkTarget(site)?.origin !== site) return false;
  if (validatedOrigins.size >= MAX_ORIGIN_CACHE) {
    validatedOrigins.delete(validatedOrigins.values().next().value);
  }
  validatedOrigins.add(site);
  return true;
}

function isSites(msg) {
  if (msg?.type !== 'sites' || msg.version !== 1 || typeof msg.generation !== 'string' ||
      !uuidPattern.test(msg.generation) || !Array.isArray(msg.origins) ||
      msg.origins.length > MAX_ORIGINS) return false;
  const origins = msg.origins;
  for (let i = 0; i < origins.length; i++) {
    if (!isValidOrigin(origins[i])) return false;
  }
  return true;
}

function sameOrigins(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Returns:
// - null: definitely not a valid http(s) URL (skip linkTarget)
// - string: exact canonical WHATWG origin (when valid) without calling new URL()
// - undefined: non-trivial authority (uppercase, IPv4/IPv6, IDN, default port, etc.); fall back to linkTarget
function fastOrigin(value) {
  if (typeof value !== 'string') return null;
  const len = value.length;
  if (len < 8 || len > 4096) return null;
  const c0 = value.charCodeAt(0);
  let authStart;
  let defaultPort;
  if (c0 === 104 && value.charCodeAt(1) === 116 && value.charCodeAt(2) === 116 && value.charCodeAt(3) === 112) {
    const c4 = value.charCodeAt(4);
    if (c4 === 115 && value.charCodeAt(5) === 58 && value.charCodeAt(6) === 47 && value.charCodeAt(7) === 47) {
      authStart = 8;
      defaultPort = 443;
    } else if (c4 === 58 && value.charCodeAt(5) === 47 && value.charCodeAt(6) === 47) {
      authStart = 7;
      defaultPort = 80;
    } else {
      return undefined;
    }
  } else if ((c0 | 32) === 104 && (value.charCodeAt(1) | 32) === 116 &&
      (value.charCodeAt(2) | 32) === 116 && (value.charCodeAt(3) | 32) === 112) {
    return undefined;
  } else {
    return null;
  }
  let i = authStart;
  let labelStart = authStart;
  let prev = 0;
  let hostEnd = -1;
  let authEnd = len;
  for (; i < len; i++) {
    const code = value.charCodeAt(i);
    if (code === 47 || code === 63 || code === 35) {
      authEnd = i;
      if (hostEnd === -1) hostEnd = i;
      break;
    }
    if (code === 58) {
      if (hostEnd !== -1) return undefined;
      hostEnd = i;
      continue;
    }
    if (hostEnd === -1) {
      if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
        prev = code;
      } else if (code === 46) {
        if (i === labelStart || prev === 45) return undefined;
        labelStart = i + 1;
        prev = code;
      } else if (code === 45) {
        if (i === labelStart || prev === 45) return undefined;
        prev = code;
      } else {
        return undefined;
      }
    } else {
      if (code < 48 || code > 57) return undefined;
    }
  }
  if (hostEnd === -1) hostEnd = len;
  if (hostEnd <= authStart || labelStart >= hostEnd || prev === 45) return undefined;
  // Last label must start with a lowercase letter so IPv4 normalization never applies.
  const lastLabelFirst = value.charCodeAt(labelStart);
  if (lastLabelFirst < 97 || lastLabelFirst > 122) return undefined;
  if (hostEnd < authEnd) {
    const portStart = hostEnd + 1;
    const portLen = authEnd - portStart;
    if (portLen === 0 || portLen > 5 || value.charCodeAt(portStart) === 48) return undefined;
    let port = 0;
    for (let p = portStart; p < authEnd; p++) {
      port = port * 10 + (value.charCodeAt(p) - 48);
    }
    if (port > 65535 || port === defaultPort) return undefined;
  }
  return value.slice(0, authEnd);
}

export function createHandoff(changed) {
  let socket, current, connecting, closed = false;
  let originSet;
  const pending = new Map();
  const notify = () => {
    try { changed(); } catch {}
  };
  const hasOrigin = (origin) => {
    const origins = current.origins;
    if (origins.length === 0) return false;
    if (origins.length === 1) return origins[0] === origin;
    if (!originSet) originSet = new Set(origins);
    return originSet.has(origin);
  };
  const disconnect = () => {
    const active = socket;
    socket = undefined;
    active?.destroy();
    if (pending.size) {
      const waiters = [...pending.values()];
      pending.clear();
      for (const done of waiters) done();
    }
    if (current) {
      current = undefined;
      originSet = undefined;
      notify();
    }
  };
  const receive = (msg) => {
    if (isSites(msg)) {
      if (current && sameOrigins(current.origins, msg.origins)) {
        current = { generation: msg.generation, origins: current.origins };
      } else {
        current = { generation: msg.generation, origins: msg.origins };
        originSet = undefined;
      }
      return 'sites';
    } else if (msg?.type === 'result' && typeof msg.opened === 'boolean' && pending.has(msg.id)) {
      pending.get(msg.id)(msg.opened);
      return 'result';
    } else {
      throw new Error('MIAOGIT_PROTOCOL');
    }
  };
  const attach = async () => {
    const path = await endpoint().catch(() => undefined);
    if (closed || !path) return false;
    return new Promise(resolve => {
      const peer = socket = createConnection(path);
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => peer.destroy(), 1200);
      let remainder = Buffer.alloc(0);
      peer.on('error', () => peer.destroy());
      peer.on('close', () => {
        if (peer === socket) disconnect();
        finish(false);
      });
      peer.on('data', chunk => {
        if (peer !== socket) return;
        if (remainder.length > 0) {
          const nl = chunk.indexOf(10);
          if (nl === -1) {
            if (remainder.length + chunk.length > MAX_LINE_BYTES) {
              remainder = Buffer.alloc(0);
              peer.destroy();
              return;
            }
            remainder = Buffer.concat([remainder, chunk]);
            return;
          }
          if (remainder.length + nl > MAX_LINE_BYTES) {
            remainder = Buffer.alloc(0);
            peer.destroy();
            return;
          }
        }
        const buf = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
        let start = 0;
        while (start < buf.length) {
          const end = buf.indexOf(10, start);
          if (end === -1) {
            const unread = buf.length - start;
            if (unread > MAX_LINE_BYTES) {
              remainder = Buffer.alloc(0);
              peer.destroy();
              return;
            }
            remainder = start === 0 && remainder.length ? buf : Buffer.from(buf.subarray(start));
            return;
          }
          if (end - start > MAX_LINE_BYTES) {
            remainder = Buffer.alloc(0);
            peer.destroy();
            return;
          }
          let kind;
          try {
            kind = receive(JSON.parse(buf.toString('utf8', start, end)));
          } catch {
            remainder = Buffer.alloc(0);
            peer.destroy();
            return;
          }
          start = end + 1;
          if (kind === 'sites') {
            notify();
            if (closed || peer !== socket) {
              remainder = Buffer.alloc(0);
              finish(false);
              return;
            }
            if (!settled) finish(true);
          } else if (closed || peer !== socket) {
            remainder = Buffer.alloc(0);
            return;
          }
        }
        remainder = Buffer.alloc(0);
      });
    });
  };
  function send(type, generation, url) {
    const peer = socket;
    if (!peer || peer.destroyed || !peer.writable || !current || pending.size) return RESOLVED_FALSE;
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => peer.destroy(), 5500);
      pending.set(id, opened => {
        pending.delete(id);
        clearTimeout(timer);
        if (opened === undefined) reject(new Error('MIAOGIT_OUTCOME_UNKNOWN'));
        else resolve(opened);
      });
      const payload = type === 'focus'
        ? `{"type":"focus","id":"${id}"}\n`
        : `{"type":"open","id":"${id}","generation":${JSON.stringify(generation)},"url":${JSON.stringify(url)}}\n`;
      try {
        peer.write(payload);
      } catch {
        peer.destroy();
      }
    });
  }
  return {
    connect() {
      if (closed) return RESOLVED_FALSE;
      if (current) return RESOLVED_TRUE;
      return connecting ??= attach().finally(() => { connecting = undefined; });
    },
    sites: () => current && { generation: current.generation, origins: [...current.origins] },
    focus: () => send('focus'),
    open(generation, value) {
      if (!current || generation !== current.generation || current.origins.length === 0) return RESOLVED_FALSE;
      const fast = fastOrigin(value);
      if (fast === null || (fast !== undefined && !hasOrigin(fast))) return RESOLVED_FALSE;
      const target = linkTarget(value);
      if (!target || (target.origin !== fast && !hasOrigin(target.origin))) return RESOLVED_FALSE;
      return send('open', generation, target.href);
    },
    close() {
      closed = true;
      disconnect();
    },
  };
}

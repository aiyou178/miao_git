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

// The executable comes from the host's installer, never from the peer or a web page.
// Connecting an inactive plugin must neither start a GUI nor create a data directory.
async function endpoint() {
  const root = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  if (!['darwin', 'linux'].includes(process.platform) || !isAbsolute(root)) return;
  const dir = join(root, 'app.aiyou178.miaogit');
  const path = join(dir, 'dsh-v1.sock');
  const uid = process.getuid();
  const [folder, file] = await Promise.all([lstat(dir), lstat(path)]);
  if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o022) ||
      !file.isSocket() || file.uid !== uid || (file.mode & 0o077)) return;
  return path;
}

const isSites = (msg) =>
  msg?.type === 'sites' && msg.version === 1 && typeof msg.generation === 'string' &&
  /^[a-f0-9-]{36}$/.test(msg.generation) &&
  Array.isArray(msg.origins) && msg.origins.length <= 32 &&
  msg.origins.every(site => typeof site === 'string' && site.length <= 512 &&
    linkTarget(site)?.origin === site);

export function createHandoff(changed) {
  let socket, current, connecting, closed = false;
  const pending = new Map();
  const disconnect = () => {
    socket?.destroy();
    socket = undefined;
    for (const reject of pending.values()) reject();
    pending.clear();
    if (current) {
      current = undefined;
      changed();
    }
  };
  const receive = (msg) => {
    if (isSites(msg)) {
      current = { generation: msg.generation, origins: msg.origins };
      changed();
    } else if (msg?.type === 'result' && typeof msg.opened === 'boolean' && pending.has(msg.id)) {
      pending.get(msg.id)(msg.opened);
    } else {
      throw new Error('MIAOGIT_PROTOCOL');
    }
  };
  const attach = async () => {
    const path = await endpoint().catch(() => undefined);
    if (closed || !path) return false;
    return new Promise(resolve => {
      const peer = socket = createConnection(path);
      const timer = setTimeout(() => peer.destroy(), 1200);
      let buffer = '';
      peer.setEncoding('utf8');
      peer.on('error', () => peer.destroy());
      peer.on('close', () => {
        clearTimeout(timer);
        if (peer === socket) disconnect();
        resolve(false);
      });
      peer.on('data', chunk => {
        if (peer !== socket) return;
        buffer += chunk;
        try {
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            if (end > 20_000) return peer.destroy();
            receive(JSON.parse(buffer.slice(0, end)));
            buffer = buffer.slice(end + 1);
            clearTimeout(timer);
            resolve(true);
          }
          if (buffer.length > 20_000) peer.destroy();
        } catch { peer.destroy(); }
      });
    });
  };
  function send(message) {
    const peer = socket;
    if (!peer?.writable || !current || pending.size) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => peer.destroy(), 5500);
      pending.set(id, opened => {
        pending.delete(id);
        clearTimeout(timer);
        if (opened === undefined) reject(new Error('MIAOGIT_OUTCOME_UNKNOWN'));
        else resolve(opened);
      });
      peer.write(JSON.stringify({ ...message, id }) + '\n');
    });
  }
  return {
    connect() {
      if (closed) return Promise.resolve(false);
      if (current) return Promise.resolve(true);
      return connecting ??= attach().finally(() => { connecting = undefined; });
    },
    sites: () => current && { generation: current.generation, origins: [...current.origins] },
    focus: () => send({ type: 'focus' }),
    open(generation, value) {
      const target = linkTarget(value);
      if (!target || !current || generation !== current.generation ||
          !current.origins.includes(target.origin)) return Promise.resolve(false);
      return send({ type: 'open', generation, url: target.href });
    },
    close() {
      closed = true;
      disconnect();
    },
  };
}

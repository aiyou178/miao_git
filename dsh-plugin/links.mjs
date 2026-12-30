// Shared by the DSH Host and its client. Do not intercept credentials, platform
// protocols, login/callback flows or application-local origins.
const authPath = /(?:\/|\\)(?:login|logout|oauth2?|auth|sign_in|sign_out|saml|sessions?|callback)(?:\/|\\|$)/i;
const secret = /token|password|secret|^(?:code|state|samlrequest|samlresponse|signature|x-amz-signature|key|ticket|auth|authorization|api_key)$/i;
const blockedHost = /^(?:tauri|ipc|asset)\.localhost\.?$/i;

function decodeKey(raw) {
  if (raw.indexOf('%') === -1 && raw.indexOf('+') === -1) return raw;
  const spaced = raw.indexOf('+') === -1 ? raw : raw.replaceAll('+', ' ');
  if (spaced.indexOf('%') === -1) return spaced;
  try {
    return decodeURIComponent(spaced);
  } catch {
    return new URLSearchParams(raw + '=').keys().next().value ?? spaced;
  }
}

function hasSecretParams(text, start, limit, splitOnQuery) {
  let pos = start;
  while (pos < limit) {
    let end = limit;
    let eq = -1;
    for (let i = pos; i < limit; i++) {
      const code = text.charCodeAt(i);
      if (code === 38 || (splitOnQuery && code === 63)) {
        end = i;
        break;
      }
      if (eq === -1 && code === 61) eq = i;
    }
    if (end > pos) {
      const keyEnd = eq === -1 ? end : eq;
      if (keyEnd > pos && secret.test(decodeKey(text.slice(pos, keyEnd)))) return true;
    }
    pos = end + 1;
  }
  return false;
}

export function linkTarget(value) {
  if (typeof value !== 'string') return;
  const len = value.length;
  if (len < 8 || len > 4096) return;
  const c0 = value.charCodeAt(0) | 32;
  if (c0 !== 104 || (value.charCodeAt(1) | 32) !== 116 ||
      (value.charCodeAt(2) | 32) !== 116 || (value.charCodeAt(3) | 32) !== 112) return;
  let authStart;
  const c4 = value.charCodeAt(4);
  if (c4 === 58) {
    if (value.charCodeAt(5) !== 47 || value.charCodeAt(6) !== 47) return;
    authStart = 7;
  } else if ((c4 | 32) === 115) {
    if (value.charCodeAt(5) !== 58 || value.charCodeAt(6) !== 47 || value.charCodeAt(7) !== 47) return;
    authStart = 8;
  } else {
    return;
  }
  let end = len;
  while (end > authStart && value.charCodeAt(end - 1) === 32) end--;
  let authEnd = end;
  let pathStart = -1;
  let queryStart = -1;
  let hashStart = -1;
  let section = 0; // 0: authority, 1: path, 2: query, 3: hash
  let complexAuth = false;
  let complexPath = false;
  for (let i = authStart; i < end; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || (code >= 127 && code <= 159)) return;
    if (section === 0) {
      if (code === 64 || code === 92) return;
      if (code === 47) { authEnd = i; pathStart = i; section = 1; }
      else if (code === 63) { authEnd = i; queryStart = i; section = 2; }
      else if (code === 35) { authEnd = i; hashStart = i; section = 3; }
      else if (code === 37 || code > 126) complexAuth = true;
    } else if (section === 1) {
      if (code === 63) { queryStart = i; section = 2; }
      else if (code === 35) { hashStart = i; section = 3; }
      else if (code === 37 || code === 92 || (code === 46 && value.charCodeAt(i - 1) === 47)) {
        complexPath = true;
      }
    } else if (section === 2) {
      if (code === 35) { hashStart = i; section = 3; }
    }
  }
  if (authEnd <= authStart) return;
  if (queryStart !== -1) {
    const queryEnd = hashStart === -1 ? end : hashStart;
    if (queryEnd > queryStart + 1 && hasSecretParams(value, queryStart + 1, queryEnd, false)) return;
  }
  if (hashStart !== -1 && end > hashStart + 1) {
    if (value.startsWith('#__miaogit_', hashStart) || hasSecretParams(value, hashStart + 1, end, true)) return;
  }
  if (pathStart !== -1 && !complexPath) {
    const pathEnd = queryStart !== -1 ? queryStart : (hashStart !== -1 ? hashStart : end);
    if (pathEnd > pathStart + 1 && authPath.test(value.slice(pathStart, pathEnd))) return;
  }
  if (!complexAuth && authEnd - authStart >= 13) {
    const rawAuth = value.slice(authStart, authEnd);
    const colon = rawAuth.indexOf(':');
    const host = colon === -1 ? rawAuth : rawAuth.slice(0, colon);
    if (blockedHost.test(host)) return;
  }
  try {
    const url = new URL(value);
    if (len > 340 && url.href.length > 4096) return;
    if (complexAuth) {
      const host = url.hostname;
      if ((host.endsWith('localhost') || host.endsWith('localhost.')) && blockedHost.test(host)) return;
    }
    if (complexPath) {
      const pathname = url.pathname;
      const decodedPath = pathname.indexOf('%') === -1 ? pathname : decodeURIComponent(pathname);
      if (authPath.test(decodedPath)) return;
    }
    return url;
  } catch { return; }
}

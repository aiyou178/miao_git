// Shared by the DSH Host and its client. Do not intercept credentials, platform
// protocols, login/callback flows or application-local origins.
const authPath = /\/(?:login|logout|oauth2?|auth|sign_in|sign_out|saml|sessions?|callback)(?:\/|$)/i;
const secret = /token|password|secret|^(?:code|state|samlrequest|samlresponse|signature|x-amz-signature|key|ticket|auth|authorization|api_key)$/i;

export function linkTarget(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value) ||
      /[\x00-\x20\\\x7f]/.test(value) || /^[^/]+\/\/[^/?#]*@/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password ||
        /^(?:tauri|ipc|asset)\.localhost\.?$/i.test(url.hostname) ||
        authPath.test(decodeURIComponent(url.pathname)) ||
        url.hash.startsWith('#__miaogit_') || url.href.length > 4096) return;
    for (const key of url.searchParams.keys()) if (secret.test(key)) return;
    for (const part of url.hash.slice(1).split('?')) {
      for (const key of new URLSearchParams(part).keys()) if (secret.test(key)) return;
    }
    return url;
  } catch { return; }
}

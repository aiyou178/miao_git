// Runs only in the originating WebKit profile's isolated main-frame world.
// The nonce and cookies never leave WebKit. Rust supplies all validated coordinates.
const fail = (error, rejected = true) => JSON.stringify({ok:false,error,rejected});
if (window !== window.top || location.href !== expected || location.origin !== 'https://github.com') return fail('The GitHub tab navigated away.');
const url = new URL(expected);
if (!/^\/[^/]+\/[^/]+\/pull\/\d+\/(?:changes|files)\/?$/.test(url.pathname)) return fail('Unsupported GitHub comparison.');
const nonce = document.querySelector('meta[name="fetch-nonce"]')?.content;
const login = document.querySelector('meta[name="user-login"]')?.content;
if (!nonce || !login) return fail('Sign in to the GitHub website before commenting.');

// GitHub's Comment action submits a pending batch. Never publish unrelated drafts.
// A single immediate comment is allowed only when the page explicitly has no batch.
if (payload.submitBatch) {
  let known = false, pending = false;
  const scan = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 6) return;
    if (Object.hasOwn(value, 'viewerPendingReview')) {
      known = true;
      const review = value.viewerPendingReview;
      pending ||= Boolean(review && (review.id || review.comments?.length || review.pendingReviewIDs?.length));
    }
    for (const item of Object.values(value)) if (item && typeof item === 'object') scan(item, depth + 1);
  };
  for (const el of document.querySelectorAll('script[data-target="react-app.embeddedData"]')) {
    if (el.textContent.length > 8 * 1024 * 1024) continue;
    try { scan(JSON.parse(el.textContent)?.payload); } catch {}
  }
  if (!known || pending) return fail('Add this comment to a review, then submit the review on GitHub.');
}
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 25000);
let sent = false;
try {
  if (location.href !== expected) return fail('The GitHub tab navigated away.');
  const headers = {'Accept':'application/json','Content-Type':'application/json','GitHub-Verified-Fetch':'true','GitHub-Is-React':'true','X-Requested-With':'XMLHttpRequest','X-Fetch-Nonce':nonce};
  const release = document.querySelector('meta[name="release"]')?.content;
  if (release) headers['X-GitHub-Client-Version'] = release;
  sent = true;
  const response = await fetch(url.pathname.replace(/\/(?:changes|files)\/?$/, '') + '/page_data/create_review_comment', {
    method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error', headers,
    body:JSON.stringify(payload), signal:controller.signal,
  });
  if (!response.ok) {
    const rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
    return fail(response.status === 401 || response.status === 403 ? 'GitHub rejected the comment. Check your website login and repository permissions.' : `GitHub could not save the comment (${response.status}).`, rejected);
  }
  const result = await response.json();
  const comment = result.comment;
  const id = value => (typeof value === 'string' || typeof value === 'number') && /^\d+$/.test(String(value)) ? String(value) : '';
  const threadId = id(result.thread?.id), noteId = id(comment?.databaseId);
  if (!threadId || !noteId) return fail('Comment delivery is unconfirmed. Check the GitHub discussion before trying again.', false);
  return JSON.stringify({ok:true,threadId,comment:{id:noteId,login:String(comment.author?.login || login).slice(0,128),createdAt:String(comment.createdAt || '').slice(0,64)}});
} catch {
  return fail(sent ? 'Comment delivery is unconfirmed. Check the GitHub discussion before trying again.' : 'Could not prepare the GitHub comment.', !sent);
} finally {
  clearTimeout(timeout);
}

export function isGitLabCommitRoute(url: string): boolean {
  try { return /\/-\/commit\/[a-f0-9]{7,40}\/?$/i.test(new URL(url).pathname); }
  catch { return false; }
}

export function isGitLabMergeRequestDiffRoute(url: string): boolean {
  try {
    return /\/-\/merge_requests\/\d+\/(?:diffs|changes)\/?$/i.test(
      new URL(url).pathname,
    );
  } catch {
    return false;
  }
}

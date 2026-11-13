export function isGitLabCommitRoute(url: string): boolean {
  try { return /\/-\/commit\/[a-f0-9]{7,40}\/?$/i.test(new URL(url).pathname); }
  catch { return false; }
}

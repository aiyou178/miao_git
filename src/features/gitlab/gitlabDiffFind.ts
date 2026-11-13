export interface GitLabDiffFindMatch {
  id: string;
  fileKey: string;
  oldPath: string;
  newPath: string;
  side: "old" | "new";
  line: number;
  start: number;
  length: number;
}

export function diffFindFileKey(oldPath: string, newPath: string) {
  return `${oldPath}\u0000${newPath}`;
}

export function findTextMatchStarts(text: string, query: string): number[] {
  if (!query) return [];
  const normalizedText = text.toLocaleLowerCase();
  const normalizedQuery = query.toLocaleLowerCase();
  const starts: number[] = [];
  let offset = 0;
  while (offset <= normalizedText.length - normalizedQuery.length) {
    const found = normalizedText.indexOf(normalizedQuery, offset);
    if (found < 0) break;
    starts.push(found);
    offset = found + Math.max(1, normalizedQuery.length);
  }
  return starts;
}

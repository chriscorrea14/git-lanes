import type { RawGraph } from '../types';

/**
 * The commits of `history` (kept in its order) matching `query`: case-insensitively in the subject,
 * body or author, or as the start of the SHA.
 */
export function searchCommits(raw: RawGraph, history: Iterable<string>, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found: string[] = [];
  for (const sha of history) {
    const c = raw.commits[sha];
    if (!c) continue;
    if (sha.startsWith(q) || [c.subject, c.body, c.author].some((text) => text.toLowerCase().includes(q))) found.push(sha);
  }
  return found;
}

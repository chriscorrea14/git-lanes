import type { Branch } from '../types';

/**
 * The branch a branch's upstream belongs to when that isn't the branch's own copy: e.g. a branch
 * created from origin/feature tracks origin/feature, so its ahead/behind counts compare it with
 * feature. Undefined when it tracks its own name (or nothing).
 */
export function otherUpstream(b: Branch): string | undefined {
  if (!b.upstream) return undefined;
  const name = b.upstreamRemote && b.upstreamRemote !== '.' && b.upstream.startsWith(`${b.upstreamRemote}/`)
    ? b.upstream.slice(b.upstreamRemote.length + 1)
    : b.upstream;
  return name === b.name ? undefined : name;
}

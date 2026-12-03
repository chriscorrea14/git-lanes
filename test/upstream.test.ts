import { describe, expect, it } from 'vitest';
import { otherUpstream } from '../src/graph/upstream';
import type { Branch } from '../src/types';

const branch = (name: string, upstream?: string, upstreamRemote?: string): Branch => ({ name, tip: 'a', ahead: 0, behind: 0, upstream, upstreamRemote });

describe('otherUpstream', () => {
  it("names the branch it tracks when that isn't its own copy", () => {
    expect(otherUpstream(branch('feat', 'origin/base', 'origin'))).toBe('base');
    expect(otherUpstream(branch('feat', 'base', '.'))).toBe('base');
  });

  it('is undefined for its own copy or no upstream', () => {
    expect(otherUpstream(branch('feat', 'origin/feat', 'origin'))).toBeUndefined();
    expect(otherUpstream(branch('feat'))).toBeUndefined();
  });

  it('keeps slashes in branch names', () => {
    expect(otherUpstream(branch('a/b', 'origin/a/b', 'origin'))).toBeUndefined();
    expect(otherUpstream(branch('a/b', 'upstream/x/y', 'upstream'))).toBe('x/y');
  });
});

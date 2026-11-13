import { describe, expect, it } from 'vitest';
import { searchCommits } from '../src/graph/search';
import type { Commit, RawGraph } from '../src/types';

const commit = (sha: string, subject: string, extra: Partial<Commit> = {}): Commit => ({
  sha,
  parents: [],
  author: 'Ada',
  email: 'ada@example.com',
  date: 0,
  subject,
  body: '',
  ...extra,
});
const raw = {
  commits: Object.fromEntries(
    [
      commit('aaa111', 'Fix the planner timeout'),
      commit('bbb222', 'Add retries', { body: 'Retries after a planner TIMEOUT too.' }),
      commit('ccc333', 'Unrelated', { author: 'Grace' }),
      commit('ddd444', 'Planner cleanup'),
    ].map((c) => [c.sha, c]),
  ),
} as unknown as RawGraph;
const history = ['aaa111', 'bbb222', 'ccc333'];

describe('searchCommits', () => {
  it('matches subject and body case-insensitively, in history order, only within the history', () => {
    expect(searchCommits(raw, history, 'timeout')).toEqual(['aaa111', 'bbb222']);
    expect(searchCommits(raw, history, 'planner')).toEqual(['aaa111', 'bbb222']);
  });

  it('matches authors and SHA prefixes', () => {
    expect(searchCommits(raw, history, 'grace')).toEqual(['ccc333']);
    expect(searchCommits(raw, history, 'BBB2')).toEqual(['bbb222']);
    expect(searchCommits(raw, history, '222')).toEqual([]);
  });

  it('finds nothing for a blank query or commits it has no data for', () => {
    expect(searchCommits(raw, history, '  ')).toEqual([]);
    expect(searchCommits(raw, ['zzz999'], 'z')).toEqual([]);
  });
});

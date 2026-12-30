import { describe, expect, it } from 'vitest';
import { computeLayout, type Alignment, type Layout } from '../src/graph/layout';
import type { Branch, RawGraph } from '../src/types';

interface Spec {
  /** Trunk first-parent chain, newest first. Each commit's parent is the next. */
  trunk: string[];
  /** Non-trunk commits: sha -> parents. Listed newest first for dates. */
  commits?: Record<string, string[]>;
  /** Extra parents for trunk commits (merges). */
  trunkMerges?: Record<string, string[]>;
  branches?: Record<string, string | Partial<Branch>>;
  head?: string;
  attach?: Record<string, string>;
  /** Commit subjects (default: the SHA). */
  subjects?: Record<string, string>;
}

function graph(spec: Spec): RawGraph {
  const commits: RawGraph['commits'] = {};
  const mk = (sha: string, parents: string[], date: number) =>
    (commits[sha] = { sha, parents, author: 'a', email: 'a@x', date, subject: spec.subjects?.[sha] ?? sha, body: '' });
  let date = 1000;
  spec.trunk.forEach((sha, i) => {
    const next = spec.trunk[i + 1];
    mk(sha, [...(next ? [next] : []), ...(spec.trunkMerges?.[sha] ?? [])], date - i);
  });
  Object.entries(spec.commits ?? {}).forEach(([sha, parents], i) => mk(sha, parents, 2000 - i));
  const branches = Object.entries(spec.branches ?? {}).map(
    ([name, b]) => ({ name, ahead: 0, behind: 0, ...(typeof b === 'string' ? { tip: b } : b) }) as Branch,
  );
  const headBranch = spec.head ?? 'main';
  const headTip = headBranch === 'main' ? spec.trunk[0] : branches.find((b) => b.name === headBranch)?.tip ?? headBranch;
  return {
    trunk: { name: 'main', tip: spec.trunk[0], ahead: 0, behind: 0, commits: spec.trunk, hasMore: false, remote: false },
    branches,
    head: { branch: branches.some((b) => b.name === headBranch) || headBranch === 'main' ? headBranch : undefined, sha: headTip },
    commits,
    attach: spec.attach ?? {},
    remotes: ['origin'],
  };
}

const at = (l: Layout, sha: string) => {
  const n = l.nodeBySha.get(sha);
  if (!n) throw new Error(`${sha} not shown`);
  return [n.lane, n.row];
};
const laneNames = (l: Layout) => l.lanes.map((x) => x.name ?? `<${x.kind}>`);
const edgeKinds = (l: Layout) => l.edges.filter((e) => e.kind !== 'lane').map((e) => `${e.from}->${e.to}:${e.kind}`).sort();

const layout = (spec: Spec, alignment: Alignment = 'top', minGap = 4) => computeLayout(graph(spec), { alignment, minGap });

describe('ownership and lanes', () => {
  it('gives each branch a lane with only its exclusive commits', () => {
    const l = layout({ trunk: ['m3', 'm2', 'm1'], commits: { b: ['a'], a: ['m1'] }, branches: { x: 'b' } });
    expect(laneNames(l)).toEqual(['main', 'x']);
    expect(l.lanes[1].commits).toEqual(['b', 'a']);
    expect(edgeKinds(l)).toEqual(['a->m1:fork']);
  });

  it('stacked branches: lower branch owns its commits, upper forks from its tip', () => {
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { d: ['c'], c: ['b'], b: ['a'], a: ['m1'] },
      branches: { y: 'd', x: 'b' },
    });
    expect(laneNames(l)).toEqual(['main', 'x', 'y']);
    expect(l.lanes[1].commits).toEqual(['b', 'a']);
    expect(l.lanes[2].commits).toEqual(['d', 'c']);
    expect(edgeKinds(l)).toEqual(['a->m1:fork', 'c->b:fork']);
  });

  it('stacked branch with a third local branch merged in', () => {
    const l = layout({
      trunk: ['m3', 'm2', 'm1'],
      commits: { M: ['d', 'z2'], d: ['c'], c: ['b'], b: ['a'], a: ['m1'], z2: ['z1'], z1: ['m2'] },
      branches: { y: 'M', x: 'b', z: 'z2' },
    });
    expect(laneNames(l)).toEqual(['main', 'x', 'y', 'z']);
    expect(l.lanes[2].commits).toEqual(['M', 'd', 'c']);
    expect(l.lanes[3].commits).toEqual(['z2', 'z1']);
    expect(edgeKinds(l)).toEqual(['M->z2:merge', 'a->m1:fork', 'c->b:fork', 'z1->m2:fork']);
    expect(l.nodeBySha.get('M')!.merge).toBe(true);
  });

  it('puts a merged-in deleted branch on an unlabeled sub-lane next to its merger', () => {
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { M: ['b', 's2'], b: ['m1'], s2: ['s1'], s1: ['m1'], q: ['m2'] },
      branches: { y: 'M', other: 'q' },
    });
    const names = laneNames(l);
    expect(names.indexOf('<merged>')).toBe(names.indexOf('y') + 1);
    expect(l.lanes.find((x) => x.kind === 'merged')!.commits).toEqual(['s2', 's1']);
  });

  it('hides merged-in side chains that are already on trunk, keeping the merge commit', () => {
    const spec: Spec = {
      trunk: ['m2', 'm1'],
      commits: { M: ['b', 's2'], b: ['m1'], s2: ['s1'], s1: ['m1'] },
      branches: { y: 'M' },
    };
    const shown = computeLayout(graph(spec), { alignment: 'top' });
    expect(shown.lanes.some((x) => x.kind === 'merged')).toBe(true);
    const hidden = computeLayout(graph(spec), { alignment: 'top', hiddenChains: new Set(['s2']) });
    expect(hidden.lanes.map((x) => x.kind)).toEqual(['trunk', 'branch']);
    expect(hidden.nodeBySha.has('s1')).toBe(false);
    expect(hidden.nodeBySha.get('M')!.merge).toBe(true);
    expect(hidden.edges.some((e) => e.kind === 'merge')).toBe(false);
    expect(hidden.foldedMerges).toEqual({ M: 's2' });
  });

  it('hides every merged-in lane when merged lanes are turned off, counting what each merge brought in', () => {
    const spec: Spec = {
      trunk: ['m2', 'm1'],
      commits: { M: ['c', 's2'], c: ['b'], b: ['m1'], s2: ['s1'], s1: ['m1'], q: ['m2'] },
      branches: { y: 'M', other: 'q' },
    };
    const l = computeLayout(graph(spec), { alignment: 'top', hideMergedLanes: true });
    expect(l.lanes.map((x) => x.kind)).toEqual(['trunk', 'branch', 'branch']);
    expect(l.foldedMerges).toEqual({ M: 's2' });
    expect(l.foldedSizes).toEqual({ s2: 2 });
    expect(l.columnCount).toBe(3);
  });

  it('packs non-overlapping merged side-chains into one column', () => {
    // y merges two deleted side branches at different heights: s (near the top) and t (lower).
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { M1: ['M2', 's1'], M2: ['b', 't1'], b: ['a'], a: ['m1'], s1: ['M2'], t1: ['a'] },
      branches: { y: 'M1' },
    });
    const merged = l.lanes.filter((x) => x.kind === 'merged');
    expect(merged).toHaveLength(2);
    expect(merged[0].column).toBe(merged[1].column);
    expect(l.columnCount).toBe(3);
  });

  it('gives overlapping merged side-chains separate columns', () => {
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { M1: ['M2', 's2'], M2: ['b', 't1'], b: ['m1'], s2: ['s1'], s1: ['m1'], t1: ['m1'] },
      branches: { y: 'M1' },
    });
    const merged = l.lanes.filter((x) => x.kind === 'merged');
    expect(new Set(merged.map((m) => m.column)).size).toBe(2);
  });

  it('shows fully merged branches only as refs', () => {
    const l = layout({ trunk: ['m2', 'm1'], branches: { old: 'm1' } });
    expect(laneNames(l)).toEqual(['main']);
    expect(l.refs['m1']).toContainEqual({ name: 'old', kind: 'branch' });
  });

  it('attaches forks off the first-parent chain to the merge commit', () => {
    const l = layout({
      trunk: ['m3', 'mm', 'm1'],
      trunkMerges: { mm: ['s1'] },
      commits: { f: ['s1'] },
      branches: { feat: 'f' },
      attach: { s1: 'mm' },
    });
    expect(edgeKinds(l)).toEqual(['f->mm:fork']);
  });

  it('reorders sibling lanes to avoid a crossing, even against newest-first order', () => {
    // p merges x (near the top) and y (lower). x is newer, so newest-first would put it next to p,
    // and the merge line from p down to y would then cross x's lane.
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { x1: ['x0'], x0: ['m1'], P2: ['P1', 'x1'], P1: ['p0', 'y1'], p0: ['m1'], y1: ['m1'] },
      branches: { p: 'P2', x: 'x1', y: 'y1' },
    });
    expect(laneNames(l)).toEqual(['main', 'p', 'y', 'x']);
  });

  it('orders unrelated top-level lanes by newest tip', () => {
    const l = layout({ trunk: ['m2', 'm1'], commits: { new1: ['m1'], old1: ['m1'] }, branches: { old: 'old1', new: 'new1' } });
    expect(laneNames(l)).toEqual(['main', 'new', 'old']);
  });

  it('marks the HEAD lane and HEAD first-parent path', () => {
    const l = layout({ trunk: ['m2', 'm1'], commits: { b: ['a'], a: ['m1'] }, branches: { x: 'b' }, head: 'x' });
    expect(l.lanes.find((x) => x.isHead)!.name).toBe('x');
    expect([...l.headPath]).toEqual(['b', 'a', 'm1']);
  });
});

describe('branches pointing at the same commit', () => {
  const spec = (branches: Spec['branches'], head?: string): Spec => ({
    trunk: ['m2', 'm1'],
    commits: { b: ['a'], a: ['m1'] },
    branches,
    head,
  });
  const own = (name: string) => ({ tip: 'b', upstream: `origin/${name}`, upstreamRemote: 'origin', upstreamSha: 'b' });
  const laneOf = (l: Layout, name: string) => l.lanes.find((x) => x.name === name)!;

  it('give one the lane and the others empty lanes beside it', () => {
    const l = layout(spec({ x: 'b', y: 'b', z: 'b' }));
    expect(laneOf(l, 'x')).toMatchObject({ commits: ['b', 'a'], column: 1 });
    expect(laneOf(l, 'y')).toMatchObject({ commits: [], startsAt: 'b', column: 2 });
    expect(laneOf(l, 'z')).toMatchObject({ commits: [], startsAt: 'b', column: 3 });
  });

  it('give the lane to the one with commits of its own, even if another is checked out', () => {
    const l = layout(spec({ dev: 'b', anew: { tip: 'b', noCommits: true } }, 'anew'));
    expect(laneOf(l, 'dev')).toMatchObject({ commits: ['b', 'a'], isHead: false });
    expect(laneOf(l, 'anew')).toMatchObject({ commits: [], isHead: true });
  });

  it('then prefer one pushed under its own name, then the checked-out one', () => {
    expect(laneOf(layout(spec({ x: 'b', y: own('y') }, 'x')), 'y').commits).toEqual(['b', 'a']);
    expect(laneOf(layout(spec({ x: 'b', y: 'b' }, 'y')), 'y').commits).toEqual(['b', 'a']);
  });

  it('leave a row above the tips for the empty lane, only when there is one', () => {
    const l = layout(spec({ x: 'b', y: 'b' }));
    expect(at(l, 'b')[1]).toBe(1);
    expect(at(l, 'm2')[1]).toBe(1);
    expect(at(layout(spec({ x: 'b', y: 'a' })), 'b')[1]).toBe(0);
  });

  it("keep a side chain's colour whichever of them has the lane", () => {
    const l = layout({
      trunk: ['m1'],
      commits: { x3: ['x2'], x2: ['x1', 'c2'], c2: ['c1'], c1: ['x1'], x1: ['m1'] },
      branches: { X: 'x3', other: 'x3' },
      head: 'other',
      subjects: { x2: "Merge branch 'X' of https://example.com/repo into X" },
    });
    expect(l.lanes.find((x) => x.commits[0] === 'c2')!.colorLane).toBe(l.lanes.findIndex((x) => x.name === 'other'));
  });
});

describe('detached HEAD', () => {
  const spec = (tip: string): Spec => ({
    trunk: ['m1'],
    commits: { h1: ['d2'], d3: ['d2'], d2: ['d1'], d1: ['m1'] },
    branches: { dev: 'd3', HEAD: { tip, detached: true } },
    head: tip,
  });

  it("is an empty lane when it's partway down a branch, which keeps its commits", () => {
    const l = layout(spec('d2'));
    expect(l.lanes.find((x) => x.name === 'dev')!.commits).toEqual(['d3', 'd2', 'd1']);
    expect(l.lanes.find((x) => x.kind === 'detached')).toMatchObject({ commits: [], startsAt: 'd2', isHead: true });
  });

  it('has a lane with just the commits no branch has', () => {
    const l = layout(spec('h1'));
    expect(l.lanes.find((x) => x.kind === 'detached')!.commits).toEqual(['h1']);
    expect(l.lanes.find((x) => x.name === 'dev')!.commits).toEqual(['d3', 'd2', 'd1']);
  });
});

describe('branches built on commits of a remote copy that are not pulled yet', () => {
  const laneOf = (l: Layout, name: string) => l.lanes.find((x) => x.name === name)!;
  const behind = (tip: string, upstreamSha: string, counts: Partial<Branch>): Partial<Branch> => ({
    tip, upstream: 'origin/dev', upstreamRemote: 'origin', upstreamSha, showRemote: true, ...counts,
  });
  const unpulled = (l: Layout) => l.nodes.filter((n) => n.unpulled).map((n) => n.sha).sort();

  it("runs the branch's lane up to the remote's tip, marking what isn't pulled", () => {
    const l = layout({
      trunk: ['m1'],
      commits: { r4: ['r3'], f1: ['r3'], r3: ['d2'], d2: ['d1'], d1: ['m1'] },
      branches: { dev: behind('d2', 'r4', { behind: 2 }), feat: { tip: 'f1', createdFrom: 'origin/dev' } },
      head: 'dev',
    });
    expect(laneOf(l, 'dev')).toMatchObject({ commits: ['r4', 'r3', 'd2', 'd1'], isHead: true, column: 1 });
    expect(laneOf(l, 'dev').branch!.tip).toBe('d2');
    expect(laneOf(l, 'feat').commits).toEqual(['f1']);
    expect(edgeKinds(l)).toEqual(['d1->m1:fork', 'f1->r3:fork']);
    expect(unpulled(l)).toEqual(['r3', 'r4']);
    expect(l.refs.d2.map((r) => r.name)).toEqual(['dev']);
    expect(l.nodes.filter((n) => n.unpushed).map((n) => n.sha)).toEqual(['f1']);
  });

  it("gives a diverged branch's remote its own lane, which the local commits fork off", () => {
    const l = layout({
      trunk: ['m1'],
      commits: { r2: ['r1'], f1: ['r1'], r1: ['d1'], u1: ['d1'], d1: ['m1'] },
      branches: { dev: behind('u1', 'r2', { ahead: 1, behind: 2 }), feat: { tip: 'f1', createdFrom: 'origin/dev' } },
    });
    expect(laneOf(l, 'origin/dev')).toMatchObject({ kind: 'remote', commits: ['r2', 'r1', 'd1'] });
    expect(laneOf(l, 'dev').commits).toEqual(['u1']);
    expect(laneOf(l, 'feat').commits).toEqual(['f1']);
    expect(edgeKinds(l)).toEqual(['d1->m1:fork', 'f1->r1:fork', 'u1->d1:fork']);
    expect(unpulled(l)).toEqual(['r1', 'r2']);
  });

  it("folds what the remote merged from its own history when merged lanes are hidden", () => {
    // r2 is a pull merge on dev made by someone else; feat was created on top of it.
    const l = computeLayout(
      graph({
        trunk: ['m1'],
        commits: { f1: ['r2'], r2: ['r1', 'p1'], r1: ['d1'], p1: ['d1'], d1: ['m1'] },
        branches: { dev: behind('d1', 'r2', { behind: 3 }), feat: 'f1' },
        subjects: { r2: "Merge branch 'dev' of https://example.com/repo into dev" },
      }),
      { alignment: 'top', hideMergedLanes: true },
    );
    expect(laneNames(l)).toEqual(['main', 'dev', 'feat']);
    expect(l.foldedMerges).toEqual({ r2: 'p1' });
  });

  it('keeps the local branch in sight when the remote only has its commits through a merge', () => {
    // dev (local) is at p1, which a pull merge (r2) brought into origin/dev from the side.
    const spec: Spec = {
      trunk: ['m1'],
      commits: { f1: ['r3'], r3: ['r2'], r2: ['r1', 'p2'], r1: ['d1'], p2: ['p1'], p1: ['p0'], p0: ['d1'], d1: ['m1'] },
      branches: { dev: behind('p1', 'r3', { behind: 4 }), feat: 'f1' },
      subjects: { r2: "Merge branch 'dev' of https://example.com/repo into dev" },
      head: 'dev',
    };
    const l = computeLayout(graph(spec), { alignment: 'top', hideMergedLanes: true });
    expect(laneOf(l, 'origin/dev')).toMatchObject({ kind: 'remote', commits: ['r3', 'r2', 'r1', 'd1'] });
    expect(laneOf(l, 'dev')).toMatchObject({ commits: ['p1', 'p0'], isHead: true });
    expect(laneOf(l, 'feat').commits).toEqual(['f1']);
    expect(laneNames(l)).not.toContain('<merged>');
    expect(l.nodes.filter((n) => n.unpushed).map((n) => n.sha)).toEqual(['f1']);
  });

  it('puts a branch created at the remote tip on it as an empty lane', () => {
    const l = layout({
      trunk: ['m1'],
      commits: { r1: ['d1'], d1: ['m1'] },
      branches: { dev: behind('d1', 'r1', { behind: 1 }), anew: { tip: 'r1', noCommits: true } },
    });
    expect(laneOf(l, 'dev').commits).toEqual(['r1', 'd1']);
    expect(laneOf(l, 'anew')).toMatchObject({ commits: [], startsAt: 'r1' });
  });
});

describe('branches with no commits of their own yet', () => {
  const laneOf = (l: Layout, name: string) => l.lanes.find((x) => x.name === name)!;
  const fresh = (tip: string) => ({ tip, noCommits: true });
  const spec = (branches: Spec['branches'], head?: string): Spec => ({
    trunk: ['m2', 'm1'],
    commits: { d3: ['d2'], d2: ['d1'], d1: ['m1'] },
    branches,
    head,
  });

  it('get an empty lane that starts at a commit of the branch they were created on', () => {
    const l = layout(spec({ dev: 'd3', new: fresh('d2') }, 'dev'));
    expect(laneOf(l, 'dev').commits).toEqual(['d3', 'd2', 'd1']);
    expect(laneOf(l, 'new')).toMatchObject({ commits: [], startsAt: 'd2' });
    expect(laneOf(l, 'new').column).toBe(laneOf(l, 'dev').column + 1);
    expect(edgeKinds(l)).toEqual(['d1->m1:fork']);
  });

  it('are a normal lane when nothing else has their commits', () => {
    const l = layout(spec({ new: fresh('d2') }));
    expect(laneOf(l, 'new').commits).toEqual(['d2', 'd1']);
    expect(laneOf(l, 'new').startsAt).toBeUndefined();
  });

  it('can be checked out', () => {
    expect(laneOf(layout(spec({ dev: 'd3', new: fresh('d2') }, 'new')), 'new')).toMatchObject({ isHead: true, commits: [] });
  });

  it('keep the side chain they start on shown when merged lanes are hidden', () => {
    const l = computeLayout(
      graph({
        trunk: ['m1'],
        commits: { x3: ['x2'], x2: ['x1', 'c2'], c2: ['c1'], c1: ['x1'], x1: ['m1'] },
        branches: { X: 'x3', new: fresh('c1') },
        subjects: { x2: "Merge branch 'X' of https://example.com/repo into X" },
      }),
      { alignment: 'top', hideMergedLanes: true },
    );
    expect(laneOf(l, 'new')).toMatchObject({ commits: [], startsAt: 'c1' });
    expect(l.lanes.find((x) => x.commits[0] === 'c2')!.commits).toEqual(['c2', 'c1']);
  });

  it('works with every branch laid out by fork point', () => {
    const l = layout(spec({ dev: 'd3', new: fresh('d1') }), 'forkPoint');
    expect(laneOf(l, 'new').startsAt).toBe('d1');
  });
});

describe('which branch was branched off which', () => {
  // `base` moved on after `feat` branched off it at s2, so feat has fewer commits than base.
  const forked = (branches: Spec['branches'], subjects?: Record<string, string>): Spec => ({
    trunk: ['m2', 'm1'],
    commits: { b2: ['b1'], b1: ['s2'], a1: ['s2'], s2: ['s1'], s1: ['m1'] },
    branches,
    subjects,
  });
  const pushed = (tip: string, name: string) => ({ tip, upstream: `origin/${name}`, upstreamRemote: 'origin', upstreamSha: tip });
  const laneOf = (l: Layout, name: string) => l.lanes.find((x) => x.name === name)!.commits;

  it('without evidence, gives the shared history to the branch with fewer commits', () => {
    const l = layout(forked({ base: 'b2', feat: 'a1' }));
    expect(laneOf(l, 'feat')).toEqual(['a1', 's2', 's1']);
    expect(laneOf(l, 'base')).toEqual(['b2', 'b1']);
  });

  it("gives it to the branch whose remote copy has it, when the other's doesn't", () => {
    const l = layout(forked({ base: pushed('b2', 'base'), feat: 'a1' }));
    expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2', 's1']);
    expect(laneOf(l, 'feat')).toEqual(['a1']);
    expect(edgeKinds(l)).toEqual(['a1->s2:fork', 's1->m1:fork']);
  });

  it('falls back to the upstream when both remote copies have it', () => {
    const both = { base: pushed('b2', 'base'), feat: pushed('a1', 'feat') };
    expect(laneOf(layout(forked(both)), 'feat')).toEqual(['a1', 's2', 's1']);
    const tracking = { base: pushed('b2', 'base'), feat: { tip: 'a1', upstream: 'origin/base', upstreamRemote: 'origin', upstreamSha: 'b2' } };
    expect(laneOf(layout(forked(tracking)), 'feat')).toEqual(['a1']);
  });

  it('uses merge messages naming the branch they were made on', () => {
    const l = layout(forked({ base: 'b2', feat: 'a1' }, { s2: "Merge branch 'other' of https://example.com/repo into base" }));
    expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2', 's1']);
    expect(laneOf(l, 'feat')).toEqual(['a1']);
  });

  it('uses the reflog: what the branch was created from', () => {
    const l = layout(forked({ base: 'b2', feat: { tip: 'a1', createdFrom: 'origin/base' } }));
    expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2', 's1']);
    expect(laneOf(l, 'feat')).toEqual(['a1']);
  });

  it('trusts merge messages over the reflog', () => {
    const l = layout(forked({ base: 'b2', feat: { tip: 'a1', createdFrom: 'base' } }, { s2: "Merge branch 'other' into feat" }));
    expect(laneOf(l, 'feat')).toEqual(['a1', 's2', 's1']);
  });

  it('trusts the remote copy over merge messages', () => {
    const l = layout(forked({ base: 'b2', feat: pushed('a1', 'feat') }, { s2: "Merge branch 'other' into 'base'" }));
    expect(laneOf(l, 'feat')).toEqual(['a1', 's2', 's1']);
  });

  describe('when two pushed branches both have the shared history', () => {
    // base and other are pushed and split at b1; feat, local only, came off base earlier, at s2.
    const spec = (subjects?: Record<string, string>): Spec => ({
      trunk: ['m1'],
      commits: { b2: ['b1'], o2: ['o1'], o1: ['b1'], b1: ['s2'], a1: ['s2'], s2: ['s1'], s1: ['m1'] },
      branches: { base: pushed('b2', 'base'), other: pushed('o2', 'other'), feat: 'a1' },
      subjects,
    });

    it('gives it to the one the other came off', () => {
      const l = layout(spec({ s1: "Merge branch 'x' into base" }));
      expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2', 's1']);
      expect(laneOf(l, 'other')).toEqual(['o2', 'o1']);
      expect(laneOf(l, 'feat')).toEqual(['a1']);
    });

    it("gives it to one of them even if it can't tell which, not to a branch that came off both", () => {
      const l = layout(spec());
      expect(laneOf(l, 'feat')).toEqual(['a1']);
      expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2', 's1']);
    });
  });

  it('keeps lanes for a stack base below the fork and a branch stacked on the forked one', () => {
    const spec = forked({ base: pushed('b2', 'base'), feat: 'a1', low: 's1', top: 'c1' });
    spec.commits = { ...spec.commits, c1: ['a1'] };
    const l = layout(spec);
    expect(laneOf(l, 'low')).toEqual(['s1']);
    expect(laneOf(l, 'base')).toEqual(['b2', 'b1', 's2']);
    expect(laneOf(l, 'feat')).toEqual(['a1']);
    expect(laneOf(l, 'top')).toEqual(['c1']);
    expect(edgeKinds(l)).toEqual(['a1->s2:fork', 'c1->a1:fork', 's1->m1:fork', 's2->s1:fork']);
  });
});

describe("commits merged in from a branch's own history", () => {
  // x2 pulled c1..c3 (pushed to X from elsewhere); G was then started on top of c3.
  const pulled = (subject: string, branches: Spec['branches'] = { X: 'x3', G: 'g1' }): Spec => ({
    trunk: ['m1'],
    commits: { x3: ['x2'], x2: ['x1', 'c3'], g1: ['c3'], c3: ['c2'], c2: ['c1'], c1: ['x1'], x1: ['m1'] },
    branches,
    subjects: { x2: subject },
  });
  const PULL = "Merge branch 'X' of https://example.com/repo into X";
  const laneOf = (l: Layout, name: string) => l.lanes.find((x) => x.name === name)!.commits;

  it("draws them as the branch's own (its colour), with other branches forking off them", () => {
    const l = layout(pulled(PULL));
    expect(laneOf(l, 'X')).toEqual(['x3', 'x2', 'x1']);
    expect(laneOf(l, 'G')).toEqual(['g1']);
    const side = l.lanes.find((x) => x.commits[0] === 'c3')!;
    expect(side).toMatchObject({ kind: 'merged', commits: ['c3', 'c2', 'c1'] });
    expect(side.colorLane).toBe(l.lanes.findIndex((x) => x.name === 'X'));
    expect(edgeKinds(l)).toEqual(['c1->x1:fork', 'g1->c3:fork', 'x1->m1:fork', 'x2->c3:merge']);
  });

  it('puts a side chain that branches fork off next to its branch, before them, not packed at the end', () => {
    const spec = pulled(PULL, { X: 'x3', G: 'g1', H: 'h1' });
    spec.commits = { ...spec.commits, h1: ['c2'] };
    const l = layout(spec);
    const col = (top: string) => l.lanes.find((x) => x.commits[0] === top)!.column;
    expect([col('x3'), col('c3'), col('g1'), col('h1')]).toEqual([1, 2, 3, 4]);
  });

  it('keeps branches next to their side chain when that chain also merged its branch back in', () => {
    // The side chain is X's child (X merged it) and also merged X (c2), which loops the lane tree.
    // K, an unrelated branch, has a tip date between X's and G's: G cut loose from X would go after it.
    const spec = pulled(PULL, { X: 'x3', G: 'g1', K: 'k1' });
    spec.commits = { x3: ['x2'], x2: ['x1', 'c3'], k1: ['m1'], g1: ['c3'], c3: ['c2'], c2: ['c1', 'x1'], c1: ['x1'], x1: ['m1'] };
    spec.subjects = { ...spec.subjects, c2: PULL };
    const l = layout(spec);
    const col = (top: string) => l.lanes.find((x) => x.commits[0] === top)!.column;
    expect([col('x3'), col('c3'), col('g1'), col('k1')]).toEqual([1, 2, 3, 4]);
  });

  it('reads the unquoted "Merge X into Y" form too', () => {
    expect(laneOf(layout(pulled('Merge X into the main merge')), 'G')).toEqual(['g1']);
  });

  it('keeps them shown when merged lanes are hidden, since a branch forks off them', () => {
    const l = computeLayout(graph(pulled(PULL)), { alignment: 'top', hideMergedLanes: true });
    expect(laneOf(l, 'G')).toEqual(['g1']);
    expect(l.nodeBySha.has('c3')).toBe(true);
    expect(l.foldedMerges).toEqual({});
  });

  it('still folds them when hidden and nothing forks off them', () => {
    const l = computeLayout(graph(pulled(PULL, { X: 'x3' })), { alignment: 'top', hideMergedLanes: true });
    expect(l.foldedMerges).toEqual({ x2: 'c3' });
  });

  it("stops another side chain where the branch's own history starts, shown or hidden", () => {
    // X merged a deleted branch F (f1, built on X's own o2), and its own o-chain, which pulled in c1..c2.
    const spec: Spec = {
      trunk: ['m1'],
      commits: { x3: ['x2', 'f1'], x2: ['x1', 'o2'], f1: ['o2'], o2: ['o1', 'c2'], o1: ['x1'], g1: ['c2'], c2: ['c1'], c1: ['x1'], x1: ['m1'] },
      branches: { X: 'x3', G: 'g1' },
      subjects: { x3: "Merge branch 'F' into X", x2: 'Merge X into the main merge', o2: "Merge branch 'X' of https://example.com/repo into X" },
    };
    const xLane = (l: Layout) => l.lanes.findIndex((x) => x.name === 'X');
    const sideLane = (l: Layout, top: string) => l.lanes.find((x) => x.commits[0] === top);

    const shown = layout(spec);
    expect(sideLane(shown, 'f1')?.commits).toEqual(['f1']);
    expect(sideLane(shown, 'o2')).toMatchObject({ commits: ['o2', 'o1'], colorLane: xLane(shown) });
    expect(sideLane(shown, 'c2')).toMatchObject({ commits: ['c2', 'c1'], colorLane: xLane(shown) });
    expect(laneOf(shown, 'G')).toEqual(['g1']);

    const hidden = computeLayout(graph(spec), { alignment: 'top', hideMergedLanes: true });
    expect(hidden.foldedMerges).toEqual({ x3: 'f1' });
    expect(sideLane(hidden, 'o2')?.commits).toEqual(['o2', 'o1']);
    expect(sideLane(hidden, 'c2')?.commits).toEqual(['c2', 'c1']);
    expect(laneOf(hidden, 'G')).toEqual(['g1']);
  });

  it('leaves commits merged in from another branch with that branch', () => {
    const l = layout(pulled("Merge branch 'G' into X"));
    expect(laneOf(l, 'G').slice(0, 4)).toEqual(['g1', 'c3', 'c2', 'c1']);
  });
});

describe('row packing', () => {
  const spec: Spec = {
    trunk: ['m4', 'm3', 'm2', 'm1'],
    commits: { b: ['a'], a: ['m1'] },
    branches: { x: 'b' },
  };

  it('top: branch tips share row 0 with trunk tip', () => {
    const l = layout(spec, 'top');
    expect(at(l, 'm4')).toEqual([0, 0]);
    expect(at(l, 'b')).toEqual([1, 0]);
    expect(at(l, 'a')).toEqual([1, 1]);
    expect(at(l, 'm1')).toEqual([0, 3]);
  });

  it('forkPoint: branch sits right above its fork point', () => {
    const l = layout(spec, 'forkPoint');
    expect(at(l, 'm1')).toEqual([0, 3]);
    expect(at(l, 'a')).toEqual([1, 2]);
    expect(at(l, 'b')).toEqual([1, 1]);
    expect(at(l, 'm4')).toEqual([0, 0]);
  });

  it('forkPoint: merged-in commits sit just below their merges, leaving gaps between them', () => {
    // x merges z's commits at x7 (z5), x4 (z3) and x2 (z2); z forked from the bottom of a long trunk.
    const spec: Spec = {
      trunk: ['m9', 'm8', 'm7', 'm6', 'm5', 'm4', 'm3', 'm2', 'm1'],
      commits: {
        x8: ['x7'], x7: ['x6', 'z5'], x6: ['x5'], x5: ['x4'], x4: ['x3', 'z3'], x3: ['x2'], x2: ['x1', 'z2'], x1: ['m7'],
        z6: ['z5'], z5: ['z4'], z4: ['z3'], z3: ['z2'], z2: ['z1'], z1: ['m1'],
      },
      branches: { x: 'x8', z: 'z6' },
    };
    const l = layout(spec, 'forkPoint');
    const row = (s: string) => at(l, s)[1];
    expect(row('z5')).toBe(row('x7') + 1);
    expect(row('z3')).toBe(row('x4') + 1);
    expect(row('z2')).toBe(row('x2') + 1);
    // The others stay as low as they can: above the next commit, or above where the branch forked.
    expect(row('z6')).toBe(row('z5') - 1);
    expect(row('z4')).toBe(row('z3') - 1);
    expect(row('z1')).toBe(row('m1') - 1);
    expect(row('x1')).toBe(row('m7') - 1);
    for (const e of l.edges) expect(row(e.to)).toBeGreaterThan(row(e.from));
  });

  it('never puts a parent at or above its child', () => {
    for (const alignment of ['top', 'forkPoint'] as const) {
      const l = layout(
        {
          trunk: ['m3', 'm2', 'm1'],
          commits: { M: ['d', 'z2'], d: ['c'], c: ['b'], b: ['a'], a: ['m1'], z2: ['z1'], z1: ['m2'] },
          branches: { y: 'M', x: 'b', z: 'z2' },
        },
        alignment,
      );
      for (const e of l.edges) expect(l.nodeBySha.get(e.to)!.row).toBeGreaterThan(l.nodeBySha.get(e.from)!.row);
    }
  });
});

describe('gaps', () => {
  const trunk = Array.from({ length: 12 }, (_, i) => `m${12 - i}`); // m12..m1
  const spec: Spec = { trunk, commits: { a: ['m1'] }, branches: { x: 'a' } };

  it('collapses long idle trunk runs, keeping context rows', () => {
    const l = layout(spec, 'forkPoint');
    expect(l.gaps).toHaveLength(1);
    // m12 is the tip and m2 shares a row with a; m11..m3 are boring -> m11 and m3 stay.
    expect(l.gaps[0].hidden).toEqual(['m10', 'm9', 'm8', 'm7', 'm6', 'm5', 'm4']);
    expect(l.nodeBySha.has('m10')).toBe(false);
    expect(l.edges).toContainEqual({ from: 'm11', to: 'm3', kind: 'lane' });
    expect(l.rowCount).toBe(12 - 7 + 1);
  });

  it('expands a gap on request', () => {
    const raw = graph(spec);
    const l = computeLayout(raw, { alignment: 'forkPoint', expandedGaps: new Set(['m10']) });
    expect(l.gaps).toHaveLength(0);
    expect(l.nodeBySha.has('m10')).toBe(true);
  });

  it('does not collapse rows shared with other lanes', () => {
    const l = layout(spec, 'top');
    // In top mode, a sits on row 0 next to m12; rows 1..10 are trunk-only.
    expect(l.gaps).toHaveLength(1);
    expect(l.nodeBySha.has('a')).toBe(true);
  });
});

describe('upstream markers', () => {
  it('draws every commit of a branch with no remote copy as unpushed', () => {
    const l = layout({ trunk: ['m2', 'm1'], commits: { b: ['a'], a: ['m1'] }, branches: { x: 'b' } });
    expect(l.nodes.filter((n) => n.unpushed).map((n) => n.sha).sort()).toEqual(['a', 'b']);
    expect(l.nodeBySha.get('m2')!.unpushed).toBe(false); // trunk is never marked
  });

  it('labels the upstream commit and marks unpushed commits', () => {
    const l = layout({
      trunk: ['m2', 'm1'],
      commits: { c: ['b'], b: ['a'], a: ['m1'] },
      branches: { x: { tip: 'c', upstream: 'origin/x', upstreamSha: 'a', ahead: 2 } },
    });
    expect(l.refs['a']).toContainEqual({ name: 'origin/x', kind: 'remote' });
    expect(l.nodes.filter((n) => n.unpushed).map((n) => n.sha).sort()).toEqual(['b', 'c']);
  });
});

describe('fit tips on screen', () => {
  const run = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${n - i}`); // p<n>..p1
  const chain = (shas: string[], base: string) => Object.fromEntries(shas.map((s, i) => [s, [shas[i + 1] ?? base]]));
  // x is built on y's tip, y on z's tip: z's tip is 30 rows down.
  const spec: Spec = {
    trunk: ['m2', 'm1'],
    commits: { ...chain(run('x', 20), 'y10'), ...chain(run('y', 10), 'z5'), ...chain(run('z', 5), 'm1'), side: ['x10'] },
    branches: { x: 'x20', y: 'y10', z: 'z5', side: 'side' },
  };
  const fit = (fitRows: number, extra = {}) => computeLayout(graph(spec), { alignment: 'fitTips', fitRows, ...extra });
  const lowestTip = (l: Layout) => Math.max(...['x20', 'y10', 'z5', 'side'].map((s) => at(l, s)[1]));

  it('is the same as top when everything already fits', () => {
    expect(at(layout(spec), 'z5')[1]).toBe(30);
    expect(fit(31).gaps).toEqual([]);
    expect(fit(31).nodes).toEqual(layout(spec).nodes);
  });

  it('gets every tip into the available rows, whatever their number', () => {
    for (let rows = 5; rows <= 30; rows++) {
      const l = fit(rows);
      expect(lowestTip(l)).toBeLessThan(rows);
      // Every commit is either drawn or in a fold, and no parent is above its child.
      expect(l.nodes.length + l.folded.size).toBe(Object.keys(graph(spec).commits).length);
      const row = (s: string) => (l.nodeBySha.get(s) ?? l.folded.get(s))!.row;
      for (const e of l.edges) expect(row(e.to)).toBeGreaterThanOrEqual(row(e.from));
    }
  });

  it('folds no more than it has to', () => {
    expect(lowestTip(fit(30))).toBeGreaterThanOrEqual(27);
  });

  it('keeps fork points in sight while plain commits are enough', () => {
    expect(fit(12).nodeBySha.has('x10')).toBe(true);
    expect(fit(5).nodeBySha.has('x10')).toBe(false);
    // The branches still fork there, inside the fold.
    expect(fit(5).edges).toContainEqual({ from: 'x11', to: 'x10', kind: 'fork' });
  });

  it('opens a fold, also when a resize made it start elsewhere', () => {
    const [first] = fit(12).gaps;
    const l = fit(16, { expandedGaps: new Set(first.hidden) });
    for (const sha of first.hidden) expect(l.nodeBySha.has(sha)).toBe(true);
  });

  it('keeps the checked-out commit and the row a new branch is marked in', () => {
    const raw = graph({ ...spec, branches: { ...(spec.branches as Record<string, string>), fresh: { tip: 'x5', noCommits: true } }, head: 'x3' });
    const l = computeLayout(raw, { alignment: 'fitTips', fitRows: 14 });
    expect(l.nodeBySha.has('x3')).toBe(true);
    expect(l.nodeBySha.has('x5')).toBe(true);
    expect(l.gaps.some((g) => g.row === l.nodeBySha.get('x5')!.row - 1)).toBe(false);
  });
});

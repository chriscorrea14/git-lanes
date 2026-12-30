import type { Branch, RawGraph } from '../types';
import { otherUpstream } from './upstream';

/** `fitTips` is `top`, with commits between the tips folded until every tip is in the first `fitRows` rows. */
export type Alignment = 'top' | 'forkPoint' | 'fitTips';

export interface Lane {
  index: number;
  /** `remote`: a branch's remote copy, when the local branch isn't on its first-parent line. */
  kind: 'trunk' | 'branch' | 'remote' | 'merged' | 'detached';
  /** Branch name; undefined for merged sub-lanes. */
  name?: string;
  branch?: Branch;
  /** Commits owned by this lane, newest first (a single first-parent chain). */
  commits: string[];
  /**
   * For a branch whose commits are all on another branch's lane (`commits` is empty): the commit it
   * points at. It has no commits yet, or shares its tip with the branch that has the lane.
   */
  startsAt?: string;
  isHead: boolean;
  /** Horizontal position. Merged side-chains may share a column. */
  column: number;
  /** Lane whose colour this one takes: a side chain from that branch's own history. */
  colorLane?: number;
}

export interface LayoutNode {
  sha: string;
  lane: number;
  column: number;
  row: number;
  unpushed: boolean;
  /** Only on the branch's remote copy so far. */
  unpulled: boolean;
  merge: boolean;
}

export type EdgeKind = 'lane' | 'fork' | 'merge';

export interface LayoutEdge {
  /** Child commit. */
  from: string;
  /** Parent commit (or the trunk commit an off-chain parent is attached to). */
  to: string;
  kind: EdgeKind;
}

export interface Gap {
  /** Display row the gap occupies. */
  row: number;
  /** Stable key (first hidden sha) used to expand it. */
  key: string;
  hidden: string[];
  /** Folds rows across all lanes to keep the branch tips on screen (not just an idle stretch of trunk). */
  fold?: boolean;
}

export interface RefLabel {
  name: string;
  kind: 'branch' | 'remote' | 'head';
}

export interface Layout {
  lanes: Lane[];
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  gaps: Gap[];
  rowCount: number;
  columnCount: number;
  /** Refs pointing at each shown commit. */
  refs: Record<string, RefLabel[]>;
  /** Shown commits on HEAD's first-parent chain. */
  headPath: Set<string>;
  /** Merge commit -> top of the merged-in side chain that was hidden. */
  foldedMerges: Record<string, string>;
  /** Hidden side-chain top -> number of commits in it (counting nested merged-in chains). */
  foldedSizes: Record<string, number>;
  nodeBySha: Map<string, LayoutNode>;
  /** Commits inside a fold, at the fold's row. Edges can start or end at them. */
  folded: Map<string, LayoutNode>;
}

export interface LayoutOptions {
  alignment: Alignment;
  /** For `fitTips`: how many rows fit on screen. */
  fitRows?: number;
  /** Tops of merged-in side chains not to draw (their changes are already on trunk). */
  hiddenChains?: Set<string>;
  /** Don't draw any merged-in side chains. */
  hideMergedLanes?: boolean;
  expandedGaps?: Set<string>;
  /** Minimum hidden rows for a gap to be collapsed. */
  minGap?: number;
}

/** A branch as laid out: `tip` is where its lane starts, which can be ahead of the local branch. */
interface ShownBranch extends Branch {
  /** For a remote copy with its own lane (named like `origin/x`): the local branch's name. */
  remoteOf?: string;
}
type ShownGraph = Omit<RawGraph, 'branches'> & { branches: ShownBranch[] };

/**
 * The branches to give lanes. Where a remote copy's unpulled commits are drawn, a branch further down
 * its first-parent line starts at the remote's tip. Otherwise (diverged, or the remote merged the
 * branch in from the side) the remote copy gets a second lane, so the local tip stays in sight.
 */
function shownBranches(raw: RawGraph): ShownBranch[] {
  return raw.branches.flatMap((b): ShownBranch[] => {
    if (!b.showRemote) return [b];
    let sha: string | undefined = b.upstreamSha;
    while (sha && sha !== b.tip) sha = raw.commits[sha]?.parents[0];
    if (sha) return [{ ...b, tip: b.upstreamSha! }];
    return [{ name: b.upstream!, tip: b.upstreamSha!, ahead: 0, behind: 0, remoteOf: b.name }, b];
  });
}

/** Number of non-trunk commits reachable from each branch tip. */
function exclusiveCounts(raw: RawGraph, trunkSet: Set<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const b of raw.branches) {
    const seen = new Set<string>();
    const stack = [b.tip];
    while (stack.length) {
      const sha = stack.pop()!;
      if (seen.has(sha) || trunkSet.has(sha) || !raw.commits[sha]) continue;
      seen.add(sha);
      stack.push(...raw.commits[sha].parents);
    }
    counts.set(b.name, seen.size);
  }
  return counts;
}

/** The branch a merge commit was made on, from a message like "Merge branch 'x' into y". */
const mergedInto = (subject: string) => /\binto '?([^'\s]+)'?\s*$/.exec(subject)?.[1];

/** The branch a merge brought in, from "Merge branch 'x' …", "Merge remote-tracking branch 'origin/x' …" or "Merge x into …". */
const mergedFrom = (subject: string) =>
  /^Merge (?:remote-tracking )?branch(?:es)? '([^']+)'/.exec(subject)?.[1] ?? /^Merge (\S+) into /.exec(subject)?.[1];

/**
 * Commits a merge brought in from a local branch's own history, though they're not on its
 * first-parent chain: e.g. a `git pull` merge ("Merge branch 'x' of <url> into x") brings in commits
 * pushed to x from elsewhere. Returns commit -> that branch's name.
 */
function ownSideChains(raw: ShownGraph, isBranchCommit: (sha: string) => boolean): Map<string, string> {
  const names = (ref: string, name: string) => ref === name || raw.remotes.some((r) => ref === `${r}/${name}`);
  const home = new Map<string, string | null>();
  const firstParents = new Map<string, Set<string>>();
  for (const c of Object.values(raw.commits)) {
    const from = c.parents.length > 1 ? mergedFrom(c.subject) : undefined;
    const branch = from && raw.branches.find((b) => !b.detached && names(from, b.remoteOf ?? b.name));
    if (!branch) continue;
    let own = firstParents.get(branch.name);
    if (!own) {
      firstParents.set(branch.name, (own = new Set()));
      for (let sha: string | undefined = branch.tip; sha && isBranchCommit(sha); sha = raw.commits[sha].parents[0]) own.add(sha);
    }
    for (let sha: string | undefined = c.parents[1]; sha && isBranchCommit(sha) && !own.has(sha); sha = raw.commits[sha].parents[0]) {
      const was = home.get(sha);
      home.set(sha, was === undefined || was === branch.name ? branch.name : null);
    }
  }
  return new Map([...home].filter((e): e is [string, string] => e[1] !== null));
}

/**
 * Shared history to leave for a base branch: when two branches share a first-parent chain, the
 * branch with fewer commits normally takes it, which is right for a stack whose base hasn't moved
 * but backwards once the base moves on after the other branched off it. Evidence of which was
 * branched off which, strongest first: whose remote copy has the fork point, an upstream naming
 * the other branch, merges in the shared history made "into" one of them, and what the reflog
 * says the branch was created from. A commit can have several bases (each has it, and other
 * branches came off each): it goes to the one the others came off.
 * Returns commit -> name of the branch it's reserved for.
 */
function reservedForBases(raw: ShownGraph, isBranchCommit: (sha: string) => boolean): Map<string, string> {
  const firstParents = (tip: string | undefined) => {
    const out: string[] = [];
    for (let sha = tip; sha && isBranchCommit(sha); sha = raw.commits[sha].parents[0]) out.push(sha);
    return out;
  };
  const names = (ref: string | undefined, name: string) => !!ref && (ref === name || raw.remotes.some((r) => ref === `${r}/${name}`));
  const branches = raw.branches
    .filter((b) => !b.detached)
    .map((b) => {
      const chain = firstParents(b.tip);
      // The commits pushed under this branch's own name.
      const ownRemote = b.remoteOf ? b.tip : b.upstreamRemote && b.upstream === `${b.upstreamRemote}/${b.name}` ? b.upstreamSha : undefined;
      return { b, chain, set: new Set(chain), remote: new Set(firstParents(ownRemote)) };
    })
    .filter((x) => x.chain.length);

  type Candidate = (typeof branches)[number];
  const bases = new Map<string, Set<Candidate>>(); // commit -> the bases that want it
  const cameOff = new Map<Candidate, Set<Candidate>>();
  for (const [i, x] of branches.entries()) {
    for (const y of branches.slice(i + 1)) {
      const fork = x.chain.findIndex((sha) => y.set.has(sha));
      if (fork < 0) continue;
      const shared = x.chain.slice(fork);
      const prefer = (forX: boolean, forY: boolean) => (forX === forY ? undefined : forX ? x : y);
      const base =
        prefer(x.remote.has(shared[0]), y.remote.has(shared[0])) ??
        prefer(names(y.b.upstream, x.b.name), names(x.b.upstream, y.b.name)) ??
        prefer(
          shared.some((sha) => mergedInto(raw.commits[sha].subject) === (x.b.remoteOf ?? x.b.name)),
          shared.some((sha) => mergedInto(raw.commits[sha].subject) === (y.b.remoteOf ?? y.b.name)),
        ) ??
        prefer(names(y.b.createdFrom, x.b.name), names(x.b.createdFrom, y.b.name));
      if (!base) continue;
      const child = base === x ? y : x;
      cameOff.set(child, (cameOff.get(child) ?? new Set()).add(base));
      for (const sha of shared) bases.set(sha, (bases.get(sha) ?? new Set()).add(base));
    }
  }
  const reserved = new Map<string, string>();
  for (const [sha, set] of bases) {
    const all = [...set];
    const firsts = all.filter((x) => !all.some((y) => cameOff.get(x)?.has(y)));
    // Several left (no telling which came first): the one with fewest commits, as without evidence.
    const [pick] = (firsts.length ? firsts : all).sort((x, y) => x.chain.length - y.chain.length || x.b.name.localeCompare(y.b.name));
    reserved.set(sha, pick.b.name);
  }
  return reserved;
}

export function computeLayout(raw: RawGraph, opts: LayoutOptions): Layout {
  const shown: ShownGraph = { ...raw, branches: shownBranches(raw) };
  const trunkSet = new Set(raw.trunk.commits);
  const isBranchCommit = (sha: string) => !!raw.commits[sha] && !trunkSet.has(sha);

  // --- Ownership: each lane is one first-parent chain. ---
  const lanes: Lane[] = [
    { index: 0, kind: 'trunk', name: raw.trunk.name, branch: raw.trunk, commits: [...raw.trunk.commits], isHead: false, column: 0 },
  ];
  const owner = new Map<string, number>();
  raw.trunk.commits.forEach((sha) => owner.set(sha, 0));

  const counts = exclusiveCounts(shown, trunkSet);
  const ordered = [...shown.branches].sort(
    (a, b) => counts.get(a.name)! - counts.get(b.name)! || a.name.localeCompare(b.name),
  );
  // Of the branches pointing at the same commit, one gets the lane: one with commits of its own,
  // then one pushed under its own name, then the checked-out one, then the first by name.
  const byTip = new Map<string, ShownBranch[]>();
  for (const b of shown.branches) byTip.set(b.tip, [...(byTip.get(b.tip) ?? []), b]);
  const rank = (b: ShownBranch) => (b.remoteOf ? 0 : b.detached ? 4 : b.noCommits ? 3 : b.upstream && !otherUpstream(b) ? 0 : b.name === raw.head.branch ? 1 : 2);
  for (const list of byTip.values()) list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const laneNameOf = new Map(shown.branches.map((b) => [b.name, byTip.get(b.tip)![0].name]));
  const byLaneName = (m: Map<string, string>) => new Map([...m].map(([sha, name]) => [sha, laneNameOf.get(name) ?? name]));

  const reserved = byLaneName(reservedForBases(shown, isBranchCommit));
  const sideHome = byLaneName(ownSideChains(shown, isBranchCommit));
  const claimedBranches = new Set<string>();
  /** The branch whose history a lane holds: its own name, or for a side chain, the branch it came from. */
  const laneHome = new Map<Lane, string | undefined>();
  /** Lanes that stopped at a commit left for another branch, and where; and every such commit. */
  const stopped: [Lane, string][] = [];
  const forkedOff = new Set<string>();
  const claimChain = (start: string, lane: Lane, leaveOthers = false) => {
    let sha: string | undefined = start;
    while (sha && isBranchCommit(sha) && !owner.has(sha)) {
      const base = reserved.get(sha);
      const home = sideHome.get(sha);
      const others = (base && base !== lane.name && !claimedBranches.has(base)) || (home && home !== laneHome.get(lane));
      if (leaveOthers && sha !== start && others) {
        stopped.push([lane, sha]);
        forkedOff.add(sha);
        return;
      }
      owner.set(sha, lane.index);
      lane.commits.push(sha);
      sha = raw.commits[sha].parents[0];
    }
  };
  for (const { tip } of ordered) {
    const [b, ...others] = byTip.get(tip)!;
    if (claimedBranches.has(b.name)) continue;
    claimedBranches.add(b.name);
    if (!isBranchCommit(tip) || owner.has(tip)) continue;
    const addLane = (branch: ShownBranch): Lane => {
      const lane: Lane = {
        index: lanes.length,
        kind: branch.detached ? 'detached' : branch.remoteOf ? 'remote' : 'branch',
        name: branch.name,
        branch: raw.branches.find((x) => x.name === branch.name),
        commits: [],
        isHead: false,
        column: 0,
      };
      lanes.push(lane);
      // A local branch and its remote copy share a history.
      laneHome.set(lane, shown.branches.find((x) => x.remoteOf === branch.name)?.name ?? branch.name);
      return lane;
    };
    const lane = addLane(b);
    for (const o of others) if (!o.detached) addLane(o); // stay empty
    if (b.noCommits || b.detached) {
      // Just created, or a detached HEAD: its commits belong to other branches. It only takes those none has.
      stopped.push([lane, tip]);
      forkedOff.add(tip);
    } else claimChain(tip, lane, true);
  }
  /** Lanes that left commits for another branch carry on with any that branch didn't take. */
  const resumeStopped = (keepSideChains: boolean) => {
    let resumed = false;
    for (const [lane, sha] of stopped.splice(0)) {
      if (owner.has(sha)) continue;
      if (keepSideChains && sideHome.has(sha)) stopped.push([lane, sha]);
      else {
        claimChain(sha, lane);
        resumed = true;
      }
    }
    return resumed;
  };
  // A base that didn't reach the commits left for it (e.g. it stops at a stack base's tip). Side
  // chains of a branch's own history get their sub-lane below first.
  resumeStopped(true);

  // Commits only reachable through a merge's second parent get unlabeled sub-lanes.
  const mergedInto = new Map<number, number>();
  const foldedMerges: Record<string, string> = {};
  const foldedSizes: Record<string, number> = {};
  // Commits reachable from a hidden chain top that no lane owns (the chain and anything merged into it).
  const countHidden = (top: string) => {
    const seen = new Set<string>();
    const stack = [top];
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c) || !isBranchCommit(c) || owner.has(c)) continue;
      seen.add(c);
      stack.push(...raw.commits[c].parents);
    }
    return seen.size;
  };
  // Whether hiding the chain from `top` would hide a commit another branch forks off. Stops where
  // another branch's own history starts: that gets its own sub-lane.
  const holdsForkPoint = (top: string) => {
    const home = sideHome.get(top);
    const seen = new Set<string>();
    const stack = [top];
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c) || !isBranchCommit(c) || owner.has(c) || (c !== top && sideHome.has(c) && sideHome.get(c) !== home)) continue;
      if (forkedOff.has(c)) return true;
      seen.add(c);
      stack.push(...raw.commits[c].parents);
    }
    return false;
  };
  const addSideLanes = () => {
    for (let i = 1; i < lanes.length; i++) {
      for (const sha of lanes[i].commits) {
        for (const p of raw.commits[sha].parents.slice(1)) {
          if (!isBranchCommit(p) || owner.has(p)) continue;
          if ((opts.hideMergedLanes || opts.hiddenChains?.has(p)) && !holdsForkPoint(p)) {
            foldedMerges[sha] = p;
            foldedSizes[p] ??= countHidden(p);
            continue;
          }
          delete foldedMerges[sha];
          const home = sideHome.get(p);
          const colorLane = home ? lanes.find((l) => l.name === home)?.index : undefined;
          const lane: Lane = { index: lanes.length, kind: 'merged', commits: [], isHead: false, column: 0, colorLane };
          lanes.push(lane);
          laneHome.set(lane, home);
          mergedInto.set(lane.index, i);
          claimChain(p, lane, true);
        }
      }
    }
  };
  do addSideLanes();
  while (resumeStopped(false));

  for (const lane of lanes) if (!lane.commits.length && lane.branch) lane.startsAt = lane.branch.tip;

  // --- Edges. ---
  const resolve = (sha: string): string | undefined =>
    owner.has(sha) ? sha : raw.attach[sha] && owner.has(raw.attach[sha]) ? raw.attach[sha] : undefined;
  const edges: LayoutEdge[] = [];
  for (let i = 0; i + 1 < raw.trunk.commits.length; i++) {
    edges.push({ from: raw.trunk.commits[i], to: raw.trunk.commits[i + 1], kind: 'lane' });
  }
  for (const lane of lanes.slice(1)) {
    for (const sha of lane.commits) {
      raw.commits[sha].parents.forEach((p, i) => {
        const to = resolve(p);
        if (!to) return;
        const kind: EdgeKind = i > 0 ? 'merge' : owner.get(to) === lane.index ? 'lane' : 'fork';
        edges.push({ from: sha, to, kind });
      });
    }
  }

  // --- Lane order: depth-first clusters so related lanes sit side by side. ---
  const parentLane = new Map<number, number>();
  /** Lanes whose parent only comes from having been merged by it (the weakest link to cut). */
  const parentByMerge = new Set<number>();
  for (const lane of lanes.slice(1)) {
    const bottom = lane.commits[lane.commits.length - 1];
    const fork = edges.find((e) => e.from === bottom && e.kind === 'fork');
    const forkOwner = lane.startsAt ? owner.get(lane.startsAt)! : fork ? owner.get(fork.to)! : 0;
    let parent = forkOwner;
    if (mergedInto.has(lane.index)) parent = mergedInto.get(lane.index)!;
    else if (forkOwner === 0) {
      const mergeEdge = edges.find((e) => e.kind === 'merge' && owner.get(e.to) === lane.index && owner.get(e.from) !== 0);
      if (mergeEdge) {
        parent = owner.get(mergeEdge.from)!;
        parentByMerge.add(lane.index);
      }
    }
    parentLane.set(lane.index, parent);
  }
  // Break cycles (criss-cross merges, or a side chain that merged its own branch back in) by
  // re-rooting a lane in the cycle at trunk, preferring a link that only came from a merge. Lanes
  // hanging below the cycle keep their parents.
  for (const lane of lanes.slice(1)) {
    for (;;) {
      const path: number[] = [];
      let p = lane.index;
      while (p !== 0 && !path.includes(p)) {
        path.push(p);
        p = parentLane.get(p)!;
      }
      if (p === 0) break;
      const cycle = path.slice(path.indexOf(p));
      parentLane.set(cycle.find((x) => parentByMerge.has(x)) ?? cycle[0], 0);
    }
  }
  const tipDate = (l: Lane) => raw.commits[l.commits[0] ?? l.startsAt!]?.date ?? 0;
  // Children of each lane in the cluster tree, newest tip first. Their order is refined below to
  // avoid crossing lines; ties keep this order.
  const siblings = new Map<number, number[]>();
  for (const l of lanes.slice(1)) {
    const p = parentLane.get(l.index)!;
    siblings.set(p, [...(siblings.get(p) ?? []), l.index]);
  }
  for (const list of siblings.values()) {
    list.sort((a, b) => tipDate(lanes[b]) - tipDate(lanes[a]) || a - b);
  }
  // Side chains that branches are built on: they keep their place in the cluster order, so the
  // branches forking off them sit beside them rather than across everything packed before them.
  const holdsBranches = new Set<number>();
  const markHolders = (idx: number): boolean => {
    let holds = false;
    for (const c of siblings.get(idx) ?? []) holds = (markHolders(c) || lanes[c].kind !== 'merged') || holds;
    if (holds && lanes[idx].kind === 'merged') holdsBranches.add(idx);
    return holds;
  };
  markHolders(0);
  const buildOrder = () => {
    const out: number[] = [];
    const visit = (idx: number) => {
      out.push(idx);
      for (const c of siblings.get(idx) ?? []) visit(c);
    };
    visit(0);
    return out;
  };

  // --- HEAD. ---
  const headLane = lanes.find((l) => (raw.head.branch ? l.name === raw.head.branch : l.kind === 'detached'));
  if (headLane) headLane.isHead = true;
  const headPath = new Set<string>();
  for (let sha: string | undefined = resolve(raw.head.sha); sha; ) {
    headPath.add(sha);
    const first = raw.commits[sha]?.parents[0];
    sha = first ? resolve(first) : undefined;
  }

  // --- Rows. ---
  const shas = [...owner.keys()];
  const children = new Map<string, string[]>(shas.map((s) => [s, []]));
  const parents = new Map<string, string[]>(shas.map((s) => [s, []]));
  for (const e of edges) {
    children.get(e.to)!.push(e.from);
    parents.get(e.from)!.push(e.to);
  }
  const topo = topoOrder(shas, children, parents);
  const rawRow = new Map<string, number>();
  if (opts.alignment !== 'forkPoint') {
    for (const sha of topo) {
      rawRow.set(sha, Math.max(-1, ...children.get(sha)!.map((c) => rawRow.get(c)!)) + 1);
    }
  } else {
    const depth = new Map<string, number>();
    for (const sha of [...topo].reverse()) {
      depth.set(sha, Math.max(-1, ...parents.get(sha)!.map((p) => depth.get(p)!)) + 1);
    }
    const max = Math.max(0, ...depth.values());
    for (const [sha, d] of depth) rawRow.set(sha, max - d);
    raiseMerged(topo, children, edges, owner, rawRow);
  }

  // --- Columns: named lanes get their own column in cluster order. Merged side-chains are packed
  // into shared columns at the end of their cluster wherever their rows don't overlap, unless
  // branches are built on them. ---
  const reach = new Map<number, number>(); // lowest row each lane's edges run down to
  for (const e of edges) {
    const l = owner.get(e.from)!;
    reach.set(l, Math.max(reach.get(l) ?? 0, rawRow.get(e.to)! - 1));
  }
  const occupancy = (l: Lane): [number, number] => {
    // An empty lane is just a marker in the row above its commit.
    if (l.startsAt) return [rawRow.get(l.startsAt)! - 2, rawRow.get(l.startsAt)! - 1];
    return [
      rawRow.get(l.commits[0])! - 1, // the merge curve arrives in the row above the tip
      Math.max(rawRow.get(l.commits.at(-1)!)!, reach.get(l.index) ?? 0),
    ];
  };
  /**
   * Columns for a given lane order. Merged side-chains are packed together at the end of their
   * cluster, or with `packFirst` right after the cluster's top lane.
   */
  const assignColumns = (order: number[], packFirst = false) => {
    const col = new Map<number, number>();
    let next = 0;
    const pack = (pending: Lane[]) => {
      const cols: [number, number][][] = [];
      for (const l of pending.map((l) => ({ l, occ: occupancy(l) })).sort((a, b) => a.occ[0] - b.occ[0])) {
        const [top, bottom] = l.occ;
        let c = cols.findIndex((iv) => iv.every(([a, b]) => bottom < a || top > b));
        if (c < 0) c = cols.push([]) - 1;
        cols[c].push(l.occ);
        col.set(l.l.index, next + c);
      }
      next += cols.length;
    };
    const clusters: number[][] = [];
    for (const idx of order) {
      if (idx === 0 || parentLane.get(idx) === 0) clusters.push([]); // a new top-level cluster starts
      clusters[clusters.length - 1].push(idx);
    }
    for (const [top, ...rest] of clusters) {
      const packed = rest.filter((i) => lanes[i].kind === 'merged' && !holdsBranches.has(i));
      col.set(top, next++);
      if (packFirst) pack(packed.map((i) => lanes[i]));
      for (const i of rest) if (!packed.includes(i)) col.set(i, next++);
      if (!packFirst) pack(packed.map((i) => lanes[i]));
    }
    return { col, count: next };
  };

  // Lines that cross lanes: each fork/merge line runs horizontally just above the commit it joins,
  // crossing every column in between whose lane line is drawn at that height.
  const crossEdges = edges
    .filter((e) => owner.get(e.from) !== owner.get(e.to))
    .map((e) => ({ from: owner.get(e.from)!, to: owner.get(e.to)!, y: rawRow.get(e.to)! - 0.5 }));
  for (const l of lanes) {
    if (l.startsAt) crossEdges.push({ from: l.index, to: owner.get(l.startsAt)!, y: rawRow.get(l.startsAt)! - 0.5 });
  }
  const spans = new Map<number, [number, number]>(
    lanes.map((l) => {
      const [top, bottom] = occupancy(l);
      return [l.index, [l.kind === 'merged' ? top : top + 1, bottom + 0.5]];
    }),
  );
  const crossings = (col: Map<number, number>) => {
    const byColumn = new Map<number, [number, number][]>();
    for (const [lane, c] of col) byColumn.set(c, [...(byColumn.get(c) ?? []), spans.get(lane)!]);
    let n = 0;
    for (const e of crossEdges) {
      const a = col.get(e.from)!;
      const b = col.get(e.to)!;
      for (let c = Math.min(a, b) + 1; c < Math.max(a, b); c++) {
        if (byColumn.get(c)?.some(([t, btm]) => t <= e.y && e.y <= btm)) n++;
      }
    }
    return n;
  };

  // Local search: swap neighbouring siblings (with their whole sub-clusters) while it removes crossings.
  let order = buildOrder();
  let best = crossings(assignColumns(order).col);
  for (let pass = 0; pass < 8 && best > 0; pass++) {
    let improved = false;
    for (const list of siblings.values()) {
      for (let i = 0; i + 1 < list.length; i++) {
        [list[i], list[i + 1]] = [list[i + 1], list[i]];
        const candidate = buildOrder();
        const n = crossings(assignColumns(candidate).col);
        if (n < best) {
          best = n;
          order = candidate;
          improved = true;
        } else {
          [list[i], list[i + 1]] = [list[i + 1], list[i]]; // undo
        }
      }
    }
    if (!improved) break;
  }
  // Packed side-chains go after their cluster's branches, or right after its top lane if that
  // crosses fewer lines (their merge lines then don't cross the branches).
  const packedLast = assignColumns(order);
  const packedFirst = assignColumns(order, true);
  const { col: finalColumns, count: nextColumn } = crossings(packedFirst.col) < crossings(packedLast.col) ? packedFirst : packedLast;
  for (const [idx, c] of finalColumns) lanes[idx].column = c;

  // Renumber lanes left to right.
  const byColumn = [...order].sort((a, b) => lanes[a].column - lanes[b].column || order.indexOf(a) - order.indexOf(b));
  const newIndex = new Map(byColumn.map((old, i) => [old, i]));
  const sortedLanes = byColumn.map((old) => {
    const lane = { ...lanes[old], index: newIndex.get(old)! };
    if (lane.colorLane !== undefined) lane.colorLane = newIndex.get(lane.colorLane);
    return lane;
  });
  for (const [sha, lane] of owner) owner.set(sha, newIndex.get(lane)!);

  // --- Refs, unpushed state. ---
  const refs: Record<string, RefLabel[]> = {};
  const addRef = (sha: string | undefined, label: RefLabel) => {
    const at = sha && resolve(sha);
    if (at && !refs[at]?.some((r) => r.name === label.name)) (refs[at] ??= []).push(label);
  };
  if (!raw.head.branch) addRef(raw.head.sha, { name: 'HEAD', kind: 'head' });
  for (const b of [raw.trunk, ...raw.branches]) {
    if (!b.detached) addRef(b.tip, { name: b.name, kind: 'branch' });
    if (b.upstream) addRef(b.upstreamSha, { name: b.upstream, kind: 'remote' });
  }
  const unpushed = new Set<string>();
  for (const lane of sortedLanes) {
    if (lane.branch?.upstream) lane.commits.slice(0, lane.branch.ahead).forEach((s) => unpushed.add(s));
    // No copy on any remote: nothing on this lane has been pushed.
    else if (lane.kind === 'branch') lane.commits.forEach((s) => unpushed.add(s));
  }

  // The top of a lane that runs past its local branch, down to what the local branch already has.
  const unpulled = new Set<string>();
  for (const b of raw.branches) {
    if (!b.showRemote) continue;
    const have = new Set<string>();
    const stack = [b.tip];
    while (stack.length) {
      const sha = stack.pop()!;
      if (have.has(sha) || !isBranchCommit(sha)) continue;
      have.add(sha);
      stack.push(...raw.commits[sha].parents);
    }
    const lane = sortedLanes.find((l) => l.kind === 'remote' && l.name === b.upstream) ?? sortedLanes.find((l) => l.name === b.name);
    for (const sha of lane?.commits ?? []) if (!have.has(sha)) unpulled.add(sha);
  }

  // --- Gap collapse: long runs of rows holding only an uninteresting trunk commit. ---
  const rowCount = Math.max(-1, ...rawRow.values()) + 1;
  const byRow: string[][] = Array.from({ length: rowCount }, () => []);
  for (const [sha, r] of rawRow) byRow[r].push(sha);
  const crossLane = new Set<string>();
  for (const e of edges) if (e.kind !== 'lane') crossLane.add(e.to);
  const lastTrunk = raw.trunk.commits[raw.trunk.commits.length - 1];
  const folds = new Map<number, number>(); // first row folded away -> the row after the last
  let foldedTo = 0; // rows above this are left to `folds`
  const boring = (r: number) => {
    if (r < foldedTo || byRow[r].length !== 1) return false;
    const sha = byRow[r][0];
    return (
      owner.get(sha) === 0 &&
      !crossLane.has(sha) &&
      !refs[sha] &&
      sha !== raw.trunk.commits[0] &&
      sha !== lastTrunk
    );
  };
  const minGap = opts.minGap ?? 4;
  const displayRow = new Array<number>(rowCount);
  const gaps: Gap[] = [];
  // An empty lane's marker goes in the row above its commit: leave room if that's a top one.
  const firstRow = lanes.some((l) => l.startsAt && rawRow.get(l.startsAt) === 0) ? 1 : 0;

  // --- Fit: fold rows between the tips until the lowest tip is on screen. ---
  if (opts.alignment === 'fitTips' && opts.fitRows) {
    // What folding a row would hide: 0 plain commits, 1 merges or a remote's position, 2 a fork point,
    // 3 a tip (never folded).
    const cost = new Array<number>(rowCount).fill(0);
    const atLeast = (sha: string | undefined, c: number) => {
      const r = sha && rawRow.get(resolve(sha) ?? '');
      if (typeof r === 'number') cost[r] = Math.max(cost[r], c);
    };
    for (const e of edges) {
      if (e.kind === 'fork') atLeast(e.to, 2);
      if (e.kind === 'merge') [e.from, e.to].forEach((s) => atLeast(s, 1));
    }
    for (const b of [raw.trunk, ...raw.branches]) {
      // Branches already in trunk have no lane, just a label that can be thousands of commits down.
      const at = resolve(b.tip);
      if (at && owner.get(at) !== newIndex.get(0)) atLeast(at, 3);
      atLeast(b.upstreamSha, 1);
    }
    atLeast(raw.head.sha, 3);
    for (const l of lanes) {
      if (l.kind !== 'merged') atLeast(l.commits[0], 3);
      if (!l.startsAt) continue;
      atLeast(l.startsAt, 3);
      const above = rawRow.get(l.startsAt)! - 1; // where its marker is drawn
      if (above >= 0) cost[above] = 3;
    }
    const lowest = cost.lastIndexOf(3);
    const room = opts.fitRows - firstRow;
    /** Foldable stretches above the lowest tip, folding only rows that cost up to `max`. */
    const stretches = (max: number) => {
      const found: [number, number][] = [];
      for (let r = 0; r < lowest; r++) {
        const last = found[found.length - 1];
        if (cost[r] > max) continue;
        if (last?.[1] === r) last[1]++;
        else found.push([r, r + 1]);
      }
      return found;
    };
    /** Rows taken when each stretch shows its first `keep` rows and folds the rest into one. */
    const height = (found: [number, number][], keep: number) =>
      lowest + 1 - found.reduce((n, [a, b]) => n + Math.max(0, b - a - keep - 1), 0);
    if (lowest >= room) {
      const found = [0, 1, 2].map(stretches).find((f, i) => i === 2 || height(f, 0) <= room)!;
      let keep = lowest;
      while (keep > 0 && height(found, keep) > room) keep--;
      foldedTo = lowest + 1;
      for (const [a, b] of found) {
        const opened = byRow.slice(a + keep, b).some((row) => row.some((s) => opts.expandedGaps?.has(s)));
        if (b - a - keep >= 2 && !opened) folds.set(a + keep, b);
      }
    }
  }

  let out = firstRow;
  for (let r = 0; r < rowCount; ) {
    const foldEnd = folds.get(r);
    if (foldEnd) {
      const hidden = byRow.slice(r, foldEnd).flat();
      gaps.push({ row: out, key: hidden[0], hidden, fold: true });
      for (; r < foldEnd; r++) displayRow[r] = -1;
      out++;
      continue;
    }
    let end = r;
    while (end < rowCount && boring(end)) end++;
    // Keep one visible boring row on each side of the gap for context.
    const hiddenCount = end - r - 2;
    if (hiddenCount >= minGap && !opts.expandedGaps?.has(byRow[r + 1][0])) {
      displayRow[r] = out++;
      const hidden = [];
      for (let h = r + 1; h < end - 1; h++) {
        displayRow[h] = -1;
        hidden.push(byRow[h][0]);
      }
      gaps.push({ row: out++, key: hidden[0], hidden });
      displayRow[end - 1] = out++;
      r = end;
    } else {
      // Not collapsed (too short or expanded): emit the whole run as-is.
      for (const stop = Math.max(end, r + 1); r < stop; r++) displayRow[r] = out++;
    }
  }

  const nodeAt = (sha: string, row: number): LayoutNode => ({
    sha,
    lane: owner.get(sha)!,
    column: sortedLanes[owner.get(sha)!].column,
    row,
    unpushed: unpushed.has(sha),
    unpulled: unpulled.has(sha),
    merge: raw.commits[sha].parents.length > 1,
  });
  const nodes: LayoutNode[] = [];
  for (const [sha, r] of rawRow) if (displayRow[r] >= 0) nodes.push(nodeAt(sha, displayRow[r]));
  nodes.sort((a, b) => a.row - b.row || a.lane - b.lane);
  const nodeBySha = new Map(nodes.map((n) => [n.sha, n]));
  const folded = new Map<string, LayoutNode>();
  for (const g of gaps) if (g.fold) for (const sha of g.hidden) folded.set(sha, nodeAt(sha, g.row));

  // Edges into hidden gap rows are rerouted to the commit below the gap. Folds keep theirs: they're
  // drawn into and out of the fold's row.
  const hiddenNext = new Map<string, string>();
  for (const g of gaps) {
    if (g.fold) continue;
    const after = raw.trunk.commits[raw.trunk.commits.indexOf(g.hidden[g.hidden.length - 1]) + 1];
    for (const h of g.hidden) hiddenNext.set(h, after);
  }
  const placed = (sha: string) => nodeBySha.has(sha) || folded.has(sha);
  const shownEdges = edges
    .filter((e) => placed(e.from))
    .map((e) => (placed(e.to) ? e : { ...e, to: hiddenNext.get(e.to)! }))
    .filter((e) => e.to && placed(e.to));

  return { lanes: sortedLanes, nodes, edges: shownEdges, gaps, rowCount: out, columnCount: nextColumn, refs, headPath, foldedMerges, foldedSizes, nodeBySha, folded };
}

/**
 * With each lane packed above its fork point, the commits a branch merges in can be far below their
 * merges, all with their lines on one track. Moves each up to just below the commit merging it. Commits
 * above it move only if they're in the way, so the rest of the lane keeps its place, with gaps between.
 */
function raiseMerged(
  topo: string[],
  children: Map<string, string[]>,
  edges: LayoutEdge[],
  owner: Map<string, number>,
  rows: Map<string, number>,
): void {
  const mergers = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind === 'merge' && owner.get(e.to) !== 0 && owner.get(e.to) !== owner.get(e.from)) {
      mergers.set(e.to, [...(mergers.get(e.to) ?? []), e.from]);
    }
  }
  for (const sha of topo) {
    const by = mergers.get(sha);
    if (!by) continue;
    // Trunk, the merging lanes and commits already placed below their own merges stay put.
    const still = new Set([0, ...by.map((m) => owner.get(m)!)]);
    const fixed = (s: string) => still.has(owner.get(s)!) || mergers.has(s);
    /** The highest row a commit can take, moving up whatever may move above it. */
    const highest = new Map<string, number>();
    const inWay = new Set([sha]); // grows while it's walked
    for (const s of inWay) if (s === sha || !fixed(s)) for (const c of children.get(s)!) inWay.add(c);
    for (const s of topo) {
      if (!inWay.has(s)) continue;
      if (fixed(s) && s !== sha) highest.set(s, rows.get(s)!);
      else highest.set(s, Math.max(-1, ...children.get(s)!.map((c) => highest.get(c)!)) + 1);
    }
    const raise = (s: string, to: number) => {
      if (rows.get(s)! <= to) return;
      rows.set(s, to);
      for (const c of children.get(s)!) raise(c, to - 1);
    };
    raise(sha, highest.get(sha)!);
  }
}

/** Kahn's algorithm, children before parents. */
function topoOrder(shas: string[], children: Map<string, string[]>, parents: Map<string, string[]>): string[] {
  const pending = new Map(shas.map((s) => [s, children.get(s)!.length]));
  const queue = shas.filter((s) => pending.get(s) === 0);
  const result: string[] = [];
  while (queue.length) {
    const sha = queue.shift()!;
    result.push(sha);
    for (const p of parents.get(sha)!) {
      const n = pending.get(p)! - 1;
      pending.set(p, n);
      if (n === 0) queue.push(p);
    }
  }
  return result;
}

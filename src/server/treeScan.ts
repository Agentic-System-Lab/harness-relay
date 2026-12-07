import { Buffer } from 'node:buffer';
import { readdirSync, type Dirent } from 'node:fs';
import { opendir, readdir } from 'node:fs/promises';
import { dirname, sep } from 'node:path';

/*
 * Every walk of a folder whose result protects something goes through here: a project's files whose names
 * say they hold secrets (`secretScan()`, which the runs may not read), the team's protected paths as names
 * (`scanGuard()`, which they may not write), and the `.env` files whose values are blanked (`knownSecrets()`).
 * A walk reads every folder it may, or names each folder it did not read, so that the folder is protected
 * whole: it never leaves one out without saying so (`bend/projects.bend`, `scan_protects`).
 */

/**
 * How much one walk reads at most: entries, and milliseconds (a timer, so that a folder whose read never comes
 * back, on a mount that hangs, ends the walk too); past either, the folders it has not finished reading are named
 * as unread. `folder`: a folder holding more entries than this is named unread, its entries not judged.
 * `batched`: a folder found holding more entries than this is read a thousand at a time from then on, never past
 * `folder`, so that one great folder (a dataset's) holds the event loop once, not at every turn; the others are
 * read at once, a quarter of the reads. `width`: how many folders the server reads at once, all its walks together,
 * fewer than libuv's four threads, so that the server's other file work goes on meanwhile, and goes on when reads
 * never come back: a folder being read is never read again before that read ends, whichever walk reaches it (a
 * project of 186,000 entries: under a second, the event loop held a few milliseconds at most).
 */
export const TREE_SCAN_LIMITS = { entries: 1_000_000, folder: 1_000_000, batched: 10_000, ms: 30_000, width: 3 } as const;

/**
 * What a run's sandbox is told at most: so many paths; so many nodes, the paths with every folder above them up to
 * the folder walked, each once (a sandbox keeps those from being moved, a path at a time: what it costs); and the
 * nodes' bytes (UTF-8).
 */
export interface Budget {
  paths: number;
  nodes: number;
  bytes: number;
}

/**
 * What a run's sandbox is told at most, by platform: of the project's secret files (with the other chats' worktrees
 * and the project's git folders) and of the team checks' protected paths as names. Past these a sandbox is slow to
 * start or does not start at all (`scripts/sandbox-check.ts`, "the worst a run is told"):
 * - Linux: bubblewrap takes 9,000 arguments at most, and sandbox-runtime gives it three for each node (a mount for
 *   each path, and one for each folder above it in a folder the run may write, against its being moved): 3,000
 *   files three folders down, each in folders of their own, took 36,229 and did not start; and each mount takes
 *   about 1.6 ms (1,500 paths: 2.4 s more; the worst within these, 1,800 nodes, starts in 3.4 s). Bytes go through a
 *   file past the command line's limit.
 * - macOS: sandbox-exec's compiled profile holds 64 KB at most, and every folder above a path, up to `/`, is a rule
 *   of its own (four nodes each, of about 370 bytes: 200 paths started 0.3 s slower, 300 3.5 s, 400 5.7 s, and 500
 *   did not start, "data object length exceeds maximum"; 1,000 not even sandbox-exec, E2BIG). A folder of some forty
 *   checkouts of one monorepo, 1,711 nodes: 7.8 s slower; covered within 600, 0.6 s, within 900, 1.5 s.
 * Windows has no sandbox that reads them: Linux's, for the server in WSL2.
 */
export const PROTECTED_PATHS = {
  linux: {
    secrets: { paths: 1_500, nodes: 1_500, bytes: 1024 * 1024 },
    guard: { paths: 300, nodes: 300, bytes: 256 * 1024 },
  },
  darwin: {
    secrets: { paths: 600, nodes: 600, bytes: 72 * 1024 },
    guard: { paths: 200, nodes: 200, bytes: 24 * 1024 },
  },
} as const satisfies Record<string, { secrets: Budget; guard: Budget }>;

type Paths = { secrets: Budget; guard: Budget };
type Limits = { entries: number; folder: number; batched: number; ms: number; width: number; paths: Paths };

/** This platform's budgets (`PROTECTED_PATHS`). */
function platformPaths(): Paths {
  const p = PROTECTED_PATHS[process.platform === 'darwin' ? 'darwin' : 'linux'];
  return { secrets: { ...p.secrets }, guard: { ...p.guard } };
}

let limits: Limits = { ...TREE_SCAN_LIMITS, paths: platformPaths() };

/** A budget as given: a number is so many paths, however deep or long. */
export function asBudget(max: number | Budget): Budget {
  return typeof max === 'number' ? { paths: max, nodes: Infinity, bytes: Infinity } : max;
}

/** For tests: other limits (a budget as a number: so many paths, of any length), or (none) the usual ones again. */
export function setTreeScanLimits(next?: Partial<Omit<Limits, 'paths'>> & { paths?: Partial<Record<keyof Paths, number | Budget>> }): void {
  const paths = platformPaths();
  for (const k of ['secrets', 'guard'] as const) if (next?.paths?.[k] !== undefined) paths[k] = asBudget(next.paths[k]);
  limits = { ...TREE_SCAN_LIMITS, ...next, paths };
}

/** How much a run's sandbox is told at most (`PROTECTED_PATHS` for this platform, or a test's). */
export function protectedPathsMax(): Paths {
  return limits.paths;
}

/**
 * The nodes of `paths` walked from `root` (a path inside it with each folder above it up to `root`, not `root`
 * itself, unless given; a path outside it alone), each once, with its bytes: what a sandbox told them costs.
 */
function* nodeSteps(root: string, paths: Iterable<string>, tick: () => boolean): Generator<void, Map<string, number>> {
  const prefix = root.endsWith(sep) ? root : root + sep;
  const nodes = new Map<string, number>();
  for (const p of paths) {
    if (p === root || !p.startsWith(prefix)) {
      if (!nodes.has(p)) nodes.set(p, Buffer.byteLength(p));
    } else for (let at = p; at !== root && !nodes.has(at); at = dirname(at)) nodes.set(at, Buffer.byteLength(at));
    if (tick()) yield;
  }
  return nodes;
}

/** What `paths` walked from `root` cost a sandbox told them (`Budget`), in steps. */
function* costSteps(root: string, paths: readonly string[], tick: () => boolean): Generator<void, Budget> {
  const nodes = yield* nodeSteps(root, paths, tick);
  let bytes = 0;
  for (const b of nodes.values()) bytes += b;
  return { paths: paths.length, nodes: nodes.size, bytes };
}

/** What `paths` walked from `root` cost a sandbox told them (`Budget`), holding the event loop: a few paths only. */
export function costOf(root: string, paths: readonly string[]): Budget {
  return atOnce(costSteps(root, paths, () => false));
}

/** Steps run to their end at once. */
function atOnce<T>(steps: Generator<void, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Steps run to their end, the event loop given a turn between them. */
async function stepped<T>(steps: Generator<void, T>): Promise<T> {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await new Promise<void>((go) => setImmediate(go));
  }
}

/** Whether `cost` is within `max`. */
export function within(cost: Budget, max: Budget): boolean {
  return cost.paths <= max.paths && cost.nodes <= max.nodes && cost.bytes <= max.bytes;
}

/**
 * What a walk does with an entry it read: names it (a folder whole, not gone into), reads it as a folder,
 * both (a folder protected whole whose own files are still wanted: the `.env` of a `secrets/` folder, whose
 * values are blanked), or passes it by.
 */
export type ScanJudgement = 'name' | 'enter' | 'name-enter' | 'pass';

/** How a walk judges an entry: its `Dirent` (a link is never a folder) and its absolute path. */
export type ScanJudge = (entry: Dirent, path: string) => ScanJudgement;

export interface TreeScan {
  /** The entries judged `name` (or `name-enter`), as absolute paths. */
  named: string[];
  /** The folders it did not finish reading before its limits (entries, or time: a read that never came back). */
  unread: string[];
  /** The folders it could not read (`EACCES`…), for a reason other than their being gone. */
  unreadable: string[];
}

/** A folder that went, or became something else, while the walk ran: nothing of it is there to protect. */
const gone = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException)?.code ?? '');

/** How many of a folder's entries are judged before the event loop is given a turn. */
const JUDGED_PER_TURN = 2_000;

/** One walk's state, which both ways of reading share. */
class Walk {
  readonly named: string[] = [];
  readonly unread: string[] = [];
  readonly unreadable: string[] = [];
  /** Folders to read, the last first (depth first: the folders it leaves unread are few, and whole). */
  readonly stack: string[];
  /** The folders being read or judged now (the walk that reads several at once). */
  readonly reading = new Set<string>();
  /** Past its limits: what it had not finished is named unread, and a read that comes back later is not looked at. */
  over = false;
  private seen = 0;
  private readonly until = Date.now() + limits.ms;

  constructor(
    root: string,
    private readonly judge: ScanJudge,
  ) {
    this.stack = [root];
  }

  /** Whether it may read another folder: else it stops. */
  mayRead(): boolean {
    if (this.over) return false;
    if (this.seen < limits.entries && Date.now() <= this.until) return true;
    this.stop();
    return false;
  }

  /** Stops: every folder left to read, and every one whose read or judging has not finished, is named unread. */
  stop(): void {
    if (this.over) return;
    this.over = true;
    this.unread.push(...this.stack.splice(0), ...this.reading);
    this.reading.clear();
  }

  /** A folder's entries came back: none of them judged yet. Whether to judge them (one too large is named unread). */
  begin(dir: string, entries: readonly Dirent[]): boolean {
    if (this.over) return false;
    if (entries.length > limits.folder) {
      this.reading.delete(dir);
      this.unread.push(dir);
      return false;
    }
    this.seen += entries.length;
    return true;
  }

  /** Judges `entries` from `from` to `to`; at their end, the folder is done. */
  judgeSome(dir: string, entries: readonly Dirent[], from: number, to: number): void {
    if (this.over) return;
    for (let i = from; i < to; i++) {
      const e = entries[i]!;
      const path = `${dir}${dir.endsWith(sep) ? '' : sep}${e.name}`;
      const j = this.judge(e, path);
      if (j === 'name' || j === 'name-enter') this.named.push(path);
      if (j === 'enter' || j === 'name-enter') this.stack.push(path);
    }
    if (to >= entries.length) this.reading.delete(dir);
  }

  /** A folder whose read is stuck: named unread at once, never waited for. */
  passStuck(): void {
    this.unread.push(this.stack.pop()!);
  }

  failed(dir: string, err: unknown): void {
    if (this.over) return;
    this.reading.delete(dir);
    if (!gone(err)) this.unreadable.push(dir);
  }

  result(): TreeScan {
    return { named: this.named, unread: this.unread, unreadable: this.unreadable };
  }
}

/** How a folder's entries are read (another only in tests, as a read that never comes back). */
export type ReadDir = (dir: string) => Promise<Dirent[]>;

/** The folders found holding more than `batched` entries (the last thousand found): read a thousand at a time. */
const great = new Set<string>();

/** For tests: whether a folder is read a thousand entries at a time. */
export function readInBatches(dir: string): boolean {
  return great.has(dir);
}

/** At once (one read of the server's), or for a folder found great, a thousand at a time, never more than one past `folder`. */
const readDir: ReadDir = async (dir) => {
  if (!great.has(dir)) {
    const entries = await readdir(dir, { withFileTypes: true });
    if (entries.length > limits.batched) {
      if (great.size >= 1_000) great.clear();
      great.add(dir);
    }
    return entries;
  }
  const d = await opendir(dir, { bufferSize: 1024 });
  const out: Dirent[] = [];
  try {
    for (let e = await d.read(); e; e = await d.read()) if (out.push(e) > limits.folder) break;
  } finally {
    await d.close();
  }
  return out;
};

/**
 * A folder's read under way, which every walk reaching that folder meanwhile shares (`walks`: how many wait for
 * it); past `stuck`, a walk's whole time after it began, no walk waits for it any more (a mount that hangs): one
 * reaching that folder then names it unread at once.
 */
interface Reading {
  entries: Promise<Dirent[]>;
  walks: number;
  stuck: number;
}

/** The server's folder reads under way, all walks together: at most `width`. */
const readings = new Map<string, Reading>();
/** Walks waiting for a read to end before they start another. */
const waiting = new Set<() => void>();

function wake(): void {
  for (const go of [...waiting]) go();
}

/** Whether every read the server may have is under way past a walk's whole time: none is sure to end in time. */
function allStuck(): boolean {
  const now = Date.now();
  return readings.size >= limits.width && [...readings.values()].every((r) => !r.walks && now > r.stuck);
}

/** For tests: how many folder reads the server has under way, how many of them no walk waits for, and how many are stuck. */
export function readsUnderWay(): { reading: number; abandoned: number; stuck: number } {
  const now = Date.now();
  const all = [...readings.values()];
  return { reading: all.length, abandoned: all.filter((r) => !r.walks).length, stuck: all.filter((r) => !r.walks && now > r.stuck).length };
}

/**
 * Walks `root` without holding the event loop: within the server's `width` reads at once, each folder's entries
 * judged a few thousand at a time. Never follows a link. `root` gone: nothing named, nothing unread. Ends by its
 * time limit, a read that has not come back by then named unread, and at once, everything left named unread, when
 * every read the server may have is stuck (under way past a walk's whole time). A folder whose read is stuck is
 * named unread at once: only the walks that reached it before then wait for it.
 */
export async function scanTree(root: string, judge: ScanJudge, read: ReadDir = readDir): Promise<TreeScan> {
  const walk = new Walk(root, judge);
  /** The reads this walk waits for. */
  const mine = new Map<string, Reading>();
  let active = 0;
  let ended = false;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => {
      walk.stop();
      finish();
    }, limits.ms);
    function finish() {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      waiting.delete(pump);
      // Reads it leaves behind keep their place among the server's until they end: no folder is read twice at once.
      for (const [dir, r] of mine) if (readings.get(dir) === r) r.walks--;
      mine.clear();
      done();
    }
    async function judgeAll(dir: string, entries: Dirent[]) {
      if (!walk.begin(dir, entries)) return;
      for (let from = 0; ; from += JUDGED_PER_TURN) {
        walk.judgeSome(dir, entries, from, Math.min(from + JUDGED_PER_TURN, entries.length));
        if (walk.over || from + JUDGED_PER_TURN >= entries.length) return;
        await new Promise<void>((go) => setImmediate(go));
      }
    }
    function pump() {
      waiting.delete(pump);
      if (ended) return;
      while (walk.stack.length && walk.mayRead()) {
        const dir = walk.stack[walk.stack.length - 1]!;
        let r = readings.get(dir);
        if (r && Date.now() > r.stuck) {
          walk.passStuck();
          continue;
        }
        if (!r) {
          if (readings.size >= limits.width) {
            // Every read the server may have is stuck: none is sure to end in time, so it ends now.
            if (allStuck()) walk.stop();
            else waiting.add(pump);
            break;
          }
          const started: Reading = { entries: read(dir), walks: 0, stuck: Date.now() + limits.ms };
          r = started;
          readings.set(dir, started);
          const settle = () => {
            if (readings.get(dir) !== started) return;
            readings.delete(dir);
            wake();
          };
          started.entries.then(settle, settle);
        }
        r.walks++;
        walk.stack.pop();
        walk.reading.add(dir);
        mine.set(dir, r);
        active++;
        r.entries
          .then(
            (entries) => (ended ? undefined : judgeAll(dir, entries)),
            (err: unknown) => walk.failed(dir, err),
          )
          .finally(() => {
            active--;
            if (ended) return;
            mine.delete(dir);
            pump();
          });
      }
      if (walk.over || (!active && !walk.stack.length)) finish();
    }
    pump();
  });
  return walk.result();
}

/** The same walk, read one folder at a time and holding the event loop: for scripts and tests, never for a run's turn. */
export function scanTreeSync(root: string, judge: ScanJudge): TreeScan {
  const walk = new Walk(root, judge);
  while (walk.stack.length && walk.mayRead()) {
    const dir = walk.stack.pop()!;
    walk.reading.add(dir);
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      walk.failed(dir, err);
      continue;
    }
    if (walk.begin(dir, entries)) walk.judgeSome(dir, entries, 0, entries.length);
  }
  return walk.result();
}

/** A path a sandbox or a CLI's rules would read as a pattern. */
const patterned = (p: string) => /[*?[\]]/.test(p);

/** Whether `path` is one of `paths` or inside one (each of its folders looked up once). */
export function insideAny(paths: ReadonlySet<string>, path: string): boolean {
  for (let up = path; ;) {
    if (paths.has(up)) return true;
    const next = dirname(up);
    if (next === up) return false;
    up = next;
  }
}

/** Whether `path` is one of `paths` or inside one: what `coverPaths()` gives covers it. */
export function coveredBy(paths: readonly string[], path: string): boolean {
  return insideAny(new Set(paths), path);
}

/** The folders protected whole in place of what they hold, and why, for the user to be told. */
export interface Unseen {
  paths: string[];
  /** Some were not looked through before the walk's limits. */
  large: boolean;
  /** Some could not be read. */
  unreadable: boolean;
  /** Some hold paths no sandbox can be told one by one: a path a rule reads as a pattern, or too many. */
  folded: boolean;
}

export interface Cover {
  /** The paths to protect: they cover every path given. */
  paths: string[];
  /** Those of them protected whole in place of what they hold, never given as they are: for the user to be told. */
  folded: string[];
}

/**
 * One folder's paths to cover (`coverAll()`): `literal` kept as they are, see `coverPaths()`; `names`, for a run
 * whose sandbox takes every path as a name (Harness Relay's own), where no path is a pattern.
 */
export interface CoverList {
  root: string;
  paths: readonly string[];
  literal?: readonly string[];
  names?: boolean;
}

/** How many steps of covering run before the event loop is given a turn (`coverAll()`). */
const STEPS_PER_TURN = 2_000;

/** `coverPaths()`, in steps: it yields now and then, for `coverAll()` to give the event loop a turn. */
function* coverSteps(
  root: string,
  paths: readonly string[],
  max: Budget,
  literal: readonly string[],
  names: boolean,
): Generator<void, Cover> {
  const prefix = root.endsWith(sep) ? root : root + sep;
  // Every path a walk of `root` gives starts so: compared, not `relative()`'d, as there can be very many.
  const inRoot = (p: string) => p === root || p.startsWith(prefix);
  const depth = (p: string) => (p === root ? 0 : p.slice(prefix.length).split(sep).length);
  // A folder that may be told as it is: any, to a sandbox that takes every path as a name.
  const tellable = (p: string) => names || !patterned(p);
  const asIs = new Set(literal);
  const plain = (p: string): string => {
    if (tellable(p) || !inRoot(p) || asIs.has(p)) return p;
    for (let up = dirname(p); inRoot(up); up = dirname(up)) {
      if (!patterned(up)) return up;
      if (up === dirname(up)) break;
    }
    return p;
  };
  let steps = 0;
  /** The paths, each as `as` gives it, none inside another. */
  function* tidy(list: readonly string[], as: (p: string) => string): Generator<void, string[]> {
    const all = new Set<string>();
    for (const p of list) {
      all.add(as(p));
      if (tick()) yield;
    }
    const kept: string[] = [];
    for (const p of all) {
      if (!insideAny(all, dirname(p)) || dirname(p) === p) kept.push(p);
      if (tick()) yield;
    }
    return kept;
  }
  const tick = () => ++steps % STEPS_PER_TURN === 0;
  let out = yield* tidy(paths, plain);
  for (;;) {
    const nodes = yield* nodeSteps(root, out, tick);
    let bytes = 0;
    for (const b of nodes.values()) bytes += b;
    if (within({ paths: out.length, nodes: nodes.size, bytes }, max)) break;
    // How many listed paths each folder above them holds (`n`), and the nodes below it, with their bytes, that
    // taking it whole would spare (a folder a rule would read as a pattern cannot be listed, but to a sandbox that
    // takes every path as a name).
    const holds = new Map<string, { n: number; inner: number; b: number }>();
    const folder = (up: string) => {
      let h = holds.get(up);
      if (!h) holds.set(up, (h = { n: 0, inner: 0, b: 0 }));
      return h;
    };
    for (const p of out) {
      if (p === root || !inRoot(p)) continue;
      for (let up = dirname(p); ; up = dirname(up)) {
        if (tellable(up)) folder(up).n++;
        if (up === root || up === dirname(up)) break;
      }
      if (tick()) yield;
    }
    for (const [node, b] of nodes) {
      if (node === root || !inRoot(node)) continue;
      for (let up = dirname(node); ; up = dirname(up)) {
        if (tellable(up)) {
          const h = folder(up);
          h.inner++;
          h.b += b;
        }
        if (up === root || up === dirname(up)) break;
      }
      if (tick()) yield;
    }
    // The deepest folders that take it closer are taken whole first (the fewest other files go with them): past
    // the paths, those holding more than one; past the nodes or bytes, any (a folder taken whole is one node,
    // whatever was below it). The most crowded of them first, only as many as it takes to fit; then the next
    // level up, and so on.
    const fewer = out.length > max.paths;
    const shorter = nodes.size > max.nodes || bytes > max.bytes;
    const crowded = [...holds]
      .filter(([, h]) => (fewer && h.n > 1) || (shorter && h.n > 0))
      .map(([dir, h]) => ({ dir, ...h, depth: depth(dir) }));
    if (!crowded.length) {
      // None to take but `root` itself (a folder no rule could be told as it is, or one path in each): all of it
      // whole, so that it fits all the same (a run then refuses a `root` a rule would read as a pattern,
      // `patternPath()`). Only paths outside `root` left: nothing to take.
      if (!out.some((p) => p !== root && inRoot(p))) break;
      out = yield* tidy(out, (p) => (inRoot(p) ? root : p));
      break;
    }
    const deepest = crowded.reduce((most, c) => Math.max(most, c.depth), 0);
    const level = crowded.filter((c) => c.depth === deepest).sort((a, b) => b.n - a.n || b.inner - a.inner || (a.dir < b.dir ? -1 : 1));
    const take = new Set<string>();
    const left = { paths: out.length, nodes: nodes.size, bytes };
    for (const { dir, n, inner, b } of level) {
      if (within(left, max)) break;
      take.add(dir);
      left.paths -= n - 1;
      left.nodes -= inner;
      left.bytes -= b;
    }
    const into = (p: string): string => {
      if (p === root || !inRoot(p)) return p;
      for (let up = dirname(p); ; up = dirname(up)) {
        if (take.has(up)) return up;
        if (up === root || up === dirname(up)) return p;
      }
    };
    out = yield* tidy(out, into);
  }
  const given = new Set<string>();
  for (const p of paths) {
    given.add(p);
    if (tick()) yield;
  }
  return { paths: out, folded: out.filter((p) => !given.has(p)) };
}

/**
 * The paths to protect for what walks of `root` found (what they named, and the folders they did not read),
 * as every sandbox and CLI rule takes them: one with `*`, `?`, `[` or `]`, which they would read as a pattern,
 * as its nearest folder within `root` whose path has none (itself, when none has: a run then refuses to start,
 * `patternPath()`, as it always did), but those in `literal`, kept as they are for rules that tell a name from a
 * pattern themselves, and all of them for a sandbox that takes every path as a name (`names`); none inside another
 * listed; and within `max` (a `Budget`: paths, their nodes and bytes; or so many paths): past it, the deepest
 * folders that take it closer (holding more than one path; past the nodes or bytes, any) are taken whole, the most
 * crowded first, only as many as it takes, then the next level up (`root` itself, at worst, so that it always fits
 * but for paths outside `root`). What it gives always covers every path it was given, and
 * `folded` names the folders it took whole. Holding the event loop: `coverAll()` in a turn.
 */
export function coverPaths(
  root: string,
  paths: readonly string[],
  max: number | Budget,
  literal: readonly string[] = [],
  names = false,
): Cover {
  return atOnce(coverSteps(root, paths, asBudget(max), literal, names));
}

/**
 * What walks' covered paths keep from a run whole in place of what they hold: the folders they did not read (but
 * those inside a folder named whole already, and a folder named for its own name, a `secrets/` it could not go
 * into: kept whole as it always is), and the folders the covering took whole; and why, for the user.
 */
export function unseen(scans: readonly TreeScan[], cover: Cover): Unseen {
  const named = new Set(scans.flatMap((s) => s.named));
  const unread = scans.flatMap((s) => s.unread).filter((p) => !named.has(p));
  const unreadable = scans.flatMap((s) => s.unreadable).filter((p) => !named.has(p));
  const notRead = new Set([...unread, ...unreadable]);
  const folded = new Set(cover.folded);
  const paths = cover.paths.filter((p) => notRead.has(p) || folded.has(p));
  const whole = new Set(paths);
  return {
    paths,
    large: unread.some((p) => insideAny(whole, p)),
    unreadable: unreadable.some((p) => insideAny(whole, p)),
    folded: cover.folded.some((p) => !notRead.has(p)),
  };
}

/**
 * How much of `max` each list may have: all of it when they fit together, else its share by what it costs, its
 * root at least (its root whole, at worst: with more lists than `max`, more than `max`, as a list's root cannot be
 * taken with another's; the lists are a project's folder and its old checkouts). In steps: their costs walk every
 * path's folders, a great many for a broad protected path. Exported for its tests.
 */
export function* shareSteps(lists: readonly CoverList[], max: Budget): Generator<void, Budget[]> {
  if (lists.length < 2) return lists.map(() => max);
  let steps = 0;
  const tick = () => ++steps % STEPS_PER_TURN === 0;
  const costs: Budget[] = [];
  for (const l of lists) costs.push(yield* costSteps(l.root, l.paths, tick));
  const total = costs.reduce((a, c) => ({ paths: a.paths + c.paths, nodes: a.nodes + c.nodes, bytes: a.bytes + c.bytes }), {
    paths: 0,
    nodes: 0,
    bytes: 0,
  });
  if (within(total, max)) return lists.map(() => max);
  const part = (all: number, of: number, sum: number, least: number) =>
    Number.isFinite(all) ? Math.max(least, Math.floor((all * of) / Math.max(1, sum))) : Infinity;
  return lists.map((l, i) =>
    costs[i]!.paths
      ? {
          paths: part(max.paths, costs[i]!.paths, total.paths, 1),
          nodes: part(max.nodes, costs[i]!.nodes, total.nodes, 1),
          bytes: part(max.bytes, costs[i]!.bytes, total.bytes, Buffer.byteLength(l.root)),
        }
      : { paths: 0, nodes: 0, bytes: 0 },
  );
}

/** Several lists covered, each within its share of `max`, in steps. */
function* coverAllSteps(lists: readonly CoverList[], max: number | Budget): Generator<void, Cover> {
  const each = yield* shareSteps(lists, asBudget(max));
  const out: Cover = { paths: [], folded: [] };
  for (const [i, list] of lists.entries()) {
    const c = yield* coverSteps(list.root, list.paths, each[i]!, list.literal ?? [], list.names ?? false);
    out.paths.push(...c.paths);
    out.folded.push(...c.folded);
  }
  return out;
}

/**
 * Several folders' paths covered as `coverPaths()` covers one, with one budget for them all (`max`, each its
 * share), without holding the event loop: a turn's walks can name a great many.
 */
export function coverAll(lists: readonly CoverList[], max: number | Budget): Promise<Cover> {
  return stepped(coverAllSteps(lists, max));
}

/** `coverAll()` holding the event loop: for scripts and tests, never for a run's turn. */
export function coverAllSync(lists: readonly CoverList[], max: number | Budget): Cover {
  return atOnce(coverAllSteps(lists, max));
}

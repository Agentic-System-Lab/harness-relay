import { readdirSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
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
 * as unread. `width`: how many folders it reads at once, fewer than libuv's four threads, so that the server's
 * other file work goes on meanwhile (a project of 186,000 entries: under a second, the event loop held a few
 * milliseconds at most).
 */
export const TREE_SCAN_LIMITS = { entries: 1_000_000, ms: 30_000, width: 3 } as const;

/**
 * How many paths a run's sandbox is told at most, of the project's secret files and of the team checks'
 * protected paths: sandbox-runtime gives bubblewrap 9,000 arguments at most on Linux, up to three for each path
 * it denies and again for each it may not write (what may not be read may not be written either), and the run's
 * other protected paths need some too (on Linux a run given 2,900 started, one given 3,900 did not). Past `secrets`, the folders holding the most are protected whole, and the
 * user told which (`coverAll()`); past `guard`, the names left over are left to the protected paths' patterns and
 * to the checks once the team has answered, and the user told so (`scanGuard()`).
 */
export const PROTECTED_PATHS = { secrets: 1_500, guard: 200 } as const;

type Limits = { entries: number; ms: number; width: number; paths: { secrets: number; guard: number } };

let limits: Limits = { ...TREE_SCAN_LIMITS, paths: { ...PROTECTED_PATHS } };

/** For tests: other limits, or (none) the usual ones again. */
export function setTreeScanLimits(next?: Partial<Omit<Limits, 'paths'>> & { paths?: Partial<Limits['paths']> }): void {
  limits = { ...TREE_SCAN_LIMITS, ...next, paths: { ...PROTECTED_PATHS, ...next?.paths } };
}

/** How many paths a run's sandbox is told at most (`PROTECTED_PATHS`, or a test's). */
export function protectedPathsMax(): Limits['paths'] {
  return limits.paths;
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

/** One walk's state, which both ways of reading share. */
class Walk {
  readonly named: string[] = [];
  readonly unread: string[] = [];
  readonly unreadable: string[] = [];
  /** Folders to read, the last first (depth first: the folders it leaves unread are few, and whole). */
  readonly stack: string[];
  /** The folders being read now (the walk that reads several at once). */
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

  /** Stops: every folder left to read, and every one whose read has not come back, is named unread. */
  stop(): void {
    if (this.over) return;
    this.over = true;
    this.unread.push(...this.stack.splice(0), ...this.reading);
    this.reading.clear();
  }

  read(dir: string, entries: Dirent[]): void {
    if (this.over) return;
    this.reading.delete(dir);
    this.seen += entries.length;
    for (const e of entries) {
      const path = `${dir}${dir.endsWith(sep) ? '' : sep}${e.name}`;
      const j = this.judge(e, path);
      if (j === 'name' || j === 'name-enter') this.named.push(path);
      if (j === 'enter' || j === 'name-enter') this.stack.push(path);
    }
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

/** How a folder's entries are read: `readdir()` (another only in tests, as a read that never comes back). */
export type ReadDir = (dir: string) => Promise<Dirent[]>;

const readDir: ReadDir = (dir) => readdir(dir, { withFileTypes: true });

/**
 * Walks `root` without holding the event loop: `width` folders read at once, each folder's entries judged as
 * it comes. Never follows a link. `root` gone: nothing named, nothing unread. Ends by its time limit, a read
 * that has not come back by then named unread.
 */
export async function scanTree(root: string, judge: ScanJudge, read: ReadDir = readDir): Promise<TreeScan> {
  const walk = new Walk(root, judge);
  let active = 0;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => {
      walk.stop();
      finish();
    }, limits.ms);
    function finish() {
      clearTimeout(timer);
      done();
    }
    const pump = () => {
      while (active < limits.width && walk.stack.length && walk.mayRead()) {
        const dir = walk.stack.pop()!;
        active++;
        walk.reading.add(dir);
        read(dir)
          .then(
            (entries) => walk.read(dir, entries),
            (err: unknown) => walk.failed(dir, err),
          )
          .finally(() => {
            active--;
            pump();
          });
      }
      if (walk.over || (!active && !walk.stack.length)) finish();
    };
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
    walk.read(dir, entries);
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

/** One folder's paths to cover (`coverAll()`): `literal` kept as they are, see `coverPaths()`. */
export interface CoverList {
  root: string;
  paths: readonly string[];
  literal?: readonly string[];
}

/** How many steps of covering run before the event loop is given a turn (`coverAll()`). */
const STEPS_PER_TURN = 2_000;

/** `coverPaths()`, in steps: it yields now and then, for `coverAll()` to give the event loop a turn. */
function* coverSteps(root: string, paths: readonly string[], max: number, literal: readonly string[]): Generator<void, Cover> {
  const prefix = root.endsWith(sep) ? root : root + sep;
  // Every path a walk of `root` gives starts so: compared, not `relative()`'d, as there can be very many.
  const inRoot = (p: string) => p === root || p.startsWith(prefix);
  const depth = (p: string) => (p === root ? 0 : p.slice(prefix.length).split(sep).length);
  const asIs = new Set(literal);
  const plain = (p: string): string => {
    if (!patterned(p) || !inRoot(p) || asIs.has(p)) return p;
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
      if (++steps % STEPS_PER_TURN === 0) yield;
    }
    const kept: string[] = [];
    for (const p of all) {
      if (!insideAny(all, dirname(p)) || dirname(p) === p) kept.push(p);
      if (++steps % STEPS_PER_TURN === 0) yield;
    }
    return kept;
  }
  let out = yield* tidy(paths, plain);
  while (out.length > max) {
    // How many listed paths each folder above them holds (one a rule would read as a pattern cannot be listed).
    const holds = new Map<string, number>();
    for (const p of out) {
      if (p === root || !inRoot(p)) continue;
      for (let up = dirname(p); ; up = dirname(up)) {
        if (!patterned(up)) holds.set(up, (holds.get(up) ?? 0) + 1);
        if (up === root || up === dirname(up)) break;
      }
      if (++steps % STEPS_PER_TURN === 0) yield;
    }
    // The deepest folders holding more than one are taken whole first (the fewest other files go with them), the
    // most crowded of them first, only as many as it takes to fit; then the next level up, and so on.
    const crowded = [...holds].filter(([, n]) => n > 1).map(([dir, n]) => ({ dir, n, depth: depth(dir) }));
    if (!crowded.length) break; // Only `root` itself, or paths outside it, are left: nothing to take whole.
    const deepest = crowded.reduce((most, c) => Math.max(most, c.depth), 0);
    const level = crowded.filter((c) => c.depth === deepest).sort((a, b) => b.n - a.n || (a.dir < b.dir ? -1 : 1));
    const take = new Set<string>();
    let size = out.length;
    for (const { dir, n } of level) {
      if (size <= max) break;
      take.add(dir);
      size -= n - 1;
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
    if (++steps % STEPS_PER_TURN === 0) yield;
  }
  return { paths: out, folded: out.filter((p) => !given.has(p)) };
}

/**
 * The paths to protect for what walks of `root` found (what they named, and the folders they did not read),
 * as every sandbox and CLI rule takes them: one with `*`, `?`, `[` or `]`, which they would read as a pattern,
 * as its nearest folder within `root` whose path has none (itself, when none has: a run then refuses to start,
 * `patternPath()`, as it always did), but those in `literal`, kept as they are for rules that tell a name from a
 * pattern themselves; none inside another listed; and at most `max`: past it, the deepest folders holding more than
 * one are taken whole, the most crowded first, only as many as it takes, then the next level up (`root` itself,
 * at worst). What it gives always covers every path it was given, and `folded` names the folders it took whole.
 * Holding the event loop: `coverAll()` in a turn.
 */
export function coverPaths(root: string, paths: readonly string[], max: number, literal: readonly string[] = []): Cover {
  const steps = coverSteps(root, paths, max, literal);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * What walks' covered paths keep from a run whole in place of what they hold: the folders they did not read (but
 * those inside a folder named whole already), and the folders the covering took whole; and why, for the user.
 */
export function unseen(scans: readonly TreeScan[], cover: Cover): Unseen {
  const unread = scans.flatMap((s) => s.unread);
  const unreadable = scans.flatMap((s) => s.unreadable);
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

/** How many of `max` each list may have: all of it when they fit together, else its share by how many it has. */
function shares(lists: readonly CoverList[], max: number): number[] {
  const total = lists.reduce((n, l) => n + l.paths.length, 0);
  if (total <= max) return lists.map(() => max);
  return lists.map((l) => (l.paths.length ? Math.max(1, Math.floor((max * l.paths.length) / total)) : 0));
}

/**
 * Several folders' paths covered as `coverPaths()` covers one, with one budget for them all (`max`, each its
 * share), without holding the event loop: a turn's walks can name a great many.
 */
export async function coverAll(lists: readonly CoverList[], max: number): Promise<Cover> {
  const each = shares(lists, max);
  const out: Cover = { paths: [], folded: [] };
  for (const [i, list] of lists.entries()) {
    const steps = coverSteps(list.root, list.paths, each[i]!, list.literal ?? []);
    for (;;) {
      const r = steps.next();
      if (r.done) {
        out.paths.push(...r.value.paths);
        out.folded.push(...r.value.folded);
        break;
      }
      await new Promise<void>((go) => setImmediate(go));
    }
  }
  return out;
}

/** `coverAll()` holding the event loop: for scripts and tests, never for a run's turn. */
export function coverAllSync(lists: readonly CoverList[], max: number): Cover {
  const each = shares(lists, max);
  const out: Cover = { paths: [], folded: [] };
  for (const [i, list] of lists.entries()) {
    const c = coverPaths(list.root, list.paths, each[i]!, list.literal ?? []);
    out.paths.push(...c.paths);
    out.folded.push(...c.folded);
  }
  return out;
}

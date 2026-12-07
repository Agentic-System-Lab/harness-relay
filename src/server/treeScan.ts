import { readdirSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';

/*
 * Every walk of a folder whose result protects something goes through here: a project's files whose names
 * say they hold secrets (`secretScan()`, which the runs may not read), the team's protected paths as names
 * (`scanGuard()`, which they may not write), and the `.env` files whose values are blanked (`knownSecrets()`).
 * A walk reads every folder it may, or names each folder it did not read, so that the folder is protected
 * whole: it never leaves one out without saying so (`bend/projects.bend`, `scan_protects`).
 */

/**
 * How much one walk reads at most: entries, and milliseconds; past either, the folders it has not read are
 * named as unread. `width`: how many folders it reads at once (one at a time, a project of 186,000 entries
 * took 4.5 s; sixteen at once, 0.6 s, the event loop never held more than a few milliseconds).
 */
export const TREE_SCAN_LIMITS = { entries: 1_000_000, ms: 30_000, width: 16 } as const;

/**
 * How many paths one folder's walk is protected as at most (`coverPaths()`): past it, the folders holding the
 * deepest are protected whole. A project of 186,000 entries named 821 files whose names say they hold secrets.
 */
export const PROTECTED_PATHS_MAX = 2_000;

let limits: { entries: number; ms: number; width: number } = { ...TREE_SCAN_LIMITS };

/** For tests: other limits, or (none) the usual ones again. */
export function setTreeScanLimits(next?: Partial<typeof limits>): void {
  limits = { ...TREE_SCAN_LIMITS, ...next };
}

/** What a walk does with an entry it read: names it (and does not go into it), reads it as a folder, or passes it by. */
export type ScanJudgement = 'name' | 'enter' | 'pass';

/** How a walk judges an entry: its `Dirent` (a link is never a folder) and its absolute path. */
export type ScanJudge = (entry: Dirent, path: string) => ScanJudgement;

export interface TreeScan {
  /** The entries judged `name`, as absolute paths. */
  named: string[];
  /** The folders it did not read: past its limits, or one it could not read for a reason other than its being gone. */
  unread: string[];
}

/** A folder that went, or became something else, while the walk ran: nothing of it is there to protect. */
const gone = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException)?.code ?? '');

/** One walk's state, which both ways of reading share. */
class Walk {
  readonly named: string[] = [];
  readonly unread: string[] = [];
  /** Folders to read, the last first (depth first: the folders it leaves unread are few, and whole). */
  readonly stack: string[];
  private seen = 0;
  private readonly until = Date.now() + limits.ms;

  constructor(
    root: string,
    private readonly judge: ScanJudge,
  ) {
    this.stack = [root];
  }

  /** Whether it may read another folder: else every folder left is named unread. */
  mayRead(): boolean {
    if (this.seen < limits.entries && Date.now() <= this.until) return true;
    this.unread.push(...this.stack.splice(0));
    return false;
  }

  read(dir: string, entries: Dirent[]): void {
    this.seen += entries.length;
    for (const e of entries) {
      const path = `${dir}${dir.endsWith(sep) ? '' : sep}${e.name}`;
      const j = this.judge(e, path);
      if (j === 'name') this.named.push(path);
      else if (j === 'enter') this.stack.push(path);
    }
  }

  failed(dir: string, err: unknown): void {
    if (!gone(err)) this.unread.push(dir);
  }

  result(): TreeScan {
    return { named: this.named, unread: this.unread };
  }
}

/**
 * Walks `root` without holding the event loop: `width` folders read at once, each folder's entries judged as
 * it comes. Never follows a link. `root` gone: nothing named, nothing unread.
 */
export async function scanTree(root: string, judge: ScanJudge): Promise<TreeScan> {
  const walk = new Walk(root, judge);
  let active = 0;
  await new Promise<void>((done) => {
    const pump = () => {
      while (active < limits.width && walk.stack.length && walk.mayRead()) {
        const dir = walk.stack.pop()!;
        active++;
        readdir(dir, { withFileTypes: true })
          .then(
            (entries) => walk.read(dir, entries),
            (err: unknown) => walk.failed(dir, err),
          )
          .finally(() => {
            active--;
            pump();
          });
      }
      if (!active && !walk.stack.length) done();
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

/** `path` is `dir` or inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** How many folders below `root` a path is (`root` itself: 0). */
function depthIn(root: string, path: string): number {
  const rel = relative(root, path);
  return rel ? rel.split(sep).length : 0;
}

/**
 * The paths to protect for what walks of `root` found (what they named, and the folders they did not read),
 * as every sandbox and CLI rule takes them: one with `*`, `?`, `[` or `]`, which they would read as a pattern,
 * as its nearest folder within `root` whose path has none (itself, when none has: a run then refuses to start,
 * `patternPath()`, as it always did), but those in `literal`, kept as they are for rules that tell a name from a
 * pattern themselves; none inside another listed; and at most `max`, the deepest taken as their folders until they
 * fit (`root` itself, at worst). What it gives always covers every path it was given.
 */
export function coverPaths(root: string, paths: readonly string[], max: number, literal: readonly string[] = []): string[] {
  const inRoot = (p: string) => {
    const rel = relative(root, p);
    return !rel.startsWith('..') && !isAbsolute(rel);
  };
  const asIs = new Set(literal);
  const plain = (p: string): string => {
    if (!patterned(p) || !inRoot(p) || asIs.has(p)) return p;
    for (let up = dirname(p); inRoot(up); up = dirname(up)) {
      if (!patterned(up)) return up;
      if (up === dirname(up)) break;
    }
    return p;
  };
  const tidy = (list: Iterable<string>): string[] => {
    const kept = new Set<string>();
    for (const p of [...new Set(list)].sort((a, b) => a.length - b.length)) {
      let covered = false;
      for (let up = p; ; up = dirname(up)) {
        if (kept.has(up)) {
          covered = true;
          break;
        }
        if (up === dirname(up)) break;
      }
      if (!covered) kept.add(p);
    }
    return [...kept];
  };
  let out = tidy(paths.map(plain));
  while (out.length > max) {
    const deepest = out.reduce((most, p) => Math.max(most, inRoot(p) ? depthIn(root, p) : 0), 0);
    if (deepest === 0) break;
    out = tidy(out.map((p) => (inRoot(p) && depthIn(root, p) === deepest ? plain(dirname(p)) : p)));
  }
  return out;
}

/** Whether `path` is one of `paths` or inside one: what `coverPaths()` gives covers it. */
export function coveredBy(paths: readonly string[], path: string): boolean {
  return paths.some((p) => within(path, p));
}

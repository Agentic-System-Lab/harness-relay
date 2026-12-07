import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { CheckList } from '../shared/types';
import { compilePattern, hasTextSet, isProtected, protectedPatterns, type CompiledPattern } from '../shared/checks';
import { coverPaths, PROTECTED_PATHS_MAX, scanTree, scanTreeSync, type ScanJudge, type TreeScan } from './treeScan';

/**
 * The team checks' protected paths, for a CLI to refuse writing them before it happens (each adapter in
 * its own way: `docs/sandboxing.md`, "The team's protected paths"). Reads stay allowed; what no CLI
 * refuses is still found once the team has answered (`src/server/checks.ts`).
 */
export interface WriteGuard {
  /**
   * The run's working directories (in parallel mode the member's worktrees): each as it was given and as
   * its real path, when they differ (a CLI's rules may match either spelling).
   */
  dirs: string[];
  /** The protected paths, tidied (`tidyPattern`): gitignore-like, relative to each working directory. */
  patterns: string[];
  /**
   * What they match in the working directories when the turn starts, and the folders the walk did not read
   * (protected whole), as `coverPaths()` gives them: worked out for the turn without holding the event loop
   * (`scanGuard()`), else by `guardedNow()` itself.
   */
  named?: readonly string[];
  /** The folders that walk did not read, for the user to be told. */
  unread?: readonly string[];
}

/**
 * A run's guard: undefined when the list protects nothing, and on native Windows, where none of the
 * CLIs' rules was tried (and a long list could pass the command line's length there).
 */
export function writeGuard(
  list: CheckList | undefined,
  dirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): WriteGuard | undefined {
  if (platform === 'win32') return undefined;
  // Tidied (`./a` is `a`), as every translation reads them.
  const patterns = [...new Set(protectedPatterns(list).flatMap((p) => compilePattern(p)?.source ?? []))];
  if (!patterns.length || !dirs.length) return undefined;
  return { dirs: [...new Set(dirs.flatMap((d) => [d, realPath(d)]))], patterns };
}

/** The real path of one that may not exist yet: its deepest existing folder resolved, the rest as given. */
export function realPath(path: string): string {
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest.push(basename(at));
      at = up;
    }
  }
}

/** A path relative to `dir`, `/`-separated, or undefined outside it (here so adapters need not load the checks' modules). */
function relativeInside(dir: string, path: string): string | undefined {
  const rel = relative(dir, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel.split(sep).join('/');
}

const compiled = (g: WriteGuard): CompiledPattern[] => g.patterns.flatMap((p) => compilePattern(p) ?? []);

/** The patterns a glob may carry: not one with a set read as text (`[user-id]`), which a glob would read as a set. */
const globbable = (g: WriteGuard): CompiledPattern[] => compiled(g).filter((p) => !hasTextSet(p.source));

/** The working directories as real paths, each once. */
const realDirs = (g: WriteGuard): string[] => [...new Set(g.dirs.map(realPath))];

/** Whether writing `path` (absolute) is writing one of the guard's protected paths, in any of its folders. */
export function isGuarded(g: WriteGuard | undefined, path: string): boolean {
  if (!g) return false;
  const real = realPath(path);
  const patterns = compiled(g);
  const matches = (dir: string, candidate: string) => {
    const rel = relativeInside(dir, candidate);
    return rel !== undefined && isProtected(rel, patterns);
  };
  // A rule may match the link's own name or the file it leads to.
  return g.dirs.some((dir) => matches(dir, path)) || realDirs(g).some((dir) => matches(dir, real));
}

/**
 * The guard as absolute globs (`/`-separated, `**` for any number of folders), for a CLI whose rules
 * take them: a pattern with a `/` anchored at each working directory, one without at any depth (also at
 * the top, for a matcher whose `**` needs a folder), and everything under each match. A pattern with a
 * set read as text is left to `guardedNow()` and the checks after the team has answered.
 */
export function guardGlobs(g: WriteGuard): string[] {
  const out = new Set<string>();
  for (const dir of g.dirs) {
    const base = dir.split('\\').join('/').replace(/\/+$/, '');
    for (const p of globbable(g)) {
      const body = p.source.replace(/^\/+/, '').replace(/\/+$/, '');
      const anchored = p.source.startsWith('/') || body.includes('/');
      const tops = anchored ? [`${base}/${body}`] : [`${base}/${body}`, `${base}/**/${body}`];
      for (const t of tops) {
        out.add(t);
        if (!t.endsWith('/**')) out.add(`${t}/**`);
      }
    }
  }
  return [...out];
}

/**
 * Folders never looked in for what a guard matches today: git's own, and installed dependencies and
 * build caches (what the team writes there is still found once it has answered).
 */
const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.tox', 'target', '.next', '.gradle']);

/** How a working directory is walked for what the guard matches: a match named (a folder whole, if it is there), every other folder read but `SKIP`'s. */
function judgeGuard(root: string, patterns: CompiledPattern[]): ScanJudge {
  // Every path the walk gives starts with `root` and a separator: cut, not `relative()`, for each of its entries.
  const prefix = root.endsWith(sep) ? root : root + sep;
  const slash = sep !== '/';
  return (e, path) => {
    if (!path.startsWith(prefix)) return 'pass';
    const rel = slash ? path.slice(prefix.length).split(sep).join('/') : path.slice(prefix.length);
    if (isProtected(rel, patterns)) return exists(path) ? 'name' : 'pass';
    return e.isDirectory() && !SKIP.has(e.name) ? 'enter' : 'pass';
  };
}

function guardPaths(g: WriteGuard, scans: { root: string; scan: TreeScan }[]): WriteGuard {
  return {
    ...g,
    // A match whose path a rule would read as a pattern stays as it is: each CLI's rules leave it to the pattern's own
    // glob, as before; never its folder whole, which the team works in. A folder not read is protected whole.
    named: scans.flatMap(({ root, scan }) => coverPaths(root, [...scan.named, ...scan.unread], PROTECTED_PATHS_MAX, scan.named)),
    unread: scans.flatMap(({ scan }) => scan.unread),
  };
}

/**
 * The guard with what it matches in its working directories now (`named`), as absolute real paths (a matching
 * folder, not what is under it), for a CLI whose rules take only literal paths: a path made after this (a new
 * `x.pem`) is not among them, nor a link that leads nowhere (a sandbox would put a stand-in at its target).
 * Every folder read but `SKIP`'s, at any depth, or protected whole when the walk could not read it (`unread`);
 * without holding the event loop. Once for a turn.
 */
export async function scanGuard(g: WriteGuard): Promise<WriteGuard> {
  const patterns = compiled(g);
  const scans = await Promise.all(realDirs(g).map(async (root) => ({ root, scan: await scanTree(root, judgeGuard(root, patterns)) })));
  return guardPaths(g, scans);
}

/** What `guardedNow()` worked out itself for a guard `scanGuard()` had not: a turn asks for it more than once. */
const found = new WeakMap<WriteGuard, string[]>();

/**
 * What the guard matches now (`scanGuard()`'s `named`): as the turn worked it out, or, for a guard it did not
 * (scripts, tests), worked out here once, holding the event loop while it reads.
 */
export function guardedNow(g: WriteGuard): string[] {
  if (g.named) return [...g.named];
  const known = found.get(g);
  if (known) return known;
  const patterns = compiled(g);
  const out = [
    ...(guardPaths(
      g,
      realDirs(g).map((root) => ({ root, scan: scanTreeSync(root, judgeGuard(root, patterns)) })),
    ).named ?? []),
  ];
  found.set(g, out);
  return out;
}

/** Whether a path is there, following a link (one that leads nowhere is not). */
function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The longest regular expression sandbox-runtime may make of a glob: Seatbelt refuses a string over
 * about 1000 bytes (and the sandbox would not start).
 */
const MAX_SANDBOX_REGEX = 900;

/**
 * About how long sandbox-runtime's deny regex for a glob is (`denyGlobRegex`): a globstar and its slash
 * as six characters, a globstar alone as two, a star as five, `?` as four, a character a regex reads as
 * syntax escaped (two), and eight around it. Counted high, never low.
 */
export function sandboxRegexLength(glob: string): number {
  let n = 8;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      n += glob[i + 2] === '/' ? 6 : 2;
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') n += 5;
    else if (c === '?') n += 4;
    else n += /[.+^${}()|[\]\\-]/.test(c) ? 2 : 1;
  }
  return n;
}

/**
 * The guard as sandbox-runtime's `denyWrite` globs, for macOS only (on Linux it skips them, and Harness
 * Relay's sandbox host refuses to start with one): each working directory's own `[`, `*` and `?` as a
 * set of one, `**` inside a name as `*` (sandbox-runtime would cross folders), the path itself and what
 * is under it, at the top and, for a pattern without a `/`, in any folder below. A pattern with a negated
 * set (`[!x]`), which it cannot read, or a set read as text, and a glob whose regex would be too long for
 * Seatbelt, are left to `guardedNow()`.
 */
export function sandboxGuardGlobs(g: WriteGuard): string[] {
  const out = new Set<string>();
  for (const dir of g.dirs) {
    const base = dir.replace(/[[*?]/g, (c) => `[${c}]`).replace(/\/+$/, '');
    for (const p of globbable(g)) {
      const trimmed = p.source.replace(/^\/+/, '').replace(/\/+$/, '');
      if (/\[[!^]/.test(trimmed)) continue;
      const body = trimmed
        .split('/')
        .map((n) => (n === '**' ? n : n.replace(/\*{2,}/g, '*')))
        .join('/');
      const anchored = p.source.startsWith('/') || trimmed.includes('/');
      for (const top of anchored ? [`${base}/${body}`] : [`${base}/${body}`, `${base}/**/${body}`]) {
        for (const glob of [top, `${top}/**`]) if (sandboxRegexLength(glob) <= MAX_SANDBOX_REGEX) out.add(glob);
      }
    }
  }
  return [...out];
}

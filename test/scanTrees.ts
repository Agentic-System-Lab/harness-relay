/**
 * Random trees for the walks that protect something (`src/server/treeScan.ts`), checked entry by entry against a
 * rule of what each entry should be: protected or not, as the folder holding it was read or not, it matches or not,
 * and it is inside a folder the turn tells the user is kept whole. `test/treeScan.test.ts` gives the rule as
 * TypeScript (on every system CI runs), `test/bend-verify.test.ts` as the Bend model's `scan_protects`.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { expect } from 'vitest';
import { secretFile, secretScan, secretScanPaths } from '../src/server/projectFolders';
import { costOf, coverAll, insideAny, protectedPathsMax, setTreeScanLimits, unseen, within, type TreeScan } from '../src/server/treeScan';
import { scanGuard, writeGuard } from '../src/server/writeGuard';
import { compilePattern, isProtected } from '../src/shared/checks';

export type Reach = 'ReadFolder' | 'UnreadFolder';

/** Whether an entry should be protected: as its folder was walked, whether it matches, whether it is in a folder told kept whole. */
export type Protects = (reach: Reach, matches: boolean, covered: boolean) => boolean;

/** What the comparisons covered, so that a tree can never be too plain to tell a cut or overreaching walk from a right one. */
export interface Seen {
  readMatch: number;
  unreadMatch: number;
  readPlain: number;
  deepMatch: number;
  /** A plain file kept from a run because a folder holding it was taken whole, which the user is told of. */
  foldedPlain: number;
  /** A `.env` inside a folder named for secrets, whose values are still read. */
  envInSecrets: number;
  /** A guard's match past how many a sandbox is told, left to the patterns and the checks. */
  guardLeft: number;
}

/** mulberry32: a generator whose every bit varies (an LCG past 2^53 loses its low bits in a double). */
export function randomFrom(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (s + 0x6d2b79f5) | 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return Math.floor((((r ^ (r >>> 14)) >>> 0) / 4294967296) * n);
  };
}

const DIR_NAMES = ['src', 'app', 'lib', '.hidden', 'node_modules', '.git', 'deep', 'x', '[id]', 'secrets'];
const FILE_NAMES = ['.env', '.env.local', '.env.example', 'server.pem', 'api-key.ts', 'notes.md', 'index.ts', 'id_rsa', 'a.ts', 'b.md'];
const GUARD_RULES = ['.env', '*.pem', 'api-key.ts'];
const SKIP = /(^|\/)(\.git|node_modules)(\/|$)/i;

/**
 * Walks `trees` random trees (a folder it cannot read in about one in three, where it can lock one) with random
 * limits and budgets, through the secret walk (`secretScan()`, `coverAll()`, `unseen()`, as `projectDenials()` does
 * for one folder) and the guard's (`scanGuard()`), and checks each entry against `protects`.
 */
export async function checkRandomScans(protects: Protects, o: { seed: number; trees: number }): Promise<Seen> {
  const rand = randomFrom(o.seed);
  const guardPatterns = GUARD_RULES.map((r) => compilePattern(r)!);
  const lockable = process.platform !== 'win32' && process.getuid?.() !== 0;
  const seen: Seen = { readMatch: 0, unreadMatch: 0, readPlain: 0, deepMatch: 0, foldedPlain: 0, envInSecrets: 0, guardLeft: 0 };
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'relay-scan-trees-')));
  try {
    for (let tree = 0; tree < o.trees; tree++) {
      // Now and then a project's folder whose own path a rule would read as a pattern.
      const patternedRoot = rand(4) === 0;
      const root = join(top, patternedRoot ? `t[${tree}]` : `t${tree}`);
      const entries: { path: string; dir: boolean }[] = [];
      const grow = (dir: string, depth: number) => {
        mkdirSync(dir, { recursive: true });
        for (let i = rand(5); i > 0; i--) {
          const name = FILE_NAMES[rand(FILE_NAMES.length)]!;
          writeFileSync(join(dir, name), 'X=1\n');
          entries.push({ path: join(dir, name), dir: false });
        }
        if (depth < 9)
          for (let i = depth < 3 ? 1 + rand(3) : rand(3); i > 0; i--) {
            const sub = join(dir, DIR_NAMES[rand(DIR_NAMES.length)]!);
            entries.push({ path: sub, dir: true });
            grow(sub, depth + 1);
          }
      };
      grow(root, 0);
      const unique = [...new Map(entries.map((e) => [e.path, e])).values()];
      // A folder it cannot read, now and then: protected whole, never passed over.
      const locked = lockable && rand(3) === 0 ? unique.find((e) => e.dir && !SKIP.test(e.path)) : undefined;
      if (locked) chmodSync(locked.path, 0o000);
      try {
        for (const entriesLimit of [Infinity, 1, 2, 5, 12, 40]) {
          const budget = [undefined, 3, 10][rand(3)];
          const nodes = [undefined, 6, 25][rand(3)];
          const bytes = [undefined, 300, 1_200][rand(3)];
          // Covered for a sandbox that takes every path as a name (Harness Relay's own) or for one whose rules read
          // patterns, as `projectDenials()` does by the member's CLI.
          const names = rand(2) === 0;
          const both =
            budget || nodes || bytes ? { paths: budget ?? 1_500, nodes: nodes ?? Infinity, bytes: bytes ?? Infinity } : undefined;
          setTreeScanLimits({
            ...(Number.isFinite(entriesLimit) ? { entries: entriesLimit } : {}),
            ...(both ? { paths: { secrets: both, guard: both } } : {}),
          });
          const max = protectedPathsMax();
          const scan = await secretScan(root);
          const cover = await coverAll([{ root, paths: secretScanPaths(scan), names }], max.secrets);
          const whole = unseen([scan], cover);
          // The guard's own walks, as they went: what it read is told by them, never by what it protects.
          let guardScans: TreeScan[] = [];
          const guard = await scanGuard(writeGuard({ protectedPaths: GUARD_RULES }, [root], 'darwin')!, (scans) => (guardScans = scans));
          expect(guardScans.length).toBe(1);
          setTreeScanLimits();
          // Within what a run's sandbox is told, paths, nodes and bytes, whatever the folder's own path.
          expect(costOf(root, cover.paths)).toSatisfy((c: typeof max.secrets) => within(c, max.secrets));
          expect(costOf(root, guard.named!)).toSatisfy((c: typeof max.guard) => within(c, max.guard));
          // No path a rule would read as a pattern for a CLI whose rules read them (but in a folder whose own path
          // is one, which such a run refuses: `patternPath()`).
          if (!names && !patternedRoot) expect(cover.paths.filter((p) => /[*?[\]]/.test(p))).toEqual([]);
          // What the user is told of is what is kept whole, and why.
          if (whole.paths.length) expect(whole.large || whole.unreadable || whole.folded).toBe(true);
          if (guard.whole!.paths.length) expect(guard.whole!.large || guard.whole!.unreadable).toBe(true);
          const cases = [
            {
              name: 'secrets',
              paths: new Set(cover.paths),
              notRead: new Set([...scan.unread, ...scan.unreadable]),
              told: new Set(whole.paths),
              matches: (rel: string, name: string) => secretFile(name),
              left: 0,
            },
            {
              name: 'guard',
              paths: new Set(guard.named),
              notRead: new Set(guardScans.flatMap((g) => [...g.unread, ...g.unreadable])),
              told: new Set(guard.whole!.paths),
              matches: (rel: string) => isProtected(rel, guardPatterns),
              left: guard.left ?? 0,
            },
          ];
          for (const c of cases) {
            // A walk past no limit reads every folder it can (`folder_reach`): the one locked alone is not read.
            if (!Number.isFinite(entriesLimit) && c.name === 'secrets') {
              const lockedWalked = locked && !SKIP.test(relative(root, locked.path).split(sep).join('/'));
              expect(scan.unread).toEqual([]);
              expect(scan.unreadable).toEqual(lockedWalked ? [locked.path] : []);
            }
            // The folder it cannot read is never passed over: it, or a folder holding it, is named not read (but
            // inside a folder no walk goes into, or, for the guard, a match it names whole and never goes into).
            if (locked && !SKIP.test(relative(root, locked.path).split(sep).join('/'))) {
              let named = false;
              if (c.name === 'guard')
                for (let up = dirname(locked.path); up.length > root.length; up = dirname(up))
                  if (c.paths.has(up) && c.matches(relative(root, up).split(sep).join('/'), basename(up))) named = true;
              if (!named) expect(insideAny(c.notRead, locked.path), `${c.name}: ${locked.path} passed over`).toBe(true);
            }
            let unprotectedMatches = 0;
            for (const e of unique) {
              const rel = relative(root, e.path).split(sep).join('/');
              // Folders no walk looks in (git's own, installed packages) are other protections' to keep.
              if (SKIP.test(rel.split('/').slice(0, -1).join('/')) || (e.dir && SKIP.test(rel))) continue;
              const matches = c.matches(rel, basename(e.path));
              // Under a folder a match named (not one it did not read), everything is protected with it.
              let up = dirname(e.path);
              let underMatch = false;
              for (; up.length > root.length; up = dirname(up))
                if (c.paths.has(up) && !c.notRead.has(up) && c.matches(relative(root, up).split(sep).join('/'), basename(up)))
                  underMatch = true;
              if (underMatch) continue;
              // A file is as the folder holding it was walked; a folder as itself was (one not read is listed whole).
              const reach: Reach = insideAny(c.notRead, e.dir ? e.path : dirname(e.path)) ? 'UnreadFolder' : 'ReadFolder';
              const covered = insideAny(c.told, e.path);
              const protectedNow = insideAny(c.paths, e.path);
              // A guard's match past what a sandbox is told: left to the patterns and the checks, and counted.
              if (c.name === 'guard' && matches && reach === 'ReadFolder' && !protectedNow && c.left > 0) {
                unprotectedMatches++;
                seen.guardLeft++;
                continue;
              }
              if (reach === 'ReadFolder') {
                if (matches) seen.readMatch++;
                else if (covered) seen.foldedPlain++;
                else seen.readPlain++;
              } else if (matches) seen.unreadMatch++;
              if (matches && rel.split('/').length > 5) seen.deepMatch++;
              expect(protectedNow, `${c.name}: ${rel} (${reach}, limit ${entriesLimit}, budget ${budget})`).toBe(
                protects(reach, matches, covered),
              );
            }
            expect(unprotectedMatches).toBeLessThanOrEqual(c.left);
          }
          // Every `.env` of a folder read, in a folder named for secrets too, is read for its values; a template never.
          const envs = new Set(scan.envFiles);
          for (const e of unique) {
            const rel = relative(root, e.path).split(sep).join('/');
            if (e.dir || SKIP.test(rel) || !/^\.env(\.local)?$/.test(basename(e.path))) continue;
            if (insideAny(new Set([...scan.unread, ...scan.unreadable]), dirname(e.path))) continue;
            if (locked && e.path.startsWith(locked.path + sep)) continue;
            expect(envs.has(e.path), rel).toBe(true);
            if (/(^|\/)secrets\//.test(rel)) seen.envInSecrets++;
          }
          expect(scan.envFiles.some((f) => basename(f) === '.env.example')).toBe(false);
        }
      } finally {
        if (locked) chmodSync(locked.path, 0o700);
      }
    }
  } finally {
    setTreeScanLimits();
    rmSync(top, { recursive: true, force: true });
  }
  return seen;
}

/**
 * The walk every protection that lists a folder goes through (`src/server/treeScan.ts`): every folder read at any
 * depth, never through a link, without holding the event loop; past its limits, or where it cannot read, the folders
 * it did not read named so they are protected whole, never left out; and the paths a sandbox takes for its result.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coverAll, coverPaths, coveredBy, scanTree, scanTreeSync, setTreeScanLimits, unseen, type ScanJudge } from '../src/server/treeScan';
import { checkRandomScans, randomFrom } from './scanTrees';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-scan-')));
});
afterEach(() => {
  setTreeScanLimits();
  rmSync(dir, { recursive: true, force: true });
});

/** Names `.env`, reads every other folder but `.git`. */
const judge: ScanJudge = (e) => (e.name === '.env' ? 'name' : e.isDirectory() && e.name !== '.git' ? 'enter' : 'pass');

const sorted = (list: string[]) => [...list].sort();

describe('a walk of a folder', () => {
  it('reads every folder at any depth, never through a link, and both ways of reading agree', async () => {
    const deep = join(dir, ...Array.from({ length: 16 }, (_, i) => `d${i}`));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, '.env'), 'x');
    writeFileSync(join(dir, '.env'), 'x');
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', '.env'), 'x');
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'relay-scan-out-')));
    try {
      writeFileSync(join(outside, '.env'), 'x');
      let linked = true;
      try {
        symlinkSync(outside, join(dir, 'linked'), 'dir');
      } catch {
        linked = false; // No links here (Windows without the right).
      }
      const scan = await scanTree(dir, judge);
      expect(sorted(scan.named)).toEqual(sorted([join(dir, '.env'), join(deep, '.env')]));
      expect(scan.unread).toEqual([]);
      expect(scan.unreadable).toEqual([]);
      expect(sorted(scanTreeSync(dir, judge).named)).toEqual(sorted(scan.named));
      if (linked) expect(scan.named.some((p) => p.startsWith(join(dir, 'linked')))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('names what it did not read once past its limits, so that everything is either read or under a folder named', async () => {
    for (let i = 0; i < 6; i++) {
      mkdirSync(join(dir, `f${i}`, 'inner'), { recursive: true });
      writeFileSync(join(dir, `f${i}`, 'inner', '.env'), 'x');
    }
    for (const entries of [1, 3, 7, 12]) {
      setTreeScanLimits({ entries });
      for (const scan of [await scanTree(dir, judge), scanTreeSync(dir, judge)]) {
        expect(scan.unread.length).toBeGreaterThan(0);
        // No `.env` left out: named, or in a folder named unread.
        for (let i = 0; i < 6; i++) {
          const env = join(dir, `f${i}`, 'inner', '.env');
          expect(scan.named.includes(env) || coveredBy(scan.unread, env)).toBe(true);
        }
      }
    }
    // Out of time before it began: the folder itself, unread.
    setTreeScanLimits({ ms: -1 });
    expect(await scanTree(dir, judge)).toEqual({ named: [], unread: [dir], unreadable: [] });
  });

  it('ends by its time limit when a read never comes back, naming what it had not finished', async () => {
    mkdirSync(join(dir, 'hangs'));
    mkdirSync(join(dir, 'fine', 'deeper'), { recursive: true });
    writeFileSync(join(dir, 'fine', 'deeper', '.env'), 'x');
    setTreeScanLimits({ ms: 300 });
    const { readdir } = await import('node:fs/promises');
    const started = Date.now();
    // A mount that hangs: its read never settles.
    const scan = await scanTree(dir, judge, (d) =>
      d === join(dir, 'hangs') ? new Promise(() => {}) : readdir(d, { withFileTypes: true }),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(scan.unread).toEqual([join(dir, 'hangs')]);
    expect(scan.named).toEqual([join(dir, 'fine', 'deeper', '.env')]);
  });

  it('names a folder it is told to name and goes into it too, for what it holds', async () => {
    mkdirSync(join(dir, 'secrets', 'inner'), { recursive: true });
    writeFileSync(join(dir, 'secrets', 'inner', '.env'), 'x');
    const both: ScanJudge = (e, path) => (e.name === 'secrets' ? 'name-enter' : judge(e, path));
    for (const scan of [await scanTree(dir, both), scanTreeSync(dir, both)])
      expect(sorted(scan.named)).toEqual(sorted([join(dir, 'secrets'), join(dir, 'secrets', 'inner', '.env')]));
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names a folder it could not read, and passes over one that went while it walked',
    async () => {
      mkdirSync(join(dir, 'locked'));
      writeFileSync(join(dir, 'locked', '.env'), 'x');
      chmodSync(join(dir, 'locked'), 0o000);
      mkdirSync(join(dir, 'going'));
      try {
        const scan = await scanTree(dir, (e, path) => {
          if (e.name === 'going') rmSync(path, { recursive: true, force: true });
          return judge(e, path);
        });
        expect(scan.unreadable).toEqual([join(dir, 'locked')]);
        expect(scan.unread).toEqual([]);
      } finally {
        chmodSync(join(dir, 'locked'), 0o700);
      }
    },
  );

  it('lets the event loop run while it reads, and while it covers what it found', async () => {
    for (let i = 0; i < 40; i++) mkdirSync(join(dir, `f${i}`, 'a', 'b'), { recursive: true });
    expect((await longestHold(() => scanTree(dir, judge))).ticks).toBeGreaterThan(40);
    // Covering a great many paths (a broad protected path in a large project) gives the event loop a turn too: it
    // never holds it for long, where covering them at once would hold it for all of it.
    const root = join(dir, 'proj');
    const many = Array.from({ length: 150_000 }, (_, i) => join(root, `p${i % 300}`, `s${i % 7}`, `f${i}.env`));
    // Measured warm, as a server covers turn after turn (a first, cold run is several times slower).
    coverPaths(root, many, 400);
    const started = performance.now();
    coverPaths(root, many, 400);
    const atOnce = performance.now() - started;
    const { hold } = await longestHold(() => coverAll([{ root, paths: many }], 400));
    expect(hold, `held ${hold.toFixed(1)} ms of ${atOnce.toFixed(1)} ms at once`).toBeLessThan(Math.max(atOnce / 4, 15));
  }, 60_000);
});

describe('the paths a walk is protected as', () => {
  const root = join(sep === '/' ? '/p' : 'C:\\p', 'proj');
  const at = (...parts: string[]) => join(root, ...parts);

  it('takes a path a rule would read as a pattern as its nearest plain folder, and keeps one that has none', () => {
    const cover = coverPaths(root, [at('app', '[id]', 'api-key.ts'), at('a', '.env')], 100);
    expect(sorted(cover.paths)).toEqual(sorted([at('app'), at('a', '.env')]));
    // The folder taken whole in its place is told of.
    expect(cover.folded).toEqual([at('app')]);
    expect(coverPaths(root, [at('app', '[id]', 'x', '*', '.env')], 100).paths).toEqual([at('app')]);
    const patterned = join(sep === '/' ? '/p' : 'C:\\p', '[proj]');
    expect(coverPaths(patterned, [join(patterned, 'a', '.env'), join(patterned, '[x]', '.env')], 100).paths).toEqual(
      expect.arrayContaining([join(patterned, 'a', '.env'), join(patterned, '[x]', '.env')]),
    );
  });

  it('keeps a path it is told is a name as it is, a folder it was not told so as its nearest plain folder', () => {
    const named = at('app', '[id]', 'x.pem');
    expect(sorted(coverPaths(root, [named, at('pages', '[slug]')], 100, [named]).paths)).toEqual(sorted([named, at('pages')]));
  });

  it('lists none inside another, and past the most it may, takes whole the folders holding the most, only as many as it must', () => {
    expect(coverPaths(root, [at('a'), at('a', 'b', '.env'), at('a', '.env')], 100)).toEqual({ paths: [at('a')], folded: [] });
    const many = Array.from({ length: 30 }, (_, i) => at('x', `y${i % 3}`, `z${i}`, '.env'));
    const few = coverPaths(root, [...many, at('top.pem')], 5);
    expect(few.paths.length).toBeLessThanOrEqual(5);
    expect(few.paths).toContain(at('top.pem'));
    for (const p of many) expect(coveredBy(few.paths, p)).toBe(true);
    expect(coverPaths(root, many, 1).paths).toEqual([at('x')]);
    // A monorepo's 2,700 files in 90 folders of 30, and 40 more each alone: past 800, only the most crowded folders go
    // whole, as few as it takes, never every folder at once (2,700 into 30 would keep the team from all of them).
    const packed = Array.from({ length: 2_700 }, (_, i) => at('packages', `p${i % 90}`, 'src', `k${i}.key`));
    const alone = Array.from({ length: 40 }, (_, i) => at('apps', `a${i}`, 'deep', `.env`));
    const fit = coverPaths(root, [...packed, ...alone], 800);
    expect(fit.paths.length).toBeLessThanOrEqual(800);
    expect(fit.paths.length).toBeGreaterThan(760);
    for (const p of alone) expect(fit.paths).toContain(p);
    expect(fit.folded.length).toBe(Math.ceil((2_740 - 800) / 29));
    for (const f of fit.folded) expect(f).toMatch(/[\\/]packages[\\/]p\d+[\\/]src$/);
    for (const p of packed) expect(coveredBy(fit.paths, p)).toBe(true);
  });

  it('always covers every path it was given, whatever the most it may list, and tells every folder it took whole', () => {
    const rand = randomFrom(7);
    const names = ['a', 'b', '[c]', 'd*', '.env', 'e'];
    for (let round = 0; round < 300; round++) {
      const paths = Array.from({ length: 1 + rand(40) }, () =>
        at(...Array.from({ length: 1 + rand(6) }, () => names[rand(names.length)]!)),
      );
      const max = 1 + rand(20);
      const out = coverPaths(root, paths, max);
      for (const p of paths) expect(coveredBy(out.paths, p)).toBe(true);
      expect(out.paths.some((p) => /[*?[\]]/.test(p))).toBe(false);
      expect(out.paths.length).toBeLessThanOrEqual(max);
      // Every path it gives was given as it is, or is a folder taken whole that it tells of.
      const given = new Set(paths);
      for (const p of out.paths) expect(given.has(p) !== out.folded.includes(p)).toBe(true);
    }
  });

  it('shares one budget among folders, and tells what it keeps whole and why', async () => {
    const other = join(sep === '/' ? '/p' : 'C:\\p', 'old');
    const lists = [
      { root, paths: Array.from({ length: 30 }, (_, i) => at(`d${i % 3}`, `${i}.pem`)) },
      { root: other, paths: Array.from({ length: 10 }, (_, i) => join(other, `e${i}`, '.env')) },
    ];
    const cover = await coverAll(lists, 12);
    expect(cover.paths.length).toBeLessThanOrEqual(12);
    for (const l of lists) for (const p of l.paths) expect(coveredBy(cover.paths, p)).toBe(true);
    const scans = [{ named: lists[0]!.paths.slice(1), unread: [at('d0')], unreadable: [] }];
    const told = unseen(scans, await coverAll([{ root, paths: [...scans[0]!.named, at('d0')] }], 3));
    expect(told.large).toBe(true);
    expect(told.unreadable).toBe(false);
    expect(told.folded).toBe(true);
    expect(sorted(told.paths)).toEqual([at('d0'), at('d1'), at('d2')]);
    expect(unseen(scans, await coverAll([{ root, paths: [...scans[0]!.named, at('d0')] }], 100))).toEqual({
      paths: [at('d0')],
      large: true,
      unreadable: false,
      folded: false,
    });
  });
});

describe('the walks that protect something, on random trees', () => {
  it('protect each match in a folder read, and every folder not read whole, and nothing else but the folders the user is told of', async () => {
    const seen = await checkRandomScans((reach, matches, covered) => reach === 'UnreadFolder' || matches || covered, {
      seed: 20261208,
      trees: 24,
    });
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
    expect(Math.min(seen.readMatch, seen.unreadMatch, seen.readPlain, seen.deepMatch), JSON.stringify(seen)).toBeGreaterThan(20);
  }, 120_000);
});

/** The longest the event loop was held while `work` ran (between two turns it was given), and how many turns it had. */
async function longestHold(work: () => Promise<unknown>): Promise<{ hold: number; ticks: number }> {
  let hold = 0;
  let ticks = 0;
  let last = performance.now();
  let done = false;
  const tick = () => {
    const now = performance.now();
    hold = Math.max(hold, now - last);
    last = now;
    ticks++;
    if (!done) setImmediate(tick);
  };
  setImmediate(tick);
  await work();
  // The gap up to the next turn counts too: work that never gave one holds the loop until then.
  await new Promise<void>((go) => setImmediate(go));
  done = true;
  return { hold, ticks };
}

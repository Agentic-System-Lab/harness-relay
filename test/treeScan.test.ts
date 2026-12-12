/**
 * The walk every protection that lists a folder goes through (`src/server/treeScan.ts`): every folder read at any
 * depth, never through a link, without holding the event loop; past its limits, or where it cannot read, the folders
 * it did not read named so they are protected whole, never left out; and the paths a sandbox takes for its result.
 */
import { Buffer } from 'node:buffer';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import {
  costOf,
  coverAll,
  coverAllSync,
  coverPaths,
  coveredBy,
  readInBatches,
  readsUnderWay,
  scanTree,
  scanTreeSync,
  setTreeScanLimits,
  shareSteps,
  unseen,
  type ReadDir,
  type ScanJudge,
} from '../src/server/treeScan';
import { checkRandomScans, randomFrom } from './scanTrees';
import { stuck } from './timeouts';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-scan-')));
});
afterEach(async () => {
  setTreeScanLimits();
  rmSync(dir, { recursive: true, force: true });
  // No test leaves a read under way behind it: the server's reads are shared by every walk.
  await until(() => readsUnderWay().reading === 0);
});

/** Waits (a few seconds at most) for `ok`. */
async function until(ok: () => boolean): Promise<void> {
  for (const start = Date.now(); !ok() && Date.now() - start < 5_000;) await new Promise((go) => setTimeout(go, 10));
  expect(ok()).toBe(true);
}

/** A reader whose reads of the folders `hangs` names never come back until `release()`, the others read as usual. */
function hanging(hangs: (dir: string) => boolean) {
  const held: (() => void)[] = [];
  const reads = new Map<string, number>();
  const read: ReadDir = (d) => {
    reads.set(d, (reads.get(d) ?? 0) + 1);
    return hangs(d) ? new Promise((ok) => held.push(() => ok([]))) : readdir(d, { withFileTypes: true });
  };
  return { read, reads, release: () => held.splice(0).forEach((go) => go()) };
}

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
    // A mount that hangs: its read does not come back (until the test is done).
    const hang = hanging((d) => d === join(dir, 'hangs'));
    try {
      const started = Date.now();
      const scan = await scanTree(dir, judge, hang.read);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(scan.unread).toEqual([join(dir, 'hangs')]);
      expect(scan.named).toEqual([join(dir, 'fine', 'deeper', '.env')]);
    } finally {
      hang.release();
    }
  });

  it('never reads a folder again while its read is under way, keeps within the server’s reads, and ends at once when all are stuck', async () => {
    for (const name of ['h0', 'h1', 'h2', 'h3']) mkdirSync(join(dir, name));
    mkdirSync(join(dir, 'fine'));
    writeFileSync(join(dir, 'fine', '.env'), 'x');
    const hang = hanging((d) => basename(d).startsWith('h'));
    try {
      setTreeScanLimits({ ms: 150 });
      const first = await scanTree(dir, judge, hang.read);
      // Three reads at most, all walks together: the folders whose reads did not come back hold them all.
      expect(readsUnderWay()).toMatchObject({ reading: 3, abandoned: 3 });
      for (const h of ['h0', 'h1', 'h2', 'h3']) expect(coveredBy(first.unread, join(dir, h))).toBe(true);
      // Once past a walk's whole time they are stuck: a walk then ends at once, naming everything unread, rather
      // than waiting out its own time for reads that are not coming back.
      await new Promise((go) => setTimeout(go, 200));
      setTreeScanLimits({ ms: 5_000 });
      const started = Date.now();
      expect(await scanTree(dir, judge, hang.read)).toEqual({ named: [], unread: [dir], unreadable: [] });
      expect(Date.now() - started).toBeLessThan(2_000);
      // One read comes back: a walk reads again, but never a folder whose read is still under way (it waits for it).
      hang.release();
      await until(() => readsUnderWay().reading === 0);
      const again = hanging((d) => d === join(dir, 'h0'));
      setTreeScanLimits({ ms: 150 });
      const [a, b] = await Promise.all([scanTree(dir, judge, again.read), scanTree(dir, judge, again.read)]);
      expect(again.reads.get(join(dir, 'h0'))).toBe(1);
      expect(again.reads.get(dir)).toBe(1);
      for (const scan of [a, b]) {
        expect(scan.unread).toEqual([join(dir, 'h0')]);
        expect(scan.named).toEqual([join(dir, 'fine', '.env')]);
      }
      again.release();
    } finally {
      hang.release();
    }
  });

  it('names a folder whose read is stuck unread at once, and reads the others, rather than waiting for it again', async () => {
    mkdirSync(join(dir, 'hangs'));
    for (const name of ['a', 'b']) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, '.env'), 'x');
    }
    const hang = hanging((d) => basename(d) === 'hangs');
    try {
      setTreeScanLimits({ ms: 150 });
      const first = await scanTree(dir, judge, hang.read);
      expect(first.unread).toEqual([join(dir, 'hangs')]);
      // Past a walk's whole time the read is stuck: every later walk names that folder unread at once and reads
      // the rest, never waiting out its own time for it, nor reading it again.
      await new Promise((go) => setTimeout(go, 200));
      setTreeScanLimits({ ms: 5_000 });
      for (let i = 0; i < 3; i++) {
        const started = Date.now();
        const scan = await scanTree(dir, judge, hang.read);
        expect(Date.now() - started).toBeLessThan(1_000);
        expect(scan.unread).toEqual([join(dir, 'hangs')]);
        expect(sorted(scan.named)).toEqual(sorted([join(dir, 'a', '.env'), join(dir, 'b', '.env')]));
      }
      expect(hang.reads.get(join(dir, 'hangs'))).toBe(1);
    } finally {
      hang.release();
    }
  });

  it('reads a folder found great a thousand entries at a time from then on, and names one past what it reads unread', async () => {
    mkdirSync(join(dir, 'great'));
    for (let i = 0; i < 60; i++) writeFileSync(join(dir, 'great', `f${i}`), '');
    writeFileSync(join(dir, 'great', '.env'), 'x');
    mkdirSync(join(dir, 'small'));
    writeFileSync(join(dir, 'small', '.env'), 'x');
    setTreeScanLimits({ batched: 20 });
    // Found great on its first read: read at once then, in batches after, each finding the same.
    const once = await scanTree(dir, judge);
    expect(readInBatches(join(dir, 'great'))).toBe(true);
    expect(readInBatches(join(dir, 'small'))).toBe(false);
    expect(sorted((await scanTree(dir, judge)).named)).toEqual(sorted(once.named));
    expect(sorted(once.named)).toEqual(sorted([join(dir, 'great', '.env'), join(dir, 'small', '.env')]));
    // Past what it reads of one folder: named unread, its entries not judged, either way of reading.
    setTreeScanLimits({ batched: 20, folder: 50 });
    for (const scan of [await scanTree(dir, judge), scanTreeSync(dir, judge)]) {
      expect(scan.unread).toEqual([join(dir, 'great')]);
      expect(scan.named).toEqual([join(dir, 'small', '.env')]);
    }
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

  it(
    'lets the event loop run while it reads, and while it covers what it found',
    async () => {
      for (let i = 0; i < 40; i++) mkdirSync(join(dir, `f${i}`, 'a', 'b'), { recursive: true });
      expect((await longestHold(() => scanTree(dir, judge))).ticks).toBeGreaterThan(10);
      // One great folder (a dataset of 400,000 files) is judged a few thousand entries at a time, never at once.
      const great = Array.from({ length: 400_000 }, (_, i) => fakeEntry(`f${i}.png`));
      const judgeAll = () => {
        for (const e of great) judge(e, join(dir, e.name));
      };
      judgeAll();
      const judging = performance.now();
      judgeAll();
      const judgedAtOnce = performance.now() - judging;
      const flat = await longestHold(() => scanTree(dir, judge, async (d) => (d === dir ? great : [])));
      expect(flat.hold, `held ${flat.hold.toFixed(1)} ms of ${judgedAtOnce.toFixed(1)} ms at once`).toBeLessThan(
        Math.max(judgedAtOnce / 4, 15),
      );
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
      // Shared between two folders, the covering never holds the loop for long either, nor does counting what each
      // list costs a sandbox (each path with its folders), which gives the event loop turns as it goes.
      const other = join(dir, 'old');
      const two = [
        { root, paths: many.slice(0, 75_000) },
        { root: other, paths: many.slice(75_000).map((p) => join(other, p.slice(root.length + 1))) },
      ];
      coverAllSync(two, 400);
      const twoStarted = performance.now();
      coverAllSync(two, 400);
      const twoAtOnce = performance.now() - twoStarted;
      const shared = await longestHold(() => coverAll(two, 400));
      expect(shared.hold, `held ${shared.hold.toFixed(1)} ms of ${twoAtOnce.toFixed(1)} ms at once`).toBeLessThan(
        Math.max(twoAtOnce / 4, 15),
      );
      const counting = shareSteps(two, { paths: 400, nodes: Infinity, bytes: Infinity });
      let turns = 0;
      while (!counting.next().done) turns++;
      expect(turns).toBeGreaterThanOrEqual(150_000 / 2_000);
    },
    stuck(60_000),
  );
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

  it('takes whole for a sandbox that takes every path as a name the deepest folders it must, patterns or not, within paths and bytes', () => {
    const top = join(sep === '/' ? '/p' : 'C:\\p', 'client [acme]');
    const inTop = (...parts: string[]) => join(top, ...parts);
    const many = ['a', 'b'].flatMap((d) => [1, 2, 3].map((i) => inTop('app', '[id]', d, `${i}.env`)));
    const deepest = sorted([inTop('app', '[id]', 'a'), inTop('app', '[id]', 'b')]);
    // A sandbox that takes names: the folders holding them, though their paths hold `[`.
    expect(sorted(coverPaths(top, many, 2, [], true).paths)).toEqual(deepest);
    expect(sorted(coverPaths(top, many, { paths: 100, nodes: Infinity, bytes: costOf(top, deepest).bytes }, [], true).paths)).toEqual(
      deepest,
    );
    expect(costOf(top, many).bytes).toBeGreaterThan(costOf(top, deepest).bytes);
    expect(coverPaths(top, many, 100, [], true).paths).toEqual(many);
    // Rules that read patterns: no folder may be told but `top`, a pattern too: all of it whole all the same, so
    // that it fits (and the run refuses it, `patternPath()`), never more than the budget.
    expect(coverPaths(top, many, 2).paths).toEqual([top]);
    expect(coverPaths(top, many, { paths: 100, nodes: Infinity, bytes: 100 }).paths).toEqual([top]);
  });

  it('counts what a sandbox is told: each path with the folders above it up to the folder walked, each once', () => {
    const one = at('a', 'b', '.env');
    expect(costOf(root, [one])).toEqual({
      paths: 1,
      nodes: 3,
      bytes: Buffer.byteLength(one) + Buffer.byteLength(at('a', 'b')) + Buffer.byteLength(at('a')),
    });
    // The folders two paths share count once; a path outside the folder walked, or the folder itself, alone.
    expect(costOf(root, [one, at('a', 'b', 'key.pem'), at('a', 'c.env')]).nodes).toBe(5);
    const out = join(sep === '/' ? '/q' : 'C:\\q', 'x', 'y');
    expect(costOf(root, [root, out])).toEqual({ paths: 2, nodes: 2, bytes: Buffer.byteLength(root) + Buffer.byteLength(out) });
  });

  it('past the nodes, takes whole the deepest folders holding a path, one each, before any holding more', () => {
    // A secret four folders down in each of six packages: 30 nodes. Taking each one's `secrets` folder spares a
    // node each; taking `packages` would leave the agent none of them.
    const deep = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((pkg) => at('packages', pkg, 'config', 'secrets', '.env'));
    expect(costOf(root, deep).nodes).toBe(25);
    const fit = coverPaths(root, deep, { paths: 100, nodes: 19, bytes: Infinity });
    expect(sorted(fit.paths)).toEqual(sorted(deep.map((p) => join(p, '..'))));
    expect(costOf(root, fit.paths).nodes).toBe(19);
    // Only as many as it takes, the deepest first, then the next level up.
    const some = coverPaths(root, deep, { paths: 100, nodes: 22, bytes: Infinity });
    expect(some.paths.filter((p) => p.endsWith('.env'))).toHaveLength(3);
    expect(costOf(root, some.paths).nodes).toBe(22);
    const less = coverPaths(root, deep, { paths: 100, nodes: 13, bytes: Infinity });
    expect(sorted(less.paths)).toEqual(sorted(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((pkg) => at('packages', pkg, 'config'))));
    // Past the paths alone, a folder holding one path spares none: the deepest holding more is taken.
    expect(coverPaths(root, deep, 3).paths).toEqual([at('packages')]);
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
  it(
    'protect each match in a folder read, and every folder not read whole, and nothing else but the folders the user is told of',
    async () => {
      const seen = await checkRandomScans((reach, matches, covered) => reach === 'UnreadFolder' || matches || covered, {
        seed: 20261208,
        trees: 24,
      });
      expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
      expect(Math.min(seen.readMatch, seen.unreadMatch, seen.readPlain, seen.deepMatch), JSON.stringify(seen)).toBeGreaterThan(20);
    },
    stuck(120_000),
  );
});

/** The longest the event loop was held while `work` ran (between two turns it was given), and how many turns it had. */
/** An entry as a folder's read gives it: a plain file. */
function fakeEntry(name: string): Dirent {
  return { name, isDirectory: () => false, isSymbolicLink: () => false, isFile: () => true } as unknown as Dirent;
}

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

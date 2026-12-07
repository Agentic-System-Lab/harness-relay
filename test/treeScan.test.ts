/**
 * The walk every protection that lists a folder goes through (`src/server/treeScan.ts`): every folder read at any
 * depth, never through a link, without holding the event loop; past its limits, or where it cannot read, the folders
 * it did not read named so they are protected whole, never left out; and the paths a sandbox takes for its result.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coverPaths, coveredBy, scanTree, scanTreeSync, setTreeScanLimits, type ScanJudge } from '../src/server/treeScan';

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
    expect(await scanTree(dir, judge)).toEqual({ named: [], unread: [dir] });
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
        expect(scan.unread).toEqual([join(dir, 'locked')]);
      } finally {
        chmodSync(join(dir, 'locked'), 0o700);
      }
    },
  );

  it('lets the event loop run while it reads', async () => {
    for (let i = 0; i < 40; i++) mkdirSync(join(dir, `f${i}`, 'a', 'b'), { recursive: true });
    let ticks = 0;
    let done = false;
    const tick = () => {
      ticks++;
      if (!done) setImmediate(tick);
    };
    setImmediate(tick);
    await scanTree(dir, judge);
    done = true;
    expect(ticks).toBeGreaterThan(1);
  });
});

describe('the paths a walk is protected as', () => {
  const root = join(sep === '/' ? '/p' : 'C:\\p', 'proj');
  const at = (...parts: string[]) => join(root, ...parts);

  it('takes a path a rule would read as a pattern as its nearest plain folder, and keeps one that has none', () => {
    expect(coverPaths(root, [at('app', '[id]', 'api-key.ts'), at('a', '.env')], 100)).toEqual(
      expect.arrayContaining([at('app'), at('a', '.env')]),
    );
    expect(coverPaths(root, [at('app', '[id]', 'x', '*', '.env')], 100)).toEqual([at('app')]);
    const patterned = join(sep === '/' ? '/p' : 'C:\\p', '[proj]');
    expect(coverPaths(patterned, [join(patterned, 'a', '.env'), join(patterned, '[x]', '.env')], 100)).toEqual(
      expect.arrayContaining([join(patterned, 'a', '.env'), join(patterned, '[x]', '.env')]),
    );
  });

  it('keeps a path it is told is a name as it is, a folder it was not told so as its nearest plain folder', () => {
    const named = at('app', '[id]', 'x.pem');
    expect(coverPaths(root, [named, at('pages', '[slug]')], 100, [named]).sort()).toEqual([named, at('pages')].sort());
  });

  it('lists none inside another, and at most as many as it may, folders taken whole the deepest first', () => {
    expect(coverPaths(root, [at('a'), at('a', 'b', '.env'), at('a', '.env')], 100)).toEqual([at('a')]);
    const many = Array.from({ length: 30 }, (_, i) => at('x', `y${i % 3}`, `z${i}`, '.env'));
    const few = coverPaths(root, [...many, at('top.pem')], 5);
    expect(few.length).toBeLessThanOrEqual(5);
    expect(few).toContain(at('top.pem'));
    for (const p of many) expect(coveredBy(few, p)).toBe(true);
    expect(coverPaths(root, many, 1)).toEqual([at('x')]);
  });

  it('always covers every path it was given, whatever the most it may list', () => {
    // mulberry32: a generator whose every bit varies (an LCG past 2^53 loses its low bits in a double).
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return Math.floor((((r ^ (r >>> 14)) >>> 0) / 4294967296) * n);
    };
    const names = ['a', 'b', '[c]', 'd*', '.env', 'e'];
    for (let round = 0; round < 200; round++) {
      const paths = Array.from({ length: 1 + rand(40) }, () =>
        at(...Array.from({ length: 1 + rand(6) }, () => names[rand(names.length)]!)),
      );
      const max = 1 + rand(20);
      const out = coverPaths(root, paths, max);
      for (const p of paths) expect(coveredBy(out, p)).toBe(true);
      expect(out.some((p) => /[*?[\]]/.test(p))).toBe(false);
      expect(out.length).toBeLessThanOrEqual(max);
    }
  });
});

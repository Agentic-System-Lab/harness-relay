import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coveredBy, setTreeScanLimits } from '../src/server/treeScan';
import {
  guardByName,
  guardGlobs,
  guardedNow,
  isGuarded,
  sandboxGuardGlobs,
  sandboxRegexLength,
  scanGuard,
  writeGuard,
} from '../src/server/writeGuard';
import { stuck } from './timeouts';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-guard-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('write guard', () => {
  it('is made only when the list protects something', () => {
    expect(writeGuard(undefined, [dir], 'darwin')).toBeUndefined();
    expect(writeGuard({ commitPattern: '^x' }, [dir], 'darwin')).toBeUndefined();
    expect(writeGuard({ protectedPaths: ['../out'] }, [dir], 'darwin')).toBeUndefined();
    expect(writeGuard({ protectedPaths: ['.env'] }, [], 'darwin')).toBeUndefined();
    expect(writeGuard({ protectedPaths: ['.env', './.env', 'a\\b'] }, [dir, dir], 'darwin')).toEqual({
      dirs: [dir],
      patterns: ['.env', 'a/b'],
    });
  });

  it('tells a protected path in any working directory, also one not made yet and one reached through a link', () => {
    const other = join(dir, 'other');
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    mkdirSync(other);
    const g = writeGuard({ protectedPaths: ['.env', '*.pem', 'config/prod.yml', 'secrets/'] }, [join(dir, 'a'), other], 'darwin')!;
    expect(isGuarded(g, join(dir, 'a', '.env'))).toBe(true);
    expect(isGuarded(g, join(dir, 'a', 'b', 'new', 'key.pem'))).toBe(true);
    expect(isGuarded(g, join(other, 'config', 'prod.yml'))).toBe(true);
    expect(isGuarded(g, join(other, 'b', 'config', 'prod.yml'))).toBe(false);
    expect(isGuarded(g, join(dir, 'a', 'secrets', 'x', 'y.txt'))).toBe(true);
    expect(isGuarded(g, join(dir, 'a', 'readme.md'))).toBe(false);
    expect(isGuarded(g, join(dir, '.env'))).toBe(false);
    // A link to a working directory (on Windows, links need rights a test may not have).
    if (process.platform !== 'win32') {
      symlinkSync(join(dir, 'a'), join(dir, 'link'));
      expect(isGuarded(g, join(dir, 'link', '.env'))).toBe(true);
    }
    expect(isGuarded(undefined, join(dir, 'a', '.env'))).toBe(false);
  });

  it('gives absolute globs: anchored patterns at each folder, the others at any depth, and what is under each', () => {
    const g = writeGuard({ protectedPaths: ['.env', 'config/prod.yml', 'secrets/'] }, [dir], 'darwin')!;
    const d = dir.split('\\').join('/');
    expect(guardGlobs(g).sort()).toEqual(
      [
        `${d}/.env`,
        `${d}/.env/**`,
        `${d}/**/.env`,
        `${d}/**/.env/**`,
        `${d}/config/prod.yml`,
        `${d}/config/prod.yml/**`,
        `${d}/secrets`,
        `${d}/secrets/**`,
        `${d}/**/secrets`,
        `${d}/**/secrets/**`,
      ].sort(),
    );
  });

  it('lists what matches now, leaving out .git and node_modules', () => {
    mkdirSync(join(dir, 'sub', 'secrets'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(join(dir, '.env'), 'x');
    writeFileSync(join(dir, 'sub', 'a.pem'), 'x');
    writeFileSync(join(dir, 'sub', 'secrets', 'k'), 'x');
    writeFileSync(join(dir, 'node_modules', 'x', 'b.pem'), 'x');
    writeFileSync(join(dir, '.git', 'c.pem'), 'x');
    const g = writeGuard({ protectedPaths: ['.env', '*.pem', 'secrets/'] }, [dir], 'darwin')!;
    expect(guardedNow(g).sort()).toEqual([join(dir, '.env'), join(dir, 'sub', 'a.pem'), join(dir, 'sub', 'secrets')].sort());
    // Worked out once for a guard; a new one looks again.
    expect(guardedNow(g)).toBe(guardedNow(g));
  });

  it(
    "lists every match, at any depth and past what it once stopped at, the turn's own walk holding no event loop",
    async () => {
      // 250 matches (it once stopped at 200), one 12 folders down, and one past 20,000 entries (where it once stopped looking).
      for (let i = 0; i < 250; i++) writeFileSync(join(dir, `k${i}.pem`), 'x');
      const deep = join(dir, ...Array.from({ length: 12 }, (_, i) => `d${i}`));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, '.env'), 'x');
      mkdirSync(join(dir, 'logs'));
      for (let i = 0; i < 20_500; i++) writeFileSync(join(dir, 'logs', `${i}.log`), '');
      mkdirSync(join(dir, 'zz'));
      writeFileSync(join(dir, 'zz', 'last.pem'), 'x');
      const g = writeGuard({ protectedPaths: ['.env', '*.pem'] }, [dir], 'darwin')!;
      // Every one, given a budget that holds them (past it, they are counted: below).
      setTreeScanLimits({ paths: { guard: 1_000 } });
      const scanned = await scanGuard(g).finally(() => setTreeScanLimits());
      expect(scanned.named).toHaveLength(252);
      expect(scanned.named).toEqual(expect.arrayContaining([join(deep, '.env'), join(dir, 'zz', 'last.pem'), join(dir, 'k249.pem')]));
      expect(scanned.whole!.paths).toEqual([]);
      expect(scanned.left).toBe(0);
      // What the turn worked out is what every CLI's rules are given; the walk of its own finds the same.
      expect(guardedNow(scanned).sort()).toEqual([...scanned.named!].sort());
      setTreeScanLimits({ paths: { guard: 1_000 } });
      expect(guardedNow(g).sort()).toEqual([...scanned.named!].sort());
      setTreeScanLimits();
    },
    stuck(60_000),
  );

  it('protects a folder it did not read whole, but keeps a match a rule would read as a pattern as it is, never its folder', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    mkdirSync(join(dir, 'app', '[id]'), { recursive: true });
    writeFileSync(join(dir, 'app', '[id]', '.env'), 'x');
    writeFileSync(join(dir, 'a', 'b', '.env'), 'x');
    const g = writeGuard({ protectedPaths: ['.env'] }, [dir], 'darwin')!;
    // The team works there: `app` stays writable, the name left to each CLI's rules (the pattern's glob covers it).
    expect([...(await scanGuard(g)).named!].sort()).toEqual([join(dir, 'a', 'b', '.env'), join(dir, 'app', '[id]', '.env')].sort());
    // Past the walk's limit: what it did not read is protected whole, and said.
    setTreeScanLimits({ entries: 1 });
    try {
      const cut = await scanGuard(g);
      expect(cut.whole!.paths.length).toBeGreaterThan(0);
      expect(cut.whole!.large).toBe(true);
      for (const path of [join(dir, 'app', '[id]', '.env'), join(dir, 'a', 'b', '.env')]) expect(coveredBy(cut.named!, path)).toBe(true);
    } finally {
      setTreeScanLimits();
    }
  });

  it('names past what a sandbox is told are left to the patterns and the checks, counted, never folders taken whole', async () => {
    // A monorepo's tests beside its sources: the team works in those folders, which stay writable whatever the count.
    for (let p = 0; p < 30; p++) {
      mkdirSync(join(dir, 'packages', `p${p}`, 'src'), { recursive: true });
      for (let i = 0; i < 5; i++) {
        writeFileSync(join(dir, 'packages', `p${p}`, 'src', `m${i}.ts`), 'x');
        writeFileSync(join(dir, 'packages', `p${p}`, 'src', `m${i}.test.ts`), 'x');
      }
    }
    setTreeScanLimits({ paths: { guard: 40 } });
    try {
      const g = writeGuard({ protectedPaths: ['*.test.ts'] }, [dir], 'darwin')!;
      for (const scanned of [await scanGuard(g), { ...g, named: guardedNow(g) }]) {
        expect(scanned.named).toHaveLength(40);
        for (const p of scanned.named!) expect(p).toMatch(/\.test\.ts$/);
      }
      const scanned = await scanGuard(g);
      expect(scanned.left).toBe(110);
      expect(scanned.whole!.paths).toEqual([]);
    } finally {
      setTreeScanLimits();
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'protects a folder it could not open whole, both ways of reading, and says so',
    async () => {
      mkdirSync(join(dir, 'locked', 'deep'), { recursive: true });
      writeFileSync(join(dir, 'locked', 'deep', 'key.pem'), 'x');
      writeFileSync(join(dir, 'open.pem'), 'x');
      chmodSync(join(dir, 'locked'), 0o000);
      try {
        const g = writeGuard({ protectedPaths: ['*.pem'] }, [dir], 'darwin')!;
        const scanned = await scanGuard(g);
        expect([...scanned.named!].sort()).toEqual([join(dir, 'locked'), join(dir, 'open.pem')].sort());
        expect(scanned.whole).toMatchObject({ paths: [join(dir, 'locked')], unreadable: true, large: false });
        expect([...guardedNow(g)].sort()).toEqual([...scanned.named!].sort());
      } finally {
        chmodSync(join(dir, 'locked'), 0o700);
      }
    },
  );

  it('names a match once when working directories are inside one another, and counts what is left over once', async () => {
    mkdirSync(join(dir, 'sub'));
    for (let i = 0; i < 3; i++) writeFileSync(join(dir, 'sub', `k${i}.pem`), 'x');
    setTreeScanLimits({ paths: { guard: 2 } });
    try {
      const scanned = await scanGuard(writeGuard({ protectedPaths: ['*.pem'] }, [dir, join(dir, 'sub')], 'darwin')!);
      expect(scanned.named).toHaveLength(2);
      expect(new Set(scanned.named).size).toBe(2);
      expect(scanned.left).toBe(1);
    } finally {
      setTreeScanLimits();
    }
  });

  it('is taken by name by Claude Code (but on native Windows), Codex and the open agents only', () => {
    expect(guardByName('claude', 'darwin')).toBe(true);
    expect(guardByName('claude', 'linux')).toBe(true);
    expect(guardByName('claude', 'win32')).toBe(false);
    expect(guardByName('codex', 'linux')).toBe(true);
    for (const open of ['opencode', 'goose', 'cline', 'openhands', 'pi'] as const) expect(guardByName(open, 'linux')).toBe(true);
    for (const other of ['grok', 'cursor', 'antigravity', 'copilot', 'muse'] as const) expect(guardByName(other, 'darwin')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('names no link that leads nowhere, and a link that leads somewhere', async () => {
    writeFileSync(join(dir, 'real.pem'), 'x');
    symlinkSync(join(dir, 'real.pem'), join(dir, 'there.pem'));
    symlinkSync(join(dir, 'gone'), join(dir, 'nowhere.pem'));
    const g = writeGuard({ protectedPaths: ['*.pem'] }, [dir], 'darwin')!;
    expect([...(await scanGuard(g)).named!].sort()).toEqual([join(dir, 'real.pem'), join(dir, 'there.pem')].sort());
  });

  it("gives sandbox-runtime's globs: the folder's own wildcards as sets of one, `**` in a name as `*`, no negated set, none too long", () => {
    const g = { dirs: ['/w/a[1]*?'], patterns: ['.env', 'config/*.yml', 'x**y', '[!a].txt', `${'n'.repeat(950)}`] };
    expect(sandboxGuardGlobs(g)).toEqual([
      '/w/a[[]1][*][?]/.env',
      '/w/a[[]1][*][?]/.env/**',
      '/w/a[[]1][*][?]/**/.env',
      '/w/a[[]1][*][?]/**/.env/**',
      '/w/a[[]1][*][?]/config/*.yml',
      '/w/a[[]1][*][?]/config/*.yml/**',
      '/w/a[[]1][*][?]/x*y',
      '/w/a[[]1][*][?]/x*y/**',
      '/w/a[[]1][*][?]/**/x*y',
      '/w/a[[]1][*][?]/**/x*y/**',
    ]);
  });

  it('is none on native Windows, and names a folder reached through a link both ways', () => {
    expect(writeGuard({ protectedPaths: ['.env'] }, [dir], 'win32')).toBeUndefined();
    if (process.platform === 'win32') return;
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'link'));
    expect(writeGuard({ protectedPaths: ['.env'] }, [join(dir, 'link')], 'darwin')!.dirs).toEqual([join(dir, 'link'), join(dir, 'real')]);
  });

  it('reads a set a regular expression refuses as text: matched as such, and in no glob', () => {
    const g = writeGuard({ protectedPaths: ['app/[user-id]/route.ts', '.env'] }, [dir], 'darwin')!;
    expect(isGuarded(g, join(dir, 'app', '[user-id]', 'route.ts'))).toBe(true);
    expect(isGuarded(g, join(dir, 'app', 'u', 'route.ts'))).toBe(false);
    expect(guardGlobs(g).some((x) => x.includes('user-id'))).toBe(false);
    expect(sandboxGuardGlobs(g).some((x) => x.includes('user-id'))).toBe(false);
    expect(guardGlobs(g)).toContain(`${dir.split('\\').join('/')}/.env`);
  });

  it.skipIf(process.platform === 'win32')('leaves out a link that leads nowhere, and dependency folders', () => {
    symlinkSync(join(dir, 'missing'), join(dir, '.env'));
    mkdirSync(join(dir, '.venv', 'lib'), { recursive: true });
    writeFileSync(join(dir, '.venv', 'lib', 'k.pem'), 'x');
    writeFileSync(join(dir, 'a.pem'), 'x');
    expect(guardedNow(writeGuard({ protectedPaths: ['.env', '*.pem'] }, [dir], 'darwin')!)).toEqual([join(dir, 'a.pem')]);
  });

  it("counts sandbox-runtime's regex for a glob high, and leaves out a glob whose regex Seatbelt would refuse", () => {
    expect(sandboxRegexLength('/a/**/b')).toBeGreaterThanOrEqual('^/a/(.*/)?b(/.*)?$'.length);
    expect(sandboxRegexLength('/a/*.p?m')).toBeGreaterThanOrEqual('^/a/[^/]*\\.p[^/]m(/.*)?$'.length);
    const heavy = `${'?'.repeat(240)}`;
    expect(sandboxGuardGlobs({ dirs: ['/w'], patterns: [heavy] })).toEqual([]);
  });
});

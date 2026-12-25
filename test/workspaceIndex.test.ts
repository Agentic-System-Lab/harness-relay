import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertReadOnlySql,
  DEFAULT_WORKSPACE_INDEX_MIN_FILES,
  extractHeadings,
  extractSymbols,
  isSensitiveFile,
  workspaceHasMinFiles,
  workspaceIndexGranted,
  WorkspaceIndexRegistry,
  WorkspaceMetadataIndex,
  workspaceIndexTool,
} from '../src/server/workspaceIndex';

const dirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-ws-index-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('workspaceIndex (Phase 1)', () => {
  it('extracts symbols across TS, Python, Go, and Rust', () => {
    const ts = extractSymbols('.ts', [
      'export interface Foo { id: string }',
      'export type Bar = number;',
      'export class Service {',
      '  async handle(x: number): Promise<void> {',
      '    return;',
      '  }',
      '}',
      'export async function computeTotal(a: number) {',
      '  return a;',
      '}',
    ]);
    expect(ts.map((s) => `${s.kind}:${s.name}`)).toEqual([
      'interface:Foo',
      'type:Bar',
      'class:Service',
      'method:handle',
      'function:computeTotal',
    ]);

    const py = extractSymbols('.py', ['class Engine:', '    def run(self):', '        pass', 'def helper():', '    return 1']);
    expect(py.map((s) => `${s.kind}:${s.name}`)).toEqual(['class:Engine', 'method:run', 'function:helper']);

    const go = extractSymbols('.go', ['type Router struct {}', 'func (r *Router) Serve() {}', 'func NewRouter() {}']);
    expect(go.map((s) => `${s.kind}:${s.name}`)).toEqual(['struct:Router', 'method:Serve', 'function:NewRouter']);

    const rs = extractSymbols('.rs', ['pub struct Cache {}', 'pub async fn fetch() {}']);
    expect(rs.map((s) => `${s.kind}:${s.name}`)).toEqual(['struct:Cache', 'function:fetch']);
  });

  it('extracts headings and metadata from Markdown, text, and JSON files', () => {
    const md = extractHeadings(
      '.md',
      ['# Incident Report 42', 'Root cause was a connection pool timeout.', '## Mitigation', 'Raised pool limit to 64.'],
      '',
    );
    expect(md.summary).toBe('Incident Report 42');
    expect(md.headings).toHaveLength(2);
    expect(md.headings[1]!.preview).toContain('Raised pool limit to 64');

    const jsonText = JSON.stringify({ title: 'Q4 Revenue', department: 'Cloud', metrics: [1, 2, 3] });
    const js = extractHeadings('.json', [jsonText], jsonText);
    expect(js.summary).toContain('title: Q4 Revenue');
    expect(js.headings.some((h) => h.title === 'metrics' && h.preview === '[array(3)]')).toBe(true);
  });

  it('enforces strictly read-only SQL', () => {
    expect(assertReadOnlySql('SELECT * FROM files LIMIT 5;')).toBe('SELECT * FROM files LIMIT 5');
    expect(assertReadOnlySql('WITH x AS (SELECT path FROM files) SELECT * FROM x')).toContain('WITH x');
    expect(() => assertReadOnlySql('')).toThrow();
    expect(() => assertReadOnlySql('DELETE FROM files')).toThrow();
    expect(() => assertReadOnlySql('SELECT 1; DROP TABLE files')).toThrow();
    expect(() => assertReadOnlySql('PRAGMA table_info(files)')).toThrow();
    expect(() => assertReadOnlySql("ATTACH DATABASE '/tmp/x.db' AS x")).toThrow();
  });

  it('skips sensitive files, symlinks, and hidden directories while indexing incrementally', () => {
    expect(isSensitiveFile('.env')).toBe(true);
    expect(isSensitiveFile('.env.local')).toBe(true);
    expect(isSensitiveFile('server.pem')).toBe(true);
    expect(isSensitiveFile('relay.db')).toBe(true);
    expect(isSensitiveFile('README.md')).toBe(false);

    const root = makeTmpDir();
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(root, 'src', 'alpha.ts'), 'export function findNeedle() { return 42; }\n');
    writeFileSync(join(root, '.env'), 'SECRET=nope\n');
    writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'export function ignored() {}\n');
    const outside = makeTmpDir();
    writeFileSync(join(outside, 'secret.txt'), 'do not read\n');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'src', 'link.txt'));

    const idx = new WorkspaceMetadataIndex(root);
    try {
      const r1 = idx.query('SELECT path FROM files ORDER BY path');
      expect(r1.rows.map((r) => r.path)).toEqual(['src/alpha.ts']);
      expect(r1.stats.updated).toBe(1);

      // Second query without changes does zero re-parsing
      const r2 = idx.query("SELECT path, name, line_start FROM symbols WHERE name = 'findNeedle'");
      expect(r2.stats.updated).toBe(0);
      expect(r2.rows).toEqual([{ path: 'src/alpha.ts', name: 'findNeedle', line_start: 1 }]);

      // Add a new file and delete the old one -> incremental sync reflects both
      writeFileSync(join(root, 'src', 'beta.md'), '# Release Checklist\nShip after green tests.\n');
      rmSync(join(root, 'src', 'alpha.ts'));
      const r3 = idx.query("SELECT path, title FROM headings WHERE title LIKE '%Checklist%'");
      expect(r3.stats.updated).toBe(1);
      expect(r3.stats.removed).toBe(1);
      expect(r3.rows).toEqual([{ path: 'src/beta.md', title: 'Release Checklist' }]);
    } finally {
      idx.close();
    }
  });

  it('works as a read-only GatewayTool', async () => {
    const root = makeTmpDir();
    writeFileSync(join(root, 'notes.md'), '# Architecture\nDetails about gateway.\n');
    const reg = new WorkspaceIndexRegistry();
    const tool = workspaceIndexTool(reg);
    try {
      const res = await tool.run!(
        { sql: "SELECT path, summary FROM files WHERE ext = '.md'" },
        {
          convId: 'c1',
          agentId: 'a1',
          agentName: 'Builder',
          messageId: 'm1',
          cwd: root,
          permission: 'read-only',
          unattended: false,
          signal: new AbortController().signal,
        },
      );
      expect(res.isError).toBeFalsy();
      const parsed = JSON.parse(res.text) as { rows: Array<{ path: string; summary: string }> };
      expect(parsed.rows).toEqual([{ path: 'notes.md', summary: 'Architecture' }]);

      const bad = await tool.run!(
        { sql: 'DROP TABLE files' },
        {
          convId: 'c1',
          agentId: 'a1',
          agentName: 'Builder',
          messageId: 'm1',
          cwd: root,
          permission: 'read-only',
          unattended: false,
          signal: new AbortController().signal,
        },
      );
      expect(bad.isError).toBe(true);
    } finally {
      reg.closeAll();
    }
  });

  it('enforces minimum file threshold and excludes protected paths', () => {
    const root = makeTmpDir();
    const protDir = join(root, 'private-data');
    mkdirSync(protDir, { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(protDir, `secret-${i}.ts`), `export const s${i} = ${i};\n`);
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'b.ts'), 'export const b = 2;\n');

    expect(workspaceHasMinFiles(root, 0)).toBe(true);
    expect(workspaceHasMinFiles(root, 2, [protDir])).toBe(true);
    expect(workspaceHasMinFiles(root, 3, [protDir])).toBe(false);
    expect(workspaceIndexGranted({ enabled: true, fileCountMeetsMin: false, hasGateway: true })).toBe(false);
    expect(workspaceIndexGranted({ enabled: true, fileCountMeetsMin: true, hasGateway: true })).toBe(true);

    const idx = new WorkspaceMetadataIndex(root, { protectedPaths: () => [protDir] });
    try {
      const res = idx.query('SELECT path FROM files ORDER BY path');
      expect(res.rows.map((r) => r.path)).toEqual(['a.ts', 'b.ts']);
    } finally {
      idx.close();
    }
  });

  it('indexes large source files up to 2 MB by default and honors live limit overrides', () => {
    const root = makeTmpDir();
    // ~700 KB realistic large TypeScript file (e.g., orchestrator.ts)
    writeFileSync(join(root, 'large.ts'), 'export function keepMe() {}\n' + '/* '.concat('a'.repeat(700 * 1024), ' */\n'));
    // > 2 MB blob skipped at default 2048 KB cap
    writeFileSync(join(root, 'huge.ts'), 'export function skipMe() {}\n' + 'a'.repeat(2 * 1024 * 1024 + 1024));

    let maxFileBytes = 2048 * 1024;
    let maxFiles = 10;
    const idx = new WorkspaceMetadataIndex(root, { limits: () => ({ maxFileBytes, maxFiles }) });
    try {
      expect(idx.query('SELECT path FROM files ORDER BY path').rows.map((r) => r.path)).toEqual(['large.ts']);
      expect(idx.query('SELECT name FROM symbols').rows.map((r) => r.name)).toEqual(['keepMe']);

      // Tightening live limit to 256 KB drops large.ts on the next refresh
      maxFileBytes = 256 * 1024;
      expect(idx.query('SELECT path FROM files').rows).toEqual([]);

      // Raising live limit to 4 MB picks up both files, while maxFiles = 1 caps at 1
      maxFileBytes = 4096 * 1024;
      maxFiles = 1;
      expect(idx.query('SELECT path FROM files').rows).toHaveLength(1);
    } finally {
      idx.close();
    }
  });

  it('blocks comment-quote SQL smuggling, recursive CTEs, load_extension, sensitive configs, binary overwrites, and per-turn denials', async () => {
    // SQL injection / DoS hardening
    expect(() => assertReadOnlySql("WITH x AS (SELECT 1) /* ' */ DELETE FROM files -- '")).toThrow();
    expect(() => assertReadOnlySql("SELECT 1 -- '\n; DROP TABLE files -- '")).toThrow();
    expect(() => assertReadOnlySql("SELECT load_extension('/tmp/x.so')")).toThrow();
    expect(() => assertReadOnlySql('WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r) SELECT * FROM r')).toThrow();
    expect(() => assertReadOnlySql('SELECT 1 /* unclosed comment')).toThrow();

    // Sensitive filenames + redacted config values
    expect(isSensitiveFile('secrets.yaml')).toBe(true);
    expect(isSensitiveFile('auth.json')).toBe(true);
    expect(isSensitiveFile('.npmrc')).toBe(true);
    expect(isSensitiveFile('service-account.json')).toBe(true);

    const cfgJson = JSON.stringify({ title: 'App', api_key: 'sk-super-secret-value', password: 'hunter2' });
    const h = extractHeadings('.json', [cfgJson], cfgJson);
    expect(h.headings.find((x) => x.title === 'api_key')?.preview).toBe('[redacted]');
    expect(h.headings.find((x) => x.title === 'password')?.preview).toBe('[redacted]');

    // Text -> binary overwrite removes stale SQLite rows + per-turn extraProtectedPaths excludes denied dirs
    const root = makeTmpDir();
    const deniedDir = join(root, 'other-worktree');
    mkdirSync(deniedDir, { recursive: true });
    writeFileSync(join(root, 'mod.ts'), 'export function liveFn() {}\n');
    writeFileSync(join(deniedDir, 'other.ts'), 'export function hiddenFn() {}\n');

    const reg = new WorkspaceIndexRegistry();
    const tool = workspaceIndexTool(reg);
    try {
      const idx = reg.forRoot(root);
      expect(idx.query('SELECT path FROM files ORDER BY path').rows.map((r) => r.path)).toEqual(['mod.ts', 'other-worktree/other.ts']);

      // Overwrite mod.ts with binary bytes (contains NUL byte) -> stale rows must disappear
      writeFileSync(join(root, 'mod.ts'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
      expect(idx.query("SELECT path FROM files WHERE path = 'mod.ts'").rows).toEqual([]);
      expect(idx.query("SELECT name FROM symbols WHERE name = 'liveFn'").rows).toEqual([]);

      // Per-turn protectedPaths via GatewayContext hides other-worktree
      const res = await tool.run!(
        { sql: 'SELECT path FROM files ORDER BY path' },
        {
          convId: 'c1',
          agentId: 'a1',
          agentName: 'Builder',
          messageId: 'm1',
          cwd: root,
          protectedPaths: [deniedDir],
          permission: 'edit',
          unattended: false,
          signal: new AbortController().signal,
        },
      );
      expect(res.isError).toBeFalsy();
      expect((JSON.parse(res.text) as { rows: unknown[] }).rows).toEqual([]);
    } finally {
      reg.closeAll();
    }
  });

  it('defaults workspaceIndexMinFiles to 10 and respects the 9 vs 10 file boundary', () => {
    expect(DEFAULT_WORKSPACE_INDEX_MIN_FILES).toBe(10);
    const root = makeTmpDir();
    for (let i = 0; i < 9; i++) writeFileSync(join(root, `f${i}.ts`), `export const x${i} = ${i};\n`);
    expect(workspaceHasMinFiles(root, DEFAULT_WORKSPACE_INDEX_MIN_FILES)).toBe(false);
    writeFileSync(join(root, 'f9.ts'), 'export const x9 = 9;\n');
    expect(workspaceHasMinFiles(root, DEFAULT_WORKSPACE_INDEX_MIN_FILES)).toBe(true);
  });
});

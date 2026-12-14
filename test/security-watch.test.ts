import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WSL_NODE } from '../desktop/src/wsl';
import { NODE_VERSION } from '../src/server/cliInstall';
import {
  ELECTRON_REGISTRY,
  electronFindings,
  GONE,
  checkSarif,
  IMAGES,
  imageFindings,
  imagePin,
  issueBody,
  keepIssues,
  lockedElectron,
  marker,
  MAX_BODY,
  MAX_NEW,
  MAX_PACKAGES,
  MAX_ROWS,
  NODE_INDEX,
  NODE_PINS,
  NODE_SCHEDULE,
  nodeFindings,
  originOf,
  parseArgs,
  parseMarker,
  planIssues,
  readElectronLatest,
  readNodeIndex,
  readNodeSchedule,
  readTrivy,
  sarifFile,
  scannedDigest,
  today,
  TRIVY,
  watch,
  type Finding,
  type NodeRelease,
  type Run,
  type Vulnerability,
  type WatchIssue,
} from '../scripts/security-watch';

const repo = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

const scratch = mkdtempSync(join(tmpdir(), 'security-watch-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Trivy's SARIF of a report as `trivy convert` makes it, as far as the watch checks it: `extra` results more. */
const sarifOf = (report: string, extra = 0) => {
  const r = JSON.parse(report) as { ArtifactName: string; Results: { Vulnerabilities?: unknown[] }[] };
  const listed = r.Results.reduce((n, x) => n + (x.Vulnerabilities?.length ?? 0), 0);
  return JSON.stringify({
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'Trivy', version: '0.77.0' } },
        properties: { imageName: r.ArtifactName },
        results: Array.from({ length: listed + extra }, (_, i) => ({ ruleId: `CVE-${i}` })),
      },
    ],
  });
};

const releases: NodeRelease[] = [
  { version: '26.16.0', date: '2026-12-20', security: false },
  { version: '26.15.0', date: '2026-12-07', security: true },
  { version: '24.26.0', date: '2026-12-21', security: false },
  { version: '24.25.0', date: '2026-12-14', security: true },
  { version: '24.24.1', date: '2026-12-10', security: true },
  { version: '24.24.0', date: '2026-12-01', security: false },
  { version: '22.30.0', date: '2026-12-14', security: true },
];
const schedule = { v22: '2027-04-30', v24: '2028-04-30', v26: '2029-04-30' };
const pin = { id: 'wsl', label: "the Windows app's server in WSL2", version: '24.24.0', howTo: 'Move it.' };

const vuln = (o: Partial<Vulnerability>): Vulnerability => ({
  id: 'CVE-2026-1',
  pkg: 'tar',
  where: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
  installed: '7.5.22',
  fixed: '8.0.0',
  severity: 'HIGH',
  title: 'tar: something',
  url: 'https://avd.aquasec.com/nvd/cve-2026-1',
  ...o,
});

/** The registry's digest of the published image, as Trivy's report names it. */
const DIGEST = `agenticsystemlab/harness-relay@sha256:${'ab'.repeat(32)}`;
/** Trivy's report of a Wolfi image: its system's result always there, as Trivy writes it. */
const trivy = (results: unknown[]) =>
  JSON.stringify({
    SchemaVersion: 2,
    ArtifactName: 'x',
    Metadata: { OS: { Family: 'wolfi', Name: '20230201' }, RepoDigests: [DIGEST] },
    Results: [{ Target: 'x (wolfi 20230201)', Class: 'os-pkgs', Type: 'wolfi' }, ...results],
  });

describe('Node.js', () => {
  it('reads nodejs.org’s releases and nodejs/Release’s schedule', () => {
    const index = JSON.stringify([
      { version: 'v24.25.0', date: '2026-12-14', security: true, lts: 'Krypton' },
      { version: 'v24.24.0', date: '2026-12-01', security: false },
      { version: 'v24.23.0', date: '[x](https://example.com) @someone', security: true },
      { version: 'v27.0.0-nightly', date: '2026-12-01' },
      'nonsense',
    ]);
    // A date that is not one is left out: none goes into an issue but a date.
    expect(readNodeIndex(index)).toEqual([
      { version: '24.25.0', date: '2026-12-14', security: true },
      { version: '24.24.0', date: '2026-12-01', security: false },
      { version: '24.23.0', date: '', security: true },
    ]);
    expect(() => readNodeIndex('{}')).toThrow('not a list');
    expect(() => readNodeIndex('[]')).toThrow('no release');
    expect(
      readNodeSchedule(
        JSON.stringify({ v24: { start: '2025-05-06', end: '2028-04-30' }, v25: { end: '@someone' }, v27: { alpha: '2026-10-28' } }),
      ),
    ).toEqual({ v24: '2028-04-30' });
  });

  it('pins what Harness Relay installs, as its code says', () => {
    expect(NODE_PINS.map((p) => [p.id, p.version])).toEqual([
      ['wsl', WSL_NODE.version],
      ['cli-installs', NODE_VERSION],
    ]);
    expect(imagePin('24.24.0')).toMatchObject({ id: 'image', version: '24.24.0' });
  });

  it('finds nothing when no newer release of the line is a security release', () => {
    const c = nodeFindings({ ...pin, version: '24.25.0' }, releases, schedule, '2026-12-22');
    expect(c.findings).toEqual([]);
    expect(c.covers).toEqual(['node:wsl', 'node-eol:wsl']);
    expect(c.lines[0]).toContain('no newer security release');
  });

  it('checks nothing of a pin nodejs.org does not list, nor the end of life of a line its schedule does not have', () => {
    const missing = nodeFindings({ ...pin, version: '24.23.9' }, releases, schedule, '2026-12-22');
    expect(missing.covers).toEqual([]);
    expect(missing.errors).toEqual(["Node.js, the Windows app's server in WSL2: 24.23.9 is not among nodejs.org's releases"]);
    const noEnd = nodeFindings(pin, releases, { v26: '2029-04-30' }, '2026-12-22');
    expect(noEnd.covers).toEqual(['node:wsl']);
    expect(noEnd.findings.map((f) => f.key)).toEqual(['node:wsl']);
    expect(noEnd.errors).toEqual(["Node.js, the Windows app's server in WSL2: nodejs/Release's schedule has no end of life for v24"]);
  });

  it("tells of the line's newer security releases, its newest the release to move to, other lines left out", () => {
    const c = nodeFindings(pin, releases, schedule, '2026-12-22');
    expect(c.findings).toHaveLength(1);
    const f = c.findings[0]!;
    expect(f.key).toBe('node:wsl');
    expect(f.told).toBe('24.25.0');
    expect(f.title).toBe("Move the Windows app's server in WSL2 to Node.js 24.26.0 (it is on 24.24.0, before security releases)");
    expect(f.body).toContain('[24.25.0](https://nodejs.org/en/blog/release/v24.25.0)');
    expect(f.body).toContain('[24.24.1]');
    expect(f.body).not.toContain('22.30.0');
    expect(f.body).not.toContain('26.15.0');
    expect(f.body).toContain('Move it.');
    expect(f.comment?.('')).toContain('24.25.0');
  });

  it('tells of a line past its end of life, and not before', () => {
    expect(nodeFindings({ ...pin, version: '24.26.0' }, releases, schedule, '2028-04-29').findings).toEqual([]);
    const past = nodeFindings({ ...pin, version: '24.26.0' }, releases, schedule, '2028-04-30').findings;
    expect(past.map((f) => [f.key, f.told])).toEqual([['node-eol:wsl', '24']]);
    expect(past[0]!.title).toContain('past its end of life (2028-04-30)');
  });
});

describe('Electron', () => {
  it('reads the newest stable release and the one the desktop app locks', () => {
    expect(readElectronLatest(JSON.stringify({ 'dist-tags': { latest: '46.1.0', beta: '47.0.0-beta.2' } }))).toBe('46.1.0');
    expect(() => readElectronLatest('{}')).toThrow('no latest');
    expect(lockedElectron(repo('desktop/package-lock.json'))).toMatch(/^\d+\.\d+\.\d+$/);
    expect(() => lockedElectron('{"packages":{}}')).toThrow('no Electron');
  });

  it('finds the app off the three newest majors, and nothing within them', () => {
    expect(electronFindings('44.0.0', '46.2.0').findings).toEqual([]);
    const c = electronFindings('43.9.0', '46.2.0');
    expect(c.covers).toEqual(['electron:support']);
    expect(c.findings.map((f) => [f.key, f.told])).toEqual([['electron:support', '43']]);
    expect(c.findings[0]!.body).toContain('now 44 to 46');
  });
});

describe('the images', () => {
  it("reads Trivy's report: fixed versions only, of the severities it reports, the system's packages apart", () => {
    const report = trivy([
      {
        Target: 'x (wolfi 20230201)',
        Class: 'os-pkgs',
        Vulnerabilities: [
          { VulnerabilityID: 'CVE-1', PkgName: 'openssl', InstalledVersion: '4.0.3-r0', FixedVersion: '4.0.4-r0', Severity: 'HIGH' },
          { VulnerabilityID: 'CVE-2', PkgName: 'zlib', InstalledVersion: '1', FixedVersion: '', Severity: 'CRITICAL' },
          { VulnerabilityID: 'CVE-3', PkgName: 'curl', InstalledVersion: '1', FixedVersion: '2', Severity: 'LOW' },
        ],
      },
      {
        Target: 'Node.js',
        Class: 'lang-pkgs',
        Vulnerabilities: [
          {
            VulnerabilityID: 'CVE-4',
            PkgName: 'tar',
            PkgPath: 'app/node_modules/tar/package.json',
            InstalledVersion: '7.5.22',
            FixedVersion: '8.0.0',
            Severity: 'MEDIUM',
            Title: 'tar: a thing',
            PrimaryURL: 'https://avd.aquasec.com/nvd/cve-4',
          },
        ],
      },
      { Target: 'empty', Class: 'lang-pkgs' },
    ]);
    expect(readTrivy(report)).toEqual([
      { id: 'CVE-1', pkg: 'openssl', where: 'os', installed: '4.0.3-r0', fixed: '4.0.4-r0', severity: 'HIGH', title: '', url: '' },
      {
        id: 'CVE-4',
        pkg: 'tar',
        where: 'app/node_modules/tar/package.json',
        installed: '7.5.22',
        fixed: '8.0.0',
        severity: 'MEDIUM',
        title: 'tar: a thing',
        url: 'https://avd.aquasec.com/nvd/cve-4',
      },
    ]);
    expect(() => readTrivy(JSON.stringify({ SchemaVersion: 1 }))).toThrow('schema 1, not 2');
  });

  it("takes a report that names no operating system, or lists no system packages' result, for no scan", () => {
    const noOs = JSON.stringify({ SchemaVersion: 2, Results: [{ Target: 'Node.js', Class: 'lang-pkgs' }] });
    expect(() => readTrivy(noOs)).toThrow('names no operating system');
    const noResult = JSON.stringify({ SchemaVersion: 2, Metadata: { OS: { Family: 'wolfi' } }, Results: [] });
    expect(() => readTrivy(noResult)).toThrow('names no operating system');
    expect(() => readTrivy(JSON.stringify({ SchemaVersion: 2, Metadata: { OS: { Family: 'wolfi' } } }))).toThrow(
      'names no operating system',
    );
    expect(readTrivy(trivy([]))).toEqual([]);
  });

  it('tells where a package comes from, which says what fixes it', () => {
    const ids = [
      'os',
      'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
      'usr/local/lib/node_modules/corepack/package.json',
      'opt/yarn-v1.22.22/package.json',
      'usr/local/bin/node',
      'app/node_modules/hono/package.json',
      'opt/relay-voice/bin/whisper',
      'opt/relay-cua/cua',
      // Neither is in a published image: a user's own last stage adds them.
      'opt/relay-clis/lib/node_modules/@openai/codex/package.json',
      'opt/relay-browser/chrome',
      'usr/lib/node_modules/other/package.json',
    ].map((w) => originOf(w).id);
    expect(ids).toEqual(['system', 'node', 'node', 'node', 'node', 'app', 'voice', 'cua', 'other', 'other', 'other']);
  });

  it("takes the registry's digest of the image scanned from Trivy's report, only of the image's own repository", () => {
    const of = (d: unknown) => scannedDigest(JSON.stringify({ Metadata: { RepoDigests: d } }), IMAGES[0]);
    expect(of([DIGEST])).toBe(DIGEST);
    expect(of([`docker.io/${DIGEST}`])).toBe(DIGEST);
    expect(of([`someone/else@sha256:${'ab'.repeat(32)}`, DIGEST])).toBe(DIGEST);
    expect(of([`someone/else@sha256:${'ab'.repeat(32)}`])).toBeUndefined();
    expect(of([`${DIGEST.split('@')[0]}@sha256:short`])).toBeUndefined();
    expect(of([`${DIGEST} --privileged`])).toBeUndefined();
    expect(of(undefined)).toBeUndefined();
  });

  it("checks Trivy's SARIF before code scanning gets it: one run of Trivy, of this image, a result for each vulnerability", () => {
    const report = JSON.stringify({
      SchemaVersion: 2,
      ArtifactName: IMAGES[0],
      Results: [{ Class: 'os-pkgs' }, { Class: 'lang-pkgs', Vulnerabilities: [{}, {}] }],
    });
    const good = JSON.parse(sarifOf(report)) as { runs: Record<string, unknown>[] } & Record<string, unknown>;
    expect(() => checkSarif(JSON.stringify(good), report, IMAGES[0])).not.toThrow();
    const bad = (change: (s: typeof good) => void) => {
      const s = structuredClone(good);
      change(s);
      return () => checkSarif(JSON.stringify(s), report, IMAGES[0]);
    };
    expect(bad((s) => (s.version = '2.0.0'))).toThrow('not one run of SARIF 2.1.0');
    expect(bad((s) => s.runs.push(s.runs[0]!))).toThrow('not one run of SARIF 2.1.0');
    expect(bad((s) => (s.runs[0]!.tool = { driver: { name: 'Grype' } }))).toThrow('a run of Grype, not Trivy');
    expect(bad((s) => (s.runs[0]!.properties = { imageName: IMAGES[1] }))).toThrow(`of ${IMAGES[1]}, not ${IMAGES[0]}`);
    expect(() => checkSarif(sarifOf(report, 1), report, IMAGES[0])).toThrow("3 results for the report's 2 vulnerabilities");
    expect(bad((s) => delete s.runs[0]!.results)).toThrow("-1 results for the report's 2 vulnerabilities");
    expect(() => checkSarif('not json', report, IMAGES[0])).toThrow();
    expect(IMAGES.map(sarifFile)).toEqual(['latest.sarif', 'offline.sarif']);
  });

  it('makes one finding for each origin, each vulnerability once with the images it is in', () => {
    const tar = vuln({});
    const glob = vuln({
      id: 'CVE-2026-2',
      pkg: 'glob',
      installed: '13.0.6',
      severity: 'MEDIUM',
      where: 'usr/local/lib/node_modules/npm/node_modules/glob/package.json',
    });
    const ssl = vuln({ id: 'CVE-2026-3', pkg: 'openssl', where: 'os', installed: '4.0.3-r0', fixed: '4.0.4-r0' });
    const c = imageFindings({ [IMAGES[0]]: [tar, glob, ssl], [IMAGES[1]]: [tar] });
    expect(c.covers).toEqual(['image:*']);
    expect(c.findings.map((f) => f.key)).toEqual(['image:node', 'image:system']);
    const node = c.findings[0]!;
    expect(node.title).toBe('Docker image: fixable vulnerabilities in Node.js and its own npm, corepack and Yarn (1 high, 1 medium)');
    expect(node.ids).toEqual(['CVE-2026-1', 'CVE-2026-2']);
    expect(node.body).toMatch(/\| \[CVE-2026-1\]\([^)]+\) tar: something \| high \| tar \| 7\.5\.22 \| 8\.0\.0 \| latest, offline \|/);
    expect(node.body).toMatch(/\| \[CVE-2026-2\].* \| latest \|/);
    // In a code span: no cross-reference in npm's repository.
    expect(node.body).toContain('`npm/cli#10404`');
    expect(node.body.split('\n')[0]).toContain(': `tar 7.5.22`, `glob 13.0.6`.');
    expect(c.findings[1]!.body).toContain('| system |');
    // The same vulnerabilities in another order tell the same; another one tells something else.
    expect(imageFindings({ [IMAGES[0]]: [glob, ssl, tar] }).findings[0]!.told).toBe(node.told);
    const more = imageFindings({ [IMAGES[0]]: [tar, glob, vuln({ id: 'CVE-2026-9' })] }).findings[0]!;
    expect(more.told).not.toBe(node.told);
    // An update says which are new, and nothing when none is.
    expect(more.comment?.(issueBody(node))).toBe('New: CVE-2026-9.');
    expect(node.comment?.(issueBody(more))).toBeUndefined();
    // A vulnerability whose name another one's starts with is still new.
    const twelve = imageFindings({ [IMAGES[0]]: [vuln({ id: 'CVE-2026-12' })] }).findings[0]!;
    expect(imageFindings({ [IMAGES[0]]: [vuln({ id: 'CVE-2026-12' }), tar] }).findings[0]!.comment?.(issueBody(twelve))).toBe(
      'New: CVE-2026-1.',
    );
    // Rows alike but for where or what is installed tell the same in any order.
    const a = vuln({ where: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json' });
    const b = vuln({ where: 'usr/local/lib/node_modules/corepack/node_modules/tar/package.json', installed: '7.5.21' });
    expect(imageFindings({ [IMAGES[0]]: [a, b] }).findings[0]!.told).toBe(imageFindings({ [IMAGES[0]]: [b, a] }).findings[0]!.told);
    // Scored again, the same vulnerabilities tell nothing new (an issue closed by hand stays closed).
    const scored = imageFindings({ [IMAGES[0]]: [{ ...glob, severity: 'CRITICAL' }, tar, ssl], [IMAGES[1]]: [tar] }).findings[0]!;
    expect(scored.told).toBe(node.told);
    expect(scored.title).toContain('1 critical, 1 high');
  });

  it('names a scoped package in a code span, which mentions no one, and at most MAX_PACKAGES of them', () => {
    const f = imageFindings({
      [IMAGES[0]]: [vuln({ pkg: '@isaacs/fs-minipass' }), vuln({ id: 'CVE-2026-2', pkg: '@types/node', where: 'app/x' })],
    });
    const node = f.findings.find((x) => x.key === 'image:node')!;
    expect(node.body.split('\n')[0]).toContain(': `@isaacs/fs-minipass 7.5.22`.');
    expect(node.body).not.toMatch(/(^|[^`\u200b])@isaacs/);
    expect(f.findings.find((x) => x.key === 'image:app')!.body.split('\n')[0]).toContain('`@types/node 7.5.22`');
    const many = Array.from({ length: MAX_PACKAGES + 3 }, (_, i) => vuln({ id: `CVE-2026-${i + 10}`, pkg: `p${i}` }));
    const first = imageFindings({ [IMAGES[0]]: many }).findings[0]!.body.split('\n')[0]!;
    expect(first.match(/`p\d+ 7\.5\.22`/g)).toHaveLength(MAX_PACKAGES);
    expect(first).toMatch(/ and 3 more\.$/);
  });

  it("links only Trivy's addresses that can neither end a cell nor mention anyone, else Aqua's page", () => {
    for (const url of [
      'javascript:alert(1)',
      'https://example.com/x|@victim',
      'https://example.com/a@b',
      'https://e.com/`x`',
      'https://e.com/a\\b',
    ]) {
      const f = imageFindings({ [IMAGES[0]]: [vuln({ url })] }).findings[0]!;
      expect(f.body, url).toContain('[CVE-2026-1](https://avd.aquasec.com/nvd/cve-2026-1)');
    }
    const ok = imageFindings({ [IMAGES[0]]: [vuln({ url: 'https://github.com/advisories/GHSA-xxxx-yyyy-zzzz' })] }).findings[0]!;
    expect(ok.body).toContain('[CVE-2026-1](https://github.com/advisories/GHSA-xxxx-yyyy-zzzz)');
  });

  it("keeps Trivy's text in one cell, mentions no one, links only https addresses, and cuts no character in two", () => {
    const f = imageFindings({
      [IMAGES[0]]: [vuln({ title: `a | b\nc @someone ${'x'.repeat(76)}😀 tail`, url: 'javascript:alert(1)' })],
    }).findings[0]!;
    expect(f.body).toContain('a \\| b c @\u200bsomeone');
    // A path is a code span, its pipes escaped all the same (a table splits its cells at them first).
    const piped = imageFindings({ [IMAGES[0]]: [vuln({ where: 'usr/local/lib/node_modules/npm/a|b`c' })] }).findings[0]!;
    expect(piped.body).toContain("| `usr/local/lib/node_modules/npm/a\\|b'c` |");
    // A backslash of Trivy's before a pipe shows, and the row keeps its seven cells however a backslash is read.
    const slashed = imageFindings({
      [IMAGES[0]]: [vuln({ title: 'a\\|b \\', pkg: 'p\\', installed: '1\\|', where: 'x\\|y\\' })],
    }).findings[0]!;
    const row = slashed.body.split('\n').find((l) => l.startsWith('| [CVE-2026-1]'))!;
    // As a Markdown that counts backslashes reads it: a pipe ends a cell where an even number of them comes before it.
    expect(row.match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(8);
    expect(row).toContain('a\\\\\\|b \\\\');
    expect(row).toContain('`x\\\\\\|y\\\\`');
    expect(f.body).not.toMatch(/(^|[^\u200b])@someone/);
    expect(f.body).toContain('[CVE-2026-1](https://avd.aquasec.com/nvd/cve-2026-1)');
    expect(f.body).not.toContain('javascript:');
    // 80 code points, the emoji whole or not at all, then an ellipsis.
    expect(f.body).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(f.body).toContain('…');
  });

  it('lists at most MAX_ROWS rows, says how many more there are and names them all, so that an update tells only of new ones', () => {
    const many = Array.from({ length: MAX_ROWS + 5 }, (_, i) => vuln({ id: `CVE-2026-${1000 + i}` }));
    const f = imageFindings({ [IMAGES[0]]: many }).findings[0]!;
    expect(f.body.split('\n').filter((l) => l.startsWith('| [CVE-'))).toHaveLength(MAX_ROWS);
    expect(f.body).toContain('…and 5 more: `npx tsx scripts/security-watch.ts` lists them all.');
    expect(f.body).toContain(`<details><summary>All ${MAX_ROWS + 5} vulnerabilities</summary>`);
    expect(f.ids).toHaveLength(MAX_ROWS + 5);
    expect(issueBody(f).length).toBeLessThan(65_536);
    const next = imageFindings({ [IMAGES[0]]: [...many, vuln({ id: 'CVE-2026-9999' })] }).findings[0]!;
    expect(next.comment?.(issueBody(f))).toBe('New: CVE-2026-9999.');
    // An id unlike Trivy's is named as text in the comment too.
    const odd = imageFindings({ [IMAGES[0]]: [vuln({ id: '@someone' })] }).findings[0]!;
    expect(odd.comment?.('nothing')).toBe('New: @\u200bsomeone.');
  });

  it('keeps a body within MAX_BODY, whatever Trivy says, leaving rows out', () => {
    const long = Array.from({ length: 400 }, (_, i) =>
      vuln({
        id: `CVE-2026-${10000 + i}`,
        pkg: `package-${'p'.repeat(70)}-${i}`,
        title: 't'.repeat(200),
        fixed: 'f'.repeat(90),
        where: `w/${'w'.repeat(200)}/${i}`,
      }),
    );
    const f = imageFindings({ [IMAGES[0]]: long, [IMAGES[1]]: long }).findings.find((x) => x.key === 'image:other')!;
    expect(f.body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(issueBody(f).length).toBeLessThan(65_536);
    const shown = f.body.split('\n').filter((l) => l.startsWith('| [CVE-')).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(MAX_ROWS);
    expect(f.body).toContain(`…and ${400 - shown} more`);
    // So many that even their ids alone would not fit, or one id as long as a body: still within it.
    const flood = Array.from({ length: 4000 }, (_, i) => vuln({ id: `CVE-2026-${100000 + i}`, where: 'w' }));
    const g = imageFindings({ [IMAGES[0]]: flood }).findings[0]!;
    expect(g.body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(g.body).toMatch(/, … \(\d+ more\)\n/);
    // Its comment names at most MAX_NEW, whatever the body could not list.
    const said = imageFindings({ [IMAGES[0]]: [...flood, vuln({ id: 'CVE-2027-1' })] }).findings[0]!.comment?.(issueBody(g));
    expect(said).toMatch(new RegExp(`^New: (\\S+, ){${MAX_NEW - 1}}\\S+ and \\d+ more\\.$`));
    const huge = imageFindings({ [IMAGES[0]]: [vuln({ id: `CVE-${'1'.repeat(70_000)}` })] }).findings[0]!;
    expect(huge.body.length).toBeLessThanOrEqual(MAX_BODY);
  });

  it('takes an id unlike Trivy’s, as the issue writes it, for one it already names', () => {
    const odd = imageFindings({ [IMAGES[0]]: [vuln({ id: 'weird id|x' })] }).findings[0]!;
    expect(odd.comment?.(issueBody(odd))).toBeUndefined();
  });
});

describe('the issues', () => {
  const finding = (o: Partial<Finding> = {}): Finding => ({ key: 'node:wsl', told: '24.25.0', title: 'Move it', body: 'Because.', ...o });
  const issue = (number: number, f: Finding, state = 'OPEN', extra: Partial<WatchIssue> = {}): WatchIssue => ({
    number,
    title: f.title,
    body: issueBody(f),
    state,
    ...extra,
  });

  it('marks an issue with its key and what it told of', () => {
    for (const f of [
      finding(),
      finding({ key: 'node-eol:cli-installs', told: '24' }),
      finding({ key: 'image:node', told: 'd9bde87940949a4b' }),
    ])
      expect(parseMarker(`text\n${marker(f)}`)).toEqual({ key: f.key, told: f.told });
    expect(parseMarker('no marker')).toBeUndefined();
    // Trivy's text comes before the watch's own marker, which is the last.
    expect(parseMarker(`<!-- security-watch key=image:other told=x -->\n${marker(finding())}`)).toEqual({
      key: 'node:wsl',
      told: '24.25.0',
    });
    expect(issueBody(finding())).toMatch(/^Because\.\n\n.*security watch.*\n\n<!-- security-watch key=node:wsl told=24\.25\.0 -->$/s);
  });

  it('opens one for a new finding, and leaves one that says the same alone', () => {
    const f = finding();
    expect(planIssues({ findings: [f], covers: ['node:wsl'] }, [])).toEqual([{ kind: 'create', title: 'Move it', body: issueBody(f) }]);
    expect(planIssues({ findings: [f], covers: ['node:wsl'] }, [issue(7, f)])).toEqual([]);
  });

  it('updates it when it changed, with a comment only when there is something new', () => {
    const before = finding();
    const after = finding({ told: '24.26.0', title: 'Move it again', comment: () => 'Another one.' });
    expect(planIssues({ findings: [after], covers: [] }, [issue(7, before)])).toEqual([
      { kind: 'update', number: 7, title: 'Move it again', body: issueBody(after), comment: 'Another one.' },
    ]);
    const quiet = finding({ told: '24.26.0', comment: () => undefined });
    expect(planIssues({ findings: [quiet], covers: [] }, [issue(7, before)])).toEqual([
      { kind: 'update', number: 7, title: 'Move it', body: issueBody(quiet) },
    ]);
    // GitHub giving the body back with other line ends changes nothing.
    expect(
      planIssues({ findings: [before], covers: [] }, [
        issue(7, before, 'OPEN', { body: `${issueBody(before).replace(/\n/g, '\r\n')}\r\n` }),
      ]),
    ).toEqual([]);
    // The same told, but its words changed (a newer release of the line): updated, no comment.
    const reworded = finding({ title: 'Move it to 24.27.0' });
    expect(planIssues({ findings: [reworded], covers: [] }, [issue(7, before)])).toEqual([
      { kind: 'update', number: 7, title: 'Move it to 24.27.0', body: issueBody(reworded) },
    ]);
  });

  it('does not open one again that was closed by hand for the same, but does once it changed', () => {
    const f = finding();
    expect(planIssues({ findings: [f], covers: [] }, [issue(7, f, 'CLOSED')])).toEqual([]);
    const newer = finding({ told: '24.26.0' });
    expect(planIssues({ findings: [newer], covers: [] }, [issue(7, f, 'CLOSED')])).toEqual([
      { kind: 'create', title: 'Move it', body: issueBody(newer) },
    ]);
    // One the watch closed itself (its marker telling of nothing) keeps nothing from being opened again.
    const closedByWatch = issue(7, f, 'CLOSED', { body: `Because.\n\n${marker({ key: f.key, told: GONE })}` });
    expect(planIssues({ findings: [f], covers: [] }, [closedByWatch])).toEqual([{ kind: 'create', title: 'Move it', body: issueBody(f) }]);
  });

  it('closes a second open one, and one whose finding is gone, only where this run could check it', () => {
    const f = finding();
    const gone = (n: number, x: Finding) => issueBody(x).replace(marker(x), marker({ key: x.key, told: GONE }));
    expect(planIssues({ findings: [f], covers: ['node:wsl'] }, [issue(9, f), issue(7, f)])).toEqual([
      { kind: 'close', number: 9, comment: 'Kept in #7.', body: gone(9, f) },
    ]);
    const image = finding({ key: 'image:node', told: 'abc' });
    const eol = finding({ key: 'node-eol:wsl', told: '24' });
    const open = [issue(7, f), issue(8, image), issue(9, eol), { number: 10, title: 'Someone else’s', body: 'no marker', state: 'OPEN' }];
    // Node.js checked, the images not (a scan failed): only the Node.js issues close.
    expect(planIssues({ findings: [], covers: ['node:wsl', 'node-eol:wsl'] }, open)).toEqual([
      { kind: 'close', number: 7, comment: 'The security watch no longer finds this.', body: gone(7, f) },
      { kind: 'close', number: 9, comment: 'The security watch no longer finds this.', body: gone(9, eol) },
    ]);
    expect(planIssues({ findings: [], covers: ['image:*'] }, open).map((a) => a.kind === 'close' && a.number)).toEqual([8]);
    expect(planIssues({ findings: [], covers: [] }, open)).toEqual([]);
  });

  it('keeps them through gh, bodies on its stdin; a dry run reads them and changes nothing', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const existing = finding({ key: 'image:node', told: 'old' });
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      if (args[1] !== 'list') return '';
      // The open ones and the closed ones, read apart.
      return JSON.stringify(
        args[5] === 'open'
          ? [issue(3, existing), issue(4, finding({ key: 'node:cli-installs' }))]
          : [issue(2, finding({ key: 'node:image' }), 'CLOSED')],
      );
    };
    const checked = {
      findings: [finding(), finding({ key: 'image:node', told: 'new', comment: () => 'New: CVE-1.' })],
      covers: ['node:*', 'image:*'],
      lines: [],
      errors: [],
    };
    expect(await keepIssues(checked, true, gh)).toEqual({
      lines: ['Would have: Opened an issue: Move it', 'Would have: Updated #3, with a comment: Move it', 'Would have: Closed #4'],
      errors: [],
    });
    expect(calls.map((c) => c.args.slice(0, 2).join(' ') + ' ' + c.args[5])).toEqual(['issue list open', 'issue list closed']);
    calls.length = 0;
    expect((await keepIssues(checked, false, gh)).errors).toEqual([]);
    expect(calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual([
      'label create security-watch',
      'issue list --label',
      'issue list --label',
      'issue create --title',
      'issue edit 3',
      'issue comment 3',
      'issue edit 4',
      'issue close 4',
    ]);
    expect(calls[3]!.stdin).toContain('<!-- security-watch key=node:wsl told=24.25.0 -->');
    expect(calls[5]!.stdin).toBe('New: CVE-1.');
    // Closed with its marker telling of nothing, so that it keeps nothing from being opened again.
    expect(calls[6]!.stdin).toMatch(/<!-- security-watch key=node:cli-installs told=gone -->$/);
    for (const c of calls) expect(c.args.join(' ')).not.toContain('Because.');
  });

  it('goes on past an action gh refuses, and says it', async () => {
    const gh = async (args: string[]) => {
      if (args[1] === 'list') return '[]';
      if (args[1] === 'create' && args[3] === 'First') throw new Error('gh issue: HTTP 422: body is too long');
      return '';
    };
    const kept = await keepIssues(
      {
        findings: [finding({ key: 'node:wsl', title: 'First' }), finding({ key: 'node:image', title: 'Second' })],
        covers: [],
        lines: [],
        errors: [],
      },
      false,
      gh,
    );
    expect(kept.lines).toEqual(['Opened an issue: Second']);
    expect(kept.errors).toEqual(['Opened an issue: First: gh issue: HTTP 422: body is too long']);
  });
});

describe('a run', () => {
  const responses: Record<string, string> = {
    [NODE_INDEX]: JSON.stringify([
      { version: `v${WSL_NODE.version}`, date: '2026-12-01', security: false },
      { version: `v${NODE_VERSION}`, date: '2026-12-07', security: false },
      { version: 'v24.24.0', date: '2026-12-01', security: false },
    ]),
    [NODE_SCHEDULE]: JSON.stringify({ v24: { end: '2028-04-30' }, v26: { end: '2029-04-30' } }),
    [ELECTRON_REGISTRY]: JSON.stringify({ 'dist-tags': { latest: '45.7.0' } }),
  };
  const fakeFetch =
    (fail?: string) =>
    async (url: string): Promise<Response> =>
      url === fail ? new Response('', { status: 503 }) : new Response(responses[url] ?? '', { status: responses[url] ? 200 : 404 });
  const lockfile = JSON.stringify({ packages: { 'node_modules/electron': { version: '45.7.0' } } });
  const report = trivy([
    {
      Target: 'Node.js',
      Class: 'lang-pkgs',
      Vulnerabilities: [
        {
          VulnerabilityID: 'CVE-1',
          PkgName: 'tar',
          PkgPath: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
          InstalledVersion: '7.5.22',
          FixedVersion: '8.0.0',
          Severity: 'HIGH',
        },
      ],
    },
  ]);

  it("scans each image with the pinned Trivy straight from the registry for linux/amd64, its cache in a volume Docker removes, then reads the image's Node.js", async () => {
    const ran: string[][] = [];
    const run: Run = async (bin, args) => {
      ran.push([bin, ...args]);
      if (args[0] === 'run' && args.includes('--entrypoint')) return 'v24.24.0\n';
      if (args[0] === 'run') return report;
      return '';
    };
    const c = await watch({ fetch: fakeFetch(), run, today: '2026-12-12', lockfile, images: true });
    expect(c.errors).toEqual([]);
    expect(c.findings.map((f) => f.key)).toEqual(['image:node']);
    expect(c.covers).toEqual(expect.arrayContaining(['node:wsl', 'node:cli-installs', 'node:image', 'electron:support', 'image:*']));
    const volume = ran[0]!;
    expect(volume.slice(0, 3)).toEqual(['docker', 'volume', 'create']);
    const scans = ran.filter((r) => r.includes(TRIVY));
    expect(scans.map((s) => s[s.length - 1])).toEqual([...IMAGES]);
    for (const s of scans) {
      expect(s).toEqual(
        expect.arrayContaining([
          '--image-src',
          'remote',
          '--platform',
          'linux/amd64',
          '--ignore-unfixed',
          '--scanners',
          'vuln',
          '--severity',
          'CRITICAL,HIGH,MEDIUM',
        ]),
      );
      expect(s).toContain(`${volume[3]}:/root/.cache/trivy`);
      // No Docker socket for it.
      expect(s.join(' ')).not.toContain('docker.sock');
    }
    expect(ran.filter((r) => r[1] === 'pull')).toEqual([]);
    expect(ran.filter((r) => r[1] === 'volume' && r[2] === 'rm')).toEqual([['docker', 'volume', 'rm', '--force', volume[3]]]);
    // Node.js read once, from the image the first scan read, by its digest (no tag touched), and removed again.
    const node = ran.filter((r) => r.includes('--entrypoint'));
    expect(node).toEqual([['docker', 'run', '--rm', '--platform', 'linux/amd64', '--entrypoint', 'node', DIGEST, '--version']]);
    // Only Trivy names the image's tag: nothing pulls, replaces or removes it.
    expect(ran.filter((r) => !r.includes(TRIVY)).flat()).not.toContain(IMAGES[0]);
    expect(ran.some((r) => r.includes('--pull'))).toBe(false);
    expect(ran[ran.length - 1]).toEqual(['docker', 'image', 'rm', DIGEST]);
  });

  it("keeps what the scans found when the image's Node.js cannot be read, or Trivy names no digest", async () => {
    const failing: Run = async (_bin, args) => {
      if (args.includes('--entrypoint')) throw new Error('docker run: exec format error');
      if (args[0] === 'run') return report;
      return '';
    };
    const c = await watch({ fetch: fakeFetch(), run: failing, today: '2026-12-12', lockfile, images: true });
    expect(c.errors).toEqual(["The image's Node.js: docker run: exec format error"]);
    expect(c.findings.map((f) => f.key)).toEqual(['image:node']);
    expect(c.covers).toContain('image:*');
    expect(c.covers).not.toContain('node:image');
    const ran: string[][] = [];
    const noDigest: Run = async (bin, args) => {
      ran.push([bin, ...args]);
      return args[0] === 'run' ? report.replace(DIGEST, 'someone/else@sha256:x') : '';
    };
    const d = await watch({ fetch: fakeFetch(), run: noDigest, today: '2026-12-12', lockfile, images: true });
    expect(d.errors).toEqual([`The image's Node.js: Trivy's report names no digest of ${IMAGES[0]}`]);
    expect(d.covers).toContain('image:*');
    expect(ran.some((r) => r.includes('--entrypoint'))).toBe(false);
  });

  it('removes its volume when a scan fails, and a cleanup that fails takes nothing found away', async () => {
    const ran: string[][] = [];
    const failing: Run = async (bin, args) => {
      ran.push([bin, ...args]);
      if (args.includes(TRIVY)) throw new Error('docker run: MANIFEST_UNKNOWN');
      return '';
    };
    const c = await watch({ fetch: fakeFetch(), run: failing, today: '2026-12-12', lockfile, images: true });
    expect(c.errors).toEqual(['The images: docker run: MANIFEST_UNKNOWN']);
    expect(c.covers).not.toContain('image:*');
    expect(ran.some((r) => r[1] === 'volume' && r[2] === 'rm')).toBe(true);
    const messy: Run = async (_bin, args) => {
      if (args[0] === 'volume' && args[1] === 'rm') throw new Error('volume in use');
      if (args[0] === 'image' && args[1] === 'rm') throw new Error('image in use');
      if (args[0] === 'run') return args.includes('--entrypoint') ? 'v24.24.0' : report;
      return '';
    };
    const d = await watch({ fetch: fakeFetch(), run: messy, today: '2026-12-12', lockfile, images: true });
    expect(d.errors).toEqual([]);
    expect(d.findings.map((f) => f.key)).toEqual(['image:node']);
  });

  it("writes each image's SARIF from Trivy's conversion of the same report, checked, and none for an image it could not scan or convert", async () => {
    const dir = join(scratch, 'sarif');
    // Each report naming the image scanned, as Trivy's does.
    const named = (image: string) => report.replace('"ArtifactName":"x"', `"ArtifactName":${JSON.stringify(image)}`);
    const ran: string[][] = [];
    let convert = (r: string) => sarifOf(r);
    const run: Run = async (bin, args) => {
      ran.push([bin, ...args]);
      if (args.includes('convert')) {
        const mount = args[args.indexOf('--volume') + 1]!;
        return convert(readFileSync(join(mount.slice(0, -':/in:ro'.length), 'report.json'), 'utf8'));
      }
      if (args[0] === 'run' && args.includes('--entrypoint')) return 'v24.24.0\n';
      if (args[0] === 'run') return named(args[args.length - 1]!);
      return '';
    };
    const c = await watch({ fetch: fakeFetch(), run, today: '2026-12-12', lockfile, images: true, sarif: dir });
    expect(c.errors).toEqual([]);
    for (const image of IMAGES) expect(readFileSync(join(dir, sarifFile(image)), 'utf8')).toBe(sarifOf(named(image)));
    // Trivy's own conversion, of a copy of the report it reads only, in a folder of its own for each image
    // (never a file written over), with no network, and that copy removed.
    const converts = ran.filter((r) => r.includes('convert'));
    expect(converts).toHaveLength(IMAGES.length);
    expect(new Set(converts.map((r) => r[r.indexOf('--volume') + 1])).size).toBe(IMAGES.length);
    for (const r of converts) {
      const mount = r[r.indexOf('--volume') + 1]!;
      expect(r).toEqual([
        'docker',
        'run',
        '--rm',
        '--network',
        'none',
        '--volume',
        mount,
        TRIVY,
        'convert',
        '--format',
        'sarif',
        '--quiet',
        '/in/report.json',
      ]);
      expect(mount.endsWith(':/in:ro')).toBe(true);
      expect(existsSync(mount.slice(0, -':/in:ro'.length))).toBe(false);
    }
    // One whose conversion fails, or does not check: an error of its own, its file not written, an earlier
    // run's removed; the issues as the scans found them.
    writeFileSync(join(dir, 'offline.sarif'), 'an earlier run');
    convert = (r) => {
      if (r.includes(':offline')) throw new Error('docker run: convert failed');
      return sarifOf(r, 1);
    };
    const d = await watch({ fetch: fakeFetch(), run, today: '2026-12-12', lockfile, images: true, sarif: dir });
    expect(d.errors).toEqual([
      `The SARIF of ${IMAGES[0]}: 2 results for the report's 1 vulnerabilities`,
      `The SARIF of ${IMAGES[1]}: docker run: convert failed`,
    ]);
    expect(d.findings.map((f) => f.key)).toEqual(['image:node']);
    expect(d.covers).toContain('image:*');
    for (const image of IMAGES) expect(existsSync(join(dir, sarifFile(image)))).toBe(false);
    // A scan that fails: no file at all, nothing converted.
    writeFileSync(join(dir, 'latest.sarif'), 'an earlier run');
    const before = ran.length;
    const failing: Run = async (bin, args) => {
      ran.push([bin, ...args]);
      if (args.includes(TRIVY)) throw new Error('docker run: MANIFEST_UNKNOWN');
      return '';
    };
    const e = await watch({ fetch: fakeFetch(), run: failing, today: '2026-12-12', lockfile, images: true, sarif: dir });
    expect(e.errors).toEqual(['The images: docker run: MANIFEST_UNKNOWN']);
    for (const image of IMAGES) expect(existsSync(join(dir, sarifFile(image)))).toBe(false);
    expect(ran.slice(before).some((r) => r.includes('convert'))).toBe(false);
  });

  it('says what it could not check, and covers nothing of it', async () => {
    const run: Run = async (_bin, args) => {
      if (args[0] === 'volume') throw new Error('docker volume: Cannot connect to the Docker daemon');
      return '';
    };
    const c = await watch({ fetch: fakeFetch(NODE_INDEX), run, today: '2026-12-12', lockfile, images: true });
    expect(c.errors).toEqual([
      'Node.js: https://nodejs.org/dist/index.json: HTTP 503',
      'The images: docker volume: Cannot connect to the Docker daemon',
    ]);
    expect(c.covers).toEqual(['electron:support']);
    // Without the images, nothing is pulled.
    const none: string[][] = [];
    const d = await watch({
      fetch: fakeFetch(),
      run: async (b, a) => (none.push([b, ...a]), ''),
      today: '2026-12-12',
      lockfile,
      images: false,
    });
    expect(none).toEqual([]);
    expect(d.errors).toEqual([]);
    expect(d.covers).not.toContain('image:*');
  });
});

describe('its command line and its workflow', () => {
  it('takes its options, and refuses others', () => {
    expect(parseArgs([])).toEqual({ issues: false, dryRun: false, images: true });
    expect(parseArgs(['--issues', '--dry-run', '--no-images'])).toEqual({ issues: true, dryRun: true, images: false });
    expect(parseArgs(['--issues', '--sarif', 'out'])).toEqual({ issues: true, dryRun: false, images: true, sarif: 'out' });
    expect(() => parseArgs(['--sarif'])).toThrow('--sarif needs a folder');
    expect(() => parseArgs(['--sarif', '--issues'])).toThrow('--sarif needs a folder');
    expect(() => parseArgs(['--sarif', 'out', '--no-images'])).toThrow('--sarif goes with the images, not --no-images');
    expect(() => parseArgs(['--dry-run'])).toThrow('--dry-run goes with --issues');
    expect(() => parseArgs(['--fix'])).toThrow('Unknown option: --fix');
    expect(today(new Date('2026-12-11T16:30:00Z'))).toBe('2026-12-12');
  });

  it('runs daily on the project only, writing issues and code scanning alerts only outside a pull request, whose run changes none', () => {
    const wf = repo('.github/workflows/security-watch.yml');
    expect(wf).toContain("- cron: '41 0 * * *'");
    expect(wf).toContain('permissions: {}');
    const [, watchJob, uploadJob, tryJob] = wf.split(/\n  (?=watch:|code-scanning:|try:)/);
    expect(watchJob).toContain("if: github.repository == 'Agentic-System-Lab/harness-relay' && github.event_name != 'pull_request'");
    expect(watchJob).toContain('issues: write');
    expect(watchJob).toContain('run: npx tsx scripts/security-watch.ts --issues --sarif security-watch-sarif\n');
    // The watch runs npm's packages, so its token never writes code scanning: it keeps the SARIF it wrote,
    // whatever else failed, for a job of its own that runs nothing of the repository's.
    expect(watchJob).not.toContain('security-events');
    expect(watchJob).toContain(`      - name: Keep the images' findings for code scanning
        id: sarif
        if: \${{ !cancelled() }}
        uses: actions/upload-artifact@v7
        with:
          name: security-watch-sarif
          path: security-watch-sarif/*.sarif
          if-no-files-found: ignore
`);
    expect(watchJob).toContain('sarif: ${{ steps.sarif.outputs.artifact-id }}');
    expect(uploadJob).toContain('needs: watch');
    expect(uploadJob).toContain("if: ${{ !cancelled() && needs.watch.outputs.sarif != '' }}");
    expect(uploadJob).toContain('    permissions:\n      contents: read\n      security-events: write\n    steps:');
    expect(uploadJob).not.toMatch(/actions\/checkout@|actions\/setup-node@|\brun:/);
    expect(uploadJob).toContain('name: security-watch-sarif\n          path: security-watch-sarif\n');
    // Each image's SARIF in a category of its own, only when written.
    for (const tag of ['latest', 'offline'])
      expect(uploadJob).toContain(
        `        if: \${{ hashFiles('security-watch-sarif/${tag}.sarif') != '' }}
        uses: github/codeql-action/upload-sarif@v4
        with:
          sarif_file: security-watch-sarif/${tag}.sarif
          category: security-watch-${tag}
`,
      );
    expect(tryJob).toContain("if: github.event_name == 'pull_request'");
    expect(tryJob).toContain('issues: read');
    expect(tryJob).not.toContain('issues: write');
    expect(tryJob).not.toContain('security-events');
    expect(tryJob).not.toContain('upload-sarif');
    expect(tryJob).not.toContain('upload-artifact');
    expect(tryJob).toContain('run: npx tsx scripts/security-watch.ts --issues --dry-run --sarif security-watch-sarif');
    for (const job of [watchJob!, tryJob!]) expect(job).toContain('persist-credentials: false');
  });

  it("has Dependabot propose the desktop app's newer Electron", () => {
    const d = repo('.github/dependabot.yml');
    expect(d).toMatch(/package-ecosystem: npm\n\s+directory: \/desktop\n/);
    expect(d).toMatch(/allow:\n\s+- dependency-name: electron\n/);
  });
});

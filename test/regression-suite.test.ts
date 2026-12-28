import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  allRegisteredE2eSpecs,
  allRegisteredVitestFiles,
  discoveredE2eRegressionSpecs,
  discoveredRegressionTests,
  E2E_REGRESSION_SPECS,
  formatSummary,
  isMainModule,
  parseArgs,
  REGRESSION_CATEGORIES,
  REGRESSION_SUITES,
  selectedFiles,
  unregisteredE2eRegressionSpecs,
  unregisteredRegressionTests,
} from '../scripts/regression-tests';
import { stuck } from './timeouts';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** Extracts a single top-level job block (under `jobs:`) from a GitHub Actions workflow file. */
function jobBlock(workflow: string, jobId: string): string {
  const jobsIdx = workflow.indexOf('\njobs:\n');
  expect(jobsIdx, 'missing jobs: section in workflow').toBeGreaterThanOrEqual(0);
  const body = workflow.slice(jobsIdx + '\njobs:\n'.length);
  const lines = body.split('\n');
  const start = lines.findIndex((l) => l === `  ${jobId}:`);
  expect(start, `missing job ${jobId}`).toBeGreaterThanOrEqual(0);
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^ {2}[\w-]+:$/.test(line) || /^\S/.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
}

/** Splits a job block's `steps:` into individual step chunks (each starting at `- `). */
function stepBlocks(job: string): string[] {
  const idx = job.indexOf('\n    steps:\n');
  expect(idx, 'missing steps: section in job').toBeGreaterThanOrEqual(0);
  return job
    .slice(idx + '\n    steps:\n'.length)
    .split(/\n(?= {6}- )/)
    .filter(Boolean);
}

describe('regression suite manifest and runner', () => {
  it('lists existing, deduplicated files across security, performance, and E2E regression suites', () => {
    const vitestFiles = allRegisteredVitestFiles();
    expect(new Set(vitestFiles).size).toBe(vitestFiles.length);
    for (const file of vitestFiles) {
      expect(existsSync(join(ROOT, file)), `missing Vitest regression file: ${file}`).toBe(true);
    }

    const e2eFiles = allRegisteredE2eSpecs();
    expect(new Set(e2eFiles).size).toBe(e2eFiles.length);
    for (const file of e2eFiles) {
      expect(existsSync(join(ROOT, file)), `missing E2E regression spec: ${file}`).toBe(true);
    }

    // Core security, sandbox, concurrency, formal verification, and performance suites are explicitly registered.
    expect(REGRESSION_SUITES.security).toEqual(
      expect.arrayContaining([
        'test/security-invariants.test.ts',
        'test/security-audit-regressions.test.ts',
        'test/bend-security-regressions.test.ts',
        'test/concurrency-audit-regressions.test.ts',
        'test/immediate-safety-gates.test.ts',
        'test/unattended-safety-gates.test.ts',
        'test/bend-verify.test.ts',
        'test/security-watch.test.ts',
        'test/relaySandbox-leftovers.test.ts',
        'test/relaySandbox-queued-ask.test.ts',
        'test/relaySandbox.test.ts',
        'test/sandboxProcs.test.ts',
        'test/read-only-command.test.ts',
        'test/protect.test.ts',
        'test/writeGuard.test.ts',
        'test/redact.test.ts',
        'test/secrets.test.ts',
        'test/regression-suite.test.ts',
      ]),
    );
    expect(REGRESSION_SUITES.performance).toEqual(
      expect.arrayContaining([
        'test/perf-ram-regression.test.ts',
        'test/linear-commands.test.ts',
        'test/linear-text.test.ts',
        'test/delimited-web.test.ts',
        'test/markdownGate.test.ts',
        'test/runtime-limits.test.ts',
      ]),
    );
    expect(E2E_REGRESSION_SPECS.security).toEqual(
      expect.arrayContaining(['e2e/specs/sandbox.spec.ts', 'e2e/specs/handoffs.spec.ts', 'e2e/specs/signin.spec.ts']),
    );
    expect(E2E_REGRESSION_SPECS.performance).toEqual(
      expect.arrayContaining(['e2e/specs/markdown-limits.spec.ts', 'e2e/specs/limits.spec.ts']),
    );
  });

  it('registers every discovered Vitest and E2E security, safety, performance, linear-time, and regression test file', () => {
    expect(unregisteredRegressionTests(ROOT)).toEqual([]);
    expect(unregisteredE2eRegressionSpecs(ROOT)).toEqual([]);
  });

  it('detects newly added unregistered Vitest and E2E security or performance regression files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-reg-discover-'));
    try {
      mkdirSync(join(dir, 'test', 'fixtures'), { recursive: true });
      mkdirSync(join(dir, 'e2e', 'specs'), { recursive: true });
      writeFileSync(join(dir, 'test', 'new-security-regression.test.ts'), '');
      writeFileSync(join(dir, 'test', 'api-perf.test.ts'), '');
      writeFileSync(join(dir, 'test', 'extra-safety-gates.test.ts'), '');
      writeFileSync(join(dir, 'test', 'linear-markdown.test.ts'), '');
      writeFileSync(join(dir, 'test', 'ordinary.test.ts'), '');
      // Files inside test/fixtures are ignored.
      writeFileSync(join(dir, 'test', 'fixtures', 'ignored-security.test.ts'), '');

      writeFileSync(join(dir, 'e2e', 'specs', 'new-security.spec.ts'), '');
      writeFileSync(join(dir, 'e2e', 'specs', 'scroll-perf.spec.ts'), '');
      writeFileSync(join(dir, 'e2e', 'specs', 'chat.spec.ts'), '');

      expect(discoveredRegressionTests(dir)).toEqual([
        'test/api-perf.test.ts',
        'test/extra-safety-gates.test.ts',
        'test/linear-markdown.test.ts',
        'test/new-security-regression.test.ts',
      ]);
      expect(unregisteredRegressionTests(dir)).toEqual([
        'test/api-perf.test.ts',
        'test/extra-safety-gates.test.ts',
        'test/linear-markdown.test.ts',
        'test/new-security-regression.test.ts',
      ]);

      expect(discoveredE2eRegressionSpecs(dir)).toEqual(['e2e/specs/new-security.spec.ts', 'e2e/specs/scroll-perf.spec.ts']);
      expect(unregisteredE2eRegressionSpecs(dir)).toEqual(['e2e/specs/new-security.spec.ts', 'e2e/specs/scroll-perf.spec.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses CLI options strictly and selects the right suites', () => {
    expect(parseArgs([])).toEqual({ only: undefined, e2e: false, list: false, help: false, passthrough: [] });
    expect(parseArgs(['--help'])).toEqual({ only: undefined, e2e: false, list: false, help: true, passthrough: [] });
    expect(parseArgs(['-h'])).toEqual({ only: undefined, e2e: false, list: false, help: true, passthrough: [] });
    expect(parseArgs(['--only', 'security', '--list'])).toEqual({
      only: 'security',
      e2e: false,
      list: true,
      help: false,
      passthrough: [],
    });
    expect(parseArgs(['--only=performance', '--e2e', '--', '--reporter=line'])).toEqual({
      only: 'performance',
      e2e: true,
      list: false,
      help: false,
      passthrough: ['--reporter=line'],
    });
    expect(() => parseArgs(['--only', 'unknown'])).toThrow(/Invalid --only/);
    expect(() => parseArgs(['--only'])).toThrow(/Invalid --only/);
    expect(() => parseArgs(['--only='])).toThrow(/Invalid --only/);
    expect(() => parseArgs(['--only', 'security', '--only', 'performance'])).toThrow(/Duplicate --only/);
    expect(() => parseArgs(['--bogus'])).toThrow(/Unknown option/);

    expect(selectedFiles({ e2e: false })).toEqual(allRegisteredVitestFiles());
    expect(selectedFiles({ e2e: false, only: 'security' })).toEqual([...REGRESSION_SUITES.security]);
    expect(selectedFiles({ e2e: false, only: 'performance' })).toEqual([...REGRESSION_SUITES.performance]);
    expect(selectedFiles({ e2e: true })).toEqual(allRegisteredE2eSpecs());
    expect(selectedFiles({ e2e: true, only: 'security' })).toEqual([...E2E_REGRESSION_SPECS.security]);
    expect(selectedFiles({ e2e: true, only: 'performance' })).toEqual([...E2E_REGRESSION_SPECS.performance]);
  });

  it('formats Markdown summaries with trailing blank line for consecutive GitHub step summaries', () => {
    const passed = formatSummary({
      only: 'security',
      e2e: false,
      files: ['test/security-invariants.test.ts'],
      ok: true,
      durationMs: 1234,
    });
    expect(passed).toContain('### Unit & integration regressions — security (passed in 1.2s)');
    expect(passed).toContain('- `test/security-invariants.test.ts`');
    expect(passed.endsWith('\n\n')).toBe(true);

    const failed = formatSummary({
      e2e: true,
      files: ['e2e/specs/sandbox.spec.ts'],
      ok: false,
      durationMs: 500,
    });
    expect(failed).toContain('### Browser E2E regressions — all (security + performance) (failed in 0.5s)');
    expect(failed.endsWith('\n\n')).toBe(true);
  });

  it('matches main-module paths case-insensitively on Windows', () => {
    const scriptPath = join(ROOT, 'scripts', 'regression-tests.ts');
    const url = pathToFileURL(scriptPath).href;
    expect(isMainModule(scriptPath, url, process.platform)).toBe(true);
    expect(isMainModule(scriptPath.toUpperCase(), url, 'win32')).toBe(true);
    expect(isMainModule(undefined, url, process.platform)).toBe(false);
  });

  it(
    'supports --list, --e2e --list, --help, and exits with code 2 on invalid options',
    () => {
      const tsx = pathToFileURL(resolve(ROOT, 'node_modules/tsx/dist/loader.mjs')).href;
      const runCli = (args: string[]) =>
        spawnSync(process.execPath, ['--import', tsx, join(ROOT, 'scripts', 'regression-tests.ts'), ...args], {
          cwd: ROOT,
          encoding: 'utf8',
        });

      const unit = runCli(['--list']);
      expect(unit.status, unit.stderr).toBe(0);
      expect(unit.stdout.trim().split(/\r?\n/)).toEqual(allRegisteredVitestFiles());

      const e2e = runCli(['--e2e', '--list']);
      expect(e2e.status, e2e.stderr).toBe(0);
      expect(e2e.stdout.trim().split(/\r?\n/)).toEqual(allRegisteredE2eSpecs());

      const help = runCli(['--help']);
      expect(help.status, help.stderr).toBe(0);
      expect(help.stdout).toContain('Usage:');

      const bad = runCli(['--unknown-flag']);
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain('Unknown option');
    },
    stuck(20_000),
  );
});

describe('CI pull-request regression enforcement', () => {
  it('defines npm scripts for all regression targets in package.json', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:regression']).toBe('tsx scripts/regression-tests.ts');
    expect(pkg.scripts['test:regression:security']).toBe('tsx scripts/regression-tests.ts --only security');
    expect(pkg.scripts['test:regression:perf']).toBe('tsx scripts/regression-tests.ts --only performance');
    expect(pkg.scripts['test:regression:e2e']).toBe('tsx scripts/regression-tests.ts --e2e');
  });

  it('runs the ungated security & performance regression job on every PR and requires it in CI passed', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toMatch(/\non:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]\n/);

    const checkJob = jobBlock(ci, 'check');
    const regJob = jobBlock(ci, 'regression');
    const passedJob = jobBlock(ci, 'passed');

    // No job-level `if:` condition — runs unconditionally on every PR (including maintainer PRs) and every push to main.
    expect(regJob.match(/^ {4}if: .*$/gm) ?? []).toEqual([]);

    // Required by the single branch-protection check (`CI passed`).
    const passedNeeds = passedJob.match(/^ {4}needs: \[([^\]]+)\]$/m)?.[1]?.split(/,\s*/);
    expect(passedNeeds).toContain('regression');

    // Keeps Bend 2 version and SHA-256 checksum in lockstep with `check`.
    const bendPin = (block: string) => ({
      version: block.match(/BEND_VERSION:\s*(\S+)/)?.[1],
      sha256: block.match(/BEND_SHA256:\s*(\S+)/)?.[1],
    });
    expect(bendPin(regJob).version).toBeTruthy();
    expect(bendPin(regJob).sha256).toBeTruthy();
    expect(bendPin(regJob)).toEqual(bendPin(checkJob));

    // Scope required environment variables to their exact steps inside `regression`.
    const steps = stepBlocks(regJob);
    const securityStep = steps.find((s) => s.includes('run: npm run test:regression:security'));
    const perfStep = steps.find((s) => s.includes('run: npm run test:regression:perf'));
    const sandboxStep = steps.find((s) => s.includes('run: npx tsx scripts/sandbox-check.ts'));
    const e2eStep = steps.find((s) => s.includes('run: npm run test:regression:e2e'));

    expect(securityStep, 'missing security regression step').toBeDefined();
    expect(securityStep).toContain("BEND_REQUIRED: '1'");
    expect(perfStep, 'missing performance regression step').toBeDefined();
    expect(sandboxStep, 'missing real OS sandbox check step').toBeDefined();
    expect(e2eStep, 'missing browser E2E regression step').toBeDefined();
    expect(e2eStep).toContain("E2E_REQUIRE_RELAY_SANDBOX: '1'");
    expect(REGRESSION_CATEGORIES).toEqual(['security', 'performance']);
  });
});

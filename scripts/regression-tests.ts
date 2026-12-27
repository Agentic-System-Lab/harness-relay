/**
 * Canonical manifest and runner for Harness Relay's security, concurrency, formal-verification,
 * and performance regression suites.
 *
 * Every pull request and push to main runs this suite unconditionally in `.github/workflows/ci.yml`
 * (`regression` job) alongside the real Linux OS sandbox check (`scripts/sandbox-check.ts`) and the
 * browser security/performance E2E regression specs.
 *
 * Usage:
 *   npm run test:regression              # all security + performance Vitest regression suites
 *   npm run test:regression:security     # security, safety gates, sandbox, concurrency, Bend 2 proofs
 *   npm run test:regression:perf         # performance, RAM bounds, linear-time/ReDoS, limits
 *   npm run test:regression:e2e          # browser security & performance E2E regression specs
 *   npm run test:regression -- -- <args> # pass extra flags through to Vitest/Playwright
 *   npx tsx scripts/regression-tests.ts [--only security|performance] [--e2e] [--list] [--help] [-- <extra args>]
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export const REGRESSION_CATEGORIES = ['security', 'performance'] as const;
export type RegressionCategory = (typeof REGRESSION_CATEGORIES)[number];

/**
 * Every Vitest security, sandbox, concurrency, formal-verification, and performance regression
 * test file. `test/regression-suite.test.ts` verifies that all files listed here exist and that
 * every new test file matching `DISCOVERY_PATTERNS` is registered so none can silently miss CI.
 */
export const REGRESSION_SUITES: Record<RegressionCategory, readonly string[]> = {
  security: [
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
    'test/external-bots.test.ts',
    'test/orchestrator-external-bots.test.ts',
    'test/regression-suite.test.ts',
  ],
  performance: [
    'test/perf-ram-regression.test.ts',
    'test/linear-commands.test.ts',
    'test/linear-text.test.ts',
    'test/delimited-web.test.ts',
    'test/markdownGate.test.ts',
    'test/runtime-limits.test.ts',
  ],
};

/**
 * Real-browser Playwright E2E regression specs covering OS sandbox isolation, secret handoffs &
 * fixed-command pinning, sign-in/session security, Markdown DoS / main-thread stall protection,
 * and runtime limits.
 */
export const E2E_REGRESSION_SPECS: Record<RegressionCategory, readonly string[]> = {
  security: ['e2e/specs/sandbox.spec.ts', 'e2e/specs/handoffs.spec.ts', 'e2e/specs/signin.spec.ts'],
  performance: ['e2e/specs/markdown-limits.spec.ts', 'e2e/specs/limits.spec.ts'],
};

/**
 * Basename patterns for `test/**\/*.test.ts` files that MUST be registered in `REGRESSION_SUITES`.
 * Adding a new security, safety-gate, performance, linear-time, or regression test file without
 * registering it here fails both `test/regression-suite.test.ts` and `npm run test:regression`.
 */
export const DISCOVERY_PATTERNS: readonly RegExp[] = [
  /(?:^|[-_])regressions?\.test\.ts$/i,
  /(?:^|[-_])security(?:[-_.]|$)/i,
  /(?:^|[-_])perf(?:[-_.]|$)/i,
  /(?:^|[-_])safety-gates?\.test\.ts$/i,
  /^linear-.*\.test\.ts$/i,
  /^bend-verify\.test\.ts$/i,
  /^runtime-limits\.test\.ts$/i,
];

/**
 * Basename patterns for `e2e/specs/**\/*.spec.ts` files that MUST be registered in
 * `E2E_REGRESSION_SPECS` so newly added E2E security/performance regression specs never silently
 * miss PR CI (where `e2e.yml` is skipped for maintainer PRs).
 */
export const E2E_DISCOVERY_PATTERNS: readonly RegExp[] = [
  /(?:^|[-_])regressions?\.spec\.ts$/i,
  /(?:^|[-_])security(?:[-_.]|$)/i,
  /(?:^|[-_])perf(?:[-_.]|$)/i,
  /(?:^|[-_])safety-gates?\.spec\.ts$/i,
  /^sandbox\.spec\.ts$/i,
  /^handoffs\.spec\.ts$/i,
  /^signin\.spec\.ts$/i,
  /^markdown-limits\.spec\.ts$/i,
  /^limits\.spec\.ts$/i,
];

export interface ParsedArgs {
  only?: RegressionCategory;
  e2e: boolean;
  list: boolean;
  help: boolean;
  passthrough: string[];
}

export const USAGE = [
  'Usage: npx tsx scripts/regression-tests.ts [options] [-- <runner args>]',
  '',
  'Options:',
  '  --only <security|performance>  Run only one regression category',
  '  --e2e                          Run the Playwright browser regression specs',
  '  --list                         Print the selected test files and exit',
  '  -h, --help                     Show this help text',
  '',
  'Examples:',
  '  npm run test:regression',
  '  npm run test:regression:security',
  '  npm run test:regression:perf',
  '  npm run test:regression:e2e',
  '  npm run test:regression -- -- --reporter=verbose',
].join('\n');

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let only: RegressionCategory | undefined;
  let e2e = false;
  let list = false;
  let help = false;
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--e2e') {
      e2e = true;
      continue;
    }
    if (arg === '--list') {
      list = true;
      continue;
    }
    if (arg === '--only' || arg.startsWith('--only=')) {
      if (only !== undefined) {
        throw new Error(`Duplicate --only option (already set to "${only}")`);
      }
      const value = arg === '--only' ? argv[++i] : arg.slice('--only='.length);
      if (!value || !REGRESSION_CATEGORIES.includes(value as RegressionCategory)) {
        throw new Error(`Invalid --only value "${value ?? ''}". Expected one of: ${REGRESSION_CATEGORIES.join(', ')}`);
      }
      only = value as RegressionCategory;
      continue;
    }
    throw new Error(`Unknown option: ${arg} (pass runner flags after \`--\`, or run with \`--help\`)`);
  }

  return { only, e2e, list, help, passthrough };
}

export function allRegisteredVitestFiles(): string[] {
  return REGRESSION_CATEGORIES.flatMap((category) => [...REGRESSION_SUITES[category]]);
}

export function allRegisteredE2eSpecs(): string[] {
  return REGRESSION_CATEGORIES.flatMap((category) => [...E2E_REGRESSION_SPECS[category]]);
}

export function selectedFiles(opts: Pick<ParsedArgs, 'only' | 'e2e'>): string[] {
  const source = opts.e2e ? E2E_REGRESSION_SPECS : REGRESSION_SUITES;
  const categories: readonly RegressionCategory[] = opts.only ? [opts.only] : REGRESSION_CATEGORIES;
  return categories.flatMap((category) => [...source[category]]);
}

function discoverMatching(rootDir: string, relDir: string, suffix: string, patterns: readonly RegExp[], skipDirs: Set<string>): string[] {
  const baseDir = join(rootDir, relDir);
  if (!existsSync(baseDir)) return [];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        if (patterns.some((re) => re.test(entry.name))) {
          found.push(relative(rootDir, full).split(sep).join('/'));
        }
      }
    }
  };
  walk(baseDir);
  return found.sort();
}

/** Walks `test/` and returns every `*.test.ts` file whose basename matches `DISCOVERY_PATTERNS`. */
export function discoveredRegressionTests(rootDir = ROOT): string[] {
  return discoverMatching(rootDir, 'test', '.test.ts', DISCOVERY_PATTERNS, new Set(['fixtures']));
}

/** Returns discovered Vitest regression test files not listed in `REGRESSION_SUITES`. */
export function unregisteredRegressionTests(rootDir = ROOT): string[] {
  const registered = new Set(allRegisteredVitestFiles());
  return discoveredRegressionTests(rootDir).filter((file) => !registered.has(file));
}

/** Walks `e2e/specs/` and returns every `*.spec.ts` file whose basename matches `E2E_DISCOVERY_PATTERNS`. */
export function discoveredE2eRegressionSpecs(rootDir = ROOT): string[] {
  return discoverMatching(rootDir, join('e2e', 'specs'), '.spec.ts', E2E_DISCOVERY_PATTERNS, new Set());
}

/** Returns discovered E2E regression spec files not listed in `E2E_REGRESSION_SPECS`. */
export function unregisteredE2eRegressionSpecs(rootDir = ROOT): string[] {
  const registered = new Set(allRegisteredE2eSpecs());
  return discoveredE2eRegressionSpecs(rootDir).filter((file) => !registered.has(file));
}

/** Formats a Markdown summary block for GitHub Actions `$GITHUB_STEP_SUMMARY` with a trailing blank line. */
export function formatSummary(opts: {
  only?: RegressionCategory;
  e2e: boolean;
  files: readonly string[];
  ok: boolean;
  durationMs: number;
}): string {
  const kind = opts.e2e ? 'Browser E2E regressions' : 'Unit & integration regressions';
  const scope = opts.only ?? 'all (security + performance)';
  const secs = (opts.durationMs / 1000).toFixed(1);
  const status = opts.ok ? 'passed' : 'failed';
  return [`### ${kind} — ${scope} (${status} in ${secs}s)`, '', ...opts.files.map((file) => `- \`${file}\``), '', ''].join('\n');
}

function canonicalPath(p: string): string {
  const resolved = resolve(p);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function isMainModule(argv1: string | undefined, moduleUrl: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!argv1) return false;
  const left = canonicalPath(argv1);
  const right = canonicalPath(fileURLToPath(moduleUrl));
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function main(argv: readonly string[]): number {
  let opts: ParsedArgs;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  const missingUnit = unregisteredRegressionTests(ROOT);
  const missingE2e = unregisteredE2eRegressionSpecs(ROOT);
  if (missingUnit.length > 0 || missingE2e.length > 0) {
    const lines = [
      ...missingUnit.map((f) => `  - ${f} (add to REGRESSION_SUITES)`),
      ...missingE2e.map((f) => `  - ${f} (add to E2E_REGRESSION_SPECS)`),
    ];
    console.error(`Unregistered regression test file(s) found in scripts/regression-tests.ts:\n${lines.join('\n')}`);
    return 1;
  }

  const files = selectedFiles(opts);
  const nonexistent = files.filter((file) => !existsSync(join(ROOT, file)));
  if (nonexistent.length > 0) {
    console.error(`Missing regression test file(s):\n${nonexistent.map((f) => `  - ${f}`).join('\n')}`);
    return 1;
  }

  if (opts.list) {
    for (const file of files) console.log(file);
    return 0;
  }

  const bin = opts.e2e ? join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js') : join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(bin)) {
    console.error(`Test runner entrypoint not found: ${bin}. Run \`npm ci\` first.`);
    return 1;
  }

  const runnerArgs = opts.e2e ? ['test', ...files, ...opts.passthrough] : ['run', ...files, ...opts.passthrough];
  const started = Date.now();
  const result = spawnSync(process.execPath, [bin, ...runnerArgs], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  const durationMs = Date.now() - started;

  let code: number;
  if (result.error) {
    console.error(result.error.message);
    code = 1;
  } else if (result.signal) {
    console.error(`Test runner terminated by signal ${result.signal}`);
    code = 1;
  } else {
    code = result.status ?? 1;
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatSummary({ only: opts.only, e2e: opts.e2e, files, ok: code === 0, durationMs }));
  }

  return code;
}

if (isMainModule(process.argv[1], import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

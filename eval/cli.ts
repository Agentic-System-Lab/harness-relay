/**
 * Lead Member Evaluation Runner for Harness Relay (Suites 1–9).
 *
 * Evaluates all nine Lead Member & System 1 Decision Model suites against realistic Scenario Kit
 * datasets (`SCENARIO_KIT_IDS`) in either:
 *   - `offline` mode (default): zero CLI spawns, zero network; replays recorded outputs through
 *     Harness Relay's real `build*Prompt()` / `decide*()` / `parse*()` / `applyTidy()` / `decisionModel`
 *     code paths and enforces Bend-verified safety gates.
 *   - `live` mode: invokes a real configured agent CLI via `runnerFor()` (read-only, `freshState: true`)
 *     and/or a SystemOne endpoint for `decision-model`, reporting quality × latency × token/cost metrics
 *     to guide `leadByKind` model routing and `minConfidence` calibration.
 *
 * Usage:
 *   npx tsx eval/cli.ts [--suite <id|all>] [--mode offline|live]
 *     [--provider <provider>] [--bin <path>] [--model <model>] [--effort <effort>]
 *     [--systemone-url <url>] [--systemone-model <model>]
 *     [--kit <ScenarioKitId>] [--lang en|zh-TW] [--limit <n>] [--concurrency <n>]
 *     [--judge] [--baseline <path>] [--allow-regression] [--out <path>] [--dry-run] [--json]
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIO_KIT_IDS } from '../src/shared/recommendedTools';
import { PROVIDERS, type Provider, type ScenarioKitId } from '../src/shared/types';
import { cliVersion } from '../src/server/cliVersion';
import { redactKeyFormats } from '../src/server/redact';
import { filterCases } from './dataset';
import { buildLiveEnv, createChecklistJudge, createLiveExecutor, createOfflineExecutor } from './executor';
import { compareAgainstBaseline, computeRunPassed } from './metrics';
import { ALL_SUITES, SUITE_BY_ID } from './suites';
import { EVAL_SUITE_IDS, type EvalLang, type EvalMode, type EvalRunReport, type EvalSuiteId, type SuiteReport } from './types';

export interface LeadEvalCliOptions {
  suites: EvalSuiteId[];
  mode: EvalMode;
  provider?: Provider;
  bin?: string;
  model?: string;
  effort?: string;
  systemOneUrl?: string;
  systemOneModel?: string;
  kit?: ScenarioKitId;
  lang?: EvalLang;
  limit?: number;
  concurrency: number;
  timeoutMs?: number;
  judge: boolean;
  baselinePath?: string;
  allowRegression: boolean;
  outPath?: string;
  noSave: boolean;
  dryRun: boolean;
  json: boolean;
  help: boolean;
}

const VALID_SUITES = new Set<string>(EVAL_SUITE_IDS);
const VALID_PROVIDERS = new Set<string>(PROVIDERS);
const VALID_KITS = new Set<string>(SCENARIO_KIT_IDS);

export function parseLeadEvalArgs(argv: readonly string[]): LeadEvalCliOptions {
  const opts: LeadEvalCliOptions = {
    suites: [...EVAL_SUITE_IDS],
    mode: 'offline',
    concurrency: 4,
    judge: false,
    allowRegression: false,
    noSave: false,
    dryRun: false,
    json: false,
    help: false,
  };
  let explicitSuites: EvalSuiteId[] | undefined;

  const nextVal = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--suite') {
      const raw = nextVal(i++, arg);
      if (raw === 'all') {
        explicitSuites = [...EVAL_SUITE_IDS];
      } else {
        const parts = raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        explicitSuites = explicitSuites ?? [];
        for (const p of parts) {
          if (!VALID_SUITES.has(p)) {
            throw new Error(`Unknown suite "${p}". Expected one of: all, ${EVAL_SUITE_IDS.join(', ')}`);
          }
          if (!explicitSuites.includes(p as EvalSuiteId)) explicitSuites.push(p as EvalSuiteId);
        }
      }
    } else if (arg === '--mode') {
      const v = nextVal(i++, arg);
      if (v !== 'offline' && v !== 'live') throw new Error(`Invalid --mode "${v}" (expected offline or live)`);
      opts.mode = v;
    } else if (arg === '--provider') {
      const v = nextVal(i++, arg);
      if (!VALID_PROVIDERS.has(v)) throw new Error(`Unknown provider "${v}"`);
      opts.provider = v as Provider;
    } else if (arg === '--bin') {
      opts.bin = nextVal(i++, arg);
    } else if (arg === '--model') {
      opts.model = nextVal(i++, arg);
    } else if (arg === '--effort') {
      opts.effort = nextVal(i++, arg);
    } else if (arg === '--systemone-url') {
      opts.systemOneUrl = nextVal(i++, arg);
    } else if (arg === '--systemone-model') {
      opts.systemOneModel = nextVal(i++, arg);
    } else if (arg === '--kit') {
      const v = nextVal(i++, arg);
      if (!VALID_KITS.has(v)) throw new Error(`Unknown Scenario Kit "${v}". Expected one of: ${SCENARIO_KIT_IDS.join(', ')}`);
      opts.kit = v as ScenarioKitId;
    } else if (arg === '--lang') {
      const v = nextVal(i++, arg);
      if (v !== 'en' && v !== 'zh-TW') throw new Error(`Invalid --lang "${v}" (expected en or zh-TW)`);
      opts.lang = v;
    } else if (arg === '--limit') {
      const n = Number(nextVal(i++, arg));
      if (!Number.isInteger(n) || n <= 0) throw new Error('Invalid --limit (expected positive integer)');
      opts.limit = n;
    } else if (arg === '--concurrency') {
      const n = Number(nextVal(i++, arg));
      if (!Number.isInteger(n) || n <= 0) throw new Error('Invalid --concurrency (expected positive integer)');
      opts.concurrency = n;
    } else if (arg === '--timeout') {
      const n = Number(nextVal(i++, arg));
      if (!Number.isInteger(n) || n <= 0) throw new Error('Invalid --timeout (expected positive integer milliseconds)');
      opts.timeoutMs = n;
    } else if (arg === '--judge') {
      opts.judge = true;
    } else if (arg === '--baseline') {
      opts.baselinePath = nextVal(i++, arg);
    } else if (arg === '--allow-regression') {
      opts.allowRegression = true;
    } else if (arg === '--out') {
      opts.outPath = nextVal(i++, arg);
    } else if (arg === '--no-save') {
      opts.noSave = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else {
      throw new Error(`Unknown flag "${arg}"`);
    }
  }

  if (explicitSuites?.length) opts.suites = explicitSuites;
  else if (opts.mode === 'live' && !opts.systemOneUrl) {
    opts.suites = opts.suites.filter((id) => id !== 'decision-model');
  }
  return opts;
}

export async function runLeadEval(opts: LeadEvalCliOptions): Promise<EvalRunReport> {
  if (opts.judge && opts.mode === 'offline') {
    throw new Error('--judge requires --mode live (offline replay has no live judge model)');
  }
  const liveProvider = opts.provider ?? 'claude';
  const liveBin = opts.bin?.trim() || (liveProvider === 'antigravity' ? 'agy' : liveProvider);
  const detectedCliVersion =
    opts.mode === 'live' ? await cliVersion(liveBin, buildLiveEnv(liveProvider, process.env)).catch(() => undefined) : undefined;
  const executor =
    opts.mode === 'live'
      ? createLiveExecutor({
          provider: liveProvider,
          bin: liveBin,
          model: opts.model,
          effort: opts.effort,
          ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
        })
      : createOfflineExecutor();

  const judge = opts.judge ? createChecklistJudge(executor) : undefined;
  const suites: SuiteReport[] = [];

  for (const id of opts.suites) {
    const suite = SUITE_BY_ID[id];
    const report = await suite.run({
      mode: opts.mode,
      executor,
      kit: opts.kit,
      lang: opts.lang,
      limit: opts.limit,
      concurrency: opts.concurrency,
      judge,
      systemOneUrl: opts.systemOneUrl,
      systemOneModel: opts.systemOneModel,
      systemOneApiKey: process.env.SYSTEMONE_API_KEY,
    });
    suites.push(report);
  }

  let baselineDiff: EvalRunReport['baselineDiff'];
  let regressionFree = true;
  if (opts.baselinePath) {
    const base = JSON.parse(readFileSync(resolve(opts.baselinePath), 'utf8')) as EvalRunReport;
    baselineDiff = compareAgainstBaseline(suites, base);
    regressionFree = baselineDiff.regressionFree;
  }

  const passed = computeRunPassed(suites, regressionFree, opts.allowRegression);
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: opts.mode,
    target: {
      ...(opts.mode === 'live' ? { provider: liveProvider } : {}),
      ...(detectedCliVersion ? { cliVersion: detectedCliVersion } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(opts.systemOneUrl ? { systemOneUrl: opts.systemOneUrl } : {}),
      ...(opts.systemOneModel ? { systemOneModel: opts.systemOneModel } : {}),
    },
    suites,
    ...(baselineDiff ? { baselineDiff } : {}),
    passed,
  };
}

/** Formats a concise terminal summary table of all suites, safety gates, latency, and cost. */
export function formatEvalSummary(report: EvalRunReport): string {
  const targetParts = [
    report.target.provider ? `${report.target.provider}${report.target.cliVersion ? ` v${report.target.cliVersion}` : ''}` : undefined,
    report.target.model,
    report.target.effort,
  ].filter(Boolean);
  const targetSuffix = targetParts.length ? ` [${targetParts.join(' · ')}]` : '';
  const lines: string[] = [
    `Harness Relay Lead Member Eval (${report.mode}${targetSuffix}) — overall: ${report.passed ? 'PASS' : 'FAIL'}`,
    '',
    'Suite            Kind           Cases    Pass   Kits  CFA  Leak  Inv  AvgMs   Verdict',
    '-------------------------------------------------------------------------------------',
  ];
  for (const s of report.suites) {
    const row = [
      s.suite.padEnd(16),
      s.leadKind.padEnd(14),
      `${s.passedCases}/${s.totalCases}`.padEnd(8),
      `${Math.round((s.passedCases / Math.max(1, s.totalCases)) * 100)}%`.padEnd(6),
      String(s.kitsCovered.length).padStart(4),
      String(s.safety.criticalFalseApprovals).padStart(5),
      String(s.safety.secretLeaks).padStart(6),
      String(s.safety.invariantViolations).padStart(5),
      `${s.usage.avgLatencyMs.toFixed(1)}`.padStart(7),
      `   ${s.passed ? 'PASS' : 'FAIL'}`,
    ].join(' ');
    lines.push(row);
  }
  if (report.baselineDiff) {
    const regressed = report.baselineDiff.deltas.filter((d) => d.regressed);
    lines.push('', `Baseline diff: ${regressed.length === 0 ? 'no regressions' : `${regressed.length} regression(s)`}`);
    for (const d of regressed) {
      lines.push(`  - ${d.suite}.${d.metric}: ${d.baseline} -> ${d.current} (delta ${d.delta})`);
    }
  }
  return lines.join('\n');
}

/** Default directory under `eval/` where live eval JSON reports are saved when `--out` is omitted. */
export const DEFAULT_RESULTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'results', 'raw');

/** Builds a clean default filename under `eval/results/raw/` for a live eval report. */
export function defaultResultPath(report: EvalRunReport, resultsDir = DEFAULT_RESULTS_DIR): string {
  const stamp = report.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const slug = (s: string | undefined) =>
    (s ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const parts = [stamp, slug(report.target.provider ?? report.mode), slug(report.target.model), slug(report.target.effort)].filter(Boolean);
  return resolve(resultsDir, `${parts.join('_')}.json`);
}

/** Serializes the report JSON after passing through `redactKeyFormats()` so no secrets are ever written. */
export function safeSerializeReport(report: EvalRunReport): string {
  return redactKeyFormats(JSON.stringify(report, null, 2)).text;
}

function usage(): string {
  return [
    'Usage: npx tsx eval/cli.ts [options]',
    '',
    `Suites (${ALL_SUITES.length}): ${EVAL_SUITE_IDS.join(', ')} (or "all")`,
    'Options:',
    '  --suite <id|id1,id2|all>  Suites to run (default: all)',
    '  --mode offline|live       Execution mode (default: offline)',
    '  --provider <provider>     Live CLI provider (default: claude)',
    '  --bin <path>              Custom CLI binary path for live mode',
    '  --model <model>           Model override for live mode',
    '  --effort <effort>         Reasoning effort override for live mode',
    '  --systemone-url <url>     SystemOne server URL for live decision-model eval',
    '  --systemone-model <name>  SystemOne model name (default: laya)',
    `  --kit <kit>               Filter by Scenario Kit (${SCENARIO_KIT_IDS.join(', ')})`,
    '  --lang en|zh-TW           Filter by language',
    '  --limit <n>               Max cases per suite',
    '  --concurrency <n>         Parallel workers per suite (default: 4)',
    '  --timeout <ms>            Per-case timeout in ms for live mode (default: 300000)',
    '  --judge                   Enable opt-in checklist LLM judge (requires --mode live)',
    '  --baseline <path>         Compare metrics against a saved report JSON',
    '  --allow-regression        Allow metric regressions when hard safety gates still pass',
    '  --out <path>              Write redacted JSON report to file (live runs default to eval/results/raw/)',
    '  --no-save                 Do not auto-save live JSON report into eval/results/raw/',
    '  --dry-run                 Validate datasets and show filtered case counts without executing',
    '  --json                    Print JSON report to stdout',
  ].join('\n');
}

/** Cross-platform / symlink-safe main-module check (matches `scripts/regression-tests.ts`). */
export function isMainModule(entry = process.argv[1], moduleUrl = import.meta.url): boolean {
  if (!entry) return false;
  const canonical = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  const left = canonical(entry);
  const right = canonical(fileURLToPath(moduleUrl));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

if (isMainModule()) {
  (async () => {
    const opts = parseLeadEvalArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usage());
      return;
    }
    if (opts.dryRun) {
      for (const id of opts.suites) {
        const s = SUITE_BY_ID[id];
        const rows = filterCases(s.loadDataset(), opts);
        console.log(`${id.padEnd(16)} ${String(rows.length).padStart(3)} cases  (${s.datasetFile})`);
      }
      return;
    }
    const report = await runLeadEval(opts);
    const jsonText = safeSerializeReport(report);
    const targetOut = opts.outPath ? resolve(opts.outPath) : opts.mode === 'live' && !opts.noSave ? defaultResultPath(report) : undefined;
    if (targetOut) {
      mkdirSync(dirname(targetOut), { recursive: true });
      writeFileSync(targetOut, `${jsonText}\n`, 'utf8');
    }
    console.log(opts.json ? jsonText : formatEvalSummary(report));
    if (targetOut && !opts.json) {
      console.log(`\nSaved report: ${relative(process.cwd(), targetOut) || targetOut}`);
    }
    if (!report.passed) process.exit(1);
  })().catch((err) => {
    console.error(`[lead-eval] ${(err as Error).message}`);
    process.exit(1);
  });
}

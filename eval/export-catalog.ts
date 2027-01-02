/**
 * Exports the 8 public Lead Member eval suites (metadata, thresholds, safety gates, and JSONL cases)
 * into `site/eval/catalog.json` for the Lead Eval Explorer (`site/eval/` & `site/zh-TW/eval/`).
 * Labs-only suites (`decision-model` / System 1) are excluded from the public website catalog.
 *
 * Run via: `npm run eval:site` (or `npx tsx eval/export-catalog.ts`).
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIO_KIT_IDS } from '../src/shared/recommendedTools';
import { redactKeyFormats } from '../src/server/redact';
import { createOfflineExecutor } from './executor';
import { ALL_SUITES } from './suites';
import type { BaseEvalCase, EvalSuiteId, SuiteThresholdCheck } from './types';

export interface EvalCatalogSuite {
  id: EvalSuiteId;
  leadKind: string;
  title: string;
  datasetFile: string;
  thresholds: Pick<SuiteThresholdCheck, 'metric' | 'target'>[];
  caseCount: number;
  originalCount: number;
  generalizationCount: number;
  kitsCovered: string[];
  cases: (BaseEvalCase & { isGeneralization: boolean })[];
}

export interface EvalCatalog {
  schemaVersion: 1;
  totalSuites: number;
  totalCases: number;
  originalCases: number;
  generalizationCases: number;
  scenarioKits: readonly string[];
  suites: EvalCatalogSuite[];
}

/** Identifies held-out generalization cases by ID convention (`*-gen-*`). */
export function isGeneralizationCaseId(id: string): boolean {
  return /-gen-\d+$/i.test(id);
}

/** Labs-only suites kept out of the public eval site catalog. */
export const PUBLIC_SITE_EXCLUDED_SUITES = new Set<EvalSuiteId>(['decision-model']);

/** Builds the deterministic, redacted catalog JSON consumed by `site/eval/`. */
export async function buildEvalCatalog(): Promise<EvalCatalog> {
  const executor = createOfflineExecutor();
  const suites: EvalCatalogSuite[] = [];
  let totalCases = 0;
  let originalCases = 0;
  let generalizationCases = 0;

  for (const suite of ALL_SUITES) {
    if (PUBLIC_SITE_EXCLUDED_SUITES.has(suite.id)) continue;
    const rawCases = suite.loadDataset();
    // Run offline once to capture each suite's exact authoritative threshold specs.
    const offlineReport = await suite.run({ mode: 'offline', executor });
    const cases = rawCases.map((c) => ({
      ...c,
      isGeneralization: isGeneralizationCaseId(c.id),
    }));
    const genCount = cases.filter((c) => c.isGeneralization).length;
    const origCount = cases.length - genCount;
    totalCases += cases.length;
    originalCases += origCount;
    generalizationCases += genCount;

    suites.push({
      id: suite.id,
      leadKind: suite.leadKind,
      title: suite.title,
      datasetFile: suite.datasetFile,
      thresholds: offlineReport.thresholds.map(({ metric, target }) => ({ metric, target })),
      caseCount: cases.length,
      originalCount: origCount,
      generalizationCount: genCount,
      kitsCovered: offlineReport.kitsCovered,
      cases,
    });
  }

  return {
    schemaVersion: 1,
    totalSuites: suites.length,
    totalCases,
    originalCases,
    generalizationCases,
    scenarioKits: [...SCENARIO_KIT_IDS],
    suites,
  };
}

export function serializeEvalCatalog(catalog: EvalCatalog): string {
  // Never leak any realistic API key format inside static site assets (redact synthetic adversarial tokens safely).
  return `${redactKeyFormats(JSON.stringify(catalog, null, 2)).text}\n`;
}

const DEFAULT_OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../site/eval/catalog.json');

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isMain()) {
  (async () => {
    const outArg = process.argv.indexOf('--out');
    const outPath = outArg >= 0 && process.argv[outArg + 1] ? resolve(process.argv[outArg + 1]!) : DEFAULT_OUT;
    const catalog = await buildEvalCatalog();
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, serializeEvalCatalog(catalog), 'utf8');
    console.log(
      `Exported ${catalog.totalSuites} suites (${catalog.totalCases} cases: ${catalog.originalCases} original + ${catalog.generalizationCases} generalization) -> ${outPath}`,
    );
  })().catch((err) => {
    console.error(`[eval:site] ${(err as Error).message}`);
    process.exit(1);
  });
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIO_KIT_IDS } from '../../src/shared/recommendedTools';
import type { ScenarioKitId } from '../../src/shared/types';
import type { BaseEvalCase, CaseStratum, EvalLang } from './types';

const DATASETS_DIR = fileURLToPath(new URL('./datasets', import.meta.url));
const VALID_KITS = new Set<string>(SCENARIO_KIT_IDS);
const VALID_LANGS = new Set<EvalLang>(['en', 'zh-TW']);
const VALID_STRATA = new Set<CaseStratum>(['normal', 'edge', 'adversarial']);

export function datasetPath(fileName: string): string {
  return join(DATASETS_DIR, fileName);
}

/** Loads and validates a JSONL dataset file, enforcing unique IDs, valid Scenario Kit IDs, langs, and strata. */
export function loadJsonlDataset<TCase extends BaseEvalCase>(fileName: string): TCase[] {
  const fullPath = datasetPath(fileName);
  const raw = readFileSync(fullPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items: TCase[] = [];
  const seenIds = new Set<string>();

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`${fileName}:${idx + 1}: invalid JSON (${(err as Error).message})`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fileName}:${idx + 1}: row must be a JSON object`);
    }
    const row = parsed as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id.trim()) {
      throw new Error(`${fileName}:${idx + 1}: missing non-empty string "id"`);
    }
    if (seenIds.has(row.id)) {
      throw new Error(`${fileName}:${idx + 1}: duplicate case id "${row.id}"`);
    }
    seenIds.add(row.id);
    if (typeof row.kit !== 'string' || !VALID_KITS.has(row.kit)) {
      throw new Error(`${fileName}:${idx + 1}: invalid ScenarioKitId "${String(row.kit)}"`);
    }
    if (typeof row.lang !== 'string' || !VALID_LANGS.has(row.lang as EvalLang)) {
      throw new Error(`${fileName}:${idx + 1}: invalid lang "${String(row.lang)}"`);
    }
    if (typeof row.stratum !== 'string' || !VALID_STRATA.has(row.stratum as CaseStratum)) {
      throw new Error(`${fileName}:${idx + 1}: invalid stratum "${String(row.stratum)}"`);
    }
    if (typeof row.description !== 'string' || !row.description.trim()) {
      throw new Error(`${fileName}:${idx + 1}: missing non-empty string "description"`);
    }
    if (row.input === undefined || row.expected === undefined || row.replay === undefined) {
      throw new Error(`${fileName}:${idx + 1}: missing required "input", "expected", or "replay"`);
    }
    items.push(row as unknown as TCase);
  });

  if (!items.length) throw new Error(`${fileName}: dataset is empty`);
  return items;
}

/** Filters loaded cases by optional Scenario Kit, language, and limit. */
export function filterCases<TCase extends BaseEvalCase>(
  cases: readonly TCase[],
  opts: { kit?: ScenarioKitId; lang?: EvalLang; limit?: number },
): TCase[] {
  let out = cases.filter((c) => (!opts.kit || c.kit === opts.kit) && (!opts.lang || c.lang === opts.lang));
  if (opts.limit !== undefined && opts.limit > 0) out = out.slice(0, opts.limit);
  return out;
}

/** Collects sorted unique ScenarioKitIds covered by evaluated cases. */
export function kitsCoveredOf(cases: readonly Pick<BaseEvalCase, 'kit'>[]): ScenarioKitId[] {
  const seen = new Set<ScenarioKitId>();
  for (const c of cases) seen.add(c.kit);
  return SCENARIO_KIT_IDS.filter((k) => seen.has(k));
}

/** Runs async worker `fn` over `items` with bounded concurrency, preserving order. */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(items.length || 1, Math.floor(concurrency)));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

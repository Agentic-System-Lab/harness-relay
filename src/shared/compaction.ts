import type { CompactionUsage } from './types';

const COMPACTION_LEVELS = new Set(['light', 'medium', 'heavy'] as const);

/**
 * Pure display gate (mirrored in `bend/cost_optimization.bend` as `compaction_row_shown`):
 * a compaction savings row is shown in Question usage ONLY when compaction metrics exist AND
 * at least one tool-output character was avoided on a successful (2xx) proxied LLM call.
 */
export function compactionRowShown(compaction: CompactionUsage | undefined): boolean {
  return Boolean(compaction && compaction.requestSavedChars > 0);
}

/**
 * Pure cache-prefix stability gate (mirrored in `bend/cost_optimization.bend` as `compaction_cache_stable`):
 * reports `'stable'` ONLY when at least one prefix comparison succeeded and zero turns drifted.
 */
export function compactionCacheStable(o: { hasStable: boolean; hasDrift: boolean }): boolean {
  return o.hasStable && !o.hasDrift;
}

/** Summarize prompt-cache prefix stability for UI display (`'stable'`, `'drift'`, or `'none'` for single-call turns). */
export function compactionCacheStatus(
  compaction: Pick<CompactionUsage, 'prefixStableTurns' | 'prefixDriftTurns'>,
): 'stable' | 'drift' | 'none' {
  if (compaction.prefixDriftTurns > 0) return 'drift';
  if (compactionCacheStable({ hasStable: compaction.prefixStableTurns > 0, hasDrift: false })) return 'stable';
  return 'none';
}

/**
 * Conservative estimated input tokens avoided from `requestSavedChars` removed across successful proxied LLM calls
 * (~4 characters per token, standard for code, logs and English text; conservative for CJK).
 */
export function estimateCompactionSavedTokens(requestSavedChars: number): number {
  if (!Number.isFinite(requestSavedChars) || requestSavedChars <= 0) return 0;
  return Math.max(1, Math.round(requestSavedChars / 4));
}

function nonNegInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

/** Combine two per-attempt compaction deltas from the same turn (retries, model switches, repair attempts). */
export function mergeCompactionUsage(a: CompactionUsage | undefined, b: CompactionUsage | undefined): CompactionUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const level = b.level ?? a.level;
  return {
    ...(level ? { level } : {}),
    llmCalls: a.llmCalls + b.llmCalls,
    compactedBlocks: a.compactedBlocks + b.compactedBlocks,
    pointerHits: a.pointerHits + b.pointerHits,
    savedChars: a.savedChars + b.savedChars,
    requestSavedChars: a.requestSavedChars + b.requestSavedChars,
    prefixStableTurns: a.prefixStableTurns + b.prefixStableTurns,
    prefixDriftTurns: a.prefixDriftTurns + b.prefixDriftTurns,
  };
}

/** Validate and normalize a serialized `CompactionUsage` object read from SQLite or an untrusted payload. */
export function parseCompactionUsage(raw: unknown): CompactionUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const llmCalls = nonNegInt(o.llmCalls);
  const compactedBlocks = nonNegInt(o.compactedBlocks);
  const pointerHits = nonNegInt(o.pointerHits);
  const savedChars = nonNegInt(o.savedChars);
  const requestSavedChars = nonNegInt(o.requestSavedChars);
  const prefixStableTurns = nonNegInt(o.prefixStableTurns);
  const prefixDriftTurns = nonNegInt(o.prefixDriftTurns);
  if (
    llmCalls === undefined ||
    compactedBlocks === undefined ||
    pointerHits === undefined ||
    savedChars === undefined ||
    requestSavedChars === undefined ||
    prefixStableTurns === undefined ||
    prefixDriftTurns === undefined
  ) {
    return undefined;
  }
  const level =
    typeof o.level === 'string' && COMPACTION_LEVELS.has(o.level as 'light' | 'medium' | 'heavy')
      ? (o.level as 'light' | 'medium' | 'heavy')
      : undefined;
  return {
    ...(level ? { level } : {}),
    llmCalls,
    compactedBlocks,
    pointerHits,
    savedChars,
    requestSavedChars,
    prefixStableTurns,
    prefixDriftTurns,
  };
}

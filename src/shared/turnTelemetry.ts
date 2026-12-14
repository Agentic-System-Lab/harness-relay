import type { MessageAttemptSnapshot, MessageMeta, MessageRunConfig, MessageUsageBuckets, UsageSemantics } from './types';

/**
 * Pure RB1–RB4 telemetry accumulation helpers shared by the orchestrator and Bend verification.
 *
 * Invariants:
 * - RB1: Preserves `aiCredits` and token-bucket fields without coercing unreported fields to 0.
 * - RB2: Records the effective per-attempt `runConfig` (model, effort, account, fallbackSwitchCount).
 * - RB3 (CI-5): Appends every attempt snapshot chronologically without ever discarding prior attempts.
 * - RB4 (CI-5): A turn's aggregate `usageComplete` is `true` iff at least one attempt ran AND
 *   every attempt reported `usageComplete === true` (any partial/aborted/unknown-usage failure
 *   forces `usageComplete = false`).
 */

function sumOptional(a?: number, b?: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

function mergeUsageSemantics(a?: UsageSemantics, b?: UsageSemantics): UsageSemantics | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a === b ? a : undefined;
}

/** Extract only defined finite RB1 usage fields from a usage-bearing object. */
export function pickUsageBuckets(u?: MessageUsageBuckets): MessageUsageBuckets | undefined {
  if (!u) return undefined;
  const num = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const out: MessageUsageBuckets = {};
  const costUsd = num(u.costUsd);
  const inputTokens = num(u.inputTokens);
  const outputTokens = num(u.outputTokens);
  const cacheReadTokens = num(u.cacheReadTokens);
  const cacheWriteTokens = num(u.cacheWriteTokens);
  const cacheWriteTtl5mTokens = num(u.cacheWriteTtl5mTokens);
  const cacheWriteTtl1hTokens = num(u.cacheWriteTtl1hTokens);
  const reasoningTokens = num(u.reasoningTokens);
  const aiCredits = num(u.aiCredits);
  if (costUsd !== undefined) out.costUsd = costUsd;
  if (inputTokens !== undefined) out.inputTokens = inputTokens;
  if (outputTokens !== undefined) out.outputTokens = outputTokens;
  if (cacheReadTokens !== undefined) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined) out.cacheWriteTokens = cacheWriteTokens;
  if (cacheWriteTtl5mTokens !== undefined) out.cacheWriteTtl5mTokens = cacheWriteTtl5mTokens;
  if (cacheWriteTtl1hTokens !== undefined) out.cacheWriteTtl1hTokens = cacheWriteTtl1hTokens;
  if (reasoningTokens !== undefined) out.reasoningTokens = reasoningTokens;
  if (aiCredits !== undefined) out.aiCredits = aiCredits;
  if (u.usageSemantics !== undefined) out.usageSemantics = u.usageSemantics;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Add RB1 usage buckets across distinct CLI attempts, leaving unreported metrics undefined. */
export function addUsageBuckets(a: MessageUsageBuckets, b: MessageUsageBuckets): MessageUsageBuckets {
  const out: MessageUsageBuckets = {};
  const costUsd = sumOptional(a.costUsd, b.costUsd);
  const inputTokens = sumOptional(a.inputTokens, b.inputTokens);
  const outputTokens = sumOptional(a.outputTokens, b.outputTokens);
  const cacheReadTokens = sumOptional(a.cacheReadTokens, b.cacheReadTokens);
  const cacheWriteTokens = sumOptional(a.cacheWriteTokens, b.cacheWriteTokens);
  const cacheWriteTtl5mTokens = sumOptional(a.cacheWriteTtl5mTokens, b.cacheWriteTtl5mTokens);
  const cacheWriteTtl1hTokens = sumOptional(a.cacheWriteTtl1hTokens, b.cacheWriteTtl1hTokens);
  const reasoningTokens = sumOptional(a.reasoningTokens, b.reasoningTokens);
  const aiCredits = sumOptional(a.aiCredits, b.aiCredits);
  const usageSemantics = mergeUsageSemantics(a.usageSemantics, b.usageSemantics);
  if (costUsd !== undefined) out.costUsd = costUsd;
  if (inputTokens !== undefined) out.inputTokens = inputTokens;
  if (outputTokens !== undefined) out.outputTokens = outputTokens;
  if (cacheReadTokens !== undefined) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined) out.cacheWriteTokens = cacheWriteTokens;
  if (cacheWriteTtl5mTokens !== undefined) out.cacheWriteTtl5mTokens = cacheWriteTtl5mTokens;
  if (cacheWriteTtl1hTokens !== undefined) out.cacheWriteTtl1hTokens = cacheWriteTtl1hTokens;
  if (reasoningTokens !== undefined) out.reasoningTokens = reasoningTokens;
  if (aiCredits !== undefined) out.aiCredits = aiCredits;
  if (usageSemantics !== undefined) out.usageSemantics = usageSemantics;
  return out;
}

/** Append an attempt snapshot chronologically, returning a new array (RB3). */
export function appendAttemptSnapshot(
  attempts: readonly MessageAttemptSnapshot[],
  snapshot: Omit<MessageAttemptSnapshot, 'attemptIndex'>,
): MessageAttemptSnapshot[] {
  return [...attempts, { ...snapshot, attemptIndex: attempts.length }];
}

/**
 * Combine per-attempt `usageComplete` flags into a turn-level RB4 verdict.
 * Returns `false` if no attempt ran OR if any attempt did not confirm complete usage.
 */
export function mergeTurnUsageComplete(attempts: readonly Pick<MessageAttemptSnapshot, 'outcome' | 'usageComplete'>[]): boolean {
  if (attempts.length === 0) return false;
  for (const att of attempts) {
    if (att.outcome === 'ok') {
      if (att.usageComplete === false) return false;
    } else if (att.usageComplete !== true) {
      return false;
    }
  }
  return true;
}

/** Merge RB1–RB4 fields onto an existing `MessageMeta` without clobbering `round` or `durationMs`. */
export function buildTurnMessageMeta(params: {
  base: MessageMeta | undefined;
  durationMs: number;
  spent: MessageUsageBuckets;
  tokensWithSubModel: Pick<MessageUsageBuckets, 'inputTokens' | 'outputTokens'>;
  runConfig?: MessageRunConfig;
  attempts: readonly MessageAttemptSnapshot[];
}): MessageMeta {
  const { base, durationMs, spent, tokensWithSubModel, runConfig, attempts } = params;
  const meta: MessageMeta = {
    ...base,
    durationMs,
    ...(spent.costUsd !== undefined ? { costUsd: spent.costUsd } : {}),
    ...tokensWithSubModel,
    ...(spent.cacheReadTokens !== undefined ? { cacheReadTokens: spent.cacheReadTokens } : {}),
    ...(spent.cacheWriteTokens !== undefined ? { cacheWriteTokens: spent.cacheWriteTokens } : {}),
    ...(spent.cacheWriteTtl5mTokens !== undefined ? { cacheWriteTtl5mTokens: spent.cacheWriteTtl5mTokens } : {}),
    ...(spent.cacheWriteTtl1hTokens !== undefined ? { cacheWriteTtl1hTokens: spent.cacheWriteTtl1hTokens } : {}),
    ...(spent.reasoningTokens !== undefined ? { reasoningTokens: spent.reasoningTokens } : {}),
    ...(spent.aiCredits !== undefined ? { aiCredits: spent.aiCredits } : {}),
    ...(spent.usageSemantics !== undefined ? { usageSemantics: spent.usageSemantics } : {}),
    ...(attempts.length > 0 ? { usageComplete: mergeTurnUsageComplete(attempts), attempts: [...attempts] } : {}),
    ...(runConfig ? { runConfig } : {}),
  };
  return meta;
}

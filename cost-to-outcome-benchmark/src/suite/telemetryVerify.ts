/**
 * Phase 4 RB1–RB4 Telemetry Compatibility & Cost Attribution Invariant CI-5 Verification
 * (`src/suite/telemetryVerify.ts`).
 *
 * Bridges BOTH:
 *   1. Legacy Harness Relay `MessageMeta` (`{ round, durationMs, costUsd, inputTokens, outputTokens }`),
 *      falling back cleanly to `MeteringGatewayServer` + HOME session harvesters.
 *   2. Enriched RB1–RB4 `MessageMeta` per `docs/rb1-rb4-relay-pr-plan.md`:
 *      - RB1: `aiCredits`, `cacheReadTokens`, `cacheWriteTokens`, `cacheWriteTtl5mTokens`,
 *             `cacheWriteTtl1hTokens`, `reasoningTokens`, `usageSemantics`.
 *      - RB2: effective `runConfig` (`provider`, `model`, `modelResolved`, `effort`,
 *             `permission`, `account`, `endpointId`, `fallbackSwitchCount`).
 *      - RB3: pre-reset `attempts[]` snapshots — strictly summed into total execution cost
 *             under Cost Attribution Invariant CI-5 (never discard pre-reset failed spend!).
 *      - RB4: explicit `usageComplete: boolean` — when `false` and Gateway does NOT confirm
 *             complete request coverage, marks completeness as `'partial'` or
 *             `'unverifiable_incomplete'` (never misclassifies partial crash spend as complete!).
 */

import { Rational } from '../contracts/decimal.ts';
import type { ExecutionRecord, HarnessProvider, NormalizedTokenBuckets, UsageEvent, UsageRawEntry } from '../contracts/types.ts';
import { computeExecutionCostRecord } from '../cost/costEngine.ts';
import { extractNormalizedUsageEvents } from '../cost/extractors.ts';
import { createDefaultCostPolicy, createDefaultRateCard } from '../fixtures/pilotTasks.ts';
import { HARNESS_PROFILES } from '../runner/harnessProfiles.ts';

// ── RB1–RB4 MessageMeta Contracts (mirrors docs/rb1-rb4-relay-pr-plan.md) ────

export interface RelayRunUsage {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWriteTtl5mTokens?: number;
  cacheWriteTtl1hTokens?: number;
  reasoningTokens?: number;
  aiCredits?: number;
  usageSemantics?: 'exclusive' | 'codex_inclusive';
}

export interface RelayMessageRunConfig {
  provider: HarnessProvider | string;
  model?: string;
  modelResolved?: string;
  effort?: string;
  permission?: string;
  account?: string;
  endpointId?: string;
  fallbackSwitchCount?: number;
}

export interface RelayMessageAttemptSnapshot {
  attemptIndex: number;
  startedAt?: string;
  endedAt?: string;
  outcome: 'ok' | 'error' | 'aborted';
  errorKind?: string;
  errorMessage?: string;
  usage?: RelayRunUsage;
  usageComplete?: boolean;
  runConfig?: RelayMessageRunConfig;
}

export interface RelayMessageMeta {
  round?: number;
  durationMs?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWriteTtl5mTokens?: number;
  cacheWriteTtl1hTokens?: number;
  reasoningTokens?: number;
  aiCredits?: number;
  usageSemantics?: 'exclusive' | 'codex_inclusive';
  usageComplete?: boolean;
  runConfig?: RelayMessageRunConfig;
  attempts?: RelayMessageAttemptSnapshot[];
  [key: string]: unknown;
}

export type UsageCompletenessStatus = 'complete' | 'partial' | 'unverifiable_incomplete' | 'missing';

export interface ExtractRelayTelemetryOptions {
  harness: HarnessProvider;
  executionId?: string;
  messageId?: string;
  /** Starting 1-based attempt offset when aggregating across multiple agent messages (default 0). */
  attemptOffset?: number;
  billingProvider?: string | null;
  billingPlanId?: string | null;
  quotaPoolId?: string | null;
  defaultModelSku?: string | null;
  /** Whether MeteringGatewayServer independently confirmed complete request coverage for this execution. */
  gatewayConfirmedComplete?: boolean;
  /** Optional Gateway UsageEvents already captured for this execution. */
  gatewayEvents?: readonly UsageEvent[];
  /** Optional HOME harvest UsageEvents captured for this execution. */
  homeHarvestEvents?: readonly UsageEvent[];
  /** Terminal status of the Harness Relay message (`done` / `error` / `aborted`) when known. */
  messageStatus?: 'done' | 'error' | 'aborted';
}

export interface NormalizedRelayTelemetry {
  schemaMode: 'legacy' | 'rb1_rb4_enriched';
  detectedCapabilities: {
    rb1_rich_usage: boolean;
    rb2_run_config: boolean;
    rb3_attempts_history: boolean;
    rb4_usage_complete_flag: boolean;
  };
  attemptCount: number;
  priorFailedAttemptCount: number;
  effectiveRunConfig: RelayMessageRunConfig | null;
  attemptRunConfigs: Array<{ attempt: number; runConfig: RelayMessageRunConfig }>;
  fallbackSwitched: boolean;
  totalAiCredits: number | null;
  completenessStatus: UsageCompletenessStatus;
  usageComplete: boolean;
  usageRawEntries: UsageRawEntry[];
  metaUsageEvents: UsageEvent[];
  totals: {
    input_tokens: number | null;
    cache_read_tokens: number | null;
    cache_write_tokens: number | null;
    output_tokens: number | null;
    reasoning_tokens: number | null;
    cost_usd_cli_estimate: number | null;
    ai_credits: number | null;
  };
  notes: string[];
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asRunConfig(v: unknown): RelayMessageRunConfig | null {
  if (!v || typeof v !== 'object') return null;
  const obj = v as Record<string, unknown>;
  if (typeof obj.provider !== 'string' || !obj.provider) return null;
  return {
    provider: obj.provider,
    ...(typeof obj.model === 'string' ? { model: obj.model } : {}),
    ...(typeof obj.modelResolved === 'string' ? { modelResolved: obj.modelResolved } : {}),
    ...(typeof obj.effort === 'string' ? { effort: obj.effort } : {}),
    ...(typeof obj.permission === 'string' ? { permission: obj.permission } : {}),
    ...(typeof obj.account === 'string' ? { account: obj.account } : {}),
    ...(typeof obj.endpointId === 'string' ? { endpointId: obj.endpointId } : {}),
    ...(typeof obj.fallbackSwitchCount === 'number' && Number.isFinite(obj.fallbackSwitchCount)
      ? { fallbackSwitchCount: obj.fallbackSwitchCount }
      : {}),
  };
}

function hasAnyUsageField(u: RelayRunUsage | undefined): boolean {
  if (!u) return false;
  return (
    asFiniteNumber(u.inputTokens) !== null ||
    asFiniteNumber(u.outputTokens) !== null ||
    asFiniteNumber(u.cacheReadTokens) !== null ||
    asFiniteNumber(u.cacheWriteTokens) !== null ||
    asFiniteNumber(u.cacheWriteTtl5mTokens) !== null ||
    asFiniteNumber(u.cacheWriteTtl1hTokens) !== null ||
    asFiniteNumber(u.reasoningTokens) !== null ||
    asFiniteNumber(u.aiCredits) !== null ||
    asFiniteNumber(u.costUsd) !== null
  );
}

function hasRichUsageFields(u: RelayRunUsage | undefined): boolean {
  if (!u) return false;
  return (
    asFiniteNumber(u.aiCredits) !== null ||
    asFiniteNumber(u.cacheReadTokens) !== null ||
    asFiniteNumber(u.cacheWriteTokens) !== null ||
    asFiniteNumber(u.cacheWriteTtl5mTokens) !== null ||
    asFiniteNumber(u.cacheWriteTtl1hTokens) !== null ||
    asFiniteNumber(u.reasoningTokens) !== null ||
    u.usageSemantics !== undefined
  );
}

function sumNullable(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((acc, v) => acc + v, 0);
}

function buildNormalizedBuckets(usage: RelayRunUsage, harness: HarnessProvider): NormalizedTokenBuckets | null {
  const rawIn = asFiniteNumber(usage.inputTokens);
  const rawOut = asFiniteNumber(usage.outputTokens);
  const cacheRead = asFiniteNumber(usage.cacheReadTokens);
  const cacheWriteTotal = asFiniteNumber(usage.cacheWriteTokens);
  const cacheWrite5m = asFiniteNumber(usage.cacheWriteTtl5mTokens);
  const cacheWrite1h = asFiniteNumber(usage.cacheWriteTtl1hTokens);
  const reasoning = asFiniteNumber(usage.reasoningTokens);
  const aiCredits = asFiniteNumber(usage.aiCredits);

  if (
    rawIn === null &&
    rawOut === null &&
    cacheRead === null &&
    cacheWriteTotal === null &&
    cacheWrite5m === null &&
    cacheWrite1h === null &&
    reasoning === null &&
    aiCredits === null
  ) {
    return null;
  }

  const semantics = usage.usageSemantics ?? (harness === 'codex' ? 'codex_inclusive' : 'exclusive');

  // Cache write map: preserve TTL classes when explicitly reported (RB1) and propagate negative values
  // (never silently clamp/drop negatives so extractors.ts detects them as usage conflicts per Spec §8.2)
  let cacheWriteByClass: Record<string, number> | null = null;
  if (cacheWrite5m !== null || cacheWrite1h !== null) {
    cacheWriteByClass = {};
    if (cacheWrite5m !== null && cacheWrite5m !== 0) cacheWriteByClass['5m'] = cacheWrite5m;
    if (cacheWrite1h !== null && cacheWrite1h !== 0) cacheWriteByClass['1h'] = cacheWrite1h;
    const classifiedSum = (cacheWrite5m ?? 0) + (cacheWrite1h ?? 0);
    if (cacheWriteTotal !== null && cacheWriteTotal !== classifiedSum) {
      cacheWriteByClass.default = cacheWriteTotal - classifiedSum;
    }
  } else if (cacheWriteTotal !== null) {
    cacheWriteByClass = cacheWriteTotal !== 0 ? { '5m': cacheWriteTotal } : {};
  }

  // Input buckets: preserve T5 null-vs-0 semantics (only split when cacheRead is explicitly reported)
  // Do NOT clamp negative remainders — propagate so extractors.ts flags a usage conflict (Spec §8.2).
  let inputUncached: number | null = null;
  let inputTotalKnown: number | null | undefined;
  let inputTotalIncludes: Array<'input_uncached' | 'cache_read' | 'cache_write'> | undefined;

  if (rawIn !== null && cacheRead !== null) {
    const writeSum = cacheWriteByClass ? Object.values(cacheWriteByClass).reduce((a, b) => a + b, 0) : 0;
    if (semantics === 'codex_inclusive') {
      inputUncached = rawIn - cacheRead - writeSum;
    } else {
      inputUncached = rawIn;
    }
  } else if (rawIn !== null) {
    // Legacy MessageMeta only provides aggregate inputTokens -> identification bounds [L, U]
    inputUncached = null;
    inputTotalKnown = rawIn;
    inputTotalIncludes = ['input_uncached', 'cache_read'];
  }

  // Output buckets: split only when reasoningTokens is explicitly reported
  let outputNonreasoning: number | null = null;
  let outputTotalKnown: number | null | undefined;
  let outputTotalIncludes: Array<'output_nonreasoning' | 'reasoning'> | undefined;

  if (rawOut !== null && reasoning !== null) {
    if (semantics === 'codex_inclusive') {
      outputNonreasoning = rawOut - reasoning;
    } else {
      outputNonreasoning = rawOut;
    }
  } else if (rawOut !== null) {
    outputNonreasoning = null;
    outputTotalKnown = rawOut;
    outputTotalIncludes = ['output_nonreasoning', 'reasoning'];
  }

  return {
    input_uncached: inputUncached,
    cache_read: cacheRead,
    cache_write_by_class: cacheWriteByClass,
    output_nonreasoning: outputNonreasoning,
    reasoning,
    credits_by_class: aiCredits !== null ? { ai_credits: aiCredits } : null,
    ...(inputTotalKnown !== undefined ? { input_total_known: inputTotalKnown, input_total_includes: inputTotalIncludes } : {}),
    ...(outputTotalKnown !== undefined ? { output_total_known: outputTotalKnown, output_total_includes: outputTotalIncludes } : {}),
  };
}

function effectiveCacheWriteSum(usage: RelayRunUsage): number | null {
  const explicit = asFiniteNumber(usage.cacheWriteTokens);
  const w5 = asFiniteNumber(usage.cacheWriteTtl5mTokens);
  const w1 = asFiniteNumber(usage.cacheWriteTtl1hTokens);
  if (explicit !== null) return explicit;
  if (w5 === null && w1 === null) return null;
  return (w5 ?? 0) + (w1 ?? 0);
}

function sumAttemptUsages(attempts: readonly RelayMessageAttemptSnapshot[]): RelayRunUsage {
  const sumField = (pick: (u: RelayRunUsage | undefined) => number | undefined): number | undefined => {
    let total = 0;
    let seen = false;
    for (const a of attempts) {
      const v = asFiniteNumber(pick(a?.usage));
      if (v !== null) {
        total += v;
        seen = true;
      }
    }
    return seen ? total : undefined;
  };
  return {
    costUsd: sumField((u) => u?.costUsd),
    inputTokens: sumField((u) => u?.inputTokens),
    outputTokens: sumField((u) => u?.outputTokens),
    cacheReadTokens: sumField((u) => u?.cacheReadTokens),
    cacheWriteTokens: sumField((u) => u?.cacheWriteTokens),
    cacheWriteTtl5mTokens: sumField((u) => u?.cacheWriteTtl5mTokens),
    cacheWriteTtl1hTokens: sumField((u) => u?.cacheWriteTtl1hTokens),
    reasoningTokens: sumField((u) => u?.reasoningTokens),
    aiCredits: sumField((u) => u?.aiCredits),
  };
}

function sameOptionalNumber(a: number | null, b: number | null, eps = 0): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return eps > 0 ? Math.abs(a - b) <= eps : a === b;
}

function sameRunUsage(a: RelayRunUsage | undefined, b: RelayRunUsage | undefined): boolean {
  return (
    sameOptionalNumber(asFiniteNumber(a?.inputTokens), asFiniteNumber(b?.inputTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.outputTokens), asFiniteNumber(b?.outputTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.cacheReadTokens), asFiniteNumber(b?.cacheReadTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.cacheWriteTokens), asFiniteNumber(b?.cacheWriteTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.cacheWriteTtl5mTokens), asFiniteNumber(b?.cacheWriteTtl5mTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.cacheWriteTtl1hTokens), asFiniteNumber(b?.cacheWriteTtl1hTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.reasoningTokens), asFiniteNumber(b?.reasoningTokens)) &&
    sameOptionalNumber(asFiniteNumber(a?.aiCredits), asFiniteNumber(b?.aiCredits), 1e-9) &&
    sameOptionalNumber(asFiniteNumber(a?.costUsd), asFiniteNumber(b?.costUsd), 1e-9)
  );
}

/**
 * Detect when Relay's top-level `meta` equals `sum(attempts[])` plus RLM `subModel` tokens
 * (`withSubModelTokens()` adds only non-negative `inputTokens`/`outputTokens` on top of CLI `spent`).
 * Returns the positive sub-model token delta so CLI attempts are never double-counted.
 */
function extractSubModelTokenDelta(
  summed: RelayRunUsage | undefined,
  top: RelayRunUsage,
): { inputTokens?: number; outputTokens?: number } | null {
  if (!summed) return null;
  const sameNonSubModel =
    sameOptionalNumber(asFiniteNumber(summed.cacheReadTokens), asFiniteNumber(top.cacheReadTokens)) &&
    sameOptionalNumber(asFiniteNumber(summed.cacheWriteTokens), asFiniteNumber(top.cacheWriteTokens)) &&
    sameOptionalNumber(asFiniteNumber(summed.cacheWriteTtl5mTokens), asFiniteNumber(top.cacheWriteTtl5mTokens)) &&
    sameOptionalNumber(asFiniteNumber(summed.cacheWriteTtl1hTokens), asFiniteNumber(top.cacheWriteTtl1hTokens)) &&
    sameOptionalNumber(asFiniteNumber(summed.reasoningTokens), asFiniteNumber(top.reasoningTokens)) &&
    sameOptionalNumber(asFiniteNumber(summed.aiCredits), asFiniteNumber(top.aiCredits), 1e-9) &&
    sameOptionalNumber(asFiniteNumber(summed.costUsd), asFiniteNumber(top.costUsd), 1e-9);
  if (!sameNonSubModel) return null;
  const sIn = asFiniteNumber(summed.inputTokens);
  const tIn = asFiniteNumber(top.inputTokens);
  const sOut = asFiniteNumber(summed.outputTokens);
  const tOut = asFiniteNumber(top.outputTokens);
  if (sIn !== null && (tIn === null || tIn < sIn)) return null;
  if (sOut !== null && (tOut === null || tOut < sOut)) return null;
  const dIn = tIn !== null ? tIn - (sIn ?? 0) : 0;
  const dOut = tOut !== null ? tOut - (sOut ?? 0) : 0;
  if (dIn <= 0 && dOut <= 0) return null;
  return {
    ...(dIn > 0 ? { inputTokens: dIn } : {}),
    ...(dOut > 0 ? { outputTokens: dOut } : {}),
  };
}

function rawInputTotalForUsageRaw(usage: RelayRunUsage, harness: HarnessProvider): number | null {
  const rawIn = asFiniteNumber(usage.inputTokens);
  if (rawIn === null) return null;
  const semantics = usage.usageSemantics ?? (harness === 'codex' ? 'codex_inclusive' : 'exclusive');
  if (semantics === 'codex_inclusive') return rawIn;
  const cacheRead = asFiniteNumber(usage.cacheReadTokens) ?? 0;
  const cacheWrite = effectiveCacheWriteSum(usage) ?? 0;
  return rawIn + cacheRead + cacheWrite;
}

function rawOutputTotalForUsageRaw(usage: RelayRunUsage, harness: HarnessProvider): number | null {
  const rawOut = asFiniteNumber(usage.outputTokens);
  if (rawOut === null) return null;
  const semantics = usage.usageSemantics ?? (harness === 'codex' ? 'codex_inclusive' : 'exclusive');
  if (semantics === 'codex_inclusive') return rawOut;
  const reasoning = asFiniteNumber(usage.reasoningTokens) ?? 0;
  return rawOut + reasoning;
}

interface InternalAttempt {
  attemptNumber: number;
  outcome: 'ok' | 'error' | 'aborted';
  usage: RelayRunUsage;
  explicitUsageComplete: boolean | null;
  runConfig: RelayMessageRunConfig | null;
}

/**
 * Extract normalized telemetry from a Harness Relay `MessageMeta` record, supporting both
 * legacy Relay builds (no RB1–RB4 fields) and RB1–RB4 enriched Relay builds.
 *
 * Enforces Cost Attribution Invariant CI-5:
 * - RB3: Every prior failed/aborted attempt in `meta.attempts[]` is preserved and emitted
 *   alongside the final turn so total execution cost strictly sums ALL attempts.
 * - RB4: Any `usageComplete === false` marks completeness as `'partial'` / `'unverifiable_incomplete'`
 *   unless `gatewayConfirmedComplete === true` with non-empty `gatewayEvents`.
 * - RB1: Preserves `aiCredits` and mutually-exclusive token buckets.
 * - RB2: Preserves effective `runConfig` (and detects fallback switches across attempts).
 */
export function extractRelayMessageTelemetry(
  metaInput: RelayMessageMeta | Record<string, unknown> | null | undefined,
  opts: ExtractRelayTelemetryOptions,
): NormalizedRelayTelemetry {
  const meta = (metaInput ?? {}) as RelayMessageMeta;
  const profile = HARNESS_PROFILES[opts.harness];
  const executionId = opts.executionId ?? 'exec_unknown';
  const messageId = opts.messageId ?? 'msg_0';
  const attemptOffset = opts.attemptOffset ?? 0;
  const notes: string[] = [];

  const topUsage: RelayRunUsage = {
    ...(asFiniteNumber(meta.costUsd) !== null ? { costUsd: meta.costUsd } : {}),
    ...(asFiniteNumber(meta.inputTokens) !== null ? { inputTokens: meta.inputTokens } : {}),
    ...(asFiniteNumber(meta.outputTokens) !== null ? { outputTokens: meta.outputTokens } : {}),
    ...(asFiniteNumber(meta.cacheReadTokens) !== null ? { cacheReadTokens: meta.cacheReadTokens } : {}),
    ...(asFiniteNumber(meta.cacheWriteTokens) !== null ? { cacheWriteTokens: meta.cacheWriteTokens } : {}),
    ...(asFiniteNumber(meta.cacheWriteTtl5mTokens) !== null ? { cacheWriteTtl5mTokens: meta.cacheWriteTtl5mTokens } : {}),
    ...(asFiniteNumber(meta.cacheWriteTtl1hTokens) !== null ? { cacheWriteTtl1hTokens: meta.cacheWriteTtl1hTokens } : {}),
    ...(asFiniteNumber(meta.reasoningTokens) !== null ? { reasoningTokens: meta.reasoningTokens } : {}),
    ...(asFiniteNumber(meta.aiCredits) !== null ? { aiCredits: meta.aiCredits } : {}),
    ...(meta.usageSemantics ? { usageSemantics: meta.usageSemantics } : {}),
  };

  const topRunConfig = asRunConfig(meta.runConfig);
  const rawAttempts = Array.isArray(meta.attempts) ? meta.attempts : [];

  const rb1Rich = hasRichUsageFields(topUsage) || rawAttempts.some((a) => hasRichUsageFields(a?.usage));
  const rb2RunCfg = topRunConfig !== null || rawAttempts.some((a) => asRunConfig(a?.runConfig) !== null);
  const rb3Attempts = rawAttempts.length > 0;
  const rb4Flag = typeof meta.usageComplete === 'boolean' || rawAttempts.some((a) => typeof a?.usageComplete === 'boolean');
  const schemaMode: 'legacy' | 'rb1_rb4_enriched' = rb1Rich || rb2RunCfg || rb3Attempts || rb4Flag ? 'rb1_rb4_enriched' : 'legacy';

  const normalizedAttempts: InternalAttempt[] = [];
  let priorFailedAttemptCount = 0;

  // 1. Ingest all pre-reset attempt snapshots (RB3)
  for (let i = 0; i < rawAttempts.length; i++) {
    const snap = rawAttempts[i]!;
    const outcome = snap.outcome === 'ok' || snap.outcome === 'error' || snap.outcome === 'aborted' ? snap.outcome : 'error';
    if (outcome !== 'ok') priorFailedAttemptCount++;
    normalizedAttempts.push({
      attemptNumber: attemptOffset + i + 1,
      outcome,
      usage: snap.usage ?? {},
      explicitUsageComplete: typeof snap.usageComplete === 'boolean' ? snap.usageComplete : null,
      runConfig: asRunConfig(snap.runConfig),
    });
  }

  // 2. Append top-level final turn unless already mirrored in `meta.attempts[]`
  //    (either single-attempt final `ok` snapshot, upstream Relay's full chronological
  //    `attempts[]` whose per-attempt usages sum to `topUsage`, or `sum(attempts[]) + RLM subModel`
  //    where only the sub-model token delta is appended to avoid double-counting CLI attempts).
  const lastSnap = rawAttempts.length > 0 ? rawAttempts[rawAttempts.length - 1] : null;
  const summedAttempts = rawAttempts.length > 0 ? sumAttemptUsages(rawAttempts) : undefined;
  const attemptsMatchTopSum = rawAttempts.length > 0 && sameRunUsage(summedAttempts, topUsage);
  const subModelDelta =
    rawAttempts.length > 0 &&
    !attemptsMatchTopSum &&
    (lastSnap?.outcome === 'ok' || opts.messageStatus === 'error' || opts.messageStatus === 'aborted')
      ? extractSubModelTokenDelta(summedAttempts, topUsage)
      : null;

  const topAlreadyInAttempts =
    attemptsMatchTopSum ||
    (lastSnap !== null && lastSnap !== undefined && lastSnap.outcome === 'ok' && sameRunUsage(lastSnap.usage, topUsage));

  if (subModelDelta) {
    normalizedAttempts.push({
      attemptNumber: attemptOffset + normalizedAttempts.length + 1,
      outcome: 'ok',
      usage: { ...subModelDelta, usageSemantics: 'exclusive' },
      explicitUsageComplete: typeof meta.usageComplete === 'boolean' ? meta.usageComplete : true,
      runConfig: topRunConfig,
    });
    notes.push('RLM sub-model token delta extracted separately from summed CLI attempts (no double-count)');
  } else {
    const shouldAppendTop =
      !topAlreadyInAttempts &&
      (hasAnyUsageField(topUsage) || typeof meta.usageComplete === 'boolean' || topRunConfig !== null || normalizedAttempts.length === 0);

    if (shouldAppendTop) {
      normalizedAttempts.push({
        attemptNumber: attemptOffset + normalizedAttempts.length + 1,
        outcome: meta.usageComplete === false ? 'error' : 'ok',
        usage: topUsage,
        explicitUsageComplete: typeof meta.usageComplete === 'boolean' ? meta.usageComplete : null,
        runConfig: topRunConfig,
      });
    }
  }

  if (priorFailedAttemptCount > 0) {
    notes.push(`RB3/CI-5: preserved ${priorFailedAttemptCount} prior failed/aborted attempt(s) in total execution accounting`);
  }

  // Build effective runConfig & detect fallback switches (RB2)
  const attemptRunConfigs: Array<{ attempt: number; runConfig: RelayMessageRunConfig }> = [];
  for (const att of normalizedAttempts) {
    if (att.runConfig) {
      attemptRunConfigs.push({ attempt: att.attemptNumber, runConfig: att.runConfig });
    }
  }
  const effectiveRunConfig =
    topRunConfig ?? (attemptRunConfigs.length > 0 ? attemptRunConfigs[attemptRunConfigs.length - 1]!.runConfig : null);

  let fallbackSwitched = (effectiveRunConfig?.fallbackSwitchCount ?? 0) > 0;
  if (!fallbackSwitched && attemptRunConfigs.length > 1) {
    const first = attemptRunConfigs[0]!.runConfig;
    const last = attemptRunConfigs[attemptRunConfigs.length - 1]!.runConfig;
    if (
      first.provider !== last.provider ||
      first.model !== last.model ||
      first.modelResolved !== last.modelResolved ||
      first.effort !== last.effort ||
      first.account !== last.account
    ) {
      fallbackSwitched = true;
    }
  }
  if (fallbackSwitched && effectiveRunConfig) {
    notes.push(
      `RB2: fallback switch detected; effective runConfig=${effectiveRunConfig.provider}/${effectiveRunConfig.modelResolved ?? effectiveRunConfig.model ?? 'unknown'}`,
    );
  }

  // Build UsageRawEntry[] and UsageEvent[] per attempt
  const usageRawEntries: UsageRawEntry[] = [];
  const metaUsageEvents: UsageEvent[] = [];

  let anyExplicitIncomplete = false;
  let anyUsagePresent = false;

  for (const att of normalizedAttempts) {
    const u = att.usage;
    const hasU = hasAnyUsageField(u);
    if (hasU) anyUsagePresent = true;

    const rawInTotal = rawInputTotalForUsageRaw(u, opts.harness);
    const rawOutTotal = rawOutputTotalForUsageRaw(u, opts.harness);
    const costUsd = asFiniteNumber(u.costUsd);
    const aiCredits = asFiniteNumber(u.aiCredits);

    let attemptComplete: boolean;
    if (att.explicitUsageComplete !== null) {
      attemptComplete = att.explicitUsageComplete;
      if (!attemptComplete) anyExplicitIncomplete = true;
    } else {
      // Legacy fallback: complete when both input & output tokens were reported (or aiCredits for Copilot)
      attemptComplete = (rawInTotal !== null && rawOutTotal !== null) || aiCredits !== null;
    }

    usageRawEntries.push({
      attempt: att.attemptNumber,
      adapter: opts.harness,
      input_tokens: rawInTotal,
      output_tokens: rawOutTotal,
      cost_usd: costUsd,
      usd_source: costUsd !== null ? 'cli_estimate' : null,
      ai_credits: aiCredits,
      usage_complete: attemptComplete,
      raw_event_refs: [`relay_meta:${executionId}:${messageId}:att${att.attemptNumber}`],
    });

    const buckets = buildNormalizedBuckets(u, opts.harness);
    if (buckets) {
      const resolvedSku =
        att.runConfig?.modelResolved ??
        att.runConfig?.model ??
        effectiveRunConfig?.modelResolved ??
        effectiveRunConfig?.model ??
        opts.defaultModelSku ??
        null;

      metaUsageEvents.push({
        event_id: `relay_meta_${executionId}_${messageId}_att${att.attemptNumber}`,
        attempt: att.attemptNumber,
        component: 'member',
        billing_identity_id: null,
        quota_pool_id: opts.quotaPoolId ?? null,
        billing_provider: opts.billingProvider ?? null,
        model_sku: resolvedSku,
        billing_plan_id: opts.billingPlanId ?? null,
        tariff_key: 'standard',
        usage_semantics_version: profile.usage_semantics_version,
        evidence_ref: `relay_meta:${executionId}:${messageId}:att${att.attemptNumber}`,
        normalized: buckets,
        cache_evidence_ref: null,
        batch_warm_cache: buckets.cache_read !== null && buckets.cache_read > 0 ? 'possible' : 'unknown',
      });
    }
  }

  // Evaluate RB4 / CI-5 completeness status
  const gatewayCoversAll = opts.gatewayConfirmedComplete === true && (opts.gatewayEvents?.length ?? 0) > 0;
  let completenessStatus: UsageCompletenessStatus;
  let usageComplete: boolean;

  if (anyExplicitIncomplete) {
    if (gatewayCoversAll) {
      completenessStatus = 'complete';
      usageComplete = true;
      notes.push('RB4/CI-5: CLI reported usageComplete=false, but MeteringGatewayServer confirmed complete request coverage');
    } else if (anyUsagePresent) {
      completenessStatus = 'partial';
      usageComplete = false;
      notes.push('RB4/CI-5: CLI reported usageComplete=false without Gateway full confirmation -> marked partial');
    } else {
      completenessStatus = 'unverifiable_incomplete';
      usageComplete = false;
      notes.push('RB4/CI-5: CLI reported usageComplete=false with no verifiable usage -> marked unverifiable_incomplete');
    }
  } else if (anyUsagePresent) {
    const allComplete = usageRawEntries.every((r) => r.usage_complete);
    completenessStatus = allComplete ? 'complete' : 'partial';
    usageComplete = allComplete;
  } else if (gatewayCoversAll || (opts.gatewayEvents?.length ?? 0) > 0 || (opts.homeHarvestEvents?.length ?? 0) > 0) {
    completenessStatus = 'complete';
    usageComplete = true;
    notes.push('Legacy fallback: MessageMeta carried no usage; falling back to Gateway / HOME harvester events');
  } else {
    completenessStatus = 'missing';
    usageComplete = false;
  }

  const totalInput = sumNullable(normalizedAttempts.map((a) => rawInputTotalForUsageRaw(a.usage, opts.harness)));
  const totalCacheRead = sumNullable(normalizedAttempts.map((a) => asFiniteNumber(a.usage.cacheReadTokens)));
  const totalCacheWrite = sumNullable(normalizedAttempts.map((a) => effectiveCacheWriteSum(a.usage)));
  const totalOutput = sumNullable(normalizedAttempts.map((a) => rawOutputTotalForUsageRaw(a.usage, opts.harness)));
  const totalReasoning = sumNullable(normalizedAttempts.map((a) => asFiniteNumber(a.usage.reasoningTokens)));
  const totalCostUsd = sumNullable(normalizedAttempts.map((a) => asFiniteNumber(a.usage.costUsd)));
  const totalAiCredits = sumNullable(normalizedAttempts.map((a) => asFiniteNumber(a.usage.aiCredits)));

  return {
    schemaMode,
    detectedCapabilities: {
      rb1_rich_usage: rb1Rich,
      rb2_run_config: rb2RunCfg,
      rb3_attempts_history: rb3Attempts,
      rb4_usage_complete_flag: rb4Flag,
    },
    attemptCount: normalizedAttempts.length,
    priorFailedAttemptCount,
    effectiveRunConfig,
    attemptRunConfigs,
    fallbackSwitched,
    totalAiCredits,
    completenessStatus,
    usageComplete,
    usageRawEntries,
    metaUsageEvents,
    totals: {
      input_tokens: totalInput,
      cache_read_tokens: totalCacheRead,
      cache_write_tokens: totalCacheWrite,
      output_tokens: totalOutput,
      reasoning_tokens: totalReasoning,
      cost_usd_cli_estimate: totalCostUsd,
      ai_credits: totalAiCredits,
    },
    notes,
  };
}

// ── RB1–RB4 Compatibility & CI-5 Self-Verification Matrix ────────────────────

export interface RbCompatibilityCheckResult {
  id: string;
  requirement: 'legacy' | 'RB1' | 'RB2' | 'RB3/CI-5' | 'RB4/CI-5';
  passed: boolean;
  details: string;
}

export interface Rb1ToRb4CompatibilityReport {
  passed: boolean;
  checked_at: string;
  checks: RbCompatibilityCheckResult[];
}

function makeSyntheticExecutionForVerify(params: {
  executionId: string;
  harness: HarnessProvider;
  modelId: string;
  billingProvider: string;
  usageRaw: UsageRawEntry[];
  events: UsageEvent[];
}): ExecutionRecord {
  const now = '2026-12-14T00:00:00.000Z';
  const profile = HARNESS_PROFILES[params.harness];
  return {
    execution_id: params.executionId,
    slot_id: `slot_${params.executionId}`,
    batch_id: 'batch_rb_verify',
    task_id: 'sm-impl-01',
    task_set: 'smoke',
    scenario: 'impl',
    difficulty: 'L1',
    trial_index: 1,
    execution_index: 1,
    run_order: 1,
    run_order_actual: 1,
    profile: 'bench-v1',
    config_id: 'cfg_rb_verify',
    config_build_id: 'bld_rb_verify',
    config: {
      track: 'P',
      harness: params.harness,
      model_route: 'endpoint',
      api_protocol: profile.protocol_for_route.endpoint ?? 'messages',
      model_id: params.modelId,
      effort_effective: 'medium',
      tool_profile: 'edit-shell',
    },
    config_build: {
      harness_version: '2.1.0',
      bin_path: `/opt/cli/${params.harness}`,
      bin_sha256: 'sha256_verify',
      model_resolved_id: params.modelId,
      model_is_alias: false,
      model_family: params.billingProvider,
      relay_commit: 'rb-verify',
      bench_profile_version: 'bench-v1@verify',
      account_class: 'api_key',
      sandbox_class: profile.sandbox_class,
      effort_requested: 'medium',
      billing_provider: params.billingProvider,
      billing_plan_id: null,
      quota_pool_id: 'pool_verify',
      pool_equivalence_id: null,
    },
    wave_id: 'wave_1',
    inference_block_id: 'wave_1',
    planned_quota_pool_id: 'pool_verify',
    start_check: {
      workspace_start: 'fresh_snapshot',
      worktree_mode: 'shared',
      expected_base_tree: 'tree_base',
      start_snapshot: { commit: 'c1', tree: 'tree_base', parent: 'c0', source: 'runner_presend', taken_at: now },
      start_prep_failures: 0,
      session_start: 'new',
      evidence_ref: 'cas://start',
    },
    relay_base_crosscheck: 'match',
    relay_chain_check: 'not_applicable',
    final_snapshot: { commit: 'c2', tree: 'tree_final' },
    validity: 'valid',
    terminal_state: 'completed',
    infra_reason: null,
    failure_class: null,
    quota_pool_concurrency_at_start: 1,
    error_evidence_ref: null,
    process: {
      model_turns: 1,
      tool_calls: { by_kind: { edit: 1 }, failed: 0 },
      approvals: { total: 0, human_required: 0, auto: 0, lead_reviewed: 0, outside_sandbox: 0, denied: 0, unclassified: 0 },
      approval_event_coverage: 'verified',
      approval_snapshots: [],
      clarifications: 0,
      autofix_attempts: 0,
      resume_retries: 0,
      infra_reruns: 0,
      contaminated_reruns: 0,
    },
    timing: { wall_ms_external: 5_000, relay_duration_ms: 4_800 },
    usage_raw: params.usageRaw,
    harvested_usage_events: params.events,
    runner: {
      runner_version: 'c2o-runner/0.1.0',
      state: 'done',
      state_history: [],
      pod: {
        pod_id: 'pod_verify',
        runtime: 'fake',
        host_id: 'host_verify',
        cpu: 4,
        memory_gb: 8,
        created_at: now,
        destroyed_at: now,
        exit_reason: 'completed',
      },
      relay: { conversation_id: 'conv_verify', data_dir_created_at: now, server_restarts: 0 },
      clocks: { dispatch_at: now, first_output_at: now, end_signal_at: now, frozen_at: now },
      sandbox_probe: { expected: profile.sandbox_class, available: true, evidence_ref: 'cas://s' },
      settings_probe: {
        memory: false,
        suggestions: false,
        background_jobs: false,
        chat_titles: false,
        generative_ui: false,
        run_code: false,
        decision_model: false,
        evidence_ref: 'cas://set',
      },
      foreign_model_calls: 0,
      model_resolved_raw: [params.modelId],
      schedule_block: { segment: 1, window_start: now, window_end: now, violated: false },
      network: { policy: 'none', allow_hosts_ref: 'cas://a', egress_log_ref: 'cas://e', denied_attempts: 0 },
      home: { overlay_manifest_hash: 'h', harvest_ref: null },
      evidence: {
        events_ref: 'cas://ev',
        approvals_ref: 'cas://ap',
        gateway_ledger_ref: 'cas://gw',
        conversation_export_ref: 'cas://ce',
        cli_logs_ref: null,
        host_load_ref: 'cas://hl',
        workspace_frozen_tree: 'tree_final',
        workspace_tar_ref: 'cas://tar',
        final_diff_ref: 'cas://diff',
      },
      controller_outage_overlap: false,
      cache_control_applied: { method: null, verified: false },
    },
  };
}

/**
 * Run the full RB1–RB4 telemetry compatibility & CI-5 verification matrix against
 * `extractRelayMessageTelemetry`, `extractNormalizedUsageEvents`, and `computeExecutionCostRecord`.
 */
export function verifyRb1ToRb4Compatibility(): Rb1ToRb4CompatibilityReport {
  const rateCard = createDefaultRateCard('2026-12-14T00:00:00.000Z');
  const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, '2026-12-14T00:00:00.000Z');
  const checks: RbCompatibilityCheckResult[] = [];

  // 1. Legacy MessageMeta fallback to MeteringGatewayServer
  {
    const legacyGwEvent: UsageEvent = {
      event_id: 'gw_legacy_1',
      attempt: 1,
      component: 'member',
      billing_identity_id: 'bid_legacy',
      quota_pool_id: 'pool_verify',
      billing_provider: 'anthropic',
      model_sku: 'claude-opus-4-6-20260205',
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: 'claude-usage/1',
      evidence_ref: 'cas://gw-legacy',
      normalized: {
        input_uncached: 10_000,
        cache_read: 2_000,
        cache_write_by_class: { '5m': 1_000 },
        output_nonreasoning: 2_000,
        reasoning: 0,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: 'possible',
    };
    const legacyTel = extractRelayMessageTelemetry(
      { round: 1, durationMs: 4200, costUsd: 0.11, inputTokens: 13_000, outputTokens: 2_000 },
      {
        harness: 'claude',
        executionId: 'exec_legacy',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
        gatewayEvents: [legacyGwEvent],
        gatewayConfirmedComplete: true,
      },
    );
    const exec = makeSyntheticExecutionForVerify({
      executionId: 'exec_legacy',
      harness: 'claude',
      modelId: 'claude-opus-4-6-20260205',
      billingProvider: 'anthropic',
      usageRaw: legacyTel.usageRawEntries,
      events: [legacyGwEvent],
    });
    const cost = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_rb_verify',
      gateway_events: [legacyGwEvent],
      gateway_confirms_complete: true,
    });
    const ok =
      legacyTel.schemaMode === 'legacy' &&
      legacyTel.usageComplete === true &&
      cost.cost_ref_usd.status === 'rated' &&
      cost.cost_ref_usd.value !== null;
    checks.push({
      id: 'legacy_message_meta_fallback',
      requirement: 'legacy',
      passed: ok,
      details: `schemaMode=${legacyTel.schemaMode}, costStatus=${cost.cost_ref_usd.status}, value=${cost.cost_ref_usd.value}`,
    });
  }

  // 2. RB1: Copilot aiCredits & mutually-exclusive token buckets
  {
    const rb1Tel = extractRelayMessageTelemetry(
      {
        round: 1,
        durationMs: 3100,
        inputTokens: 12_000,
        cacheReadTokens: 4_000,
        cacheWriteTtl5mTokens: 1_000,
        outputTokens: 3_000,
        reasoningTokens: 500,
        aiCredits: 2.5,
      },
      {
        harness: 'copilot',
        executionId: 'exec_rb1',
        billingProvider: 'github',
        defaultModelSku: 'claude-opus-4-6-20260205',
      },
    );
    const ev = rb1Tel.metaUsageEvents[0];
    const ok =
      rb1Tel.schemaMode === 'rb1_rb4_enriched' &&
      rb1Tel.detectedCapabilities.rb1_rich_usage &&
      rb1Tel.totalAiCredits === 2.5 &&
      rb1Tel.usageRawEntries[0]?.ai_credits === 2.5 &&
      ev?.normalized.input_uncached === 12_000 &&
      ev?.normalized.cache_read === 4_000 &&
      ev?.normalized.cache_write_by_class?.['5m'] === 1_000 &&
      ev?.normalized.output_nonreasoning === 3_000 &&
      ev?.normalized.reasoning === 500 &&
      ev?.normalized.credits_by_class?.ai_credits === 2.5;
    checks.push({
      id: 'rb1_credits_and_exclusive_buckets',
      requirement: 'RB1',
      passed: ok,
      details: `aiCredits=${rb1Tel.totalAiCredits}, cacheRead=${ev?.normalized.cache_read}, reasoning=${ev?.normalized.reasoning}`,
    });
  }

  // 3. RB2: Effective runConfig captured after fallback switch
  {
    const rb2Tel = extractRelayMessageTelemetry(
      {
        round: 1,
        inputTokens: 5_000,
        cacheReadTokens: 0,
        outputTokens: 1_000,
        reasoningTokens: 0,
        usageComplete: true,
        runConfig: {
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          modelResolved: 'claude-sonnet-4-6-20260217',
          effort: 'medium',
          permission: 'edit',
          account: 'backup-key',
          fallbackSwitchCount: 1,
        },
        attempts: [
          {
            attemptIndex: 0,
            outcome: 'error',
            errorKind: 'rate_limit',
            usage: { inputTokens: 1_000, cacheReadTokens: 0, outputTokens: 100, reasoningTokens: 0 },
            usageComplete: true,
            runConfig: {
              provider: 'claude',
              model: 'claude-opus-4-6',
              modelResolved: 'claude-opus-4-6-20260205',
              effort: 'high',
              permission: 'edit',
              account: 'primary-key',
            },
          },
        ],
      },
      {
        harness: 'claude',
        executionId: 'exec_rb2',
        billingProvider: 'anthropic',
      },
    );
    const ok =
      rb2Tel.detectedCapabilities.rb2_run_config &&
      rb2Tel.fallbackSwitched === true &&
      rb2Tel.effectiveRunConfig?.modelResolved === 'claude-sonnet-4-6-20260217' &&
      rb2Tel.attemptRunConfigs.length === 2 &&
      rb2Tel.metaUsageEvents[0]?.model_sku === 'claude-opus-4-6-20260205' &&
      rb2Tel.metaUsageEvents[1]?.model_sku === 'claude-sonnet-4-6-20260217';
    checks.push({
      id: 'rb2_effective_run_config_after_fallback',
      requirement: 'RB2',
      passed: ok,
      details: `fallbackSwitched=${rb2Tel.fallbackSwitched}, effectiveModel=${rb2Tel.effectiveRunConfig?.modelResolved}`,
    });
  }

  // 4. RB3 / CI-5: Failed pre-reset attempt spend strictly summed into total execution cost
  {
    const rb3Tel = extractRelayMessageTelemetry(
      {
        round: 1,
        inputTokens: 20_000,
        cacheReadTokens: 0,
        outputTokens: 4_000,
        reasoningTokens: 0,
        usageComplete: true,
        attempts: [
          {
            attemptIndex: 0,
            outcome: 'error',
            errorKind: 'resume_failed',
            usage: {
              inputTokens: 10_000,
              cacheReadTokens: 0,
              outputTokens: 2_000,
              reasoningTokens: 0,
            },
            usageComplete: true,
          },
        ],
      },
      {
        harness: 'claude',
        executionId: 'exec_rb3',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
      },
    );
    const exec = makeSyntheticExecutionForVerify({
      executionId: 'exec_rb3',
      harness: 'claude',
      modelId: 'claude-opus-4-6-20260205',
      billingProvider: 'anthropic',
      usageRaw: rb3Tel.usageRawEntries,
      events: rb3Tel.metaUsageEvents,
    });
    const cost = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_rb_verify',
    });
    // Expected exact Opus cost:
    // Attempt 0: 10k * $5/1M + 2k * $25/1M = $0.05 + $0.05 = $0.10
    // Attempt 1: 20k * $5/1M + 4k * $25/1M = $0.10 + $0.10 = $0.20
    // Total MUST be $0.30 (NOT $0.20!)
    const expectedTotal = Rational.parse('0.3');
    const actualTotal = cost.cost_ref_usd.value ? Rational.parse(cost.cost_ref_usd.value) : null;
    const ok =
      rb3Tel.attemptCount === 2 &&
      rb3Tel.priorFailedAttemptCount === 1 &&
      cost.cost_ref_usd.status === 'rated' &&
      actualTotal !== null &&
      actualTotal.eq(expectedTotal);
    checks.push({
      id: 'rb3_ci5_failed_attempt_spend_summed',
      requirement: 'RB3/CI-5',
      passed: ok,
      details: `attempts=${rb3Tel.attemptCount}, cost_ref_usd=${cost.cost_ref_usd.value} (expected 0.3)`,
    });
  }

  // 5. RB4 / CI-5: usageComplete=false flagged partial/incomplete unless Gateway confirms complete coverage
  {
    const rb4NoGw = extractRelayMessageTelemetry(
      {
        round: 1,
        inputTokens: 8_000,
        cacheReadTokens: 0,
        outputTokens: 900,
        reasoningTokens: 0,
        usageComplete: false,
      },
      {
        harness: 'claude',
        executionId: 'exec_rb4_nogw',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
        gatewayConfirmedComplete: false,
      },
    );
    const execNoGw = makeSyntheticExecutionForVerify({
      executionId: 'exec_rb4_nogw',
      harness: 'claude',
      modelId: 'claude-opus-4-6-20260205',
      billingProvider: 'anthropic',
      usageRaw: rb4NoGw.usageRawEntries,
      events: rb4NoGw.metaUsageEvents,
    });
    const extractedNoGw = extractNormalizedUsageEvents({ execution: execNoGw });
    const costNoGw = computeExecutionCostRecord({
      execution: execNoGw,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_rb_verify',
    });

    // Now with Gateway confirming full coverage
    const gwCompleteEvent: UsageEvent = {
      event_id: 'gw_rb4_full_1',
      attempt: 1,
      component: 'member',
      billing_identity_id: 'bid_rb4',
      quota_pool_id: 'pool_verify',
      billing_provider: 'anthropic',
      model_sku: 'claude-opus-4-6-20260205',
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: 'claude-usage/1',
      evidence_ref: 'cas://gw-rb4',
      normalized: {
        input_uncached: 12_000,
        cache_read: 0,
        cache_write_by_class: {},
        output_nonreasoning: 1_500,
        reasoning: 0,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: 'none',
    };
    const rb4WithGw = extractRelayMessageTelemetry(
      {
        round: 1,
        inputTokens: 8_000,
        outputTokens: 900,
        usageComplete: false,
      },
      {
        harness: 'claude',
        executionId: 'exec_rb4_gw',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
        gatewayEvents: [gwCompleteEvent],
        gatewayConfirmedComplete: true,
      },
    );
    const execWithGw = makeSyntheticExecutionForVerify({
      executionId: 'exec_rb4_gw',
      harness: 'claude',
      modelId: 'claude-opus-4-6-20260205',
      billingProvider: 'anthropic',
      usageRaw: rb4WithGw.usageRawEntries,
      events: [gwCompleteEvent],
    });
    const costWithGw = computeExecutionCostRecord({
      execution: execWithGw,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_rb_verify',
      gateway_events: [gwCompleteEvent],
      gateway_confirms_complete: true,
    });

    const ok =
      rb4NoGw.completenessStatus === 'partial' &&
      rb4NoGw.usageComplete === false &&
      extractedNoGw.usage_complete === false &&
      costNoGw.cost_ref_usd.status === 'missing' &&
      rb4WithGw.completenessStatus === 'complete' &&
      rb4WithGw.usageComplete === true &&
      costWithGw.cost_ref_usd.status === 'rated';

    checks.push({
      id: 'rb4_ci5_partial_usage_and_gateway_override',
      requirement: 'RB4/CI-5',
      passed: ok,
      details: `noGw=${rb4NoGw.completenessStatus}/${costNoGw.cost_ref_usd.status}, withGw=${rb4WithGw.completenessStatus}/${costWithGw.cost_ref_usd.status}`,
    });
  }

  return {
    passed: checks.every((c) => c.passed),
    checked_at: new Date().toISOString(),
    checks,
  };
}

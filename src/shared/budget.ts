import {
  AGENT_LIMITS,
  BUDGET_LIMITS,
  type BudgetCheckHit,
  type BudgetLimit,
  type BudgetScope,
  type BudgetStatus,
  type BudgetUsage,
} from './types';

/*
 * Hierarchical soft budget limits: Conversation -> Project -> Schedule.
 * Pure logic shared by the server (budget gate before every turn/retry/run/wake, Claude's tightened
 * `--max-budget-usd`) and the client (displaying cumulative usage and coverage gaps).
 * Modeled and proved in `bend/budget_auth.bend` and cross-checked in `test/bend-verify.test.ts`.
 */

/** Round USD amounts to 6 decimal places to avoid IEEE 754 drift (e.g. 0.1 + 0.2). */
export function roundUsd(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

/** An empty cumulative usage record. */
export function emptyBudgetUsage(): BudgetUsage {
  return { costUsd: 0, totalTokens: 0, costReportedReplies: 0, costUnreportedReplies: 0, unmeteredReplies: 0 };
}

/** Add a turn's (or in-flight attempt's) usage to a cumulative total. */
export function addBudgetUsage(
  base: BudgetUsage,
  delta: { costUsd?: number; inputTokens?: number; outputTokens?: number; countReply?: boolean },
): BudgetUsage {
  const hasCost = typeof delta.costUsd === 'number' && Number.isFinite(delta.costUsd) && delta.costUsd > 0;
  const costUsd = hasCost ? roundUsd(base.costUsd + delta.costUsd!) : base.costUsd;
  const inTok =
    typeof delta.inputTokens === 'number' && Number.isFinite(delta.inputTokens) && delta.inputTokens > 0 ? delta.inputTokens : 0;
  const outTok =
    typeof delta.outputTokens === 'number' && Number.isFinite(delta.outputTokens) && delta.outputTokens > 0 ? delta.outputTokens : 0;
  const totalTokens = base.totalTokens + inTok + outTok;
  const hasTokens = inTok + outTok > 0;
  const unmetered = (base.unmeteredReplies ?? 0) + (delta.countReply && !hasCost && !hasTokens ? 1 : 0);
  return {
    costUsd,
    totalTokens,
    costReportedReplies: base.costReportedReplies + (delta.countReply && hasCost ? 1 : 0),
    costUnreportedReplies: base.costUnreportedReplies + (delta.countReply && !hasCost ? 1 : 0),
    unmeteredReplies: unmetered,
  };
}

/** Normalize a stored/parsed budget limit, dropping unset or invalid fields; returns undefined when empty. */
export function normalizeBudgetLimit(input: unknown): BudgetLimit | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const out: BudgetLimit = {};
  if (
    typeof raw.maxCostUsd === 'number' &&
    Number.isFinite(raw.maxCostUsd) &&
    raw.maxCostUsd >= BUDGET_LIMITS.minCostUsd &&
    raw.maxCostUsd <= BUDGET_LIMITS.maxCostUsd
  ) {
    out.maxCostUsd = roundUsd(raw.maxCostUsd);
  }
  if (
    typeof raw.maxTokens === 'number' &&
    Number.isInteger(raw.maxTokens) &&
    raw.maxTokens >= BUDGET_LIMITS.minTokens &&
    raw.maxTokens <= BUDGET_LIMITS.maxTokens
  ) {
    out.maxTokens = raw.maxTokens;
  }
  if (
    typeof raw.maxUnmeteredTurns === 'number' &&
    Number.isInteger(raw.maxUnmeteredTurns) &&
    raw.maxUnmeteredTurns >= BUDGET_LIMITS.minUnmeteredTurns &&
    raw.maxUnmeteredTurns <= BUDGET_LIMITS.maxUnmeteredTurns
  ) {
    out.maxUnmeteredTurns = raw.maxUnmeteredTurns;
  }
  return out.maxCostUsd !== undefined || out.maxTokens !== undefined || out.maxUnmeteredTurns !== undefined ? out : undefined;
}

/** Rolling time window (24 hours) over which the default autonomous safety net is evaluated. */
export const AUTONOMOUS_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Default rolling-24h soft budget safety net applied to ALL autonomous/unattended runs (schedules,
 * event/webhook triggers, background job wakes, auto-fixes, auto-exploration, agent project wakes,
 * and their retries/resumes) IN ADDITION TO any explicit conversation, project, or schedule caps.
 *
 * - Evaluated over a rolling 24-hour window of autonomous spend only (never freezing long-running
 *   daily digests from lifetime spend, and never counting interactive human spend in project threads).
 * - Never displaced by a larger explicit cap: even if a user sets a $500 explicit project cap, an
 *   autonomous run still stops once its rolling-24h spend hits the autonomous safety net.
 * - Includes `maxUnmeteredTurns` so adapters/custom endpoints (e.g. local Ollama) that omit both
 *   USD cost and token counts still fail closed instead of running unbounded.
 * - Interactive human-initiated chats without an explicit budget stay uncapped.
 */
export const DEFAULT_AUTONOMOUS_BUDGET: Readonly<Required<BudgetLimit>> = {
  maxCostUsd: 20,
  maxTokens: 20_000_000,
  maxUnmeteredTurns: 40,
};

/** Whether a budget limit configures at least one active cap (`maxCostUsd`, `maxTokens`, or `maxUnmeteredTurns`). */
export function hasConfiguredBudget(limit: BudgetLimit | undefined): limit is BudgetLimit {
  return Boolean(limit && (limit.maxCostUsd !== undefined || limit.maxTokens !== undefined || limit.maxUnmeteredTurns !== undefined));
}

/** One scope entry in the budget hierarchy (Conversation -> Project -> Schedule). */
export interface BudgetScopeEntry {
  scope: BudgetScope;
  limit?: BudgetLimit;
  usage: BudgetUsage;
  /** True for the rolling-24h autonomous safety net entry (distinguishes it from an explicit cap on the same scope). */
  safetyNet?: true;
}

/**
 * Evaluate a single scope against its configured soft limit (or optional `fallback` cap when
 * unconfigured, e.g. `DEFAULT_AUTONOMOUS_BUDGET` for autonomous/unattended runs).
 * Cost (USD) is checked first, then total tokens (input + output), then unmetered agent turns.
 * Returns the first exceeded hit, or undefined when under budget or unconfigured with no fallback.
 */
export function checkBudgetScope(
  scope: BudgetScope,
  limit: BudgetLimit | undefined,
  usage: BudgetUsage,
  opts?: { fallback?: BudgetLimit },
): BudgetCheckHit | undefined {
  const effective = hasConfiguredBudget(limit) ? limit : opts?.fallback;
  if (!hasConfiguredBudget(effective)) return undefined;
  if (effective.maxCostUsd !== undefined && roundUsd(usage.costUsd) >= roundUsd(effective.maxCostUsd)) {
    return { scope, metric: 'costUsd', used: roundUsd(usage.costUsd), limit: roundUsd(effective.maxCostUsd) };
  }
  if (effective.maxTokens !== undefined && usage.totalTokens >= effective.maxTokens) {
    return { scope, metric: 'tokens', used: usage.totalTokens, limit: effective.maxTokens };
  }
  const unmetered = usage.unmeteredReplies ?? 0;
  if (effective.maxUnmeteredTurns !== undefined && unmetered >= effective.maxUnmeteredTurns) {
    return { scope, metric: 'unmeteredTurns', used: unmetered, limit: effective.maxUnmeteredTurns };
  }
  return undefined;
}

export interface BudgetHierarchyOptions {
  /**
   * Autonomous/unattended execution: ALWAYS enforces `fallbackLimit` (default `DEFAULT_AUTONOMOUS_BUDGET`)
   * against `fallbackUsage` IN ADDITION TO any explicit caps in `entries`, so a larger explicit cap
   * can never displace or bypass the autonomous safety net.
   */
  autonomous?: boolean;
  /** Scope reported if the autonomous safety net is hit (defaults to `'conversation'`). */
  fallbackScope?: BudgetScope;
  /** Rolling-24h autonomous usage compared against the autonomous safety net. */
  fallbackUsage?: BudgetUsage;
  /** Optional override for the autonomous safety net cap (defaults to `DEFAULT_AUTONOMOUS_BUDGET`). */
  fallbackLimit?: BudgetLimit;
}

/**
 * Evaluate the full budget hierarchy in order (Conversation -> Project -> Schedule), followed by
 * the autonomous safety net whenever `opts.autonomous` is true.
 * Stops and returns the first exceeded scope if ANY explicit limit OR the autonomous safety net is
 * reached or exceeded. Explicit caps NEVER replace or disable the autonomous safety net.
 */
export function checkBudgetHierarchy(entries: readonly BudgetScopeEntry[], opts?: BudgetHierarchyOptions): BudgetCheckHit | undefined {
  for (const entry of entries) {
    const hit = checkBudgetScope(entry.scope, entry.limit, entry.usage);
    if (hit) return hit;
  }
  if (opts?.autonomous) {
    return checkBudgetScope(opts.fallbackScope ?? 'conversation', undefined, opts.fallbackUsage ?? emptyBudgetUsage(), {
      fallback: opts.fallbackLimit ?? DEFAULT_AUTONOMOUS_BUDGET,
    });
  }
  return undefined;
}

/** Build displayable status records for all configured scopes in the hierarchy. */
export function budgetStatuses(entries: readonly BudgetScopeEntry[]): BudgetStatus[] {
  const out: BudgetStatus[] = [];
  for (const entry of entries) {
    if (!entry.limit) continue;
    const exceeded = checkBudgetScope(entry.scope, entry.limit, entry.usage);
    out.push({
      scope: entry.scope,
      limit: entry.limit,
      usage: entry.usage,
      ...(exceeded ? { exceeded } : {}),
      ...(entry.safetyNet ? { safetyNet: true } : {}),
    });
  }
  return out;
}

/**
 * Remaining USD budget across the hierarchy (and optional per-member `agentLimitUsd`), subtracting
 * any `inTurnSpentUsd` already spent by earlier retry attempts within the current turn.
 *
 * - Returns `undefined` when neither any hierarchy scope nor `agentLimitUsd` sets a USD cap.
 * - Never returns a negative number (clamped at 0).
 * - Monotonically tightens as spend increases on retries.
 */
export function remainingBudgetUsd(
  entries: readonly Pick<BudgetScopeEntry, 'limit' | 'usage'>[],
  agentLimitUsd?: number,
  inTurnSpentUsd = 0,
): number | undefined {
  const spent = Math.max(0, Number.isFinite(inTurnSpentUsd) ? inTurnSpentUsd : 0);
  let minRemaining: number | undefined;
  const tighten = (rem: number) => {
    const clamped = Math.max(0, roundUsd(rem));
    minRemaining = minRemaining === undefined ? clamped : Math.min(minRemaining, clamped);
  };
  for (const entry of entries) {
    if (entry.limit?.maxCostUsd !== undefined) {
      tighten(entry.limit.maxCostUsd - (entry.usage.costUsd + spent));
    }
  }
  if (agentLimitUsd !== undefined && Number.isFinite(agentLimitUsd) && agentLimitUsd > 0) {
    tighten(agentLimitUsd - spent);
  }
  return minRemaining;
}

/**
 * The `--max-budget-usd` value to pass to Claude Code for the next attempt, or `undefined` if no USD
 * cap applies. Returns `0` when the remaining budget is already exhausted (caller must not invoke CLI).
 * When a positive remainder is smaller than Claude's minimum (`0.01`), clamps up to `0.01` so the CLI
 * accepts the flag while the soft cap stops the next turn.
 */
export function effectiveClaudeBudgetUsd(
  entries: readonly Pick<BudgetScopeEntry, 'limit' | 'usage'>[],
  agentLimitUsd?: number,
  inTurnSpentUsd = 0,
): number | undefined {
  const rem = remainingBudgetUsd(entries, agentLimitUsd, inTurnSpentUsd);
  if (rem === undefined) return undefined;
  if (rem <= 0) return 0;
  const minCli = AGENT_LIMITS.claude?.min ?? 0.01;
  return Math.max(minCli, roundUsd(rem));
}

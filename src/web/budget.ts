import { BUDGET_LIMITS, type BudgetLimit, type BudgetStatus } from '../shared/types';
import { roundUsd } from '../shared/budget';

export interface BudgetDraft {
  maxCostUsd: string;
  maxTokens: string;
}

export function budgetToDraft(b: BudgetLimit | undefined): BudgetDraft {
  return {
    maxCostUsd: b?.maxCostUsd !== undefined ? String(b.maxCostUsd) : '',
    maxTokens: b?.maxTokens !== undefined ? String(b.maxTokens) : '',
  };
}

export function parseBudgetDraft(d: BudgetDraft): { value?: BudgetLimit; error?: 'costUsd' | 'tokens' } {
  const out: BudgetLimit = {};
  const usdRaw = d.maxCostUsd.trim();
  if (usdRaw) {
    const v = Number(usdRaw);
    if (!Number.isFinite(v) || v < BUDGET_LIMITS.minCostUsd || v > BUDGET_LIMITS.maxCostUsd) {
      return { error: 'costUsd' };
    }
    out.maxCostUsd = roundUsd(v);
  }
  const tokRaw = d.maxTokens.trim();
  if (tokRaw) {
    const v = Number(tokRaw);
    if (!Number.isInteger(v) || v < BUDGET_LIMITS.minTokens || v > BUDGET_LIMITS.maxTokens) {
      return { error: 'tokens' };
    }
    out.maxTokens = v;
  }
  return { value: out.maxCostUsd !== undefined || out.maxTokens !== undefined ? out : undefined };
}

export function sameBudget(a: BudgetLimit | undefined, b: BudgetLimit | undefined): boolean {
  return (a?.maxCostUsd ?? undefined) === (b?.maxCostUsd ?? undefined) && (a?.maxTokens ?? undefined) === (b?.maxTokens ?? undefined);
}

/** Compact label for one budget status badge, e.g. "$1.25/$5.00" or "120k/500k tok". */
export function formatBudgetBadge(status: BudgetStatus): string {
  const parts: string[] = [];
  if (status.limit.maxCostUsd !== undefined) {
    parts.push(`$${status.usage.costUsd.toFixed(2)}/$${status.limit.maxCostUsd.toFixed(2)}`);
  }
  if (status.limit.maxTokens !== undefined) {
    parts.push(`${compactTokens(status.usage.totalTokens)}/${compactTokens(status.limit.maxTokens)} tok`);
  }
  if (status.limit.maxUnmeteredTurns !== undefined && (status.exceeded?.metric === 'unmeteredTurns' || parts.length === 0)) {
    parts.push(`${status.usage.unmeteredReplies ?? 0}/${status.limit.maxUnmeteredTurns} turns`);
  }
  return parts.join(' · ');
}

/**
 * Compact configured-limit text for "More settings" summary lines (New chat, New project,
 * New automation, Automation drawer), e.g. "Soft budget $5 / 500k tokens". Returns undefined
 * when no soft budget limit is configured.
 */
export function formatBudgetSummary(limit: BudgetLimit | undefined, label: string): string | undefined {
  if (!limit) return undefined;
  const parts: string[] = [];
  if (limit.maxCostUsd !== undefined) {
    const usd = limit.maxCostUsd >= 0.01 ? limit.maxCostUsd.toFixed(2).replace(/\.00$/, '') : String(limit.maxCostUsd);
    parts.push(`$${usd}`);
  }
  if (limit.maxTokens !== undefined) {
    parts.push(`${compactTokens(limit.maxTokens)} tokens`);
  }
  return parts.length ? `${label} ${parts.join(' / ')}` : undefined;
}

function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

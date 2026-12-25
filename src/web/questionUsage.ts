import { compactionRowShown, estimateCompactionSavedTokens } from '../shared/compaction';
import type { ChatMessage, CompactionUsage, DecisionUsage, PlanUsage, ReportedUsage } from '../shared/types';

/** Finished stages grouped by their initiating message. Old chats only have the message order. */
export function questionUsage(messages: readonly ChatMessage[]): Map<string, ChatMessage[]> {
  const groups = new Map<string, ChatMessage[]>();
  let lastQuestion: string | undefined;
  for (const m of messages) {
    if (m.author.kind === 'user' && (!m.queued || !lastQuestion)) lastQuestion = m.id;
    if (m.status === 'streaming') continue;
    const hasDecisions = Boolean(m.decisions?.length);
    if (!(m.plan || m.review || m.author.kind === 'agent' || hasDecisions)) continue;
    if (m.plan?.usage?.length === 0 && !hasDecisions) continue;
    const id = m.plan?.forSchedule ? m.id : (m.usageQuestionId ?? (m.author.kind === 'user' ? m.id : lastQuestion) ?? m.id);
    const group = groups.get(id);
    if (group) group.push(m);
    else groups.set(id, [m]);
  }
  return groups;
}

export interface CompactionUsageRow extends CompactionUsage {
  kind: 'compaction';
  name: string;
  round?: number;
}

export type UsageRow =
  | PlanUsage
  | DecisionUsage
  | CompactionUsageRow
  | (ReportedUsage & ({ kind: 'member'; name: string; round?: number } | { kind: 'review' }));

export function usageRows(messages: readonly ChatMessage[]): UsageRow[] {
  return messages.flatMap((m): UsageRow[] => {
    const decisions: UsageRow[] = m.decisions ?? [];
    if (m.plan) return [...(m.plan.usage ?? [{ kind: 'combined', ...m.meta }]), ...decisions];
    // A skipped review ran nothing: its card has no row of its own, but for what a Review anyway on it spent before it
    // was stopped, when the card shows it (`hasMeta()`).
    const spent = Boolean(m.meta && (m.meta.durationMs || m.meta.costUsd || m.meta.outputTokens));
    if (m.review) return m.review.status === 'skipped' && !spent ? decisions : [{ kind: 'review', ...m.meta }, ...decisions];
    if (m.author.kind === 'agent') {
      const name = m.agentName ?? m.author.agentId;
      const { compaction, ...memberMeta } = m.meta ?? {};
      const memberRow: UsageRow = { kind: 'member', name, ...memberMeta };
      const compactionRow: UsageRow[] = compactionRowShown(compaction)
        ? [{ kind: 'compaction', name, ...(memberMeta.round !== undefined ? { round: memberMeta.round } : {}), ...compaction! }]
        : [];
      return [memberRow, ...compactionRow, ...decisions];
    }
    return decisions;
  });
}

/**
 * Pure subtotal inclusion rule (mirrored in `bend/cost_optimization.bend` as `row_counts_in_reported_subtotal`):
 * decision and compaction rows NEVER alter the provider-reported token or USD subtotals.
 */
export function rowCountsInReportedSubtotal(row: { kind: UsageRow['kind'] }): boolean {
  return row.kind !== 'decision' && row.kind !== 'compaction';
}

/** Format a 0–1 probability or threshold as a percentage string (e.g. `85%`, `84.6%`). */
export function formatDecisionPercent(value: number, capBelow?: number): string {
  if (!Number.isFinite(value)) return '0%';
  const clamped = Math.max(0, Math.min(1, value));
  let tenths = Math.round(clamped * 1000);
  // Avoid rounding a failed probability up to look equal to the threshold (e.g. 0.8496 vs 0.85 -> 84.9%).
  if (capBelow !== undefined && Number.isFinite(capBelow) && clamped < capBelow) {
    const capTenths = Math.round(Math.max(0, Math.min(1, capBelow)) * 1000);
    if (tenths >= capTenths) tenths = Math.max(0, capTenths - 1);
  }
  const pct = tenths / 10;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

/** A subtotal includes only reported figures from billable stages. An entirely unreported column stays unknown. */
export function reportedSubtotal(rows: readonly UsageRow[], key: keyof ReportedUsage): number | undefined {
  return rows.reduce<number | undefined>((sum, row) => {
    if (!rowCountsInReportedSubtotal(row)) return sum;
    const val = (row as ReportedUsage)[key];
    return val === undefined ? sum : (sum ?? 0) + val;
  }, undefined);
}

/** Sum of estimated input tokens avoided across all compaction rows in a question. */
export function totalEstimatedSavedTokens(rows: readonly UsageRow[]): number {
  return rows.reduce((sum, row) => (row.kind === 'compaction' ? sum + estimateCompactionSavedTokens(row.requestSavedChars) : sum), 0);
}

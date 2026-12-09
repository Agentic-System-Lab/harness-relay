import type { ChatMessage, DecisionUsage, PlanUsage, ReportedUsage } from '../shared/types';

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

export type UsageRow =
  PlanUsage | DecisionUsage | (ReportedUsage & ({ kind: 'member'; name: string; round?: number } | { kind: 'review' }));

export function usageRows(messages: readonly ChatMessage[]): UsageRow[] {
  return messages.flatMap((m): UsageRow[] => {
    const decisions: UsageRow[] = m.decisions ?? [];
    if (m.plan) return [...(m.plan.usage ?? [{ kind: 'combined', ...m.meta }]), ...decisions];
    // A skipped review ran nothing: its card has no row of its own, but for what a Review anyway on it spent before it
    // was stopped, when the card shows it (`hasMeta()`).
    const spent = Boolean(m.meta && (m.meta.durationMs || m.meta.costUsd || m.meta.outputTokens));
    if (m.review) return m.review.status === 'skipped' && !spent ? decisions : [{ kind: 'review', ...m.meta }, ...decisions];
    if (m.author.kind === 'agent') {
      return [{ kind: 'member', name: m.agentName ?? m.author.agentId, ...m.meta }, ...decisions];
    }
    return decisions;
  });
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

/** A subtotal includes only reported figures. An entirely unreported column stays unknown. */
export function reportedSubtotal(rows: readonly ReportedUsage[], key: keyof ReportedUsage): number | undefined {
  return rows.reduce<number | undefined>((sum, row) => (row[key] === undefined ? sum : (sum ?? 0) + row[key]), undefined);
}

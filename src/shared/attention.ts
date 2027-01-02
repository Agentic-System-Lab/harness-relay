import { alertDetail, needsOf, snippet } from './notify';
import type { ConversationSummary, HandBackReason, LedgerCategory, TaskBoard } from './types';

/*
 * Zero-model cross-conversation attention digest (RFC-003 B10).
 * Pure, read-only, deterministic aggregation across projects or all conversations.
 */

export const ATTENTION_KINDS = [
  'approval',
  'confirm',
  'answer',
  'to-user',
  'task-review',
  'reply-timeout',
  'handback',
  'blocked',
  'handoff',
  'reply-error',
  'outbox',
  'adjustments',
  'ledger-review',
  'memory-review',
  'skill-review',
  'brief',
  'opening-error',
  'stalled',
  'expired-approval',
] as const;

export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** Fixed total priority order (1..19): live turn blocks first, then agent asks, stops, failed replies, then deferred items. */
export const ATTENTION_PRIORITY: Record<AttentionKind, number> = Object.fromEntries(ATTENTION_KINDS.map((k, i) => [k, i + 1])) as Record<
  AttentionKind,
  number
>;

export interface AttentionRef {
  conversationId?: string;
  groupId?: string;
  taskSeq?: number;
  ledgerEntryId?: string;
  outboxId?: string;
  noteId?: string;
  approvalId?: string;
  distilledSkillId?: string;
  proposalKind?: 'new' | 'refine' | 'retire';
}

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  priority: number;
  title: string;
  detail?: string;
  since: number;
  ref: AttentionRef;
  handBackReason?: HandBackReason;
}

export interface AttentionDigest {
  version: 1;
  generatedAt: number;
  scope: { kind: 'project'; groupId: string } | { kind: 'all' };
  items: AttentionItem[];
  counts: Partial<Record<AttentionKind, number>>;
  truncated: number;
}

export interface AttentionReplyTimeoutSource {
  groupId: string;
  seq: number;
  from: string;
  to: string;
  toTitle: string;
  sentAt: number;
  timedOutAt: number;
}

export interface AttentionOutboxSource {
  id: string;
  conversationId: string;
  title: string;
  summary: string;
  createdAt: number;
}

export interface AttentionBriefSource {
  id: string;
  conversationId?: string;
  groupId?: string;
  title: string;
  detail?: string;
  createdAt: number;
}

export interface AttentionLedgerPendingSource {
  id: string;
  groupId: string;
  groupName: string;
  category: LedgerCategory;
  text: string;
  createdAt: number;
  conversationId?: string;
}

export interface AttentionExpiredApprovalSource {
  id: string;
  conversationId: string;
  title: string;
  toolName: string;
  summary: string;
  expiredAt: number;
}

export interface AttentionSkillReviewSource {
  id: string;
  name: string;
  proposalKind: 'new' | 'refine' | 'retire';
  scope: 'global' | 'project';
  cwd?: string;
  detail: string;
  at: number;
}

export type AttentionBoard = Pick<TaskBoard, 'threads' | 'pendingForUser' | 'adjustmentPlan'>;

export interface AttentionSources {
  conversations: readonly ConversationSummary[];
  boards: readonly { groupId: string; groupName: string; board: AttentionBoard }[];
  /** Optional concise error detail per conversation ID for unresolved failed replies (`reply-error`). */
  replyErrors?: Readonly<Record<string, string>>;
  replyTimeouts?: readonly AttentionReplyTimeoutSource[];
  outbox?: readonly AttentionOutboxSource[];
  briefs?: readonly AttentionBriefSource[];
  ledgerPending?: readonly AttentionLedgerPendingSource[];
  memoryReview?: { count: number; oldestAt?: number };
  skillReview?: readonly AttentionSkillReviewSource[];
  expiredApprovals?: readonly AttentionExpiredApprovalSource[];
}

export const ATTENTION_MAX_ITEMS = 50;

/**
 * Deterministic comparator for `AttentionItem`: total order on `(priority, since, key)`.
 */
export function compareAttentionItems(a: AttentionItem, b: AttentionItem): number {
  return a.priority - b.priority || a.since - b.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/**
 * Build a read-only, deduplicated, strictly ordered attention digest (max 50 items).
 * - Same `key` appears at most once.
 * - At most one conversation-level item per conversation (highest priority wins; `opening-error` / `stalled`
 *   are suppressed when a higher-priority conversation-level item already exists for that conversation).
 * - Message/action-level items (`to-user`, `outbox`, `expired-approval`) stay independent.
 * - Quiet replies (`lastSilent`) never produce attention items.
 */
export function buildAttention(src: AttentionSources, scope: AttentionDigest['scope'], now = Date.now()): AttentionDigest {
  const byKey = new Map<string, AttentionItem>();
  const convBest = new Map<string, AttentionItem>();
  const timeoutBySender = new Map<string, AttentionReplyTimeoutSource>();
  for (const rt of src.replyTimeouts ?? []) {
    if (!timeoutBySender.has(rt.from)) timeoutBySender.set(rt.from, rt);
  }

  const add = (item: AttentionItem, convLevelId?: string) => {
    if (convLevelId) {
      const prev = convBest.get(convLevelId);
      if (prev) {
        if (compareAttentionItems(item, prev) >= 0) return;
        byKey.delete(prev.key);
      }
      convBest.set(convLevelId, item);
    }
    const existing = byKey.get(item.key);
    if (!existing || compareAttentionItems(item, existing) < 0) {
      byKey.set(item.key, item);
    }
  };

  // 1. Conversation-level needs (approval, confirm, answer, blocked, handback / task-review / reply-timeout, handoff, reply-error)
  for (const c of src.conversations) {
    const need = needsOf(c);
    if (!need) {
      const hasFailedReply = c.failedReply ?? (!c.lastSilent && c.lastStatus === 'error');
      if (!c.running && hasFailedReply) {
        const errDetail = src.replyErrors?.[c.id];
        add(
          {
            key: `reply-error:${c.id}`,
            kind: 'reply-error',
            priority: ATTENTION_PRIORITY['reply-error'],
            title: c.title,
            ...(errDetail ? { detail: snippet(errDetail) } : {}),
            since: c.updatedAt,
            ref: { conversationId: c.id, ...(c.groupId ? { groupId: c.groupId } : {}) },
          },
          c.id,
        );
      }
      continue;
    }
    let kind: AttentionKind;
    let since = c.updatedAt;
    let detail: string | undefined;
    if (need === 'handback') {
      if (c.handBackReason === 'task-review') {
        kind = 'task-review';
      } else if (c.handBackReason === 'task-reply-timeout') {
        kind = 'reply-timeout';
        const rt = timeoutBySender.get(c.id);
        if (rt) {
          since = rt.timedOutAt;
          detail = snippet(rt.toTitle || rt.to);
        }
      } else {
        kind = 'handback';
      }
    } else if (need === 'approval' || need === 'confirm' || need === 'answer' || need === 'blocked' || need === 'handoff') {
      kind = need;
    } else {
      continue;
    }
    add(
      {
        key: `${kind}:${c.id}`,
        kind,
        priority: ATTENTION_PRIORITY[kind],
        title: c.title,
        ...(detail ? { detail } : {}),
        since,
        ref: { conversationId: c.id, ...(c.groupId ? { groupId: c.groupId } : {}) },
        ...(c.handBackReason ? { handBackReason: c.handBackReason } : {}),
      },
      c.id,
    );
  }

  const convUpdatedAt = new Map<string, number>(src.conversations.map((c) => [c.id, c.updatedAt]));

  // 2. Project boards: to-user messages, pending adjustments, opening-error, stalled threads
  for (const { groupId, groupName, board } of src.boards) {
    for (const m of board.pendingForUser ?? []) {
      const key = `to-user:${groupId}:${m.seq}`;
      add({
        key,
        kind: 'to-user',
        priority: ATTENTION_PRIORITY['to-user'],
        title: m.from?.title || groupName,
        detail: snippet(m.text),
        since: m.createdAt,
        ref: { groupId, taskSeq: m.seq, ...(m.from?.threadId ? { conversationId: m.from.threadId } : {}) },
      });
    }
    if (board.adjustmentPlan?.state === 'proposed' && (board.adjustmentPlan.items?.length ?? 0) > 0) {
      add({
        key: `adjustments:${groupId}`,
        kind: 'adjustments',
        priority: ATTENTION_PRIORITY.adjustments,
        title: groupName,
        detail: snippet(`${board.adjustmentPlan.items!.length} proposed adjustments`),
        since: board.adjustmentPlan.at,
        ref: { groupId },
      });
    }
    for (const th of board.threads) {
      const thSince = convUpdatedAt.get(th.id) ?? now;
      if (th.openingError) {
        add(
          {
            key: `opening-error:${th.id}`,
            kind: 'opening-error',
            priority: ATTENTION_PRIORITY['opening-error'],
            title: th.title,
            detail: snippet(th.openingError),
            since: thSince,
            ref: { conversationId: th.id, groupId },
          },
          th.id,
        );
      }
      if (th.stalled) {
        add(
          {
            key: `stalled:${th.id}`,
            kind: 'stalled',
            priority: ATTENTION_PRIORITY.stalled,
            title: th.title,
            detail: snippet(th.stalled),
            since: thSince,
            ref: { conversationId: th.id, groupId },
          },
          th.id,
        );
      }
    }
  }

  // 3. Pending outbox sends (action-level)
  for (const o of src.outbox ?? []) {
    add({
      key: `outbox:${o.id}`,
      kind: 'outbox',
      priority: ATTENTION_PRIORITY.outbox,
      title: o.title,
      detail: snippet(o.summary),
      since: o.createdAt,
      ref: { conversationId: o.conversationId, outboxId: o.id },
    });
  }

  // 4. Unread brief notifications
  for (const b of src.briefs ?? []) {
    add({
      key: `brief:${b.id}`,
      kind: 'brief',
      priority: ATTENTION_PRIORITY.brief,
      title: b.title,
      ...(b.detail ? { detail: snippet(b.detail) } : {}),
      since: b.createdAt,
      ref: { ...(b.conversationId ? { conversationId: b.conversationId } : {}), ...(b.groupId ? { groupId: b.groupId } : {}) },
    });
  }

  // 4b. Pending project working state ledger proposals awaiting user approval (P1 B1)
  for (const entry of src.ledgerPending ?? []) {
    add({
      key: `ledger-review:${entry.groupId}:${entry.id}`,
      kind: 'ledger-review',
      priority: ATTENTION_PRIORITY['ledger-review'],
      title: entry.groupName,
      detail: snippet(entry.text),
      since: entry.createdAt,
      ref: {
        groupId: entry.groupId,
        ledgerEntryId: entry.id,
        ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
      },
    });
  }

  // 5. Pending memory review (global scope only)
  if (scope.kind === 'all' && src.memoryReview && src.memoryReview.count > 0) {
    add({
      key: 'memory-review:memory',
      kind: 'memory-review',
      priority: ATTENTION_PRIORITY['memory-review'],
      title: 'Long-term memory',
      detail: `${src.memoryReview.count}`,
      since: src.memoryReview.oldestAt ?? now,
      ref: {},
    });
  }

  // 5b. Pending distilled skill proposals awaiting user confirmation (global scope only)
  if (scope.kind === 'all') {
    for (const sk of src.skillReview ?? []) {
      add({
        key: `skill-review:${sk.id}`,
        kind: 'skill-review',
        priority: ATTENTION_PRIORITY['skill-review'],
        title: sk.name,
        detail: snippet(sk.detail),
        since: sk.at,
        ref: { distilledSkillId: sk.id, proposalKind: sk.proposalKind },
      });
    }
  }

  // 6. Expired approvals surviving restart (P1 B11 populates this; empty in P0)
  for (const exp of src.expiredApprovals ?? []) {
    add({
      key: `expired-approval:${exp.id}`,
      kind: 'expired-approval',
      priority: ATTENTION_PRIORITY['expired-approval'],
      title: exp.title,
      detail: snippet(`${exp.toolName}: ${exp.summary}`),
      since: exp.expiredAt,
      ref: { conversationId: exp.conversationId, approvalId: exp.id },
    });
  }

  const all = [...byKey.values()].sort(compareAttentionItems);
  const counts: Partial<Record<AttentionKind, number>> = {};
  for (const item of all) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  const items = all.slice(0, ATTENTION_MAX_ITEMS);
  return {
    version: 1,
    generatedAt: now,
    scope,
    items,
    counts,
    truncated: Math.max(0, all.length - items.length),
  };
}

// Re-export alertDetail usage check so unused import never occurs.
export { alertDetail };

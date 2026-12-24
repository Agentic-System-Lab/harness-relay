import { followUpSource, topicCutoff, type FollowUpSource } from './followUp';
import { quoteKey } from './review';
import type { AgentConfig, Approvals, ChatMessage, Conversation, Permission, SideFollowUpKind, SideFollowUpThread } from './types';

/** Maximum characters accepted for a selected-text quote in a side follow-up. */
export const SIDE_FOLLOW_UP_QUOTE_MAX = 2000;

/** Maximum characters accepted for a side follow-up question. */
export const SIDE_FOLLOW_UP_QUESTION_MAX = 20_000;

/**
 * Effective permission & approval policy for any side follow-up turn.
 * Always read-only with approvals denied, regardless of the conversation's or member's permission:
 * side follow-ups are private Q&A and never modify files, run approvals, or take folder locks.
 * Mirrors `side_follow_up_settings` in `bend/features.bend`.
 */
export function sideFollowUpSettings(
  _convPermission?: Permission,
  _memberPermission?: Permission,
): { permission: 'read-only'; approvals: Approvals } {
  return { permission: 'read-only', approvals: 'deny' };
}

/**
 * Whether a message belongs in the main conversation history visible to teammates, lead review,
 * and future main-chat turns. Side follow-ups NEVER enter the main conversation.
 * Mirrors `side_follow_up_visible_in_main` in `bend/features.bend`.
 */
export function sideFollowUpVisibleInMain(isSideFollowUp: boolean): boolean {
  return !isSideFollowUp;
}

export interface SideFollowUpStartGate {
  replyExists: boolean;
  isAgentReply: boolean;
  isDone: boolean;
  isPassed: boolean;
  hasReplyText: boolean;
  afterCutoff: boolean;
  memberPresent: boolean;
  hasQuestion: boolean;
  isSelection: boolean;
  hasValidQuote: boolean;
  threadBusy: boolean;
  convDeleted: boolean;
  budgetExceeded: boolean;
}

/**
 * Single gate deciding whether a side follow-up question may start.
 * Mirrors `side_follow_up_may_start` in `bend/features.bend`.
 */
export function sideFollowUpMayStart(g: SideFollowUpStartGate): boolean {
  if (g.convDeleted || g.budgetExceeded || g.threadBusy) return false;
  if (!g.replyExists || !g.isAgentReply || !g.isDone || g.isPassed || !g.hasReplyText || !g.afterCutoff || !g.memberPresent) {
    return false;
  }
  if (!g.hasQuestion) return false;
  if (g.isSelection && !g.hasValidQuote) return false;
  return true;
}

export interface SideFollowUpMediaGate {
  sameConv: boolean;
  sameThread: boolean;
  isAgentMsg: boolean;
  isMainAttachments: boolean;
  isOtherThreadDir: boolean;
  pathAllowed: boolean;
}

/**
 * Single gate deciding whether a side follow-up media request may serve a file.
 * Mirrors `side_follow_up_media_allowed` in `bend/features.bend`.
 */
export function sideFollowUpMediaAllowed(g: SideFollowUpMediaGate): boolean {
  if (!g.sameConv || !g.sameThread || !g.isAgentMsg) return false;
  if (g.isMainAttachments || g.isOtherThreadDir) return false;
  return g.pathAllowed;
}

export interface SideFollowUpStepsGate {
  isSideFollowUp: boolean;
  sameAuthor: boolean;
  isTargetReply: boolean;
  isFreshSession: boolean;
}

/**
 * Single gate deciding whether a target reply's private thinking/tool steps may be carried into a prompt.
 * Only allowed for a fresh private side follow-up directed to the exact same author of the target reply —
 * never forwarded to other teammates or duplicated on resumed sessions.
 * Mirrors `side_follow_up_steps_allowed` in `bend/features.bend`.
 */
export function sideFollowUpStepsAllowed(g: SideFollowUpStepsGate): boolean {
  return g.isSideFollowUp && g.sameAuthor && g.isTargetReply && g.isFreshSession;
}

/** Counts non-empty thinking blocks and tool/plan steps on a reply for the side follow-up context indicator. */
export function sideFollowUpReplyStepCounts(reply: Pick<ChatMessage, 'parts'>): { thoughts: number; actions: number } {
  let thoughts = 0;
  let actions = 0;
  for (const part of reply.parts) {
    if (part.type === 'thinking' && part.text.trim()) thoughts++;
    else if (part.type === 'tool') actions++;
    else if (part.type === 'plan' && part.entries.length > 0) actions++;
  }
  return { thoughts, actions };
}

/** Whether `quote` is a valid non-empty selection quote within the character cap. */
export function isValidSideFollowUpQuote(quote: string | undefined): boolean {
  if (typeof quote !== 'string') return false;
  const trimmed = quote.trim();
  if (!trimmed || trimmed.length > SIDE_FOLLOW_UP_QUOTE_MAX) return false;
  return quoteKey(trimmed).length > 0;
}

/**
 * Resolves the target agent reply for a side follow-up in `conv`, enforcing the same topic-cutoff
 * and finished-reply rules as directed follow-ups (`followUpSource`).
 */
export function sideFollowUpTarget(
  conv: Pick<Conversation, 'agents' | 'messages' | 'branch'>,
  messageId: string,
  lead?: AgentConfig,
): FollowUpSource | undefined {
  const at = conv.messages.findIndex((m) => m.id === messageId);
  if (at <= topicCutoff(conv)) return undefined;
  return followUpSource(conv.messages[at]!, conv.agents, lead);
}

/**
 * Whether a side follow-up thread is included in a shared conversation page:
 * only when its anchored reply is inside the shared range (`upTo`) AND the thread has at least one message.
 * Mirrors `side_follow_up_share_included` in `bend/features.bend`.
 */
export function sideFollowUpShareIncluded(replyInRange: boolean, hasMessages: boolean): boolean {
  return replyInRange && hasMessages;
}

/** Filters side follow-up threads for a shared page covering `sharedMessageIds`. */
export function sideFollowUpShareThreads(
  threads: readonly SideFollowUpThread[] | undefined,
  sharedMessageIds: ReadonlySet<string>,
): SideFollowUpThread[] {
  if (!threads?.length) return [];
  return threads.filter((th) => sideFollowUpShareIncluded(sharedMessageIds.has(th.messageId), th.messages.length > 0));
}

/** Number of user questions asked in a side follow-up thread (shown on history badges). */
export function sideFollowUpQuestionCount(thread: Pick<SideFollowUpThread, 'messages'> | undefined): number {
  if (!thread) return 0;
  return thread.messages.filter((m) => m.role === 'user').length;
}

/** Finds an existing side follow-up thread on the same reply & target (whole reply or same quote+occurrence). */
export function findExistingSideFollowUp(
  threads: readonly SideFollowUpThread[] | undefined,
  messageId: string,
  kind: SideFollowUpKind,
  quote?: string,
  quoteOccurrence = 0,
): SideFollowUpThread | undefined {
  if (!threads?.length) return undefined;
  if (kind === 'message') {
    return threads.find((th) => th.messageId === messageId && th.kind === 'message');
  }
  const key = quote ? quoteKey(quote) : '';
  if (!key) return undefined;
  const occ = Number.isSafeInteger(quoteOccurrence) && quoteOccurrence >= 0 ? quoteOccurrence : 0;
  return threads.find(
    (th) =>
      th.messageId === messageId &&
      th.kind === 'selection' &&
      th.quote !== undefined &&
      quoteKey(th.quote) === key &&
      (th.quoteOccurrence ?? 0) === occ,
  );
}

/** Stable DOM element id for a side follow-up panel on shared pages (`#side-follow-up-<id>`). */
export const sideFollowUpElementId = (threadId: string) => `side-follow-up-${threadId}`;

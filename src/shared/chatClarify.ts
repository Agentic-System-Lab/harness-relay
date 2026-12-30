import { hasDiscoveryLeadReply, hasUserAnsweredDiscoveryLead, type DiscoveryMessageLike } from './projectDiscovery';
import type { ChatClarifyState, ChatClarifyStatus, ChatMessage } from './types';

/*
 * Shared invariants for standalone single-chat requirements clarification ("Clarify first").
 * Mirrored in `bend/chat_clarify.bend`, proved in `LAWS.bend` / `PROOF.bend`, and cross-checked in
 * `test/bend-verify.test.ts`. Both server (`Orchestrator`, `app.ts`, `prompt.ts`) and client
 * (`NewChat`, `ChatView`, `ChatClarifyDialog`) import these helpers so every entry point applies
 * the exact same rule.
 */

/** Whether a single-chat clarification workflow is currently active (not absent and not yet handed off to the team). */
export function isChatClarifying(clarify?: Pick<ChatClarifyState, 'status'>): boolean {
  return Boolean(clarify && clarify.status !== 'done');
}

/**
 * Whether every turn in this conversation must be forced strictly read-only regardless of
 * `conv.settings.permission` (even `'edit'` or `'full'`). Mirrors `chat_clarify_forces_read_only`.
 */
export function chatClarifyForcesReadOnly(status?: ChatClarifyStatus): boolean {
  return status !== undefined && status !== 'done';
}

/**
 * Whether Auto Team design is deferred while the lead member clarifies requirements with the user.
 * Mirrors `chat_clarify_blocks_auto_team`.
 */
export function chatClarifyBlocksAutoTeam(status?: ChatClarifyStatus): boolean {
  return status !== undefined && status !== 'done';
}

/**
 * Whether `POST /api/conversations` may start a chat in single-chat clarification mode:
 * only for standalone chats (`!inProject`), with Auto Team enabled, a non-empty first message,
 * and no `/` skills selected. Mirrors `chat_clarify_creation_allowed`.
 */
export function chatClarifyCreationAllowed(o: {
  inProject: boolean;
  autoTeam: boolean;
  hasFirstMessage: boolean;
  hasSkills: boolean;
}): boolean {
  return !o.inProject && o.autoTeam && o.hasFirstMessage && !o.hasSkills;
}

/**
 * Whether synthesizing a clarified specification brief is currently allowed.
 * Requires an active clarification phase, an idle conversation, and at least one genuine user
 * answer after a completed non-passing lead reply. Mirrors `chat_clarify_can_synthesize`.
 */
export function chatClarifyCanSynthesize(active: boolean, running: boolean, userAnsweredLead: boolean): boolean {
  return active && !running && userAnsweredLead;
}

/**
 * Whether launching the execution team from single-chat clarification is allowed:
 * requires an active clarification phase, an idle conversation, and either a non-empty confirmed
 * specification brief or an explicit `skip` to launch directly from the original question.
 * Mirrors `chat_clarify_can_launch`.
 */
export function chatClarifyCanLaunch(active: boolean, running: boolean, hasBrief: boolean, skip: boolean): boolean {
  return active && !running && (hasBrief || skip);
}

/**
 * Whether the composer should show the follow-up routing bar ("@X answers next · Ask the whole team").
 * Hidden while a single-chat clarification is active with its sole lead member.
 * Mirrors `chat_clarify_shows_follow_up_route`.
 */
export function chatClarifyShowsFollowUpRoute(active: boolean, agentCount: number): boolean {
  return !(active && agentCount <= 1);
}

/**
 * Whether rewinding/editing a message or posting a follow-up in a clarifying chat invalidates an
 * in-flight, ready, or failed synthesis (`ready`, `failed`, or `synthesizing`) and resets status
 * back to `'clarifying'`.
 * Mirrors `chat_clarify_edit_clears_synthesis`.
 */
export function chatClarifyEditClearsSynthesis(status?: ChatClarifyStatus): boolean {
  return status === 'ready' || status === 'failed' || status === 'synthesizing';
}

/** Whether the lead member has completed at least one non-passing reply during clarification. */
export function hasChatClarifyLeadReply(messages: readonly Pick<ChatMessage, 'author' | 'status' | 'passed'>[]): boolean {
  return hasDiscoveryLeadReply(messages);
}

/** Whether the user has sent a genuine answer strictly after a completed non-passing lead reply. */
export function hasUserAnsweredChatClarifyLead(messages: readonly DiscoveryMessageLike[]): boolean {
  return hasUserAnsweredDiscoveryLead(messages);
}

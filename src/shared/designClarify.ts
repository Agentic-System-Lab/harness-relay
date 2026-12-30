import type { ChatMessage, RunPause } from './types';

/**
 * Maximum consecutive lead-member clarification rounds allowed during Auto Team design before the
 * lead must proceed with designing a team (prevents infinite clarification loops).
 * Mirrors `MAX_DESIGN_CLARIFY_ROUNDS` in `bend/chat_clarify.bend`.
 */
export const MAX_DESIGN_CLARIFY_ROUNDS = 2;

/** Maximum length of the clarifying questions string emitted by the lead member during team design. */
export const DESIGN_CLARIFY_QUESTIONS_MAX = 4000;

/**
 * Whether the lead member is permitted to choose `"clarify"` (ask clarifying questions before
 * assembling a team) during an Auto Team design turn.
 * Refused for scheduled/unattended runs, explicit user skip (`noClarify`), or once the consecutive
 * clarification cap (`MAX_DESIGN_CLARIFY_ROUNDS`) has been reached.
 * Mirrors `design_clarify_allowed` in `bend/chat_clarify.bend`.
 */
export function designClarifyAllowed(o: {
  isSchedule: boolean;
  unattended: boolean;
  noClarify: boolean;
  priorClarifyCount: number;
}): boolean {
  if (o.isSchedule || o.unattended || o.noClarify) return false;
  return o.priorClarifyCount < MAX_DESIGN_CLARIFY_ROUNDS;
}

/**
 * Whether answering a conversation's current `RunPause` re-enters Auto Team design (instead of
 * resuming a pre-existing team): true only when the pause was created by a lead-member design
 * clarification (`pause.clarifyDesign === true`).
 * Mirrors `resumes_with_auto_team` in `bend/chat_clarify.bend`.
 */
export function resumesWithAutoTeam(pause?: Pick<RunPause, 'clarifyDesign'>): boolean {
  return Boolean(pause?.clarifyDesign);
}

/**
 * Whether the user may click "Skip & design team" (`POST /api/conversations/:id/clarify/skip`):
 * only while the conversation is idle and paused on a lead-member design clarification.
 * Mirrors `skip_clarify_allowed` in `bend/chat_clarify.bend`.
 */
export function skipDesignClarifyAllowed(o: { hasClarifyPause: boolean; busy: boolean }): boolean {
  return o.hasClarifyPause && !o.busy;
}

/**
 * Whether a project task action triggers a user-directed Inbox + Push notification: true iff the
 * task message was actually sent and addressed to the user (`<task-message to="user">`).
 * Mirrors `task_user_message_notifies` in `bend/chat_clarify.bend`.
 */
export function taskUserMessageNotifies(sent: boolean, toUser: boolean): boolean {
  return sent && toUser;
}

/**
 * Counts consecutive lead-member design-clarification replies (`designClarify === true`) since the
 * last completed team plan or non-clarification agent reply. Used to enforce `MAX_DESIGN_CLARIFY_ROUNDS`.
 */
export function countTrailingDesignClarifies(
  messages: readonly Pick<ChatMessage, 'author' | 'asked' | 'designClarify' | 'plan'>[],
  leadAgentId: string,
): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.plan?.status === 'ready') break;
    if (m.author.kind === 'agent') {
      if (m.author.agentId === leadAgentId && m.asked && m.designClarify) count++;
      else break;
    }
  }
  return count;
}

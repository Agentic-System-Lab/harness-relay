import { HAND_BACK_REASONS, type ChatMessage, type HandBackReason } from './types';

/*
 * Harness Relay handing a chat back to the user at one of its limits (`HandBackReason`): the note it leaves
 * then (a system message whose text part says why, `handBack`), and whether the chat still waits for the user
 * after it. Pure, shared by the server (the sidebar's summaries, the project wakes) and the UI.
 */

/** Why this message hands the chat back to the user: a note of Harness Relay's own that says so, else nothing. */
export function handBackOf(m: Pick<ChatMessage, 'author' | 'parts'>): HandBackReason | undefined {
  if (m.author.kind !== 'system') return undefined;
  for (const p of m.parts) {
    if (p.type === 'text' && p.handBack && HAND_BACK_REASONS.includes(p.handBack)) return p.handBack;
  }
  return undefined;
}

/**
 * The note that handed the chat back to the user, while it still waits for them: no message (the user's, an
 * automation's, a job's or a project's) and no agent reply came after it. Other notes of Harness Relay's (the
 * lead agent's review, a stop, a skipped time) leave it waiting; whatever continues the chat ends it.
 */
export function handBackNote<M extends Pick<ChatMessage, 'author' | 'parts'>>(messages: readonly M[]): M | undefined {
  const last = messages.findLast((m) => m.author.kind !== 'system' || handBackOf(m));
  return last && last.author.kind === 'system' ? last : undefined;
}

/** Whether the chat waits for the user after Harness Relay handed it back (`handBackNote()`). */
export function handedBack(messages: readonly Pick<ChatMessage, 'author' | 'parts'>[]): boolean {
  return handBackNote(messages) !== undefined;
}

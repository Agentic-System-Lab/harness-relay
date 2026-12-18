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

/** Why the chat still waits for the user after Harness Relay handed it back, else nothing. */
export function handBackReason(messages: readonly Pick<ChatMessage, 'author' | 'parts'>[]): HandBackReason | undefined {
  const note = handBackNote(messages);
  return note ? handBackOf(note) : undefined;
}

/**
 * Whether Harness Relay or an automation sent this message rather than the human user: a scheduled /
 * triggered automation message, a background job's end, an automatic team-check fix, a project's wake
 * by another task's member, or a lead-written exploration prompt. None starts the team while the chat
 * is handed back (`handedBack()`): they all wait for the user.
 */
export function relayMade(m: Pick<ChatMessage, 'scheduled' | 'eventSource' | 'autoFix' | 'suggested' | 'taskWake'>): boolean {
  return (
    Boolean(m.scheduled) ||
    m.eventSource === 'job' ||
    Boolean(m.autoFix) ||
    Boolean(m.suggested) ||
    Boolean(m.taskWake && !('byUser' in m.taskWake))
  );
}

/** The note without its hand-back (`handBack` taken off its text parts): the user settled it another way. */
export function withoutHandBack<M extends Pick<ChatMessage, 'parts'>>(m: M): M {
  return {
    ...m,
    parts: m.parts.map((p) => {
      if (p.type !== 'text' || !p.handBack) return p;
      const { handBack: _settled, ...rest } = p;
      return rest;
    }),
  };
}

/**
 * At the end of a run, a job's end Harness Relay refused at the jobs' wakes in a row while the team worked (its card's
 * `handBackPending`): `write` the hand-back now; `keep` the mark while Harness Relay stops, for the run it carries on
 * after the restart (or for its next start, when it carries none on); `drop` it when the user stopped the run, spoke
 * since (`wakes`, the jobs' wakes in a row, start again with their message, queued or steered) or the chat is handed
 * back already.
 */
export function pendingJobHandBack(o: {
  closing: boolean;
  stopped: boolean;
  handedBack: boolean;
  wakes: number;
  limit: number;
}): 'write' | 'keep' | 'drop' {
  if (o.closing) return 'keep';
  if (o.stopped || o.handedBack || o.wakes < o.limit) return 'drop';
  return 'write';
}

/**
 * The user's Stops in each chat, counted in this browser as they press one: the chat's Stop (`api.stop()`), or Stop and
 * ask this instead (a message sent with `interrupt`, the tray's Stop and send now too, once for all its attempts, as it
 * leaves: `api.send()`, `sendsStop()`), the presses the server counts (`Orchestrator.countStop()`; not a fixed command
 * card's Stop, meant for its command alone, nor anything sent while the lead member reviews, which stops the review
 * alone), so that a message whose sending began before one is not sent (`api.send()`'s `since`): a Stop pressed while its files are still read or its request is still
 * made goes ahead of it, which the server cannot see. Once the request reached the server, the server refuses it the same
 * way (`STOP_HELD`). Nothing of it is sent anywhere.
 */
const MAX_STOP_MARKS = 200;
const marks = new Map<string, number>();

/**
 * Whether what the user sends is a Stop they pressed (`interrupt`: Stop and ask this instead, ⌘/Ctrl+Enter, or the
 * tray's Stop and send now; `asks`), counted by this browser and the server alike: only while the team works. Not while
 * a team design waits (`locked`: what is sent waits for it), nor while the lead member reviews the team's replies
 * (`reviewing`): what is sent then stops the review alone, whichever key or button sent it, and calls off nothing else of
 * theirs (the hint offers Enter alone, the tray Skip the review and send now).
 */
export function sendsStop(asks: boolean, s: { running: boolean; locked: boolean; reviewing: boolean }): boolean {
  return asks && s.running && !s.locked && !s.reviewing;
}

/** The user pressed a Stop in this chat. */
export function markStop(convId: string): void {
  const next = (marks.get(convId) ?? 0) + 1;
  marks.delete(convId);
  marks.set(convId, next);
  while (marks.size > MAX_STOP_MARKS) {
    const oldest = marks.keys().next().value;
    if (oldest === undefined) break;
    marks.delete(oldest);
  }
}

/** How many Stops the user has pressed in this chat so far: taken as they press Send. */
export function stopMark(convId: string): number {
  return marks.get(convId) ?? 0;
}

/**
 * Prepares a message as Send is pressed (reads its files), the user's Stops in the chat taken first: with it, `since`
 * for `api.send()`, so that a Stop pressed while it is prepared keeps it from going.
 */
export async function preparedSince<T>(convId: string, prepare: () => Promise<T>): Promise<[T, number]> {
  const since = stopMark(convId);
  return [await prepare(), since];
}

/** A Stop pressed in this chat since `since` was taken (`stopMark()`). */
export function stoppedSince(convId: string, since: number | undefined): boolean {
  return since !== undefined && stopMark(convId) !== since;
}

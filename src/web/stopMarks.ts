/**
 * The user's Stops in each chat, counted in this browser as they press one: the chat's Stop (`api.stop()`), or Stop and
 * ask this instead (a message sent with `interrupt`, the tray's Stop and send now too, as it leaves: `api.send()`), the
 * presses the server counts (`Orchestrator.countStop()`; not a fixed command card's Stop, meant for its command alone,
 * nor a message that stops the lead member's review, which nobody pressed), so that a message whose sending began
 * before one is not sent (`api.send()`'s `since`): a Stop pressed while its files are still read or its request is still
 * made goes ahead of it, which the server cannot see. Once the request reached the server, the server refuses it the same
 * way (`STOP_HELD`). Nothing of it is sent anywhere.
 */
const marks = new Map<string, number>();

/** The user pressed a Stop in this chat. */
export function markStop(convId: string): void {
  marks.set(convId, (marks.get(convId) ?? 0) + 1);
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

import { termPattern } from '../shared/search';
import type { TaskMessage } from '../shared/types';

/** Thread choices use conversation IDs. The user and broadcasts have no conversation ID. */
export const NO_THREAD = '*';
/** A recipient choice separate from chat IDs and broadcasts. */
export const USER_RECIPIENT = '@user';
/** A recipient choice for read-only Ask-the-Project messages addressed to the lead member. */
export const LEAD_RECIPIENT = '@lead';

export function messageRows(
  messages: TaskMessage[],
  titleOf: (threadId: string) => string | undefined,
  labels: { fromUser: string; toAll: string; toMe: string; toLead: string },
) {
  return messages.map((message) => ({
    message,
    sender: message.from ? (titleOf(message.from.threadId) ?? message.from.title) : labels.fromUser,
    agent: message.from ? `@${message.from.name}` : '',
    recipient: message.toLead
      ? labels.toLead
      : message.toUser
        ? labels.toMe
        : message.to
          ? (titleOf(message.to.threadId) ?? message.to.title)
          : labels.toAll,
  }));
}

export type MessageRow = ReturnType<typeof messageRows>[number];

/** Options include threads that have since moved or been deleted. Distinguish duplicate titles. */
export function messageParties(rows: MessageRow[], which: 'from' | 'to') {
  const titles = new Map<string, string>();
  for (const row of rows) {
    const party = row.message[which];
    if (party) titles.set(party.threadId, which === 'from' ? row.sender : row.recipient);
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const title of titles.values()) {
    if (seen.has(title)) duplicates.add(title);
    seen.add(title);
  }
  return [...titles].map(([id, title]) => ({ id, title: duplicates.has(title) ? `${title} · ${id}` : title }));
}

export function searchMessages(rows: MessageRow[], terms: string[], sender: string, recipient: string) {
  const pattern = termPattern(terms);
  return rows.filter(({ message, sender: from, agent, recipient: to }) => {
    if (sender && (message.from?.threadId ?? NO_THREAD) !== sender) return false;
    if (
      recipient &&
      (message.toLead ? LEAD_RECIPIENT : message.toUser ? USER_RECIPIENT : (message.to?.threadId ?? NO_THREAD)) !== recipient
    ) {
      return false;
    }
    return !pattern || [message.text, from, agent, to].some((text) => text.search(pattern) >= 0);
  });
}

/** Group adjacent messages by their local date, preserving the order the project sent them. */
export function messageDays(rows: MessageRow[], date: Intl.DateTimeFormat) {
  const groups: { day: string; rows: MessageRow[] }[] = [];
  for (const row of rows) {
    const day = date.format(row.message.createdAt);
    const last = groups.at(-1);
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

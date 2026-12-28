import { compareProjectMessagesByTime } from '../shared/projectAsk';
import { termPattern } from '../shared/search';
import { ADJUSTMENT_LEAD_SENDER, type ProjectMessageSort, type TaskMessage } from '../shared/types';

/** Thread choices use conversation IDs. The user and broadcasts have no conversation ID. */
export const NO_THREAD = '*';
/** A recipient choice separate from chat IDs and broadcasts. */
export const USER_RECIPIENT = '@user';
/** A recipient choice for read-only Ask-the-Project messages addressed to the lead member. */
export const LEAD_RECIPIENT = '@lead';

/** Builds display rows sorted by time (`'newest'` by default, or `'oldest'`) without mutating `messages`. */
export function messageRows(
  messages: TaskMessage[],
  titleOf: (threadId: string) => string | undefined,
  labels: { fromUser: string; toAll: string; toMe: string; toLead: string },
  sort: ProjectMessageSort = 'newest',
) {
  return [...messages]
    .sort((a, b) => compareProjectMessagesByTime(a, b, sort))
    .map((message) => {
      const isLead = message.from?.threadId === ADJUSTMENT_LEAD_SENDER;
      return {
        message,
        sender: isLead ? labels.toLead : message.from ? (titleOf(message.from.threadId) ?? message.from.title) : labels.fromUser,
        agent: isLead ? '' : message.from ? `@${message.from.name}` : '',
        recipient: message.toLead
          ? labels.toLead
          : message.toUser
            ? labels.toMe
            : message.to
              ? (titleOf(message.to.threadId) ?? message.to.title)
              : labels.toAll,
      };
    });
}

export type MessageRow = ReturnType<typeof messageRows>[number];

/** Options include threads that have since moved or been deleted (keeping each thread's newest title regardless of row sort). Distinguish duplicate titles. */
export function messageParties(rows: MessageRow[], which: 'from' | 'to') {
  const titles = new Map<string, { title: string; createdAt: number; seq: number }>();
  for (const row of rows) {
    const party = row.message[which];
    if (!party) continue;
    const prev = titles.get(party.threadId);
    const title = which === 'from' ? row.sender : row.recipient;
    if (!prev || row.message.createdAt > prev.createdAt || (row.message.createdAt === prev.createdAt && row.message.seq > prev.seq)) {
      titles.set(party.threadId, { title, createdAt: row.message.createdAt, seq: row.message.seq });
    }
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { title } of titles.values()) {
    if (seen.has(title)) duplicates.add(title);
    seen.add(title);
  }
  return [...titles].map(([id, { title }]) => ({ id, title: duplicates.has(title) ? `${title} · ${id}` : title }));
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
    const attachmentNames = message.ask?.attachments?.map((a) => a.name) ?? [];
    return !pattern || [message.text, from, agent, to, ...attachmentNames].some((text) => text.search(pattern) >= 0);
  });
}

/** Group adjacent messages by their local date, preserving the rows' time sort order. */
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

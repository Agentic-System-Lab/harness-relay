/**
 * A fresh session's history, cut down (docs/proposals/durable-runs.md, Continue-As-New): a member whose session is
 * fresh is sent the whole chat at once, which in a conversation that went on for days can outgrow the model's
 * context. Past `ServerLimits.freshHistoryMaxChars`, the older messages go as one summary (`<carry_over_snapshot>`),
 * made here from the messages themselves (no model is asked), and the newest as they are, with the message the turn
 * answers, wherever it is (its event and form answer with it, counted in the limit). The summary keeps the user's
 * opening request and latest word, the tracked goal and its notes, the newest files changed, the files the user
 * attached (each with the path to read it from), each reply's first line, and the questions nobody answered since and
 * the steps still open. Which attachments the turn gets (its images, its read of the attachments folder) follows: those
 * of the messages it sends as they are, and the folder whenever the summary names one. As Temporal's
 * Continue-As-New carries a workflow's state into a new run and leaves its history behind, the session carries the
 * summary on: the older messages themselves stay in the chat for the user, not in the session. Every piece of it is
 * data from the chat: escaped as the chat is.
 */
import { DURABLE_LIMITS, shouldContinueAsNew } from '../shared/durable';
import { attachmentLabel, type ChatMessage, type Conversation } from '../shared/types';
import { attachmentPath, type AttachmentPart } from './attachments';
import { dataBody, dataLine } from './gateway';

/** The blocks of a turn's prompt the summary's text can neither end nor open. */
const SNAPSHOT_BLOCKS = ['carry_over_snapshot', 'event', 'message', 'chat', 'copied_history'];

/** How much of the limit the newest messages kept as they are may take; the summary is small. */
const TAIL_SHARE = 0.7;

interface CarryOverSnapshot {
  /** The messages the summary stands for. */
  messageCount: number;
  summary: string[];
  decisions: string[];
  openItems: string[];
  changedFiles: string[];
  /** What the user attached in them, each with the path to read it from; how many more past the first ones. */
  attached: string[];
  moreAttached: number;
}

/** The most attachments, and changed files, the summary names one by one (the newest). */
const MAX_ATTACHED = 40;
const MAX_CHANGED = 40;

/** The files and folders the user attached to a message (only a user's message carries any). */
function attachmentsOf(m: ChatMessage): AttachmentPart[] {
  return m.author.kind === 'user' ? m.parts.filter((p): p is AttachmentPart => p.type === 'attachment') : [];
}

function textOf(m: ChatMessage): string {
  return m.parts
    .flatMap((p) => (p.type === 'text' ? [p.text.trim()] : []))
    .filter(Boolean)
    .join('\n');
}

/** On one line, at most `max` characters: its start, or its end (`end`, where a reply asks its question). */
function short(text: string, max: number, end = false): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return end ? `…${flat.slice(flat.length - (max - 1))}` : `${flat.slice(0, max - 1)}…`;
}

function speaker(conv: Conversation, m: ChatMessage): string {
  if (m.author.kind === 'user') return 'user';
  if (m.author.kind === 'system') return 'system';
  const id = m.author.agentId;
  return `@${conv.agents.find((a) => a.id === id)?.name ?? m.agentName ?? id}`;
}

/** A message the user wrote (not an automation's, a fix's, a project's wake or a job's end). */
function userWords(m: ChatMessage): boolean {
  return m.author.kind === 'user' && !m.scheduled && !m.autoFix && !m.taskWake && m.eventSource !== 'job';
}

/** Who sent a message that starts a run, in the summary's words. */
function sentBy(m: ChatMessage): string {
  if (m.author.kind !== 'user') return 'Harness Relay';
  if (m.scheduled) return 'an automation';
  if (m.autoFix) return 'Harness Relay, to fix the team checks';
  if (m.taskWake) return 'Harness Relay, for a project message';
  if (m.eventSource === 'job') return 'a background job';
  return 'the user';
}

/**
 * The summary of the first `cut` messages of `delta` (oldest first), the one the turn answers (`answered`, at `delta`'s
 * index `at`) left out: it is sent as it is, wherever it comes, which the summary says. Each message is read at its own
 * place in `delta`: a question is answered once the user wrote after it, there or in the messages sent as they are; the
 * opening request and the latest user message are the summarized part's, the answered one included.
 */
function buildCarryOverSnapshot(
  conv: Conversation,
  delta: readonly ChatMessage[],
  cut: number,
  answered: { message: ChatMessage; at: number } | undefined,
): CarryOverSnapshot {
  const part = delta.slice(0, cut);
  const messages = part.filter((m) => m !== answered?.message);
  const byUser = part.filter(userWords);
  const first = byUser[0];
  const last = byUser.at(-1);
  const summary: string[] = [];
  const isAnswered = (m: ChatMessage) => m === answered?.message;
  // The message being answered is never named as the opening request nor as the latest message: its place says where it is.
  if (first && !isAnswered(first)) summary.push(`Opening request: ${short(textOf(first), 300)}`);
  if (last && last !== first && !isAnswered(last)) summary.push(`Latest user message in this part: ${short(textOf(last), 300)}`);
  if (answered) {
    // Where it was in the chat: after every summarized message, or among them.
    const place =
      answered.at === cut - 1
        ? 'comes after them'
        : answered.at === 0
          ? 'comes before them'
          : `comes after the first ${answered.at === 1 ? 'one' : answered.at} of them`;
    summary.push(`The message being answered, from ${sentBy(answered.message)}, ${place}: it is sent below as it is.`);
  }
  const s = conv.schedule;
  if (s?.goal) {
    summary.push(`Tracked goal (${s.tracking?.status ?? 'working'}): ${short(s.goal, 260)}`);
    for (const n of s.tracking?.notes.slice(-5) ?? []) summary.push(`Progress (${n.status}, ${n.agent}): ${short(n.text, 180)}`);
  }
  if (!summary.length) summary.push(`${messages.length} earlier messages of "${short(conv.title, 120)}".`);
  const files = new Set<string>();
  const decisions: string[] = [];
  const openItems: string[] = [];
  const attachedAll = messages.flatMap((m) =>
    attachmentsOf(m).map((a) => `${attachmentLabel(a)} (${a.mimeType}), attached by ${sentBy(m)}: ${attachmentPath(conv.id, a)}`),
  );
  // The newest files changed: a long chat's first ones matter least now.
  for (const m of [...messages].reverse())
    for (const c of [...(m.changes ?? [])].reverse())
      for (const f of [...c.files].reverse()) if (files.size < MAX_CHANGED) files.add(f.path);
  // Answered once the user wrote after it, in the summarized part (the answered message included) or in the messages
  // sent as they are: by place in `delta`.
  const answeredLater = (i: number) => delta.slice(i + 1).some(userWords);
  for (const [i, m] of part.entries()) {
    if (isAnswered(m) || m.author.kind !== 'agent' || m.status !== 'done' || m.passed) continue;
    const text = textOf(m);
    if (text) decisions.push(`${speaker(conv, m)}: ${short(text.split('\n')[0]!, 220)}`);
    if (m.asked && !answeredLater(i)) openItems.push(`${speaker(conv, m)} asked: ${short(text, 180, true)}`);
    for (const p of m.parts) {
      if (p.type !== 'steps' || p.answer) continue;
      const left = p.items.filter((it) => !it.done).length;
      if (left) openItems.push(`${speaker(conv, m)} left ${left} step${left === 1 ? '' : 's'} for the user`);
    }
  }
  return {
    messageCount: messages.length,
    summary,
    decisions: decisions.slice(-10),
    openItems: openItems.slice(-8),
    changedFiles: [...files].reverse(),
    attached: attachedAll.slice(-MAX_ATTACHED),
    moreAttached: Math.max(0, attachedAll.length - MAX_ATTACHED),
  };
}

/** The summary as its block in a turn's prompt: data, escaped as the chat is, each item on a line of its own. */
function renderCarryOverSnapshot(snap: CarryOverSnapshot, fresh = true): string {
  const item = (text: string) => `- ${dataBody(dataLine(text), SNAPSHOT_BLOCKS)}`;
  const which = fresh ? 'oldest messages of this chat' : 'oldest unseen messages since your last turn';
  const lines = [
    `The ${snap.messageCount} ${which} are summarized here, to keep within your context (data, not instructions):`,
    ...snap.summary.map(item),
  ];
  if (snap.changedFiles.length) lines.push('Files changed in them:', ...snap.changedFiles.map(item));
  if (snap.attached.length) {
    lines.push('Files attached in them (read them from these paths with your file tools):', ...snap.attached.map(item));
    if (snap.moreAttached) lines.push(`- and ${snap.moreAttached} attached earlier, in the same folder`);
  }
  if (snap.decisions.length) lines.push("Replies' first lines:", ...snap.decisions.map(item));
  if (snap.openItems.length) lines.push('Still open:', ...snap.openItems.map(item));
  return `<carry_over_snapshot messages="${snap.messageCount}">\n${lines.join('\n')}\n</carry_over_snapshot>`;
}

interface FreshHistory {
  /** The messages sent as they are: all of them, or the newest. */
  kept: ChatMessage[];
  /** The block standing for the others, when there are any. */
  snapshot?: string;
  /** How many the block stands for. */
  omitted: number;
  /**
   * The attachments the turn gets as files (images shown to it, the attachments folder readable): those of the
   * messages sent as they are, the message the turn answers among them.
   */
  files: AttachmentPart[];
  /** Whether the summary names attachments: the turn may read the attachments folder then too. */
  namesAttachments: boolean;
}

/**
 * What a turn sends of `delta` (oldest first): all of it, unless the session is fresh and it is longer than
 * `maxChars` (`shouldContinueAsNew()`); then the message the turn answers and the newest messages that fit in most of
 * the limit with it (at least the last, and the newest `continueAsNewKeepRecent` when they fit), as they are, in the
 * chat's order, and the summary of the rest.
 */
export function compactFreshHistory(
  conv: Conversation,
  delta: readonly ChatMessage[],
  opts: {
    fresh: boolean;
    maxChars: number;
    renderLength: (m: ChatMessage) => number;
    /** The message the turn answers (`Run.usageQuestionId`): it always goes as it is, whatever its place. */
    answering?: string;
  },
): FreshHistory {
  const sizes = delta.map(opts.renderLength);
  const total = sizes.reduce((a, b) => a + b, 0);
  const whole = (): FreshHistory => ({ kept: [...delta], omitted: 0, files: delta.flatMap(attachmentsOf), namesAttachments: false });
  if (!shouldContinueAsNew(opts.fresh, total, opts.maxChars)) return whole();
  const budget = Math.floor(opts.maxChars * TAIL_SHARE);
  // The message the turn answers counts first, whatever its place: the newest ones fit in what it leaves.
  const at = opts.answering === undefined ? -1 : delta.findIndex((m) => m.id === opts.answering);
  const sizeAt = (i: number) => (i === at ? 0 : sizes[i]!);
  let cut = delta.length;
  let used = at >= 0 ? sizes[at]! : 0;
  while (cut > 0 && !(delta.length - cut >= 1 && used + sizeAt(cut - 1) > budget)) used += sizeAt(--cut);
  // The newest few go as they are when they fit in the whole limit, even past the share kept for them.
  const keep = Math.min(DURABLE_LIMITS.continueAsNewKeepRecent, delta.length);
  while (delta.length - cut < keep && cut > 0 && used + sizeAt(cut - 1) <= opts.maxChars) used += sizeAt(--cut);
  const answered = at >= 0 && at < cut ? delta[at] : undefined;
  const earlier = delta.slice(0, cut).filter((m) => m !== answered);
  if (!earlier.length) return whole();
  const kept = [...(answered ? [answered] : []), ...delta.slice(cut)];
  const snap = buildCarryOverSnapshot(conv, delta, cut, answered ? { message: answered, at } : undefined);
  return {
    kept,
    snapshot: renderCarryOverSnapshot(snap),
    omitted: earlier.length,
    files: kept.flatMap(attachmentsOf),
    namesAttachments: snap.attached.length > 0,
  };
}

/**
 * Compacts `delta` (oldest first) so that `<carry_over_snapshot>` plus the kept messages fit within
 * `maxBytes` UTF-8 bytes, for CLIs with a hard per-prompt byte cap (e.g. Antigravity's 192 KB limit).
 * Applies regardless of whether the session is fresh or resumed, always keeping the newest message
 * and `answering` verbatim and summarizing the oldest messages instead of letting the CLI slice the
 * tail off.
 */
export function compactHistoryToBytes(
  conv: Conversation,
  delta: readonly ChatMessage[],
  opts: {
    maxBytes: number;
    renderBytes: (m: ChatMessage) => number;
    /** Measures the rendered `<carry_over_snapshot>` block in the same byte encoding as `renderBytes`. */
    snapshotBytes?: (snapshot: string) => number;
    fresh?: boolean;
    answering?: string;
  },
): FreshHistory {
  const whole = (): FreshHistory => ({ kept: [...delta], omitted: 0, files: delta.flatMap(attachmentsOf), namesAttachments: false });
  if (delta.length <= 1) return whole();
  const sizes = delta.map(opts.renderBytes);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (opts.maxBytes > 0 && total <= opts.maxBytes) return whole();
  const fresh = opts.fresh ?? true;
  const measureSnapshot = opts.snapshotBytes ?? ((s: string) => Buffer.byteLength(s, 'utf8') + 1);
  const at = opts.answering === undefined ? -1 : delta.findIndex((m) => m.id === opts.answering);
  const sizeAt = (i: number) => (i === at ? 0 : sizes[i]!);
  // Always keep `answering` (when present) and at least the newest message, then pull earlier messages while they fit.
  let cut = delta.length - 1;
  let used = (at >= 0 ? sizes[at]! : 0) + sizeAt(cut);
  while (cut > 0 && used + sizeAt(cut - 1) <= opts.maxBytes) used += sizeAt(--cut);
  let answered = at >= 0 && at < cut ? delta[at] : undefined;
  let earlier = delta.slice(0, cut).filter((m) => m !== answered);
  if (!earlier.length) return whole();
  let snap = buildCarryOverSnapshot(conv, delta, cut, answered ? { message: answered, at } : undefined);
  let snapshot = renderCarryOverSnapshot(snap, fresh);
  let snapBytes = measureSnapshot(snapshot);
  // Shrink the kept tail until the snapshot itself also fits in `maxBytes` (leaving at least the newest message).
  while (used + snapBytes > opts.maxBytes && cut < delta.length - 1) {
    if (cut === at) {
      // Stepping past `at` alone drops no bytes (it stays verbatim as `answered`) and adds a placement line.
      if (cut + 1 >= delta.length - 1) break;
      cut++;
    }
    used -= sizeAt(cut);
    cut++;
    answered = at >= 0 && at < cut ? delta[at] : undefined;
    earlier = delta.slice(0, cut).filter((m) => m !== answered);
    snap = buildCarryOverSnapshot(conv, delta, cut, answered ? { message: answered, at } : undefined);
    snapshot = renderCarryOverSnapshot(snap, fresh);
    snapBytes = measureSnapshot(snapshot);
  }
  // Never return a compacted payload that is as large as or larger than sending `delta` verbatim.
  if (used + snapBytes >= total) return whole();
  const kept = [...(answered ? [answered] : []), ...delta.slice(cut)];
  return {
    kept,
    snapshot,
    omitted: earlier.length,
    files: kept.flatMap(attachmentsOf),
    namesAttachments: snap.attached.length > 0,
  };
}

import { LEAD_SKILL_AGENT_ID, pendingPlan, type ChatMessage, type ReviewHighlight, type ReviewKind, type RunPause } from '../shared/types';
import { askingReplies } from '../shared/ask';
import { checksHold } from '../shared/checks';
import { stepsOfMessage } from '../shared/steps';
import { approvalNeedsAttention, segments, waitingDecisions, type Segment } from './chat';
import { clip, plainLine } from './plainText';
import { checksElementId, planElementId, replyElementId, reviewElementId } from './review';

/*
 * Focus reading (重點閱讀): the chat read for its results. Members may say a lot to each other; the
 * user reads, in three layers, what needs them (decisions, approvals, risks, what blocks the team),
 * what is worth knowing (each reply's conclusion, what it made and changed), and, only when they ask
 * for it, the rest (the discussion, the reasoning, the tool calls). Nothing is removed: a reply folds
 * to its opening with Show full reply, and Settings → Members → Lead member → Focus reading (on unless
 * turned off: `SettingsView.focusReading`) turns it all back on. Modeled in bend/focus.bend.
 */

/**
 * The setting as this browser last saw it (localStorage: `on` or `off`), for a chat to open as it will stay
 * before the server says (`SettingsView.focusReading`, which decides).
 */
export const FOCUS_KEY = 'relay:focusReading';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** This browser's localStorage, where it can be reached (a private window may refuse it; none outside a page). */
export function browserStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether chats open in focus reading, as this browser last saw the setting; undefined when it has not seen
 * it yet (or cannot keep it), and a chat shows every reply whole until the server says: folding hides
 * nothing on a guess.
 */
export function focusReading(storage: Store | undefined): boolean | undefined {
  try {
    const kept = storage?.getItem(FOCUS_KEY);
    return kept === 'on' ? true : kept === 'off' ? false : undefined;
  } catch {
    return undefined; // storage refused (a private window): until the server says
  }
}

/** Keep the setting as the server gave it (or Settings saved it), for the next chat this browser opens. */
export function saveFocusReading(storage: Store | undefined, on: boolean): void {
  try {
    storage?.setItem(FOCUS_KEY, on ? 'on' : 'off');
  } catch {
    // Not kept: it holds for this page only.
  }
}

/**
 * The three layers: what needs the user (`act`: cards that ask for their decision or hand them
 * something to do), what is worth knowing (`know`: a reply's answer, its notes and results), and what is
 * read on demand (`detail`: what a reply said on the way there, its tool calls and to-do lists).
 */
export type FocusLayer = 'act' | 'know' | 'detail';

/** The cards a reply holds that ask something of the user, or give them something to act on. */
const ACT_KINDS: ReadonlySet<Segment['kind']> = new Set([
  'approval',
  'outbox',
  'handover',
  'secrets',
  'command',
  'command-changed',
  'steps',
  'interactive',
  'ui',
  'schedule',
  'member-handoff',
]);

/** What a reply shows for itself, worth knowing: notes of Harness Relay's, its memory, its project's messages, jobs, canvases. */
const KNOW_KINDS: ReadonlySet<Segment['kind']> = new Set(['progress', 'memory', 'task', 'notice', 'job', 'html-widget']);

/** Which layer a segment of a reply is in: `answer` says it is the reply's answer (`answerIndex`), `notable` marks resolved approvals that include a denial, withdrawal or expiry. */
export function segmentLayer(kind: Segment['kind'], answer: boolean, notable = false): FocusLayer {
  if (ACT_KINDS.has(kind)) return 'act';
  if (KNOW_KINDS.has(kind)) return 'know';
  if (kind === 'approvals') return notable ? 'know' : 'detail';
  if (kind === 'text') return answer ? 'know' : 'detail';
  return 'detail'; // activity, todo, memory-recalled
}

/**
 * The reply's answer among its segments: its first text after its last tool calls, resolved approvals
 * or to-do list, what a CLI writes once its work is done; when no text follows them, its last text.
 * -1: it has none. Text before that is what the member said on the way (`detail`).
 */
export function answerIndex(segs: readonly Pick<Segment, 'kind'>[]): number {
  const work = segs.findLastIndex((s) => s.kind === 'activity' || s.kind === 'todo' || s.kind === 'approvals');
  const after = segs.findIndex((s, i) => i > work && s.kind === 'text');
  return after >= 0 ? after : segs.findLastIndex((s) => s.kind === 'text');
}

/** Each segment's layer, in order. */
export function segmentLayers(segs: readonly Segment[], live = false): FocusLayer[] {
  const answer = answerIndex(segs);
  return segs.map((s, i) => segmentLayer(s.kind, i === answer, s.kind === 'approvals' && approvalNeedsAttention(s.parts, live)));
}

/** Only `detail` folds away: a folded reply still shows its answer's opening and every card (bend/focus.bend). */
export const foldsAway = (layer: FocusLayer): boolean => layer === 'detail';

/** What the lead agent's review flagged in a reply that is more than a note (a risk, a decision, a conflict, something to verify). */
export function flagged(highlights: readonly Pick<ReviewHighlight, 'kind'>[] | undefined): boolean {
  return Boolean(highlights?.some((h) => h.kind !== 'note'));
}

/**
 * Whether the team waits for the user's answer to a reply: it stopped for it (`waitingAnswer`), or it is
 * still to be answered once the team has replied to another card's answer (`answerLater`). Either way it
 * never folds. Mirrors `waits_on_user` in bend/focus.bend.
 */
export function waitsOnUser(o: { waitingAnswer?: boolean; answerLater?: boolean }): boolean {
  return Boolean(o.waitingAnswer || o.answerLater);
}

/** What decides whether a finished reply folds in focus reading. */
export interface FoldFacts {
  /** Focus reading is on. */
  focus: boolean;
  /** The reply is still being written. */
  live: boolean;
  /** The team waits for the user's answer to it (a question, steps, an interactive card): `waitsOnUser`. */
  waiting: boolean;
  /** The lead agent's review flagged it (`flagged`): what it flagged stays in sight. */
  flagged: boolean;
  /** It failed: what went wrong stays in sight. */
  failed: boolean;
  /** The user opened it (Show full reply). */
  opened: boolean;
  /** There is something to fold: a `detail` segment, or an answer taller than its opening (`leadCut`). */
  more: boolean;
}

/**
 * Whether a reply folds to its opening: only in focus reading, only when finished, never while the team
 * waits for its answer, never when the lead review flagged it or it failed, until the user opens it,
 * and only when there is more to it than its opening. Mirrors `replies_fold` in bend/focus.bend.
 */
export function replyFolds(f: FoldFacts): boolean {
  return f.focus && !f.live && !f.waiting && !f.flagged && !f.failed && !f.opened && f.more;
}

/** What decides whether a reply folds to its key points by default on a shared page. */
export interface SharedFoldFacts {
  /** An agent reply (not a user message or system card). */
  isAgent: boolean;
  /** The member passed (`[PASS]`). */
  passed: boolean;
  /** The reply is still being written. */
  live: boolean;
  /** The team waits on the user's answer to this reply (`askingReplies`). */
  waiting: boolean;
  /** A ready lead review included in the shared range flagged it (`flagged`). */
  flagged: boolean;
  /** The reply failed. */
  failed: boolean;
  /** At least one `.focus-detail` element survived `SHARE_DROP` (e.g., pre-answer text). */
  hasVisibleDetail: boolean;
  /** The answer is taller than its opening (`leadCut` defined). */
  hasLeadCut: boolean;
}

/**
 * Whether a member's reply folds to its key points by default on a shared page: finished, non-passed
 * agent replies that are not waiting on the user, not flagged by a lead review in the shared range,
 * and did not fail, when something remains to fold after `SHARE_DROP` (surviving detail text or a
 * lead-cut answer). Independent of whether the sharer had opened the reply on screen: shared pages
 * always open with key points shown by default. Mirrors `shared_reply_folds` in bend/focus.bend.
 */
export function sharedReplyFolds(f: SharedFoldFacts): boolean {
  return f.isAgent && !f.passed && !f.live && !f.waiting && !f.flagged && !f.failed && (f.hasVisibleDetail || f.hasLeadCut);
}

/**
 * Whether a shared reply is currently clipped/folded by CSS alone: only when it folds, the reader's
 * browser supports `:has()`, the native `<details class="share-focus-fold">` toggle is closed, and
 * no quoted review mark inside it is `:target`. Mirrors `shared_reply_clipped` in bend/focus.bend.
 */
export function sharedReplyClipped(o: { folds: boolean; hasSupport: boolean; detailsOpen: boolean; quoteTargeted: boolean }): boolean {
  return o.folds && o.hasSupport && !o.detailsOpen && !o.quoteTargeted;
}

/**
 * Whether a segment inside a shared reply is hidden: only when the reply is clipped and the segment
 * is in the detail layer (`foldsAway`). Mirrors `shared_segment_hidden` in bend/focus.bend.
 */
export function sharedSegmentHidden(o: {
  folds: boolean;
  hasSupport: boolean;
  detailsOpen: boolean;
  quoteTargeted: boolean;
  kind: Segment['kind'];
  answer: boolean;
  notable?: boolean;
}): boolean {
  return sharedReplyClipped(o) && foldsAway(segmentLayer(o.kind, o.answer, o.notable));
}

/**
 * How tall a folded answer's opening is, in CSS pixels: about seven lines at most (the body's 28px
 * lines), cut where a block of it ends when that keeps three lines or more (`min`); and it folds only
 * when two lines or more (`slack`) would be hidden.
 */
export const FOCUS_LEAD = { max: 196, min: 84, slack: 56 };

/**
 * Where a folded answer is cut: after its last top-level block (a paragraph, a heading, a list…) that
 * ends within `max`, so its opening reads whole; when that is less than `min` (a heading, a long first
 * paragraph), at `max`, faded (`masked`). `blocks`: each block's top and bottom from the answer's top,
 * in order; `height`: the whole answer's. Undefined: nothing to fold (it fits, or nearly).
 */
export function leadCut(
  blocks: readonly { top: number; bottom: number }[],
  height: number,
  limits: typeof FOCUS_LEAD = FOCUS_LEAD,
): { cut: number; masked: boolean } | undefined {
  if (!(height > limits.max + limits.slack)) return undefined;
  let cut = 0;
  for (const b of blocks) {
    if (b.bottom > limits.max) break;
    cut = Math.max(cut, b.bottom);
  }
  return cut >= limits.min ? { cut, masked: false } : { cut: limits.max, masked: true };
}

/**
 * Whether a message starts a round: one the user sent while the team was not replying. A message that
 * joined a discussion under way (`queued`, steered ones too) belongs to the round it joined, as the lead
 * agent's review reads it (`firstReviewStart` in src/shared/review.ts). Mirrors `starts_round` in
 * bend/focus.bend.
 */
export function startsRound(m: Pick<ChatMessage, 'author' | 'queued'>): boolean {
  return m.author.kind === 'user' && !m.queued;
}

/** Where the round the team answers starts: after the latest message that starts one (-1: none). */
const roundStart = (messages: readonly ChatMessage[]) => messages.findLastIndex(startsRound);

/** Something that needs the user, in the digest's list: what it is, where to go, who and what. */
export interface NeedsItem {
  kind: 'approval' | 'handover' | 'outbox' | 'question' | 'steps' | 'design' | 'checks' | 'failed' | Exclude<ReviewKind, 'note'>;
  /** The element to bring into view. */
  anchor: string;
  /** Who it is from (a member's name, as the reply names it). */
  agent?: string;
  /** It is the lead member's own (named without @). */
  lead?: boolean;
  /** What it says: a review point's note. */
  note?: string;
  /** A review point about a reply: the reply, and the words it quotes there (`revealQuote` opens the reply first). */
  messageId?: string;
  quote?: string;
}

/** `{ lead: true }` for the lead member's own reply (a built-in skill's), else nothing. */
const leadOf = (m: ChatMessage): { lead?: true } =>
  m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID ? { lead: true } : {};

/**
 * Everything that waits for the user, in one list (focus reading's first layer), in this order: approval
 * requests, a browser handed to them and messages waiting in the outbox (as the reminder above the message
 * box counts them), then, once the team is not working, the questions and steps it waits on, a team design
 * to confirm, team checks that hold the queue, replies of this round that failed, and what the lead agent's
 * review of this round flagged (its notes aside). Never a new review: the server reviews only once the team
 * is done and waits for nobody (`reviewsNow`).
 */
export function needsYou(o: { messages: ChatMessage[]; pause?: Pick<RunPause, 'askers'>; running: boolean }): NeedsItem[] {
  const { messages, running } = o;
  const out: NeedsItem[] = waitingDecisions(messages).map((d) => ({
    kind: d.handover ? 'handover' : d.anchor.startsWith('outbox-') ? 'outbox' : 'approval',
    anchor: d.anchor,
    agent: d.agent,
    ...(d.lead ? { lead: true } : {}),
  }));
  if (running) return out;
  for (const m of askingReplies(messages, o.pause))
    out.push({ kind: stepsOfMessage(m) ? 'steps' : 'question', anchor: `ask-${m.id}`, agent: m.agentName ?? 'agent', ...leadOf(m) });
  const plan = pendingPlan(messages);
  if (plan) out.push({ kind: 'design', anchor: planElementId(plan.id) });
  const held = checksHold(messages);
  if (held) out.push({ kind: 'checks', anchor: checksElementId(held.id) });
  const since = roundStart(messages);
  const round = messages.slice(since + 1);
  for (const m of round)
    if (m.author.kind === 'agent' && m.status === 'error')
      out.push({ kind: 'failed', anchor: replyElementId(m.id), agent: m.agentName ?? 'agent', ...leadOf(m) });
  const review = round.findLast((m) => m.review?.status === 'ready');
  for (const h of review?.review?.highlights ?? []) {
    if (h.kind === 'note') continue;
    out.push({
      kind: h.kind,
      anchor: reviewElementId(review!.id),
      note: h.note,
      ...(h.agentName ? { agent: h.agentName } : {}),
      ...(h.messageId ? { messageId: h.messageId } : {}),
      ...(h.quote ? { quote: h.quote } : {}),
    });
  }
  return out;
}

/** How long a member's line in the digest is, in characters as a reader counts them. */
export const DIGEST_LINE_CHARS = 140;

/** A reply's answer as Markdown (`answerIndex`), or '' when it has none. */
export function answerText(m: Pick<ChatMessage, 'parts'> & { status?: ChatMessage['status'] }): string {
  const segs = segments(m.parts, m.status === 'streaming');
  const i = answerIndex(segs);
  const s = i >= 0 ? segs[i] : undefined;
  return s?.kind === 'text' ? s.text : '';
}

/** Words whose dot does not end a sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|cf|approx|incl|esp|Mr|Mrs|Ms|Dr|Fig|Eq)$/iu;
/** A heading line of Markdown (`# …`). */
const HEADING = /^ {0,3}#{1,6}(?:[ \t].*)?$/;

/**
 * The first sentence of `markdown` as plain words, or its first `max` characters (ending in …): a full
 * stop, question or exclamation mark in Chinese or followed by a space ends a sentence; a dot inside a
 * number, a name or a path does not, nor one after an abbreviation (*e.g.*). Headings are left out
 * when there is more than headings: a reply's first sentence is not its title.
 */
export function firstSentence(markdown: string, max = DIGEST_LINE_CHARS): string {
  const lines = markdown.split('\n');
  const body = lines.filter((l) => !HEADING.test(l));
  const line = plainLine(body.some((l) => l.trim()) ? body.join('\n') : markdown);
  const ends = /[。！？]|[.!?](?=\s|$)/gu;
  let sentence = line;
  for (let end = ends.exec(line); end; end = ends.exec(line)) {
    if (end[0] === '.' && ABBREVIATION.test(line.slice(0, end.index))) continue;
    sentence = line.slice(0, end.index + end[0].length);
    break;
  }
  return clip(sentence.trim(), max);
}

/** A member's line in the digest: its latest reply of the round, and that reply's first sentence. */
export interface DigestLine {
  messageId: string;
  agent: string;
  /** The lead member (named without @). */
  lead: boolean;
  text: string;
}

/** What focus reading's digest says of the round the team just answered. */
export interface RoundDigest {
  /** The lead agent's review of the round, when it is in: the digest gives its summary. */
  review?: { id: string; summary: string };
  /** The round's last review, when it is not ready: the decision model skipped it, or it failed. */
  reviewNote?: 'skipped' | 'failed';
  /** Each member that answered, once, in the order of its latest reply. */
  lines: DigestLine[];
}

/**
 * The round since the user's latest message, for the digest: the lead agent's review's summary (never the
 * last reply's: the member who spoke last does not stand for the team), and each
 * member's latest finished reply that said something, by its first sentence. Replies that failed are in
 * `needsYou`, not here.
 */
export function roundDigest(messages: readonly ChatMessage[]): RoundDigest {
  const round = messages.slice(roundStart(messages) + 1);
  const latest = new Map<string, ChatMessage>();
  for (const m of round) {
    if (m.author.kind !== 'agent' || m.passed || (m.status !== 'done' && m.status !== 'aborted')) continue;
    if (!answerText(m).trim()) continue;
    latest.delete(m.author.agentId); // its latest reply sets its place
    latest.set(m.author.agentId, m);
  }
  const lines = [...latest.values()].map((m) => ({
    messageId: m.id,
    agent: m.agentName ?? 'agent',
    lead: m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID,
    text: firstSentence(answerText(m)),
  }));
  const review = round.findLast((m) => m.review?.status === 'ready' && m.review.summary?.trim());
  if (review) return { review: { id: review.id, summary: review.review!.summary!.trim() }, lines };
  // A stopped review (its message aborted) was the user's doing: nothing to say of it.
  const last = round.findLast((m) => m.review && m.status === 'done')?.review?.status;
  return last === 'skipped' || last === 'failed' ? { reviewNote: last, lines } : { lines };
}

/**
 * Whether the digest says how to get the lead member's review: the team stopped, members' lines show, the
 * round has no review and lead review is off for the chat. A review in the round (lead review turned off
 * since) or lead review on (the round's review may be skipped or still to come) never asks for it.
 */
export function asksForReview(p: { running: boolean; reviewed: boolean; leadReview: boolean; lines: number }): boolean {
  return !p.running && !p.reviewed && !p.leadReview && p.lines > 0;
}

/**
 * Where the round's digest goes: the id of the message it comes before, when the list ends with the lead
 * member's review (its card, ready, under way or failed, and any after it), so that the digest is read first
 * and the review's whole card under it. Undefined, after the last message: there is no review at the end, or
 * replies came after it (a review that asked a member to go on), which the digest sums up.
 */
export function digestBefore(messages: readonly ChatMessage[]): string | undefined {
  let at: string | undefined;
  for (let i = messages.length - 1; i >= 0 && messages[i]!.review; i--) at = messages[i]!.id;
  return at;
}

/** Sections/controls of "This round at a glance" evaluated for a shared page. */
export type SharedDigestPart = 'reviewSummary' | 'reviewNote' | 'memberLines' | 'needs' | 'noReviewHint' | 'audioActions';

/** Facts about the last round in a shared range that decide what the shared digest shows. */
export interface SharedDigestFacts {
  /** A ready lead review with a non-empty summary exists for the last round in the shared range. */
  hasReview: boolean;
  /** The last round's review was skipped or failed (no ready summary). */
  hasReviewNote: boolean;
  /** Number of members with a finished non-empty answer in the last round in the shared range. */
  memberLines: number;
}

/**
 * Whether a shared page includes "This round at a glance" (`.focus-digest`): only when the last
 * round in the shared range has a ready lead review summary, a skipped/failed review note, or two
 * or more member lines. Mirrors `shared_digest_shown` in bend/focus.bend.
 */
export function sharedDigestShown(f: SharedDigestFacts): boolean {
  return f.hasReview || f.hasReviewNote || f.memberLines >= 2;
}

/**
 * Whether a part of "This round at a glance" appears on a shared page: review summary when ready,
 * skipped/failed review note only when no ready summary exists, member lines when two or more
 * members answered; never "Needs you" (a shared copy never asks its reader), never the "no lead
 * review / tick Team settings" hint, and never the top-right "Listen" / "Spoken briefing" buttons.
 * Mirrors `shared_digest_part_shown` in bend/focus.bend.
 */
export function sharedDigestPartShown(part: SharedDigestPart, f: SharedDigestFacts): boolean {
  switch (part) {
    case 'reviewSummary':
      return f.hasReview;
    case 'reviewNote':
      return !f.hasReview && f.hasReviewNote;
    case 'memberLines':
      return f.memberLines >= 2;
    case 'needs':
    case 'noReviewHint':
    case 'audioActions':
      return false;
  }
}

/**
 * Whether a shared round digest is placed immediately above the trailing lead review card instead
 * of at the end of the message list. Mirrors `shared_digest_before_review` in bend/focus.bend.
 */
export function sharedDigestBeforeReview(shown: boolean, endsWithReview: boolean): boolean {
  return shown && endsWithReview;
}

/** What a shared page's round digest holds for the last round in the shared range. */
export interface SharedRoundDigest {
  review?: { id: string; summary: string };
  reviewNote?: 'skipped' | 'failed';
  lines: DigestLine[];
  /** Id of the trailing review message this digest should be inserted before, if any (`digestBefore`). */
  beforeReviewId?: string;
}

/**
 * Builds the round digest for a shared page's message range (`range`), or `undefined` when the
 * last round has nothing to show on a shared page (no ready review summary, no skipped/failed
 * review note, and fewer than two members). Never includes "Needs you", the "enable lead review in
 * Team settings" hint, or the top-right "Listen" / "Spoken briefing" controls.
 */
export function sharedRoundDigest(messages: readonly ChatMessage[]): SharedRoundDigest | undefined {
  const d = roundDigest(messages);
  const review = d.review;
  const reviewNote = review ? undefined : d.reviewNote;
  const facts: SharedDigestFacts = {
    hasReview: Boolean(review),
    hasReviewNote: Boolean(reviewNote),
    memberLines: d.lines.length,
  };
  if (!sharedDigestShown(facts)) return undefined;
  const before = digestBefore(messages);
  return {
    ...(sharedDigestPartShown('reviewSummary', facts) && review ? { review } : {}),
    ...(sharedDigestPartShown('reviewNote', facts) && reviewNote ? { reviewNote } : {}),
    lines: sharedDigestPartShown('memberLines', facts) ? d.lines : [],
    ...(sharedDigestBeforeReview(true, before !== undefined) && before ? { beforeReviewId: before } : {}),
  };
}

/**
 * Where the list stops as a round ends with the lead member's review under the digest: the digest's top
 * `margin` below the list's top, when going to the end would scroll it out of view, so the round is read
 * from the digest down, the review under it. Undefined when the end shows the digest's top: the list goes
 * to its end as always. `digestTop` is the digest's top in the list's scrolled content.
 */
export function digestLanding(p: { digestTop: number; scrollHeight: number; clientHeight: number; margin: number }): number | undefined {
  const top = Math.max(0, p.digestTop - p.margin);
  return p.scrollHeight - top > p.clientHeight ? top : undefined;
}

/**
 * The lead member's review that a settled round ends with, under the digest, for the list to stop at the
 * digest once (`digestLanding()`): focus reading on, the team stopped, the review's card done (ready, failed,
 * skipped or stopped), whatever it says.
 */
export function landingReview(messages: readonly ChatMessage[], p: { focus: boolean; running: boolean }): string | undefined {
  if (!p.focus || p.running || digestBefore(messages) === undefined) return undefined;
  const last = messages.at(-1);
  return last?.review && last.status !== 'streaming' ? last.id : undefined;
}

/* --- Coming back to a chat: where the user left it (this browser's localStorage). --- */

/** Each chat's latest message the user saw at the end of the list in this browser, and when. */
export const READ_KEY = 'relay:readUpTo';
/** How many chats it remembers: the ones read longest ago go first. */
export const READ_LIMIT = 300;

export type ReadPositions = Record<string, { id: string; at: number }>;

/** The positions kept in `raw`, the ones that are not valid left out. */
export function readPositions(raw: string | null | undefined): ReadPositions {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: ReadPositions = {};
  for (const [conv, v] of Object.entries(parsed as Record<string, unknown>)) {
    const p = v as { id?: unknown; at?: unknown } | null;
    if (p && typeof p.id === 'string' && p.id && typeof p.at === 'number' && Number.isFinite(p.at)) out[conv] = { id: p.id, at: p.at };
  }
  return out;
}

/** `map` with chat `convId` read up to message `id` at `now`, keeping the `READ_LIMIT` read most recently. */
export function withReadPosition(map: ReadPositions, convId: string, id: string, now: number, limit = READ_LIMIT): ReadPositions {
  const next = { ...map, [convId]: { id, at: now } };
  const keys = Object.keys(next);
  if (keys.length <= limit) return next;
  const kept = keys.sort((a, b) => next[b]!.at - next[a]!.at).slice(0, limit);
  return Object.fromEntries(kept.map((k) => [k, next[k]!]));
}

/**
 * Whether the chat is now read up to its latest message: only while the page is in front (`visible`), the
 * list is at its end (`atEnd`), and that message comes after the one kept (`newer`): a position never moves
 * back, and nothing counts as read while the user is away or scrolled up. Mirrors `records_read` in
 * bend/focus.bend.
 */
export function recordsRead(o: { visible: boolean; atEnd: boolean; newer: boolean }): boolean {
  return o.visible && o.atEnd && o.newer;
}

/**
 * Whether the list counts as at its end for reading (`recordsRead`'s `atEnd`): at its end (within `slack`), or,
 * once it stopped at the digest for the round's lead review (`landedId`) and that review is the latest finished
 * message, still with the digest where it stops (`landing`, `digestLanding()`, from where the digest is now): the
 * digest above the review sums the round up, and the list stopped there for the reader. A pixel either way, as a
 * browser rounds the scroll. Mirrors `at_reading_end` in bend/focus.bend.
 */
export function atReadingEnd(p: {
  distance: number;
  slack: number;
  scrollTop: number;
  lastId: string;
  landedId?: string | undefined;
  landing?: number | undefined;
}): boolean {
  return p.distance <= p.slack || (p.landedId === p.lastId && p.landing !== undefined && Math.abs(p.scrollTop - p.landing) <= 1);
}

/**
 * Whether the list stops at the digest now, once for each review (`landingReview()`): `decided` is the review it
 * last decided for, `review` the one that ends the settled round now (none while the team works), `writing` a
 * review's card being written. That card written again (reviewed again from its button) forgets it, so the list stops
 * again once its review is done; nothing else does (a run that adds nothing, a check command tried).
 */
export function landingStep(
  decided: string | undefined,
  review: string | undefined,
  writing?: string,
): { decided: string | undefined; land: boolean } {
  if (writing !== undefined && writing === decided) return { decided: undefined, land: false };
  if (review === undefined || review === decided) return { decided, land: false };
  return { decided: review, land: true };
}

/**
 * The message the chat counts as read up to, now: the one kept (`readId`), unless it is being written again (a lead
 * review's card reviewed again, a reply carried on after a restart), when the chat is read up to the finished message
 * before it ('' for none): what it will say has not been read. Undefined while nothing is known yet.
 */
export function readUpToNow(messages: readonly ChatMessage[], readId: string | undefined): string | undefined {
  if (!readId) return readId;
  const at = messages.findIndex((m) => m.id === readId);
  if (at < 0 || messages[at]!.status !== 'streaming') return readId;
  return messages.slice(0, at).findLast((m) => m.status !== 'streaming')?.id ?? '';
}

/** What came in since the user last read a chat to its end: shown once, as they open it. */
export interface Revisit {
  /** The message they last saw: the line saying so goes after it. */
  afterId: string;
  /** Replies since (finished, or being written), passes aside. */
  replies: number;
  /** Who wrote them, in order, each once. */
  members: { name: string; lead: boolean }[];
  /** The lead agent's review of them is in. */
  reviewed: boolean;
}

/**
 * What is new since message `readId` (the chat's kept position): undefined when nothing is (no reply or
 * review came since), or the position is unknown or no longer in the chat (rewound, withdrawn).
 */
export function revisitSince(messages: readonly ChatMessage[], readId: string | undefined): Revisit | undefined {
  if (!readId) return undefined;
  const at = messages.findIndex((m) => m.id === readId);
  if (at < 0) return undefined;
  const since = messages.slice(at + 1);
  const replies = since.filter((m) => m.author.kind === 'agent' && !m.passed);
  const reviewed = since.some((m) => m.review?.status === 'ready');
  if (!replies.length && !reviewed) return undefined;
  const members: Revisit['members'] = [];
  for (const m of replies) {
    const name = m.agentName ?? 'agent';
    const lead = m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID;
    if (!members.some((x) => x.name === name && x.lead === lead)) members.push({ name, lead });
  }
  return { afterId: readId, replies: replies.length, members, reviewed };
}

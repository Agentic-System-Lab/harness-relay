// Alerts: when a conversation's agents finish their reply or need the user, the browser can show a
// system notification and play a sound, and the server can send a push notification to a phone
// (`src/server/push.ts`). Both decide what happened the same way, here, from the sidebar's summaries.

import { splitAsk } from './ask';
import { handBackNote, handBackOf } from './handBack';
import { linkWords } from './links';
import { stepsOfMessage } from './steps';
import type {
  AlertKind,
  AlertPrefs,
  ChatMessage,
  Conversation,
  ConversationSummary,
  DurableRunOrigin,
  HandBackReason,
  MessagePart,
  MessageStatus,
  ProjectAdjustment,
  ProjectAdjustmentPlan,
  ProjectBriefSynthesis,
  QuietHours,
  SilentReason,
} from './types';

/** Runs Harness Relay may keep quiet: started by Harness Relay with no one there, never by the user. */
export const QUIET_ORIGINS: readonly DurableRunOrigin[] = ['schedule', 'event', 'webhook', 'job', 'project_wake'];

/** Only parts a reply kept quiet may contain: anything else is an action/artifact the user may need to see (fail-closed whitelist). */
export const QUIET_PARTS: readonly MessagePart['type'][] = ['text', 'thinking'];

export interface RunOutcomeFacts {
  origin: DurableRunOrigin;
  byUser: boolean;
  stoppedByUser: boolean;
  replies: readonly {
    status: MessageStatus;
    /** `isPass(textOf(m))` or empty text — NOT `messages.passed` (which short-circuits on `[PASS]`). */
    textPassed: boolean;
    /** Every part's type is in `QUIET_PARTS`. */
    quietParts: boolean;
    changedFiles: number;
  }[];
  needNow?: AlertKind;
  needAtStart?: AlertKind;
  checksFailed: boolean;
  leadReviewWritten: boolean;
  refusedApprovals: number;
  quietRunsOff: boolean;
}

/**
 * Deterministic silence decision (`quiet_outcome` in `bend/features.bend`):
 * True ONLY when all conditions hold — system-originated, not user-requested, not stopped, no new need,
 * at least one reply, every reply done with PASS/empty text, only `QUIET_PARTS` parts, zero file changes,
 * checks did not fail, no lead review written, and zero refused approvals.
 */
export function quietOutcome(f: RunOutcomeFacts): boolean {
  if (f.quietRunsOff || f.byUser || f.stoppedByUser || !QUIET_ORIGINS.includes(f.origin)) return false;
  if (f.needNow !== undefined && f.needNow !== f.needAtStart) return false;
  if (f.replies.length === 0) return false;
  return (
    f.replies.every((r) => r.status === 'done' && r.textPassed && r.quietParts && r.changedFiles === 0) &&
    !f.checksFailed &&
    !f.leadReviewWritten &&
    f.refusedApprovals === 0
  );
}

/** Strip run-to-run volatility (hex ids, numbers, filesystem paths, whitespace) before hashing a failure key. */
export function normalizeFailure(s: string): string {
  return s
    .toLowerCase()
    .replace(/(?:[a-z]:)?[\\/][^\s'"]+/g, '<path>')
    .replace(/[0-9a-f]{8,}/g, '#')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** Deterministic 16-hex-character key for failure deduplication (zero Node dependencies, browser-safe). */
export function failureKey(o: { channel: 'run' | 'command'; source: string; kind?: string; text: string }): string {
  const input = `${o.channel}\0${o.source}\0${o.kind ?? ''}\0${normalizeFailure(o.text)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hi = (h1 >>> 0).toString(16).padStart(8, '0');
  const lo = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hi}${lo}`;
}

export interface AlertDedupe {
  key: string;
  firstAt: number;
  lastAt: number;
  count: number;
}

/**
 * Once-per-failure state machine (`repeat_failure_step` in `bend/automations.bend`):
 * - `failed === undefined` (success): resets channel dedupe state.
 * - Same failure key as `prev`: suppresses repeat alert (`alert: false`), increments count.
 * - First or different failure key: alerts (`alert: true`), starts tracking new key.
 */
export function repeatFailureStep(
  prev: AlertDedupe | undefined,
  failed: string | undefined,
  at: number,
): { alert: boolean; next: AlertDedupe | undefined } {
  if (failed === undefined) return { alert: false, next: undefined };
  if (prev?.key === failed) return { alert: false, next: { ...prev, lastAt: at, count: prev.count + 1 } };
  return { alert: true, next: { key: failed, firstAt: at, lastAt: at, count: 1 } };
}

/** The kinds that need the user, in the order the sidebar puts them. */
export const NEEDS_KINDS: readonly AlertKind[] = [
  'approval',
  'confirm',
  'answer',
  'blocked',
  'handoff',
  'handback',
  'adjustments',
  'brief',
  'auth',
];

/** Whether `kind` is one `prefs` asks for. */
export function wanted(kind: AlertKind, prefs: Pick<AlertPrefs, 'done' | 'needs'>): boolean {
  return NEEDS_KINDS.includes(kind) ? prefs.needs : prefs.done;
}

/**
 * Whether `nowMs` falls within the user's configured quiet hours (D1).
 * Handles both same-day windows (e.g. 13→17) and overnight wrap-around windows (e.g. 22→7).
 * Invalid or equal start/end hours (or disabled quiet hours) always return false.
 */
export function inQuietHours(quiet: QuietHours | undefined, nowMs: number): boolean {
  if (!quiet?.enabled) return false;
  const { startHour, endHour } = quiet;
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    startHour > 23 ||
    endHour < 0 ||
    endHour > 23 ||
    startHour === endHour
  ) {
    return false;
  }
  let hour: number;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      ...(quiet.timeZone ? { timeZone: quiet.timeZone } : {}),
    }).formatToParts(new Date(nowMs));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    hour = Number.isInteger(h) ? h % 24 : new Date(nowMs).getHours();
  } catch {
    hour = new Date(nowMs).getHours();
  }
  return startHour < endHour ? hour >= startHour && hour < endHour : hour >= startHour || hour < endHour;
}

/**
 * Whether a push notification should be deferred during quiet hours (D1):
 * - Urgent human-action alerts (`NEEDS_KINDS`: approval, confirm, answer, blocked, handback,
 *   adjustments, brief, auth) NEVER wait for quiet hours to end.
 * - Non-urgent notifications (`done`, `error`, `briefError`) are deferred while quiet hours are active.
 * Mirrors `quiet_hours_defers` in `bend/automations.bend`.
 */
export function quietHoursDefers(kind: AlertKind, quiet: QuietHours | undefined, nowMs: number): boolean {
  if (NEEDS_KINDS.includes(kind)) return false;
  return inQuietHours(quiet, nowMs);
}

/** Map a `commandOnly` fixed-command outcome (`news`, `changed`, `failed`) to its inbox/alert kind (C1). */
export function commandOnlyAlertKind(status: 'passed' | 'news' | 'changed' | 'failed'): AlertKind | undefined {
  switch (status) {
    case 'news':
      return 'done';
    case 'changed':
      return 'approval';
    case 'failed':
      return 'error';
    case 'passed':
      return undefined;
  }
}

/** What a conversation needs from the user now, the most urgent first (as `convStatus` in the sidebar). */
export function needsOf(
  c: Pick<ConversationSummary, 'waiting' | 'confirmTeam' | 'asking' | 'blocked' | 'policyHandoff' | 'handedBack' | 'running'>,
): AlertKind | undefined {
  if (c.waiting) return 'approval';
  if (c.confirmTeam) return 'confirm';
  if (c.asking && !c.running) return 'answer';
  if (c.blocked && !c.running) return 'blocked';
  if (c.policyHandoff && !c.running) return 'handoff';
  if (c.handedBack && !c.running) return 'handback';
  return undefined;
}

/** The parts of a summary the alerts read (`branchFrom`: only whether it is a branch). */
export type AlertState = Pick<
  ConversationSummary,
  | 'running'
  | 'waiting'
  | 'confirmTeam'
  | 'asking'
  | 'blocked'
  | 'policyHandoff'
  | 'handedBack'
  | 'lastStatus'
  | 'lastReplyId'
  | 'branchFrom'
  | 'lastSilent'
>;

/**
 * A conversation as the alerts last saw it: its state and, while it runs, its latest agent reply when
 * the run began and what it needed from the user then (`runFrom`; absent when that is not known: its
 * reply was being written at the first look).
 */
export interface Seen {
  state: AlertState;
  runFrom?: { reply?: string; need?: AlertKind };
}

const stateOf = (c: AlertState): AlertState => ({
  running: c.running,
  ...(c.waiting ? { waiting: true } : {}),
  ...(c.confirmTeam ? { confirmTeam: true } : {}),
  ...(c.asking ? { asking: true } : {}),
  ...(c.blocked ? { blocked: true } : {}),
  ...(c.policyHandoff ? { policyHandoff: true } : {}),
  ...(c.handedBack ? { handedBack: true } : {}),
  ...(c.lastStatus ? { lastStatus: c.lastStatus } : {}),
  ...(c.lastReplyId ? { lastReplyId: c.lastReplyId } : {}),
  ...(c.lastSilent ? { lastSilent: c.lastSilent } : {}),
});

/**
 * What to alert the user to, from how a conversation was last seen (undefined: not seen before, which
 * is no news unless it needs something) to its state now: something it needs that it did not before
 * (not what it needed when a run began, back once that run is over with no reply of its own: the run
 * that takes the user's answer could not be set up, say, and the question still waits);
 * else, when a run ended with an agent reply it did not have when it began, how that reply ended
 * (`done`, `error`; a reply the user stopped is no news). So a run that ended without a reply of its
 * own (the lead agent designing a team, a run stopped before anyone answered) tells of nothing, and a
 * run that began and ended between two looks counts by the reply it left.
 */
export function alertFor(before: Seen | undefined, now: AlertState): AlertKind | undefined {
  // A branch just made (the user made it, here or on another device) is no news, also when it waits
  // for the answer to a question its last reply asked.
  if (!before && now.branchFrom) return undefined;
  const needs = needsOf(now);
  if (needs) {
    if (before && needs === needsOf(before.state)) return undefined;
    const run = before?.state.running ? before.runFrom : undefined;
    return run?.need === needs && now.lastReplyId === run.reply ? undefined : needs;
  }
  if (now.running || !before) return undefined;
  const from = before.state.running ? before.runFrom : { reply: before.state.lastReplyId };
  const replied = !from || (now.lastReplyId !== undefined && now.lastReplyId !== from.reply);
  if (!replied) return undefined;
  const kind = now.lastStatus === 'done' || now.lastStatus === 'error' ? now.lastStatus : undefined;
  return kind && !now.lastSilent ? kind : undefined;
}

/**
 * How a conversation is remembered after a look: a run seen beginning keeps the reply it began after,
 * and what the conversation needed from the user then.
 * One already running at the first look began after its latest reply, unless that reply is still
 * being written (then it is the run's own, and when the run began is not known).
 */
export function seenAfter(before: Seen | undefined, now: AlertState): Seen {
  const state = stateOf(now);
  if (!now.running) return { state };
  if (before?.state.running) return before.runFrom ? { state, runFrom: before.runFrom } : { state };
  if (before) {
    const need = needsOf(before.state);
    return { state, runFrom: { ...(before.state.lastReplyId ? { reply: before.state.lastReplyId } : {}), ...(need ? { need } : {}) } };
  }
  if (now.lastStatus === 'streaming') return { state };
  return { state, runFrom: now.lastReplyId ? { reply: now.lastReplyId } : {} };
}

/**
 * What a conversation made since the last look tells (`alertFor()` takes one it has not seen as no news by its
 * replies): a reply that ended, since it cannot be older than the conversation. Not a branch's (its replies were
 * copied), nor while it runs (`madeSince()` follows that run from now on).
 */
export function newConversationNews(
  c: Pick<ConversationSummary, 'running' | 'branchFrom' | 'lastReplyId' | 'lastStatus' | 'lastSilent'>,
): AlertKind | undefined {
  if (c.running || c.branchFrom || !c.lastReplyId || c.lastSilent) return undefined;
  return c.lastStatus === 'done' || c.lastStatus === 'error' ? c.lastStatus : undefined;
}

/**
 * How a conversation made since the last look is remembered: one running began that run with no reply of its
 * own before it, since every reply it has came since then (a chat made and answered between two looks, its run
 * still ending: its team checks, say). What it needs at that look is kept with the run's start, as for a run seen
 * beginning: needed again once the run is over with no reply of its own, it is no news twice. This rests on a
 * conversation's replies being its own unless it is a branch (`Store.create()`). A branch's replies were copied,
 * so it is remembered as `seenAfter()` remembers any conversation first seen.
 */
export function madeSince(now: AlertState): Seen {
  if (!now.running || now.branchFrom) return seenAfter(undefined, now);
  const need = needsOf(now);
  return { state: stateOf(now), runFrom: need ? { need } : {} };
}

/**
 * The alerts of the conversations' lists, one list after another (the page's polls, the server's
 * checks). The first list, or the first after `reset()`, is where it starts: nothing before is news.
 *
 * `complete`: each list holds every conversation (the server's lists), so one missing from the list before was
 * made since then, and what it did meanwhile is news (`newConversationNews()`, `madeSince()`). Not the page's,
 * whose lists come in pages: a conversation there may only have come into the page.
 */
export class AlertTracker {
  private seen?: Map<string, Seen>;

  constructor(private readonly complete = false) {}

  /** The alerts between the list before and this one. */
  next(list: readonly ConversationSummary[]): { conv: ConversationSummary; kind: AlertKind }[] {
    const before = this.seen;
    const seen = new Map<string, Seen>();
    const alerts: { conv: ConversationSummary; kind: AlertKind }[] = [];
    for (const conv of list) {
      const was = before?.get(conv.id);
      const made = this.complete && before !== undefined && was === undefined;
      const kind = before ? (alertFor(was, conv) ?? (made ? newConversationNews(conv) : undefined)) : undefined;
      if (kind) alerts.push({ conv, kind });
      seen.set(conv.id, made ? madeSince(conv) : seenAfter(was, conv));
    }
    this.seen = seen;
    return alerts;
  }

  /** The next list is where it starts again. */
  reset(): void {
    this.seen = undefined;
  }
}

/** The longest snippet of a reply or question an alert shows. */
export const ALERT_SNIPPET_MAX = 140;

/** A reply's text as one short line: no ask marker, Markdown marks and runs of spaces. */
export function snippet(text: string, max = ALERT_SNIPPET_MAX): string {
  const line = linkWords(splitAsk(text).text.replace(/```[\s\S]*?```/g, ' '))
    .replace(/[#>*_`~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Who an alert is about and what they said, as far as the conversation tells. */
export interface AlertDetail {
  /** The agent's name. */
  agent?: string;
  /** What it said (a reply, a question) or asks to do (a command, a file), as one short line. */
  text?: string;
  /** Why Harness Relay handed the chat back (`handback`): a task waiting for the user's review is told apart. */
  handBack?: HandBackReason;
}

const textOf = (m: ChatMessage) =>
  m.parts
    .filter((p): p is Extract<ChatMessage['parts'][number], { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n');

const agentName = (conv: Pick<Conversation, 'agents'>, m: ChatMessage) =>
  m.agentName ??
  (m.author.kind === 'agent' ? conv.agents.find((a) => a.id === (m.author as { agentId: string }).agentId)?.name : undefined);

/**
 * The agent an alert is about and what it said: the latest agent reply (its error, for `error`); the
 * approval waiting (its command, file or address), or what waits in the outbox (its card's title); the question asked
 * (the steps it gave, when it said nothing else);
 * what holds a tracked goal up (the reply's progress block); the note that handed the chat back (Harness Relay's
 * own words: no agent). Nothing for a team to confirm (the lead agent designed it).
 */
export function alertDetail(conv: Pick<Conversation, 'agents' | 'messages'>, kind: AlertKind): AlertDetail {
  if (kind === 'confirm') return {};
  if (kind === 'handback') {
    const note = handBackNote(conv.messages);
    const text = note ? snippet(textOf(note)) : '';
    const reason = note ? handBackOf(note) : undefined;
    return { ...(text ? { text } : {}), ...(reason ? { handBack: reason } : {}) };
  }
  for (let i = conv.messages.length - 1; i >= 0; i--) {
    const m = conv.messages[i]!;
    if (m.author.kind !== 'agent') continue;
    const agent = agentName(conv, m);
    if (kind === 'approval') {
      // An approval waiting (its command, file or address; not one the lead agent still reviews), or what
      // it asked to send waiting in the outbox for the user's Send (a mail, an invitation: its card's title).
      const pending = m.parts.find(
        (p) =>
          (p.type === 'approval' && p.status === 'pending' && p.review?.status !== 'reviewing') ||
          (p.type === 'outbox' && p.status === 'pending') ||
          (p.type === 'handover' && p.status === 'pending'),
      );
      if (!pending) continue;
      const what =
        pending.type === 'approval'
          ? pending.detail || pending.tool
          : pending.type === 'outbox'
            ? pending.title
            : pending.type === 'handover'
              ? pending.reason
              : '';
      return { ...(agent ? { agent } : {}), ...(what ? { text: snippet(what) } : {}) };
    }
    if (kind === 'blocked') {
      // What the reply says holds the goal up: its progress block.
      const held = m.parts.find((p) => p.type === 'progress' && p.status === 'blocked');
      if (!held || held.type !== 'progress') continue;
      return { ...(agent ? { agent } : {}), ...(held.text ? { text: snippet(held.text) } : {}) };
    }
    if (kind === 'handoff') {
      // Policy-refusal member handoff card awaiting the user's choice.
      const handoff = m.parts.find((p) => p.type === 'member-handoff' && p.status === 'pending');
      if (!handoff || handoff.type !== 'member-handoff') continue;
      const why = handoff.reason || handoff.options.map((o) => o.name).join(' · ');
      return { ...(agent ? { agent } : {}), ...(why ? { text: snippet(why) } : {}) };
    }
    if (kind === 'answer' && !m.asked) continue;
    // A reply that gave the user steps to take and said nothing else: its steps.
    const steps = kind === 'answer' ? stepsOfMessage(m) : undefined;
    const said = textOf(m).trim() || (steps?.items.map((s) => s.text).join(' · ') ?? '');
    const text = snippet(kind === 'error' && m.error ? m.error : said);
    return { ...(agent ? { agent } : {}), ...(text ? { text } : {}) };
  }
  return {};
}

/** Where a notification about a conversation takes the user: the chat (the client's route, `#/c/<id>`). */
export const alertUrl = (convId: string) => `/#/c/${encodeURIComponent(convId)}`;

/** One notification per conversation: a newer one about it replaces the one before. */
export const alertTag = (convId: string) => `relay-${convId}`;

/**
 * The suggested task adjustments of an ongoing project waiting for the user's review.
 * Excludes empty proposals, in-progress/failed reviews, and retries of already-accepted openings (`retryIds`).
 */
export function suggestedAdjustments(plan: Pick<ProjectAdjustmentPlan, 'state' | 'items' | 'retryIds'> | undefined): ProjectAdjustment[] {
  return plan?.state === 'proposed' && !plan.retryIds && plan.items?.length ? plan.items : [];
}

/** Compact summary of proposed project adjustments for a notification body (titles joined, language-neutral). */
export function adjustmentSnippet(items: readonly Pick<ProjectAdjustment, 'title'>[]): string | undefined {
  const text = snippet([...new Set(items.map((item) => item.title))].join(' · '));
  return text || undefined;
}

/** Where a notification about project task adjustments opens: the project's board with its adjustments open. */
export const projectAdjustmentUrl = (groupId: string) => `/#/task/${encodeURIComponent(groupId)}/adjustments`;

/** One notification per project's adjustments: a newer proposal replaces the one before. */
export const projectAdjustmentTag = (groupId: string) => `relay-project-adjustments-${groupId}`;

/** Where a notification about a background project brief synthesis opens: the discovery chat with its brief dialog open. */
export const projectBriefUrl = (convId: string) => `/#/c/${encodeURIComponent(convId)}/brief`;

/** One notification per discovery chat's brief synthesis: a newer completion or failure replaces the one before. */
export const projectBriefTag = (convId: string) => `relay-brief-${convId}`;

/**
 * Whether a held foreground push for a background brief synthesis is still valid to flush when the page leaves
 * the foreground: only while the stored synthesis still matches that exact version and target state (`ready`
 * for `'brief'`, `failed` for `'briefError'`). Mirrors `brief_synthesis_held_push_valid` in `bend/projects.bend`.
 */
export function briefHeldPushValid(
  current: Pick<ProjectBriefSynthesis, 'state' | 'version'> | undefined,
  version: string,
  kind: 'brief' | 'briefError',
): boolean {
  if (!current || current.version !== version) return false;
  return kind === 'brief' ? current.state === 'ready' : current.state === 'failed';
}

/**
 * Whether opening `ProjectBriefDialog` should automatically trigger a new background synthesis:
 * never when an existing synthesis already exists (synthesizing/ready/failed), never when opened
 * from a notification deep-link (`#/c/<id>/brief`) whose draft was already saved or discarded, and
 * never before the user has answered the lead member's questions (`userAnsweredLead`).
 * Mirrors `brief_synthesis_deep_link_autostarts` in `bend/projects.bend`.
 */
export function briefDialogShouldAutoStart(hasExisting: boolean, openedFromLink: boolean, userAnsweredLead = true): boolean {
  return !hasExisting && !openedFromLink && userAnsweredLead;
}

/**
 * Whether `ProjectBriefDialog` may be displayed for a given synthesis state.
 * Synthesis always runs directly in the background without blocking the user behind a modal:
 * returns `false` while `synthState === 'synthesizing'` and `true` for `'ready'`, `'failed'`, or absent (`undefined`).
 * Mirrors `brief_dialog_visible` in `bend/projects.bend`.
 */
export function briefDialogVisible(synthState: 'synthesizing' | 'ready' | 'failed' | undefined): boolean {
  return synthState !== 'synthesizing';
}

/**
 * Whether an open `ProjectBriefDialog` should automatically close when the conversation's live
 * `briefSynthesis` transitions to absent (`undefined`) — e.g. because the user edited and re-asked a
 * question (`resend`), retried a reply (`retry`), or cancelled/discarded the synthesis in another tab.
 * Keeps the dialog open when it was opened without a prior synthesis (e.g. stale `#/c/<id>/brief`
 * `noDraftNotice`), while a synthesis is still present, or while the user is saving, discarding, or
 * manually editing. Mirrors `brief_dialog_should_close_on_clear` in `bend/projects.bend`.
 */
export function briefDialogShouldCloseOnClear(o: {
  hadSynthesis: boolean;
  hasSynthesis: boolean;
  saving: boolean;
  stopping: boolean;
  manualOverride: boolean;
}): boolean {
  return o.hadSynthesis && !o.hasSynthesis && !o.saving && !o.stopping && !o.manualOverride;
}

/** Where a sign-in expired notification opens: Settings -> Members, where CLI sign-ins live. */
export const authAlertUrl = () => '/#/settings/members';

/** One notification per CLI provider+account sign-in expiry: a newer alert replaces the one before. */
export const authAlertTag = (provider: string, account = '') => `relay-auth-${provider}${account ? `-${account}` : ''}`;

/** Where a global Ask-the-Lead completion/error notification opens: the right-hand Ask Lead side panel. */
export const workspaceAskUrl = () => '/#/ask-lead';

/** One notification for global Ask-the-Lead: a newer answer replaces the one before. */
export const workspaceAskTag = () => 'relay-workspace-ask';

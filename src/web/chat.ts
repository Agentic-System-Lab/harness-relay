import type {
  AgentConfig,
  AgentWorktree,
  ChatMessage,
  Conversation,
  ConversationBranch,
  ConversationSummary,
  MessagePart,
  HandoverPart,
  Mode,
  PlanEntry,
  ProgressStatus,
  Provider,
  ReviseTeamRequest,
  TeamPlan,
  TeamRevision,
  MessageChanges,
  HtmlWidgetPart,
  StepsPart,
  UiPart,
} from '../shared/types';
import { LEAD_SKILL_AGENT_ID, STEER_PROVIDERS, TEAM_WORKTREE } from '../shared/types';

import { ApiError } from './api';
import { limitsKey } from './memberLimits';
import type { ApplyState } from './components/ChangesCard';
import type { Team } from './components/TeamEditor';

/**
 * What to do after the conversation's event stream fails, given how fetching the conversation went
 * (`err` undefined: it is still there). Only a 404 means the conversation is gone. Anything else (the
 * server restarting, a proxy error page, no network) is retried: by the browser itself, unless it gave
 * up on the stream (it does when the response is an HTTP error), then by us.
 */
export function afterStreamError(err: unknown, browserGaveUp: boolean): 'stop' | 'reconnect' | 'wait' {
  if (err instanceof ApiError && err.status === 404) return 'stop';
  return browserGaveUp ? 'reconnect' : 'wait';
}

/** How far from the bottom of the messages still counts as at the bottom: fractions of a pixel from zoom. */
export const BOTTOM_SLACK = 4;

/**
 * How near the bottom scrolling down starts following again. While a reply streams, the browser stops a
 * scroll at the bottom as it was, and a line or two more has come in below by the time its event comes.
 */
export const FOLLOW_AGAIN = 80;

/** How a scrolled list stands: how far it is scrolled, and how far that is from its bottom. */
export interface ScrollSpot {
  top: number;
  distance: number;
}

type ScrollBox = { scrollTop: number; scrollHeight: number; clientHeight: number };

/** Where `scroll` stands now. */
export function scrollSpot(scroll: ScrollBox): ScrollSpot {
  return { top: scroll.scrollTop, distance: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight };
}

/**
 * Whether the messages keep following new output after they moved to `scroll` from `previous`.
 * Reaching the bottom starts following, and so does scrolling down to near it (`FOLLOW_AGAIN`). Scrolling
 * up stops it, however near the bottom it stops, so a reader a few lines up is never pulled down; but up
 * from the bottom by no more than counts as the bottom (`BOTTOM_SLACK`) is the browser's: the list, or the
 * room it has, changed by a fraction of a pixel, and before its event a line over the message box may have
 * come (still working) or more come in below. Anything else leaves it as it was: more came in below while
 * the list stayed (it still follows when it did), the reader scrolled down but not near the bottom, or the
 * browser moved the list down as much as content above it grew to keep the reader's place (scroll
 * anchoring: as far from the bottom as before).
 */
export function followsAfterScroll(following: boolean, previous: ScrollSpot, scroll: ScrollBox): boolean {
  const { top, distance } = scrollSpot(scroll);
  if (distance <= BOTTOM_SLACK) return true;
  const fromBottom = previous.distance <= BOTTOM_SLACK && previous.top - top <= BOTTOM_SLACK;
  if (top < previous.top && !fromBottom) return false;
  // Nearer the bottom than before, beyond a pixel of rounding: the reader scrolled down.
  if (previous.distance - distance > BOTTOM_SLACK && distance <= FOLLOW_AGAIN) return true;
  return following;
}

/**
 * Whether the button that takes the messages to their end shows (above the message box): while they do
 * not follow new output and there is more below than a fraction of a pixel, because the reader scrolled
 * up, or opened part of a message and more came in under it. While they follow, they are at the end, or
 * within `FOLLOW_AGAIN` of it after a scroll down, where new output takes them the rest of the way.
 */
export function showsToEnd(following: boolean, spot: ScrollSpot): boolean {
  return !following && spot.distance > BOTTOM_SLACK;
}

/**
 * Whether a turn's changes were made in the team's own worktrees (`TEAM_WORKTREE`), which every member
 * works in while another conversation changes the folder: their branch is the team's, which no
 * agent's can be (an agent's name has no `@`).
 */
export function isTeamResult(changes: readonly MessageChanges[] | undefined): boolean {
  return Boolean(changes?.some((c) => c.isolated && c.branch?.endsWith(`/${TEAM_WORKTREE}`)));
}

/**
 * Whose worktrees a reply's changes are in, as `Conversation.worktrees` keys them: the team's own for
 * a turn made there, else the agent's.
 */
export function resultOwner(m: ChatMessage): string | undefined {
  if (m.author.kind !== 'agent') return undefined;
  return isTeamResult(m.changes) ? TEAM_WORKTREE : m.author.agentId;
}

/**
 * Which results can be applied: each agent's latest worktree result (or the team's, in its own
 * worktrees: its latest reply made there, whoever wrote it), but only while it belongs to the owner's
 * current worktrees. After a result is applied or the chat is rewound, the worktrees are
 * recreated from new snapshots (`base`) under the same branch name; the first result made in one starts
 * from its base, so an agent with no result starting there has nothing in its current worktrees yet.
 * A result changes one or more repositories (one worktree of the agent's each): each must be current.
 * Applying applies all of the agent's worktrees; it is stale once any of them needs a reset. `rebased`: the owner
 * whose worktrees are brought up to date in place (a project's chat's team, whose worktree's base moves each time
 * it shares or the project's changes come in): its latest result is in its current worktrees until they need a reset.
 */
export function applyStates(
  messages: ChatMessage[],
  worktrees: Record<string, AgentWorktree[]>,
  rebased?: string,
): Map<string, ApplyState> {
  const latest = new Map<string, string>(); // owner (agent id, or the team's) → message id
  const current = new Set<string>(); // owners with a result made in their current worktrees
  for (const m of messages) {
    const sets = (m.changes ?? []).filter((c) => c.isolated);
    const owner = resultOwner(m);
    if (!owner || !sets.length || m.status === 'streaming') continue;
    const wts = worktrees[owner] ?? [];
    if (!wts.length) continue;
    latest.set(owner, m.id);
    if (owner === rebased || sets.every((c) => wts.some((w) => w.root === c.root && w.base === c.base))) current.add(owner);
  }
  const out = new Map<string, ApplyState>();
  for (const [owner, messageId] of latest) {
    if (current.has(owner)) out.set(messageId, worktrees[owner]!.some((w) => w.needsReset) ? 'stale' : 'available');
  }
  return out;
}

/**
 * The conversation a branch comes from, as the line after its copied messages names it: by its title
 * now, or once it has been deleted (`gone`) by the title it had when it was branched. Until the
 * conversation list has loaded (`list` undefined) it is taken to be there.
 */
export function branchSource(
  branch: ConversationBranch,
  list?: Pick<ConversationSummary, 'id' | 'title'>[],
): { title: string; gone: boolean } {
  const found = list?.find((c) => c.id === branch.fromId);
  if (found) return { title: found.title, gone: false };
  return { title: branch.fromTitle, gone: list !== undefined };
}

/** JSON with sorted keys: equal content gives equal text whatever the key order. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_key, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
}

export function sameTeam(a: Team, b: Team): boolean {
  return canonical(a) === canonical(b);
}

/** The members whose CLI cannot take a message into a running turn (steering, `STEER_PROVIDERS`). */
export function cannotSteer(agents: readonly AgentConfig[]): AgentConfig[] {
  return agents.filter((a) => !STEER_PROVIDERS.includes(a.provider));
}

/**
 * The names of the members a user message went into the running turn of (`ChatMessage.steered`), as the
 * team has them now ("@Alice, @Bob", or the lead member without "@"); a member who left since is left out.
 */
export function steeredNames(msg: Pick<ChatMessage, 'steered'>, agents: readonly AgentConfig[], leadName = 'Lead member'): string {
  return (msg.steered ?? [])
    .flatMap((id) => {
      if (id === LEAD_SKILL_AGENT_ID) return [leadName];
      const member = agents.find((a) => a.id === id);
      return member ? [`@${member.name}`] : [];
    })
    .join(', ');
}

/**
 * The switches the team drawer saves through requests of their own, at any time: lead review (read once
 * the team has answered) and steering (read as each message is sent).
 */
export const RUN_SWITCHES = ['leadReview', 'steer'] as const;
export type RunSwitch = (typeof RUN_SWITCHES)[number];

/**
 * The team drawer saves only its switches (`RUN_SWITCHES`), each through its own request: while the team
 * replies (when nothing else may be saved), and only when they are all the draft changes. Not while a
 * design waits for confirmation (`proposed`): saving there confirms the design, which the drawer's usual
 * save does. The switches to save, or none.
 */
export function savesSwitchesAlone(base: Team, draft: Team, running: boolean, proposed: boolean): RunSwitch[] {
  return running && !proposed ? onlySwitches(base, draft) : [];
}

/** The switches the draft changes (`RUN_SWITCHES`), when they are all it changes; else none. */
export function onlySwitches(base: Team, draft: Team): RunSwitch[] {
  const changed = RUN_SWITCHES.filter((k) => Boolean(base.settings[k]) !== Boolean(draft.settings[k]));
  if (!changed.length) return [];
  const without = (t: Team): Team => {
    const settings = { ...t.settings };
    for (const k of RUN_SWITCHES) delete settings[k];
    return { ...t, settings };
  };
  return sameTeam(without(base), without(draft)) ? changed : [];
}

/**
 * The team drawer edits a copy (`draft`) of the conversation's team as it was when the copy was made
 * (`base`). When the team changes underneath (the lead agent designed it, another tab saved it), an
 * untouched draft follows it ('refresh'); an edited one must not be saved over it ('conflict'), unless
 * the team now is what the draft says (e.g. the draft was just saved).
 */
/**
 * The team the team drawer edits: the lead agent's design while it waits for confirmation (`pending`,
 * see `pendingPlan`; saving settles the design with the team as edited), otherwise the conversation's team.
 */
export function teamToEdit(conv: Pick<Conversation, 'agents' | 'settings'>, pending?: TeamPlan): { team: Team; proposed: boolean } {
  if (pending?.agents?.length && pending.settings) {
    return { team: { agents: pending.agents, settings: { ...conv.settings, ...pending.settings } }, proposed: true };
  }
  return { team: { agents: conv.agents, settings: conv.settings }, proposed: false };
}

export function draftStatus(base: Team, draft: Team, current: Team): 'same' | 'refresh' | 'conflict' {
  if (sameTeam(base, current)) return 'same';
  return sameTeam(base, draft) || sameTeam(draft, current) ? 'refresh' : 'conflict';
}

/** What the lead agent changes in a team (team drawer): its members and how they take turns. */
export function teamTurns(team: Team): Pick<TeamRevision, 'agents' | 'settings'> {
  const { mode, rounds, maxHops } = team.settings;
  return { agents: team.agents, settings: { mode, rounds, maxHops } };
}

/** What the drawer sends the lead agent: the request, the members, how they take turns, and (for the lead to read) the permission and folders the drawer has, saved or not. */
export function reviseRequest(request: string, team: Team): ReviseTeamRequest {
  const { agents, settings } = teamTurns(team);
  const { permission, cwd, extraCwds } = team.settings;
  return { request, agents, settings: { ...settings, permission, cwd, ...(extraCwds?.length ? { extraCwds } : {}) } };
}

/**
 * The drawer's one button is Ask, then Stop while the lead agent works, then Ask again. Right after it
 * changes it is held (shown dimmed, clicks do nothing) for a moment, so a double-click does not ask and
 * then stop, and a click meant for Stop that lands just after the answer does not ask again.
 */
export const BUTTON_HOLD_MS = 600;

export function buttonHeld(changedAt: number | undefined, now: number): boolean {
  return changedAt !== undefined && now - changedAt < BUTTON_HOLD_MS;
}

/**
 * Where the focus goes once the lead agent answers: to the request box when it would otherwise be lost
 * (on the page, or on the button now disabled because the box was emptied); otherwise it stays.
 */
export function focusBoxAfterAnswer(focus: { onPage: boolean; onButton: boolean; buttonDisabled: boolean }): boolean {
  return focus.onPage || (focus.onButton && focus.buttonDisabled);
}

/** A member as it works: an empty model or effort is the default, and space around a role means nothing. */
function working(a: AgentConfig) {
  return { name: a.name, provider: a.provider, role: a.role.trim(), model: a.model || undefined, effort: a.effort || undefined };
}

/** What changed in a team, member by member (by id), then in how they take turns. */
export type TeamChange =
  | { kind: 'added'; name: string; provider: Provider }
  | { kind: 'removed'; name: string }
  | { kind: 'renamed'; from: string; name: string }
  | { kind: 'cli'; name: string; provider: Provider }
  | { kind: 'role'; name: string }
  | { kind: 'model'; name: string }
  | { kind: 'order' }
  | { kind: 'mode'; mode: Mode }
  | { kind: 'rounds'; rounds: number }
  | { kind: 'hops'; maxHops: number };

/**
 * What changed from `before` to `after`, as the user should check it: members added, removed,
 * renamed, moved to another CLI, with another role, model or effort; the speaking order; and the mode
 * and its rounds or hand-offs. Empty when the team works the same (an empty model and none are the
 * same, and so are roles that differ only in surrounding space).
 */
export function teamChanges(before: Team, after: Team): TeamChange[] {
  const out: TeamChange[] = [];
  const was = new Map(before.agents.map((a) => [a.id, a]));
  const now = new Set(after.agents.map((a) => a.id));
  for (const a of after.agents) {
    const b = was.get(a.id);
    if (!b) {
      out.push({ kind: 'added', name: a.name, provider: a.provider });
      continue;
    }
    const x = working(b);
    const y = working(a);
    if (x.name !== y.name) out.push({ kind: 'renamed', from: x.name, name: y.name });
    if (x.provider !== y.provider) out.push({ kind: 'cli', name: y.name, provider: y.provider });
    if (x.role !== y.role) out.push({ kind: 'role', name: y.name });
    if (x.model !== y.model || x.effort !== y.effort) out.push({ kind: 'model', name: y.name });
  }
  for (const b of before.agents) if (!now.has(b.id)) out.push({ kind: 'removed', name: b.name });
  const order = (team: Team, keep: (id: string) => boolean) =>
    team.agents
      .map((a) => a.id)
      .filter(keep)
      .join('\n');
  if (order(before, (id) => now.has(id)) !== order(after, (id) => was.has(id))) out.push({ kind: 'order' });
  const s = before.settings;
  const t = after.settings;
  if (s.mode !== t.mode) out.push({ kind: 'mode', mode: t.mode });
  if (t.mode === 'relay' ? s.maxHops !== t.maxHops : s.rounds !== t.rounds) {
    out.push(t.mode === 'relay' ? { kind: 'hops', maxHops: t.maxHops } : { kind: 'rounds', rounds: t.rounds });
  }
  return out;
}

/**
 * The drawer's team as the lead agent changed it: its members and how they take turns; everything else
 * (working directory, permission, approvals, auto team) stays as it was in the drawer, and so does each
 * member the lead left as it works (as the drawer had it, not as the server spells it).
 */
export function revisedTeam(draft: Team, revision: Pick<TeamRevision, 'agents' | 'settings'>): Team {
  const was = new Map(draft.agents.map((a) => [a.id, a]));
  const agents = revision.agents.map((a) => {
    const b = was.get(a.id);
    return b &&
      JSON.stringify(working(a)) === JSON.stringify(working(b)) &&
      canonical(a.tools ?? {}) === canonical(b.tools ?? {}) &&
      canonical(limitsKey(a)) === canonical(limitsKey(b))
      ? b
      : a;
  });
  return { agents, settings: { ...draft.settings, ...revision.settings } };
}

/**
 * What the drawer does with the lead agent's answer. `sent`: the drawer's team when it asked; `now`:
 * its team now; `blocked`: the drawer cannot save its team (the team changed underneath, see
 * `draftStatus`). Stale when the drawer's team is no longer the one the lead changed, or could not be
 * saved anyway; unchanged when the lead's team works the same; otherwise the team to show, and what
 * changed in it.
 */
export type RevisionOutcome = { kind: 'stale' } | { kind: 'unchanged' } | { kind: 'changed'; team: Team; changes: TeamChange[] };

export function revisionOutcome(o: {
  sent: Team;
  now: Team;
  blocked: boolean;
  revision: Pick<TeamRevision, 'agents' | 'settings'>;
}): RevisionOutcome {
  if (o.blocked || !sameTeam(o.now, o.sent)) return { kind: 'stale' };
  const team = revisedTeam(o.sent, o.revision);
  const changes = teamChanges(o.sent, team);
  return changes.length ? { kind: 'changed', team, changes } : { kind: 'unchanged' };
}

/** A phone or tablet: touch is the main input and nothing hovers (like `@media (hover: none)` in styles.css). */
export function isTouchScreen(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
}

/**
 * Whether a keyboard event is part of an IME composition (such as Zhuyin/Pinyin candidate selection).
 * Safari fires `compositionend` before the confirming `keydown`, reporting `keyCode === 229` with
 * `isComposing === false`, so both must be checked.
 */
export function isImeComposing(key: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return Boolean(key.isComposing || key.nativeEvent?.isComposing || key.keyCode === 229 || key.nativeEvent?.keyCode === 229);
}

/**
 * Whether a key press in a message box sends what was typed. Enter sends; Shift+Enter starts a new line.
 * On a touch screen Enter starts a new line, since an on-screen keyboard has no Shift+Enter, and the send
 * button sends; ⌘/Ctrl+Enter from a hardware keyboard still sends. IME composition keys never send.
 */
export function enterSends(
  key: {
    key: string;
    shiftKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
  touch: boolean,
): boolean {
  if (isImeComposing(key)) return false;
  if (key.key !== 'Enter' || key.shiftKey) return false;
  return !touch || key.metaKey || key.ctrlKey;
}

export type ToolPart = Extract<MessagePart, { type: 'tool' }>;
export type ApprovalPart = Extract<MessagePart, { type: 'approval' }>;

/** How a resolved approval part ended, across every file permission mode (read-only, edit, Approve for me, full). */
export type ApprovalOutcome = 'allowed' | 'allowedAlways' | 'allowedAuto' | 'reviewApproved' | 'denied' | 'withdrawn' | 'expired';

/** Effective status of an approval part: a pending request on a finished turn is expired. */
export function effectiveApprovalStatus(part: ApprovalPart, live = true): ApprovalPart['status'] {
  return part.status === 'pending' && !live ? 'expired' : part.status;
}

/** Whether an approval part still waits for a decision (the user or the lead member). Mirrors `approval_is_pending` in bend/focus.bend. */
export function isApprovalPending(part: ApprovalPart, live = true): boolean {
  return effectiveApprovalStatus(part, live) === 'pending';
}

/** Resolved outcome of an approval part, or `'pending'` while it still waits. Mirrors `approval_outcome_notable` in bend/focus.bend. */
export function approvalOutcome(part: ApprovalPart, live = true): ApprovalOutcome | 'pending' {
  const status = effectiveApprovalStatus(part, live);
  if (status === 'pending') return 'pending';
  if (status === 'allowed') {
    if (part.auto) return 'allowedAuto';
    if (part.review?.status === 'approved') return 'reviewApproved';
    if (part.always) return 'allowedAlways';
    return 'allowed';
  }
  return status;
}

/** Whether any resolved approval in `parts` was declined, withdrawn or expired (stayed notable in focus reading). */
export function approvalNeedsAttention(parts: readonly ApprovalPart[], live = true): boolean {
  return parts.some((p) => {
    const o = approvalOutcome(p, live);
    return o === 'denied' || o === 'withdrawn' || o === 'expired';
  });
}

/** One deduplicated row in a resolved approvals group: identical action and outcome collapsed with `count`. */
export interface GroupedApproval {
  part: ApprovalPart;
  outcome: ApprovalOutcome;
  count: number;
}

/** Deduplication key for resolved approvals: every field shown on a resolved line. */
function approvalDedupeKey(part: ApprovalPart, outcome: ApprovalOutcome): string {
  const why = outcome === 'reviewApproved' && part.review?.reason ? part.review.reason : '';
  return JSON.stringify([
    part.kind,
    part.kind === 'other' ? (part.tool ?? '') : '',
    part.detail ?? '',
    outcome,
    why,
    part.note ?? '',
    part.grantedFolder ?? '',
  ]);
}

/** Deduplicate identical resolved approvals in a stretch, preserving first-appearance order. */
export function dedupeApprovals(parts: readonly ApprovalPart[], live = true): GroupedApproval[] {
  const out: GroupedApproval[] = [];
  const byKey = new Map<string, GroupedApproval>();
  for (const part of parts) {
    const outcome = approvalOutcome(part, live);
    if (outcome === 'pending') continue;
    const key = approvalDedupeKey(part, outcome);
    const existing = byKey.get(key);
    if (existing) {
      existing.count++;
    } else {
      const entry: GroupedApproval = { part, outcome, count: 1 };
      byKey.set(key, entry);
      out.push(entry);
    }
  }
  return out;
}

/** Counts of resolved approvals in a stretch, broken down by permission/approval source and outcome. */
export interface ApprovalSummary {
  total: number;
  allowed: number;
  manual: number;
  auto: number;
  review: number;
  denied: number;
  withdrawn: number;
  expired: number;
}

/** Count resolved approvals by outcome for the collapsed summary row. */
export function summarizeApprovals(parts: readonly ApprovalPart[], live = true): ApprovalSummary {
  const s: ApprovalSummary = { total: 0, allowed: 0, manual: 0, auto: 0, review: 0, denied: 0, withdrawn: 0, expired: 0 };
  for (const part of parts) {
    const outcome = approvalOutcome(part, live);
    if (outcome === 'pending') continue;
    s.total++;
    if (outcome === 'allowed' || outcome === 'allowedAlways') {
      s.allowed++;
      s.manual++;
    } else if (outcome === 'allowedAuto') {
      s.allowed++;
      s.auto++;
    } else if (outcome === 'reviewApproved') {
      s.allowed++;
      s.review++;
    } else if (outcome === 'denied') {
      s.denied++;
    } else if (outcome === 'withdrawn') {
      s.withdrawn++;
    } else {
      s.expired++;
    }
  }
  return s;
}

/**
 * How a resolved approvals stretch renders: none when empty, a single inline line (with `×N` when
 * repeated) when every resolved approval deduplicates to one entry, or a collapsible summary row when
 * two or more distinct entries occurred. Mirrors `approval_display_mode` in bend/focus.bend.
 */
export type ApprovalDisplayMode = 'empty' | 'inline' | 'group';

export function approvalDisplayMode(uniqueEntries: number): ApprovalDisplayMode {
  if (uniqueEntries <= 0) return 'empty';
  return uniqueEntries === 1 ? 'inline' : 'group';
}

/**
 * One step of an agent's work between its words: a tool call, or a stretch of its reasoning. A call
 * that started a subagent holds the subagent's own calls (`steps`: those whose `parentId` is its id),
 * which are never steps of the block themselves.
 */
export type ActivityItem = ToolItem | { kind: 'thinking'; text: string; key: number };
export type ToolItem = { kind: 'tool'; part: ToolPart; key: number; steps?: ActivityItem[] };

/**
 * How an agent's message is drawn, in order. Tool calls and thinking that follow each other, with no reply
 * text between them, make one `activity` block: a single row that opens to show every step. Resolved
 * approvals in the same stretch coalesce into one `approvals` block without splitting `activity`, while a
 * pending approval stays its own interactive `approval` card.
 */
export type Segment =
  | { kind: 'text'; text: string; key: number }
  | { kind: 'activity'; items: ActivityItem[]; key: number; last: boolean }
  | { kind: 'todo'; entries: PlanEntry[]; key: number }
  /** A pending approval card waiting on the user or being reviewed by the lead member. */
  | { kind: 'approval'; part: ApprovalPart; key: number }
  /** One or more resolved approvals from the same work stretch, deduplicated and grouped. */
  | { kind: 'approvals'; parts: ApprovalPart[]; key: number }
  | { kind: 'progress'; status: ProgressStatus; text: string; key: number }
  | { kind: 'outbox'; part: OutboxPart; key: number }
  /** The agent handed the chat's browser to the user (`browser_hand_over`). */
  | { kind: 'handover'; part: HandoverPart; key: number }
  /** What the reply saved to long-term memory. */
  | { kind: 'memory'; part: MemoryPart; key: number }
  /** Long-term memory notes injected into this turn's prompt (collapsible disclosure). */
  | { kind: 'memory-recalled'; part: MemoryRecalledPart; key: number }
  /** What the reply did in its task group (messages to other threads, cards, its thread's purpose). */
  | { kind: 'task'; part: TaskPart; key: number }
  /** A schedule the reply proposed, for the user to create or dismiss. */
  | { kind: 'schedule'; part: SchedulePart; key: number }
  /** What Harness Relay noted about the turn (an MCP server left out of it), not the agent's words. */
  | { kind: 'notice'; text: string; key: number }
  /** The secrets the reply asks the user for. */
  | { kind: 'secrets'; part: Extract<MessagePart, { type: 'secrets' }>; key: number }
  /** A fixed command the reply proposes. */
  | { kind: 'command'; part: Extract<MessagePart, { type: 'command' }>; key: number }
  | { kind: 'command-changed'; part: Extract<MessagePart, { type: 'command-changed' }>; key: number }
  /** Steps the reply asks the user to take outside Harness Relay. */
  | { kind: 'steps'; part: StepsPart; key: number }
  /** A command the reply asks the user to run themselves. */
  | { kind: 'interactive'; part: Extract<MessagePart, { type: 'interactive' }>; key: number }
  /** A background job the turn started (`job_start`). */
  | { kind: 'job'; part: Extract<MessagePart, { type: 'job' }>; key: number }
  /** Declarative native UI card (`relay-ui`). */
  | { kind: 'ui'; part: UiPart; key: number }
  /** Sandboxed HTML interactive canvas (`relay-html` or local `.html`). */
  | { kind: 'html-widget'; part: HtmlWidgetPart; key: number }
  /** Recommendation to switch to another member when this reply hit a model policy limit. */
  | { kind: 'member-handoff'; part: MemberHandoffPart; key: number };

export type OutboxPart = Extract<MessagePart, { type: 'outbox' }>;
export type MemoryPart = Extract<MessagePart, { type: 'memory' }>;
export type MemoryRecalledPart = Extract<MessagePart, { type: 'memory-recalled' }>;
export type TaskPart = Extract<MessagePart, { type: 'task' }>;
export type SchedulePart = Extract<MessagePart, { type: 'schedule' }>;
export type MemberHandoffPart = Extract<MessagePart, { type: 'member-handoff' }>;

/**
 * Text that comes into the message box (`Composer`'s `restore`): ahead of what is typed there. A
 * withdrawn message always comes back; a lead review's next step (`once`) not when the box has it
 * already, so asking twice does not send it twice.
 */
export function restoredText(current: string, restore: { text: string; once?: boolean }): string {
  if (restore.once && current.includes(restore.text)) return current;
  return current.trim() ? `${restore.text}\n${current}` : restore.text;
}

/**
 * A message's parts as segments. Blank text and thinking are left out, so they don't split a run of
 * activity. Resolved approvals coalesce alongside activity in the same work stretch without splitting it,
 * while pending approvals (`live` streaming) stay standalone interactive cards. Keys are the index of the
 * segment's first part, so a block keeps its key (and stays open or closed) while more steps stream into
 * it. `last` marks an activity block in the message's final work stretch.
 */
export function segments(parts: MessagePart[], live = true): Segment[] {
  const out: Segment[] = [];
  let runActivity: Extract<Segment, { kind: 'activity' }> | undefined;
  let runApprovals: Extract<Segment, { kind: 'approvals' }> | undefined;
  const pushOther = (seg: Segment) => {
    runActivity = undefined;
    runApprovals = undefined;
    out.push(seg);
  };
  const step = (item: ActivityItem) => {
    if (runActivity) runActivity.items.push(item);
    else {
      runActivity = { kind: 'activity', items: [item], key: item.key, last: false };
      out.push(runActivity);
    }
  };
  const resolvedApproval = (part: ApprovalPart, key: number) => {
    if (runApprovals) runApprovals.parts.push(part);
    else {
      runApprovals = { kind: 'approvals', parts: [part], key };
      out.push(runApprovals);
    }
  };
  /** Every call so far, by id: a subagent's call goes into the one that started it, wherever that is. */
  const calls = new Map<string, ToolItem>();
  parts.forEach((p, i) => {
    switch (p.type) {
      case 'text':
        if (p.text.trim()) pushOther({ kind: 'text', text: p.text, key: i });
        break;
      case 'thinking':
        if (p.text.trim()) step({ kind: 'thinking', text: p.text, key: i });
        break;
      case 'tool': {
        const item: ToolItem = { kind: 'tool', part: p, key: i };
        // A call whose parent is not (or not yet) in the message stands on its own.
        const parent = p.parentId ? calls.get(p.parentId) : undefined;
        if (parent) (parent.steps ??= []).push(item);
        else step(item);
        if (!calls.has(p.id)) calls.set(p.id, item);
        break;
      }
      case 'plan':
        if (p.entries.length) pushOther({ kind: 'todo', entries: p.entries, key: i });
        break;
      case 'approval':
        if (isApprovalPending(p, live)) pushOther({ kind: 'approval', part: p, key: i });
        else resolvedApproval(p, i);
        break;
      case 'progress':
        pushOther({ kind: 'progress', status: p.status, text: p.text, key: i });
        break;
      case 'outbox':
        pushOther({ kind: 'outbox', part: p, key: i });
        break;
      case 'handover':
        pushOther({ kind: 'handover', part: p, key: i });
        break;
      case 'memory':
        if (p.notes.length) pushOther({ kind: 'memory', part: p, key: i });
        break;
      case 'memory-recalled':
        if (p.notes.length) pushOther({ kind: 'memory-recalled', part: p, key: i });
        break;
      case 'task':
        if (p.actions.length) pushOther({ kind: 'task', part: p, key: i });
        break;
      case 'schedule':
        // A part a server kept that this one could not read again has no message: nothing to create.
        if (p.proposal.text) pushOther({ kind: 'schedule', part: p, key: i });
        break;
      case 'notice':
        pushOther({ kind: 'notice', text: p.text, key: i });
        break;
      case 'secrets':
        if (p.asks.length) pushOther({ kind: 'secrets', part: p, key: i });
        break;
      case 'command':
        pushOther({ kind: 'command', part: p, key: i });
        break;
      case 'command-changed':
        if (p.commandId) pushOther({ kind: 'command-changed', part: p, key: i });
        break;
      case 'steps':
        if (p.items.length) pushOther({ kind: 'steps', part: p, key: i });
        break;
      case 'interactive':
        pushOther({ kind: 'interactive', part: p, key: i });
        break;
      case 'job':
        if (p.id) pushOther({ kind: 'job', part: p, key: i });
        break;
      case 'ui':
        if (p.spec?.components?.length) pushOther({ kind: 'ui', part: p, key: i });
        break;
      case 'html-widget':
        if (p.html || p.file) pushOther({ kind: 'html-widget', part: p, key: i });
        break;
      case 'member-handoff':
        if (p.options.length || p.status !== 'pending') pushOther({ kind: 'member-handoff', part: p, key: i });
        break;
    }
  });
  if (runActivity) runActivity.last = true;
  return out;
}

/**
 * What a reply shows of its segments: all of them, or for a reply whose agent passed only Harness
 * Relay's own notes (an MCP server left out of the turn), what it saved to long-term memory and a
 * schedule it proposed, which stay shown with the pass. `typing`: the
 * agent has shown nothing yet while it streams (a note is not its words).
 */
export function shownSegments(segs: Segment[], passed: boolean, live: boolean): { shown: Segment[]; typing: boolean } {
  return {
    shown: passed
      ? segs.filter(
          (s) =>
            s.kind === 'notice' ||
            s.kind === 'memory' ||
            s.kind === 'task' ||
            s.kind === 'schedule' ||
            s.kind === 'job' ||
            s.kind === 'member-handoff',
        )
      : segs,
    typing: live && segs.every((s) => s.kind === 'notice' || s.kind === 'memory-recalled'),
  };
}

/**
 * How many tool calls, stretches of thinking and failed calls an activity block (or a subagent) holds:
 * its own steps, a subagent counting as one, its own calls counted in its row.
 */
export function activityCounts(items: ActivityItem[]): { actions: number; thoughts: number; failed: number } {
  let actions = 0;
  let failed = 0;
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    actions++;
    if (item.part.status === 'error') failed++;
  }
  return { actions, thoughts: items.length - actions, failed };
}

/** Whether a step is a call that started a subagent: the CLI named the subagent, or it made calls of its own. */
export function isSubagent(item: ActivityItem): boolean {
  return item.kind === 'tool' && (Boolean(item.part.agent) || Boolean(item.steps?.length));
}

/** What a subagent's row calls it: its name (`Explore`) when the CLI gave one, else the call's. */
export function subagentName(part: ToolPart): string {
  return part.agent ?? part.name;
}

/** Whether a call is still at work: running itself, or a subagent with a call of its own still running. */
function atWork(item: ActivityItem): item is ToolItem {
  return item.kind === 'tool' && (item.part.status === 'running' || Boolean(item.steps?.some(atWork)));
}

/**
 * The step a live activity block is on, for its folded row: the first call still at work and, inside a
 * subagent, the latest of its own calls still at work, one subagent within another (`agents`: their
 * names, outermost first). `part` is that call; for a subagent between calls (thinking), the subagent's
 * own call, with `agents` naming the subagents around it only.
 */
export function runningStep(items: ActivityItem[]): { agents: string[]; part: ToolPart } | undefined {
  let item = items.find(atWork);
  if (!item) return undefined;
  const agents: string[] = [];
  for (;;) {
    const inner: ToolItem | undefined = item.steps?.filter(atWork).pop();
    if (!inner) return { agents, part: item.part };
    agents.push(subagentName(item.part));
    item = inner;
  }
}

/**
 * Whether a tool row's detail is a file or folder path, which loses its start rather than its file
 * name when it does not fit. The server cuts a long path at its start ("…/dir/file.ts"), and any
 * other detail at its end ("npm run …"), so either says which it is. Otherwise a path is one word with a slash in it (a
 * backslash only where a Windows path has one, so a regex's `\(` is not a path), with none of the
 * characters commands, globs and patterns use, and not a URL (those keep their site). A path with
 * a space in it, unless the server cut it, is cut at the end like any other detail.
 */
export function isPathDetail(detail: string): boolean {
  // Only clipPath() puts an ellipsis first ("…/dir/file.ts", or "…name.ts" for a huge file name).
  if (detail.startsWith('…')) return !detail.endsWith('…');
  if (detail.endsWith('…') || /\s/.test(detail) || detail.includes('://') || /[|*;$"'<>=]/.test(detail)) return false;
  return detail.includes('/') || /^(?:[A-Za-z]:\\|\\\\|\.{1,2}\\|~\\)/.test(detail);
}

/** Past this many characters, an answered request's command is folded. */
export const FOLD_DETAIL_CHARS = 160;

/**
 * What an answered request shows of a long command until it is opened: its first line, and how many
 * lines come after it. None for a command short enough to show as it is (at most `FOLD_DETAIL_CHARS`
 * characters, on one line or a few short ones).
 */
export function foldedDetail(detail: string): { head: string; more: number } | undefined {
  const text = detail.trim();
  if (text.length <= FOLD_DETAIL_CHARS) return undefined;
  const lines = text.split('\n');
  return { head: lines[0].trim(), more: lines.length - 1 };
}

/** A line of thinking as a one-line preview: bold and heading marks taken out. */
function plainLine(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
}

/** The first line of a stretch of thinking (usually its heading), to name it in the open list. */
export function thoughtTitle(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return plainLine(line);
}

/** The latest line of thinking, shown while it streams so you can follow along without opening it. */
export function thoughtTail(text: string): string {
  const line =
    text
      .split('\n')
      .filter((l) => l.trim())
      .pop() ?? '';
  return plainLine(line);
}

/**
 * A system note's text in pieces: its words, and the output it fences (a fixed command's run, its
 * secrets masked: a line of three or more backticks, the output, the same line again), which the
 * chat shows as a block rather than as backticks in a line. A fence never closed stays words.
 */
export function notePieces(text: string): { kind: 'text' | 'code'; text: string }[] {
  const out: { kind: 'text' | 'code'; text: string }[] = [];
  const lines = text.split('\n');
  let words: string[] = [];
  const flush = () => {
    const t = words.join('\n').trim();
    if (t) out.push({ kind: 'text', text: t });
    words = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const mark = /^(`{3,})$/.exec(lines[i]!)?.[1];
    const close = mark ? lines.indexOf(mark, i + 1) : -1;
    if (!mark || close < 0) {
      words.push(lines[i]!);
      continue;
    }
    flush();
    out.push({ kind: 'code', text: lines.slice(i + 1, close).join('\n') });
    i = close;
  }
  flush();
  return out;
}

/**
 * The fixed commands the chat's cards saved, as a key: it changes when a card saves (or replaces) one, so
 * that a proposed schedule naming a command reads the folder's saved commands again.
 */
export function savedCommandsKey(messages: readonly { parts: readonly MessagePart[] }[]): string {
  const saved: string[] = [];
  for (const m of messages)
    for (const p of m.parts) if (p.type === 'command' && p.status === 'saved') saved.push(`${p.commandId ?? ''}:${p.proposal.name}`);
  return saved.join('|');
}

/** A card that waits for the user's decision: where it is on the page (an element id), and whose. */
export interface WaitingDecision {
  anchor: string;
  agent: string;
  /** Whose: the lead member's own turn (named without @). */
  lead?: boolean;
  /** The browser handed over to the user (`browser_hand_over`), not a question to answer. */
  handover: boolean;
}

/** `{ lead: true }` for the lead member's own turn (a built-in skill's), else nothing. */
const leadOf = (m: ChatMessage): { lead?: true } =>
  m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID ? { lead: true } : {};

/**
 * The cards waiting for the user's decision, approvals first: approval requests and browser hand-overs
 * of turns still running (but those the lead agent still reviews: they wait for nobody yet), then what
 * an agent asked to send or write (the outbox), which waits after its turn ends too.
 */
export function waitingDecisions(messages: ChatMessage[]): WaitingDecision[] {
  const live = messages.flatMap((m) =>
    m.status === 'streaming'
      ? m.parts.flatMap((p) =>
          p.type === 'approval' && p.status === 'pending' && p.review?.status !== 'reviewing'
            ? [{ anchor: `approval-${p.id}`, agent: m.agentName ?? 'agent', handover: false, ...leadOf(m) }]
            : p.type === 'handover' && p.status === 'pending'
              ? [{ anchor: `handover-${p.id}`, agent: m.agentName ?? 'agent', handover: true, ...leadOf(m) }]
              : [],
        )
      : [],
  );
  const outbox = messages.flatMap((m) =>
    m.parts.flatMap((p) =>
      p.type === 'outbox' && p.status === 'pending'
        ? [{ anchor: `outbox-${p.id}`, agent: m.agentName ?? 'agent', handover: false, ...leadOf(m) }]
        : [],
    ),
  );
  return [...live, ...outbox];
}

/**
 * Who answered a team design's question (the replies after the design at `index`, until the next
 * question), in order, and whether one of them still answers: a design used at once folds into a line
 * saying so once its team answers.
 */
export function answeredAfter(messages: ChatMessage[], index: number): { names: string[]; live: boolean } {
  const names: string[] = [];
  let live = false;
  for (const m of messages.slice(index + 1)) {
    if (m.author.kind === 'user') break;
    if (m.author.kind !== 'agent') continue;
    const name = m.agentName ?? 'agent';
    if (!names.includes(name)) names.push(name);
    if (m.status === 'streaming') live = true;
  }
  return { names, live };
}

/** Where a member stands in the question the team answers now (the status row above the message box). */
export type MemberState = 'wait' | 'work' | 'done' | 'error' | 'stopped' | 'interrupted';

/**
 * Each member's state in the current question while the team works: working when it speaks now, done or
 * failed by its latest reply since the user last wrote, else waiting for its turn.
 */
export function memberStates(
  messages: ChatMessage[],
  agents: AgentConfig[],
  active: string[],
  lead?: { provider: Provider; name?: string },
): { agent: AgentConfig; state: MemberState; messageId?: string }[] {
  const since = messages.findLastIndex((m) => m.author.kind === 'user');
  const latest = new Map<string, ChatMessage>();
  for (const m of messages.slice(since + 1)) if (m.author.kind === 'agent') latest.set(m.author.agentId, m);
  const leadMsg = latest.get(LEAD_SKILL_AGENT_ID);
  const hasLead = active.includes(LEAD_SKILL_AGENT_ID) || Boolean(leadMsg);
  const list = hasLead
    ? [
        {
          id: LEAD_SKILL_AGENT_ID,
          name: leadMsg?.agentName ?? lead?.name ?? 'Lead member',
          provider: leadMsg?.provider ?? lead?.provider ?? 'claude',
          role: '',
        },
        ...agents,
      ]
    : agents;
  return list.map((agent) => {
    if (active.includes(agent.id)) return { agent, state: 'work' };
    const last = latest.get(agent.id);
    if (!last) return { agent, state: 'wait' };
    if (last.status === 'streaming') return { agent, state: 'work' };
    // Stopped (the user's Stop), or cut off by Harness Relay stopping: neither done nor failed.
    const state: MemberState =
      last.status === 'error' ? 'error' : last.status === 'aborted' ? (last.interrupted ? 'interrupted' : 'stopped') : 'done';
    return { agent, state, messageId: last.id };
  });
}

/**
 * The status row after the run: only while a member of the last round failed (with Retry beside it), and
 * then only the members who answered.
 */
export function failedRound(states: { state: MemberState }[]): boolean {
  return states.some((s) => s.state === 'error');
}

/**
 * The member the status row, on one line, brings to its start: the first who works now, else once the run is
 * over the first who failed, whose Retry is what is left to do. -1 for none (between two turns, even after a
 * member failed): the row stays where it is.
 */
export function statusLead(states: readonly { state: MemberState }[], running: boolean): number {
  const working = states.findIndex((s) => s.state === 'work');
  return working >= 0 || running ? working : states.findIndex((s) => s.state === 'error');
}

/**
 * Where the status row scrolls to show its lead member first, in pixels of the row's content: `left` where
 * that member starts, `end` where the last member ends, `width` how much of the row shows, `inset` the faded
 * edge kept before the member, where a little of the one before it shows. A row that fits does not scroll.
 * `tail` is the room after the last member that lets the last ones come first too, as far as the others do.
 */
export function statusScroll(o: { left: number; end: number; width: number; inset: number }): { scroll: number; tail: number } {
  if (o.end <= o.width) return { scroll: 0, tail: 0 };
  const scroll = Math.max(0, o.left - o.inset);
  return { scroll, tail: Math.max(0, scroll + o.width - o.end) };
}

/**
 * The room after the status row's last member: what its lead needs to come first (`need`, from
 * `statusScroll()`), and enough to keep the row where it is now (`at`) within reach. Members' widths change
 * as their states do, and with less room the browser would move the row at once, by itself: before a glide
 * from there, or under a user's finger. A row at its start needs none however its members change.
 */
export function statusTail(need: number, at: number, width: number, end: number): number {
  return Math.max(need, at > 0 ? at + width - end : 0, 0);
}

/**
 * How the status row moves when what it shows changes: to a new member at work it glides (at once the first
 * time it shows one, and for reduced motion); the same member, as widths change, it keeps first, at once or
 * gliding on while it is still on its way there, unless the user scrolled the row since it was brought there
 * (a wheel, a finger, a key): then it stays. With no member to bring first (between two turns) it stays.
 */
export function statusMove(o: {
  lead: string | undefined;
  placed: string | undefined;
  scrolled: boolean;
  gliding: boolean;
  reducedMotion: boolean;
}): 'smooth' | 'instant' | 'keep' {
  if (o.lead === undefined) return 'keep';
  if (o.lead !== o.placed) return o.placed === undefined || o.reducedMotion ? 'instant' : 'smooth';
  if (o.scrolled) return 'keep';
  return o.gliding && !o.reducedMotion ? 'smooth' : 'instant';
}

/**
 * Where the status row steps at once before it scrolls to `left`, or undefined when it need not. Chromium
 * drops a scroll to where the page last saw the row (`seen`), smooth or not, and with it stops the glide the
 * row is already making (towards `glide`) wherever that has got to: a run that ends just as its last member
 * starts work brings the row back to the first that failed before the page has seen it move, and the row
 * stayed a few pixels on its way. A pixel aside, towards that glide where the row has room (`max`, the
 * farthest it scrolls), the scroll to `left` is one the browser makes. A row the page has seen at the end of
 * its glide is there.
 */
export function statusAside(o: { left: number; seen: number; glide: number | undefined; max: number }): number | undefined {
  if (o.glide === undefined || Math.abs(o.seen - o.left) >= 1 || Math.abs(o.glide - o.left) < 1) return undefined;
  const toward = o.glide > o.left ? 1 : -1;
  for (const step of [toward, -toward]) {
    const aside = o.left + step;
    if (aside >= 0 && aside <= o.max) return aside;
  }
  return undefined;
}

/**
 * Which edges of the status row hide members, and fade: `start` while it is scrolled from its start, `end`
 * while members go on past its right edge (`end` is where the last one ends, not the room after it).
 */
export function statusEdges(o: { scroll: number; width: number; end: number }): ('start' | 'end')[] {
  const edges: ('start' | 'end')[] = [];
  if (o.scroll > 1) edges.push('start');
  if (o.scroll + o.width < o.end - 1) edges.push('end');
  return edges;
}

/**
 * A sentence about some names (`(names) => string`, as the locales write them) split around them: the words
 * before and after the names, so that a line can let only the names give way (the folded team design).
 */
export function aroundNames(sentence: (names: string) => string): [before: string, after: string] {
  const [before = '', after = ''] = sentence('\u0000').split('\u0000');
  return [before, after];
}

/**
 * Whether the chat header's top-right `⋯` menu can invoke Delete conversation.
 * Uniform across every conversation kind (regular chat, project task, discovery chat, automation chat,
 * and meeting notes chat): enabled whenever a loaded conversation and delete handler exist and no delete
 * request is already in flight. Mirrors `chat_menu_can_delete` in `bend/features.bend`.
 */
export function canDeleteFromChatMenu(o: { hasConversation: boolean; hasHandler: boolean; deleting: boolean }): boolean {
  return o.hasConversation && o.hasHandler && !o.deleting;
}

/**
 * Which confirmation message to show before deleting a conversation (shared by the sidebar row menu and
 * the chat header's top-right `⋯` menu): `'branched'` when child conversations branch from it so the user
 * knows they are kept, else `'plain'`. Mirrors `chat_delete_confirm_kind` in `bend/features.bend`.
 */
export function chatDeleteConfirmKind(branchDescendants: number): 'plain' | 'branched' {
  return branchDescendants > 0 ? 'branched' : 'plain';
}

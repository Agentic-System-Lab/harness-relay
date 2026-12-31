import { isDefaultEnabledRelayGroup } from '../shared/apps';
import type { RecommendedToolView } from '../shared/types';

// The guided tour: a checklist of short topics (components/Onboarding.tsx), each checked once read.
// Before the checklist, a browser kept only the last tour version it finished or skipped, in DONE_KEY
// (pre-versioned tours stored '1'): every topic up to that version counts as read.
const DONE_KEY = 'relay:onboarded';
/** The topics read, each at the revision it was read in, and the version a "Not now" answered. */
const GUIDE_KEY = 'relay:guide';
/** Set when the user explicitly collapses Recommended scenario kits in Settings → Tools. */
export const KITS_COLLAPSED_KEY = 'relay:kits-collapsed';
/** Set when the user dismisses the scenario tool-kit shortcut in New chat / automation / project. */
export const KITS_PROMPT_DISMISSED_KEY = 'relay:kits-prompt-dismissed';
export const TOUR_VERSION = 101;

/** Ordered like tour.steps in both locales. Topics added after the checklist also record when they first appeared. */
export const TOUR_STEPS = [
  { id: 'welcome', revision: 91 }, // cloud AI members named with their backing companies (Anthropic Claude Code, OpenAI Codex, GitHub Copilot)
  { id: 'agents', revision: 95 }, // signing in, pausing/resuming members without signing out or deleting, member character avatars & clickable role profiles, the open agents' model connections (incl. one-click local Ollama install & quick-connect) and isolated read-only dry-run connection tests, custom ACP harnesses with automated compatibility checks, per-task lead model routing (auto-populated member model dropdown), simplified long-term memory (FTS5/optional local vector recall, retention & dry-run tidy), suggestions and agent config, Settings' search
  { id: 'apps', revision: 94 }, // built-in Browser ready for all members by default (scroll, dropdowns, keys, Shadow DOM/iframes/contenteditable, opt-in local Chromium browser MCP), proactive in-chat tool capability discovery & user-confirmed enable/setup cards (`relay_capabilities`, `relay_request_tool`), zero-OAuth quick-connect for Gmail, Calendar, Drive & Outlook (Claude/Codex hosted connectors, Gmail App Password, read-only .ics feeds, Outlook Graph device sign-in, local gwscli, Google Personal Mode + JSON import), recommended scenario kits, on-demand tool scoping, Auto Team tool suggestions, common apps and the tool library (for built-in and custom ACP CLIs)
  { id: 'mindset', revision: 100, introduced: 100 }, // AI collaboration coaching & 4-stage mindset progression (delegate → orchestrate → trust → compound), workflow playbooks, Lead Brief Coach, just-in-time nudges, Ask Lead coaching review, plain-language guardrails
  { id: 'chat', revision: 98 }, // examples, meeting notes (live recording or transcript file upload), More settings, per-member read-only cap in Team settings, attachments, local/cloud voice input
  { id: 'team', revision: 87 }, // replies as they come, Search modal quick-switch, Ask the Lead Member (read-only text/voice Q&A with audio playback & routing), pin chats/groups/projects & drag-reorder sidebar items, auto-read, the Files panel, background jobs (their row)
  { id: 'replies', revision: 97, introduced: 47 }, // technical explanation depth (plain/balanced/technical), one-click plain-language explain on selections & replies, one-click "Let the team decide" on questions & relay-ui decision cards, collapsible recalled-memory disclosure & memory cards, voice output (listen to replies, round digests & spoken briefings, distinct member voices), interactive cards & canvases, private side follow-ups (whole reply or selected text with history cues & share page), policy-refusal member handoff cards (one-click switch to teammate or ready local CLI), whoever answered alone answers next, skills picked with /, share through a reply, each stage's usage
  { id: 'previews', revision: 66, introduced: 66 }, // unified interactive views (HTML, SVG, Mermaid) and live App Previews: version history, live editing, Point & ask @member tagging, auto-refresh
  { id: 'automations', revision: 99 }, // scheduled/event/native file-watch tasks, inbound channels, quiet background runs (on by default), cross-chat outbox review in Inbox, and optional soft budget limits in More settings
  { id: 'tasks', revision: 97, introduced: 55 }, // task groups: multi-folder projects (primary + editable extra folders shared across all tasks with atomic worktree shares), per-project technical explanation depth, "Leave technical details to the team" in discovery chats, collapsible skippable technical defaults & one-click plain-language open-question explanations on draft plans, default auto-advance task review + auto-applying eligible automatic task adjustments, single reusable requirements-clarification chat & direct-background lossless brief, plan assumptions/questions, verified cards, Project Working State Ledger (with optional external sharing), explicit cross-project links + semi-automatic Lead-to-Lead relays + global Cross-Project Map (#/projects/map), accented sticky header Ask-the-Lead button, project sharing (multi-file secret gist with overview, static SVG task map, board, messages, active ledger & per-task subpages), project budget, board and member requests
  { id: 'phone', revision: 90 }, // 2-step computer Tailscale setup with persistent --bg sharing across restarts and automatic Home Screen web app session restore without re-entering a code
  { id: 'computer', revision: 49, introduced: 49 }, // the chat's Cua computer: watched, taken control of
  { id: 'customize', revision: 101, introduced: 62 }, // Settings → Teams (team templates), Settings → Tools (tool library incl. Token cost optimization & Action guard), Settings → Notifications (quiet background runs), and Settings → Advanced (Plan & license, inbound channels & 30 live runtime limits)
  { id: 'labs', revision: 60, introduced: 48 }, // CodeAct, RLM, and Decision model (Laya / SystemOne or fast model connection)
] as const satisfies readonly { id: string; revision: number; introduced?: number }[];

export type TopicId = (typeof TOUR_STEPS)[number]['id'];

/** What this browser keeps of the tour. */
export interface GuideState {
  /** Every topic with a revision up to it was read (the tour version a browser finished before the checklist). */
  base: number;
  /** The revision each topic was last read in. */
  seen: Partial<Record<TopicId, number>>;
  /** No asking again until a topic changes after this version ("Not now"). */
  quiet: number;
}

function storedVersion(stored: string | null): number {
  const version = Number(stored);
  return Number.isSafeInteger(version) && version > 0 ? version : 0;
}

function revisionOf(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** The state as stored: null for a browser that never opened the tour. */
export function parseGuide(done: string | null, guide: string | null): GuideState | null {
  if (done === null && guide === null) return null;
  let parsed: { seen?: unknown; quiet?: unknown } = {};
  try {
    const value: unknown = guide === null ? {} : JSON.parse(guide);
    if (value && typeof value === 'object') parsed = value;
  } catch {
    /* a broken value counts as nothing read */
  }
  const seen: GuideState['seen'] = {};
  const stored = parsed.seen && typeof parsed.seen === 'object' ? (parsed.seen as Record<string, unknown>) : {};
  for (const { id } of TOUR_STEPS) {
    const revision = revisionOf(stored[id]);
    if (revision) seen[id] = revision;
  }
  return { base: storedVersion(done), seen, quiet: revisionOf(parsed.quiet) };
}

export function isRead(state: GuideState | null, id: TopicId): boolean {
  const topic = TOUR_STEPS.find((s) => s.id === id)!;
  return Boolean(state) && topic.revision <= Math.max(state!.base, state!.seen[id] ?? 0);
}

/** The topics not read in their current revision, in tour order. */
export function unread(state: GuideState | null): TopicId[] {
  return TOUR_STEPS.filter((s) => !isRead(state, s.id)).map((s) => s.id);
}

/** Whether a topic not read now was read in an earlier revision: it changed since. */
export function changed(state: GuideState | null, id: TopicId): boolean {
  if (!state || isRead(state, id)) return false;
  const topic = TOUR_STEPS.find((s) => s.id === id)!;
  return state.seen[id] !== undefined || state.base >= ('introduced' in topic ? topic.introduced : 1);
}

/**
 * What the page does with the tour as it opens: on a first visit, `welcome` (the home page offers a
 * first question, or adding a first member, with the tour beside it); else `ask` about the topics left
 * to read (unless "Not now" answered for them), or nothing.
 */
export function guideOnStart(state: GuideState | null): 'welcome' | 'ask' | null {
  if (!state) return 'welcome';
  const left = TOUR_STEPS.filter((s) => !isRead(state, s.id));
  return left.some((s) => s.revision > state.quiet) ? 'ask' : null;
}

export function readGuide(): GuideState | null {
  return parseGuide(localStorage.getItem(DONE_KEY), localStorage.getItem(GUIDE_KEY));
}

function writeGuide(change: (state: GuideState) => GuideState): void {
  try {
    const state = change(readGuide() ?? { base: 0, seen: {}, quiet: 0 });
    localStorage.setItem(GUIDE_KEY, JSON.stringify({ seen: state.seen, quiet: state.quiet }));
  } catch {
    /* storage unavailable */
  }
}

/** What the page does with the tour as it opens; nothing without storage (Settings still opens it). */
export function pendingTour(): 'welcome' | 'ask' | null {
  try {
    return guideOnStart(readGuide());
  } catch {
    return null;
  }
}

/** A topic was shown: checked, in its current revision. */
export function markRead(id: TopicId): void {
  const revision = TOUR_STEPS.find((s) => s.id === id)!.revision;
  writeGuide((state) => (isRead(state, id) ? state : { ...state, seen: { ...state.seen, [id]: revision } }));
}

/**
 * Whether the first-run 2-step getting-started guide (Add a member → Try a question) should be shown
 * before the user's first conversation. Mirrors `first_run_steps_shown` in `bend/features.bend`.
 */
export function shouldShowFirstRunSteps(guide: GuideState | null, hasConversations: boolean): boolean {
  if (hasConversations) return false;
  if (guide !== null && guide.base > 0) return false;
  return true;
}

/**
 * Whether a recommended item counts as user-applied for auto-expanding Recommended scenario kits
 * and showing the creation-page shortcut. Default-enabled built-in apps (`relay:browser`) do NOT
 * count so fresh installs keep showing scenario kit discovery on New chat / automation / project.
 * Mirrors `rec_counts_as_user_applied` in `bend/features.bend`.
 */
export function countsAsUserAppliedRecommendation(item: Pick<RecommendedToolView, 'kind' | 'group' | 'status'>): boolean {
  const applied = item.status === 'on-demand' || item.status === 'always';
  if (!applied) return false;
  if (item.kind === 'relay' && item.group && isDefaultEnabledRelayGroup(item.group)) return false;
  return true;
}

/** Counts recommended items explicitly applied beyond default-enabled built-in apps. */
export function countUserAppliedRecommendations(items: readonly Pick<RecommendedToolView, 'kind' | 'group' | 'status'>[]): number {
  return items.filter(countsAsUserAppliedRecommendation).length;
}

/** Whether Recommended scenario kits should auto-expand when visiting Settings → Tools directly. */
export function shouldAutoExpandKits(totalApplied: number, userCollapsed: boolean): boolean {
  return totalApplied === 0 && !userCollapsed;
}

export function readKitsCollapsed(): boolean {
  try {
    return localStorage.getItem(KITS_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeKitsCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(KITS_COLLAPSED_KEY, '1');
    else localStorage.removeItem(KITS_COLLAPSED_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Whether creation pages (New chat / New automation / New project) should show the scenario kits shortcut. */
export function shouldShowKitPrompt(totalApplied: number | undefined, dismissed: boolean): boolean {
  return totalApplied === 0 && !dismissed;
}

export function readKitsPromptDismissed(): boolean {
  try {
    return localStorage.getItem(KITS_PROMPT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissKitsPrompt(): void {
  try {
    localStorage.setItem(KITS_PROMPT_DISMISSED_KEY, '1');
  } catch {
    /* storage unavailable */
  }
}

/** "Not now": no asking again until a topic changes. */
export function quietTour(): void {
  writeGuide((state) => ({ ...state, quiet: Math.max(state.quiet, TOUR_VERSION) }));
}

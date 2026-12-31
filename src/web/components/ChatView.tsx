import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type MouseEvent } from 'react';
import {
  LEAD_SKILL_AGENT_ID,
  providerLabel,
  TEAM_WORKTREE,
  cwdsOf,
  effectiveMemberPermission,
  pendingPlan,
  permissionLevel,
  PREVIEW_NOT_READY,
  type AppPreviewRequest,
  type AgentConfig,
  type ApprovalAnswer,
  type ChatMessage,
  type Conversation,
  type ConversationBranch,
  type ConversationGroup,
  type ConversationSummary,
  type LeadAgentSettings,
  type MeetingView,
  type ProviderModels,
  type ProviderStatus,
  type ScheduleProposal,
  type ServerEvent,
  type SkillRequest,
  type TechDepth,
  type WhiteboardView,
} from '../../shared/types';
import { api, ApiError, orCreateCwd, type AttachmentUpload } from '../api';
import { prefersReducedMotion, scrollInContainer } from '../scroll';
import { sendsAgainPlain } from '../followUpRoute';
import {
  DealtReplies,
  filePreviewTarget,
  finishedReplies,
  localPage,
  opensByItself,
  PREVIEW_WIDTH_KEY,
  previewSuggestion,
  shownApp,
  startsByItself,
  storedPreviewWidth,
  type PreviewSelection,
  type PreviewSuggestion,
} from '../appPreview';
import { OPEN_COMPUTER } from '../computer';
import { briefDialogVisible } from '../../shared/notify';
import { highlightsByReply, mayReviewAgain, nextReviewStart, unfinishedReview } from '../../shared/review';
import { conversationHeading } from '../../shared/conversationTitle';
import { followUpSources, topicCutoff } from '../../shared/followUp';
import {
  discoveryBarActionAllowed,
  discoveryBarMode,
  discoveryShowsComposer,
  discoveryShowsFollowUpRoute,
  hasDiscoveryLeadReply,
  hasUserAnsweredDiscoveryLead,
} from '../../shared/projectDiscovery';
import { checksHold, latestChecks } from '../../shared/checks';
import { handBackNote, handBackOf } from '../../shared/handBack';
import { replyBlocksGoal } from '../../shared/tracking';
import { askingReplies } from '../../shared/ask';
import { stepsOfMessage } from '../../shared/steps';
import { createStreamSpeechCursor, extractStreamingMessageDelta, type StreamSpeechCursor } from '../../shared/speechScript';
import {
  afterStreamError,
  BOTTOM_SLACK,
  applyStates as findApplyStates,
  branchSource,
  canDeleteFromChatMenu,
  chatDeleteConfirmKind,
  draftStatus,
  followsAfterScroll,
  isTeamResult,
  savesSwitchesAlone,
  scrollSpot,
  showsToEnd,
  teamToEdit,
  savedCommandsKey,
  waitingDecisions,
  answeredAfter,
  failedRound,
  memberStates,
  statusAside,
  statusEdges,
  statusLead,
  statusMove,
  statusScroll,
  statusTail,
  type MemberState,
} from '../chat';
import { chatProjectFolder, offersChatReadNow } from '../taskGroups';
import { useI18n, useT } from '../i18n';
import { refreshLimits, useLimits } from '../limits';
import { hashFor } from '../route';
import { replyElementId, revealMessage } from '../review';
import {
  browserStorage,
  digestBefore,
  digestLanding,
  focusReading,
  landingReview,
  needsYou,
  readPositions,
  READ_KEY,
  recordsRead,
  atReadingEnd,
  landingStep,
  readUpToNow,
  revisitSince,
  roundDigest,
  saveFocusReading,
  withReadPosition,
  type Revisit,
} from '../focus';
import '../focus.css';
import { FocusDigest } from './FocusDigest';
import { worktreesKey } from '../results';
import {
  describeRepeat,
  handedHook,
  proposalDraft,
  scheduleBadgeTitle,
  scheduleState,
  scheduleTrouble,
  type ScheduleDraft,
} from '../schedule';
import { providerColor, leadLabel, modelSummary } from '../util';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { DiffView } from './ChangesCard';
import { Composer } from './Composer';
import { Deferred, lazyPart } from './Deferred';
import { branchCount, pinnedAt, type PendingPins } from '../sidebar';
import {
  ArrowDownIcon,
  ArrowUpRightIcon,
  BoardIcon,
  BranchIcon,
  CheckIcon,
  ClockIcon,
  ComputerIcon,
  FolderIcon,
  MeetingIcon,
  WhiteboardIcon,
  MoreIcon,
  PanelIcon,
  PinIcon,
  PreviewIcon,
  ShareIcon,
  SpeakerIcon,
  TrashIcon,
  UsersIcon,
} from './icons';
import { parseMeetingTime } from '../../shared/meeting';
import { autoOpenHtmlArtifact, collectArtifacts, followArtifactUpdate } from '../artifacts';
import { meetingManager } from '../meetingManager';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { MeetingCard } from './MeetingCard';
import { HtmlWidgetPanel } from './HtmlWidget';
import { SideFollowUpPanel } from './SideFollowUpPanel';
import { appendSideFollowUpDelta, upsertSideFollowUpMessage, upsertSideFollowUpThread, type SideFollowUpTarget } from '../sideFollowUp';
import { buildDelegateReplyMessage, delegateAskAllowed, explainSideActionAllowed, resolveTechDepth } from '../../shared/communication';
import { isCoherentMultiStepChat, selectCoachingNudge } from '../../shared/coaching';
import type { CoachingNudgeKind, CoachingSnapshot } from '../../shared/types';
import { dismissCoachingNudge, readDismissedNudges } from '../coaching';
import { MessageItem } from './MessageItem';
import { QuestionUsage } from './QuestionUsage';
import { questionUsage } from '../questionUsage';
import { QueueTray } from './QueueTray';
import { ProjectBriefDialog } from './ProjectBriefDialog';
import { OPEN_BRIEF } from '../alerts';
import { LogoSpinner } from './Logo';
import { RoleText } from './RoleText';
import { TeamEditor, teamProblems, type Team } from './TeamEditor';
import { BudgetBadge, BudgetFields } from './BudgetFields';
import { budgetToDraft, parseBudgetDraft, sameBudget } from '../budget';
import { TeamReviser } from './TeamReviser';
import { useDialog } from './useDialog';
import { Loading } from './Loading';
import { placeFiles } from '../filePlaces';
import { sendsStop } from '../stopMarks';
import { DialogClose } from './DialogShell';
import type { FilePlace } from './ResultCard';

// Loaded when first opened, not with the chat: the file browser, the schedule and sharing.
const AppPreview = lazyPart(() => import('./AppPreview').then((m) => m.AppPreview));
const ComputerPanel = lazyPart(() => import('./ComputerPanel').then((m) => m.ComputerPanel));
const MeetingPanel = lazyPart(() => import('./MeetingPanel').then((m) => m.MeetingPanel));
const WhiteboardPanel = lazyPart(() => import('./WhiteboardPanel').then((m) => m.WhiteboardPanel));
const FileBrowser = lazyPart(() => import('./FileBrowser').then((m) => m.FileBrowser));
const ScheduleDrawer = lazyPart(() => import('./ScheduleDrawer').then((m) => m.ScheduleDrawer));
const ShareDialog = lazyPart(() => import('./ShareDialog').then((m) => m.ShareDialog));

/** How long to wait before reconnecting when the browser gave up on the event stream. */
const RECONNECT_MS = 3000;

/** The line where the user left off last time (`Revisit`), which the note's Read from there goes to. */
const REVISIT_LINE = 'revisit-line';

interface State {
  conv: Conversation | null;
  running: boolean;
  active: string[];
  /** A fixed command's run of this chat holds its folder: Stop is offered, and stops it. */
  command: boolean;
  /** Something holds the chat's folder while no run goes (a fixed or interactive command, Files deleting): nothing can be sent. */
  held: boolean;
  /** One of its folders is being prepared for change tracking (its first snapshot): the chat says so. */
  preparing: boolean;
}

function upsert(messages: ChatMessage[], m: ChatMessage): ChatMessage[] {
  const i = messages.findIndex((x) => x.id === m.id);
  if (i < 0) return [...messages, m];
  const next = [...messages];
  next[i] = m;
  return next;
}

type Action =
  | ServerEvent
  | {
      type: 'delta-batch';
      deltas: Extract<ServerEvent, { type: 'delta' | 'side_follow_up_delta' }>[];
    };

function applyDelta(s: State, e: Extract<ServerEvent, { type: 'delta' | 'side_follow_up_delta' }>): State {
  if (!s.conv) return s;
  if (e.type === 'delta') {
    const msg = s.conv.messages.find((m) => m.id === e.messageId);
    if (!msg) return s;
    const parts = [...msg.parts];
    const cur = parts[e.partIndex];
    parts[e.partIndex] =
      cur?.type === 'text' || cur?.type === 'thinking' ? { ...cur, text: cur.text + e.text } : { type: 'text', text: e.text };
    return { ...s, conv: { ...s.conv, messages: upsert(s.conv.messages, { ...msg, parts }) } };
  }
  return {
    ...s,
    conv: { ...s.conv, sideFollowUps: appendSideFollowUpDelta(s.conv.sideFollowUps, e.threadId, e.messageId, e.text) },
  };
}

function reducer(s: State, e: Action): State {
  if (e.type === 'delta-batch') {
    if (!s.conv || !e.deltas.length) return s;
    // Coalesce consecutive deltas targeting the same message/part in one immutable update per animation frame.
    let messages = s.conv.messages;
    let messagesCloned = false;
    let sideFollowUps = s.conv.sideFollowUps;
    for (const d of e.deltas) {
      if (d.type === 'delta') {
        const idx = messages.findIndex((m) => m.id === d.messageId);
        if (idx < 0) continue;
        if (!messagesCloned) {
          messages = [...messages];
          messagesCloned = true;
        }
        const msg = messages[idx]!;
        const parts = [...msg.parts];
        const cur = parts[d.partIndex];
        parts[d.partIndex] =
          cur?.type === 'text' || cur?.type === 'thinking' ? { ...cur, text: cur.text + d.text } : { type: 'text', text: d.text };
        messages[idx] = { ...msg, parts };
      } else {
        sideFollowUps = appendSideFollowUpDelta(sideFollowUps, d.threadId, d.messageId, d.text);
      }
    }
    if (!messagesCloned && sideFollowUps === s.conv.sideFollowUps) return s;
    return { ...s, conv: { ...s.conv, messages, sideFollowUps } };
  }
  if (e.type === 'snapshot')
    return {
      conv: e.conversation,
      running: e.running,
      active: e.activeAgentIds,
      command: Boolean(e.commandRunning),
      held: Boolean(e.folderHeld),
      preparing: Boolean(e.preparing),
    };
  if (e.type === 'status')
    return {
      ...s,
      running: e.running,
      active: e.activeAgentIds,
      command: Boolean(e.commandRunning),
      held: Boolean(e.folderHeld),
      preparing: Boolean(e.preparing),
    };
  if (!s.conv) return s;
  switch (e.type) {
    case 'message':
      return { ...s, conv: { ...s.conv, messages: upsert(s.conv.messages, e.message) } };
    case 'delta':
      return applyDelta(s, e);
    case 'queue':
      return { ...s, conv: { ...s.conv, queue: e.queue } };
    case 'conversation':
      return {
        ...s,
        conv: {
          ...s.conv,
          title: e.title,
          agents: e.agents,
          settings: e.settings,
          worktrees: e.worktrees,
          pause: e.pause,
          schedule: e.schedule,
          budget: e.budget,
          budgetStatuses: e.budgetStatuses,
          heldOpening: e.heldOpening,
          briefSynthesis: e.briefSynthesis,
        },
      };
    case 'side_follow_up_thread':
      return { ...s, conv: { ...s.conv, sideFollowUps: upsertSideFollowUpThread(s.conv.sideFollowUps, e.thread) } };
    case 'side_follow_up_message':
      return { ...s, conv: { ...s.conv, sideFollowUps: upsertSideFollowUpMessage(s.conv.sideFollowUps, e.threadId, e.message) } };
    case 'side_follow_up_delta':
      return {
        ...s,
        conv: { ...s.conv, sideFollowUps: appendSideFollowUpDelta(s.conv.sideFollowUps, e.threadId, e.messageId, e.text) },
      };
  }
  return s;
}

/** The app the team made, as the server found it runs. */
type PreviewReady = PreviewSuggestion & { request: AppPreviewRequest & { entry: string }; shown: string };

interface Props {
  chooseBranch: (id: string, title: string, messageId: string) => void;
  focusComposer: boolean;
  /** Open the right-hand meeting panel (and optionally the summary modal) when entering from New meeting notes or the global strip. */
  openMeeting?: { summarize?: boolean; token: number };
  id: string;
  messageId?: string;
  /** Opened via a background brief synthesis notification (`#/c/<id>/brief`): open `ProjectBriefDialog` right away. */
  brief?: true;
  /** Clears the `/brief` suffix from both the URL and `App`'s route state when `ProjectBriefDialog` closes. */
  onClearBriefRoute?: (convId: string) => void;
  /** Tells `App` whether `ProjectBriefDialog` is currently open for this chat so `PageAlerts` silences duplicate alerts. */
  onBriefDialogChange?: (convId: string | undefined) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  /** The sidebar's conversations (undefined until loaded): a branch names the one it comes from by its title now. */
  conversations?: ConversationSummary[];
  /** The sidebar's groups: the task group this chat is a thread of shows in its head. */
  groups?: ConversationGroup[];
  pins: PendingPins;
  onPin: (id: string, pinned: boolean) => void;
  onChanged: () => void;
  onDeleted?: (id: string) => void;
  onOpenMindsetTour?: () => void;
  onStartCoachingPlaybook?: (playbook: import('../../shared/types').CoachingPlaybookId) => void;
}

/**
 * What the status row keeps between renders: the member it last brought first, the room its lead needs after
 * the last member (`statusScroll()`) and the room it has now (`--status-tail`), where it was last seen
 * scrolled, where it glides to while it does, and whether the user has scrolled it since.
 */
interface StatusPlace {
  placed?: string;
  need: number;
  tail: number;
  at: number;
  glide?: number;
  scrolled: boolean;
}

/**
 * Where a member of the status row starts in its content, to the fraction of a pixel. Not `offsetLeft`, which
 * rounds it: with a font whose words are not whole pixels wide, the member at work would come a pixel short of
 * its place, more as the rounding of each member before it adds up.
 */
function statusLeft(row: HTMLElement, member: HTMLElement): number {
  return member.getBoundingClientRect().left - row.getBoundingClientRect().left - row.clientLeft + row.scrollLeft;
}

/** Where the status row's last member ends, in its content. */
function statusEnd(row: HTMLElement): number {
  const last = row.lastElementChild as HTMLElement | null;
  return last ? statusLeft(row, last) + last.getBoundingClientRect().width : 0;
}

/**
 * Sets the room after the status row's last member, when it changed: in whole pixels, rounded up, since the row
 * scrolls no further than its whole width, and a fraction short would leave the member at work short of its place.
 */
function writeTail(row: HTMLElement, p: StatusPlace, needed: number) {
  const tail = Math.ceil(needed);
  if (Math.abs(tail - p.tail) < 0.5) return;
  p.tail = tail;
  row.style.setProperty('--status-tail', `${tail}px`);
}

/** Marks the status row's edges that hide members (`data-more`, which fades them), when they changed. */
function markStatusEdges(row: HTMLElement, scroll: number, width: number, end: number) {
  const more = statusEdges({ scroll, width, end }).join(' ');
  if ((row.dataset.more ?? '') === more) return;
  if (more) row.dataset.more = more;
  else delete row.dataset.more;
}

/**
 * Scrolls the status row to `left`, gliding or at once. While its own glide may still be on its way, a scroll
 * to where the page last saw it, which Chromium would drop, steps a pixel aside first and glides that pixel
 * back (`statusAside()`).
 */
function scrollStatus(row: HTMLElement, p: StatusPlace, left: number, how: 'smooth' | 'instant') {
  const aside = statusAside({ left, seen: row.scrollLeft, glide: p.glide, max: row.scrollWidth - row.clientWidth });
  if (aside !== undefined) row.scrollTo({ left: aside, behavior: 'instant' });
  const behavior = aside === undefined ? how : 'smooth';
  row.scrollTo({ left, behavior });
  p.glide = behavior === 'smooth' ? left : undefined;
}

/**
 * Brings the status row's member at `lead` to its start (`statusScroll()`) as `how` says (`statusMove()`), or
 * keeps the row where it was. Members whose widths just changed may have had the browser move the row back
 * already, for want of room after the last one: before the screen shows it, the row goes back to where it was
 * (`p.at`), and keeps the room for it until it has glided away from there (`onStatusScroll()`).
 */
function placeStatus(row: HTMLElement, p: StatusPlace, lead: number, leadId: string | undefined, how: 'smooth' | 'instant' | 'keep') {
  const member = leadId === undefined ? undefined : row.querySelectorAll<HTMLElement>(':scope > .member-state')[lead];
  const width = row.clientWidth;
  const end = statusEnd(row);
  const now = row.scrollLeft;
  const moved = now < p.at - 1 && now >= row.scrollWidth - width - 1;
  if (member) {
    const inset = parseFloat(getComputedStyle(row).getPropertyValue('--status-inset')) || 0;
    const place = statusScroll({ left: statusLeft(row, member), end, width, inset });
    p.need = place.tail;
    if (how === 'instant') {
      writeTail(row, p, place.tail);
      scrollStatus(row, p, place.scroll, 'instant');
    } else {
      writeTail(row, p, statusTail(place.tail, p.at, width, end));
      if (moved) row.scrollTo({ left: p.at, behavior: 'instant' });
      if (how === 'smooth') scrollStatus(row, p, place.scroll, 'smooth');
    }
    if (how !== 'keep') {
      p.placed = leadId;
      p.scrolled = false;
    }
  } else {
    writeTail(row, p, statusTail(p.need, p.at, width, end));
    if (moved) row.scrollTo({ left: p.at, behavior: 'instant' });
  }
  p.at = row.scrollLeft;
  markStatusEdges(row, p.at, width, end);
}

/** The status row scrolled (a glide, the user, the browser): where it is, its faded edges, and no more room after its last member than that takes. */
function onStatusScroll(row: HTMLElement, p: StatusPlace) {
  const at = row.scrollLeft;
  const width = row.clientWidth;
  const end = statusEnd(row);
  p.at = at;
  if (p.glide !== undefined && Math.abs(at - p.glide) <= 1) p.glide = undefined;
  writeTail(row, p, statusTail(p.need, at, width, end));
  markStatusEdges(row, at, width, end);
}

/**
 * The status row: each member, and where it stands in the question the team answers now. One line, which
 * scrolls sideways where they do not all fit, and brings the member at work to its start each time the work
 * passes on (after the run, the member that failed); it keeps that member first while the user leaves the
 * row alone.
 */
function TeamStatus({
  states,
  running,
  onRetry,
}: {
  states: { agent: AgentConfig; state: MemberState; messageId?: string }[];
  running: boolean;
  onRetry?: (messageId: string) => void;
}) {
  const { t, lang } = useI18n();
  const row = useRef<HTMLUListElement>(null);
  const lead = statusLead(states, running);
  const leadId = lead < 0 ? undefined : states[lead]!.agent.id;
  // What changes the members' widths: their states, Retry once the run is over, the language.
  const shape = `${lang}:${running}:${states.map((s) => `${s.agent.id}=${s.state}`).join(',')}`;
  const place = useRef<StatusPlace>({ need: 0, tail: 0, at: 0, scrolled: false });
  // The lead for a new width, which the observer below reads.
  const current = useRef({ lead, leadId });
  useLayoutEffect(() => {
    current.current = { lead, leadId };
    const el = row.current;
    if (!el) return;
    const p = place.current;
    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const how = statusMove({ lead: leadId, placed: p.placed, scrolled: p.scrolled, gliding: p.glide !== undefined, reducedMotion });
    placeStatus(el, p, lead, leadId, how);
  }, [lead, leadId, shape]);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const p = place.current;
    const onScroll = () => onStatusScroll(el, p);
    // The user scrolls the row (a wheel or trackpad, a finger, the arrow keys once it has focus): it stays
    // where they put it until another member works.
    const onTouched = () => {
      p.scrolled = true;
      p.glide = undefined;
    };
    const inputs = ['wheel', 'touchstart', 'keydown'] as const;
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const name of inputs) el.addEventListener(name, onTouched, { passive: true });
    // Another width (a turned phone, a wider window): the member at work first again.
    const resized = new ResizeObserver(() => {
      const { lead, leadId } = current.current;
      placeStatus(el, p, lead, leadId, leadId === undefined ? 'keep' : 'instant');
    });
    resized.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const name of inputs) el.removeEventListener(name, onTouched);
      resized.disconnect();
    };
  }, []);
  return (
    <ul ref={row} className="team-status" aria-label={t.chat.teamStatus}>
      {states.map(({ agent, state, messageId }) => (
        <li key={agent.id} className={`member-state ${state}`} style={{ ['--accent' as string]: providerColor(agent.provider) }}>
          <MemberIdentity
            target={{
              provider: agent.provider,
              name: agent.name,
              role: agent.role,
              isLead: agent.id === LEAD_SKILL_AGENT_ID,
              modelSummary: modelSummary(agent, t) || undefined,
            }}
            at={false}
            size="xs"
            as="b"
            className="member-state-identity"
            title={agent.name}
          />
          <span className="member-state-text">{t.chat.memberState[state]}</span>
          {/* Failed: Retry, once the rest of the team is done (9.3). */}
          {state === 'error' && messageId && !running && onRetry && (
            <button type="button" className="link-button member-retry" onClick={() => onRetry(messageId)}>
              {t.message.retry}
            </button>
          )}
          {state === 'done' ? (
            <span className="member-state-sign" aria-hidden>
              <CheckIcon size={14} />
            </span>
          ) : (
            <i className="member-state-dot" aria-hidden />
          )}
        </li>
      ))}
    </ul>
  );
}

/** How long the team works before the chat says the user can do something else meanwhile. */
export const SLOW_MS = 10_000;

/** Whether `busy` has lasted longer than SLOW_MS, until it ends. */
function useSlow(busy: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);
  return slow;
}

/** How far below the list's top it stops at the digest (`digestLanding()`): its border and some air in sight. */
const DIGEST_MARGIN = 16;

/** Where the list `el` stops at the digest above the lead member's review (`digestLanding()`), if it does. */
function digestLandingIn(el: HTMLElement): number | undefined {
  const digest = el.querySelector<HTMLElement>('.messages-inner > .focus-digest');
  if (!digest) return undefined;
  const top = digest.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
  return digestLanding({ digestTop: top, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, margin: DIGEST_MARGIN });
}

/** Whether any of the elements with these ids (space-separated) shows in the viewport. */
function useAnyInView(ids: string): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    setInView(false);
    if (!ids || typeof IntersectionObserver === 'undefined') return;
    const seen = new Set<Element>();
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) seen.add(e.target);
        else seen.delete(e.target);
      }
      setInView(seen.size > 0);
    });
    for (const id of ids.split(' ')) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids]);
  return inView;
}

export function ChatView({
  chooseBranch,
  focusComposer,
  openMeeting,
  id,
  messageId,
  brief,
  onClearBriefRoute,
  onBriefDialogChange,
  providers,
  catalog,
  conversations,
  groups,
  pins,
  onPin,
  onChanged,
  onDeleted,
  onOpenMindsetTour,
  onStartCoachingPlaybook,
}: Props) {
  const { t, lang } = useI18n();
  const [state, dispatch] = useReducer(reducer, { conv: null, running: false, active: [], command: false, held: false, preparing: false });
  const [error, setError] = useState('');
  const [openingBusy, setOpeningBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [connected, setConnected] = useState(false);
  /** The conversation is gone (deleted): stop reconnecting. */
  const [gone, setGone] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamFocusBudget, setTeamFocusBudget] = useState(false);
  const [briefDialogOpen, setBriefDialogOpen] = useState(() => Boolean(brief));
  const [briefOpenedFromLink, setBriefOpenedFromLink] = useState(() => Boolean(brief));
  const [briefStarting, setBriefStarting] = useState(false);
  const briefStartingRef = useRef(false);
  const [briefStopping, setBriefStopping] = useState(false);

  // Open `ProjectBriefDialog` when arriving via `#/c/<id>/brief` or clicking a brief notification while already here.
  useEffect(() => {
    if (brief) {
      setBriefOpenedFromLink(true);
      setBriefDialogOpen(true);
    }
  }, [brief]);
  useEffect(() => {
    briefStartingRef.current = false;
    setBriefStarting(false);
  }, [id]);
  useEffect(() => {
    const onOpenBrief = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id) return;
      setBriefOpenedFromLink(true);
      setBriefDialogOpen(true);
    };
    window.addEventListener(OPEN_BRIEF, onOpenBrief);
    return () => window.removeEventListener(OPEN_BRIEF, onOpenBrief);
  }, [id]);
  const listedGroupId = conversations?.find((c) => c.id === id)?.groupId;
  const briefDialogAllowed = briefDialogVisible(state.conv?.briefSynthesis?.state);
  const closeBriefDialog = useCallback(
    (convId = id) => {
      setBriefDialogOpen(false);
      setBriefOpenedFromLink(false);
      if (onClearBriefRoute) {
        onClearBriefRoute(convId);
      } else if (window.location.hash === hashFor({ page: 'chat', id: convId, brief: true })) {
        history.replaceState(null, '', hashFor({ page: 'chat', id: convId }));
      }
    },
    [id, onClearBriefRoute],
  );
  useEffect(() => {
    if (!briefDialogOpen || briefDialogAllowed) return;
    closeBriefDialog(id);
  }, [briefDialogOpen, briefDialogAllowed, id, closeBriefDialog]);
  const briefDialogMounted = Boolean(
    briefDialogOpen &&
    briefDialogAllowed &&
    state.conv?.taskRole === 'discovery' &&
    listedGroupId &&
    groups?.some((g) => g.id === listedGroupId && g.task),
  );
  useEffect(() => {
    onBriefDialogChange?.(briefDialogMounted ? id : undefined);
    return () => onBriefDialogChange?.(undefined);
  }, [briefDialogMounted, id, onBriefDialogChange]);
  // Open at once for a webhook New automation made with it: the drawer shows its token, once.
  const [scheduleOpen, setScheduleOpen] = useState(() => handedHook(id) !== undefined);
  /** A schedule a reply proposed, opened in the schedule drawer to be changed before saving it. */
  const [proposalForm, setProposalForm] = useState<{ messageId: string; draft: ScheduleDraft }>();
  const [appPreview, setAppPreview] = useState<PreviewSelection | null>(null);
  // Hidden by the header's Preview button: it keeps running until it is closed.
  const [previewHidden, setPreviewHidden] = useState(false);
  // The chat's computer (Cua), in the panel the app preview takes: one or the other.
  const [computerOpen, setComputerOpen] = useState(false);
  // Local meeting notes side panel (shares the same right-hand slot with AppPreview, ComputerPanel and HtmlWidgetPanel).
  const [meeting, setMeeting] = useState<MeetingView | null>(null);
  const [meetingOpen, setMeetingOpen] = useState(() => Boolean(openMeeting));
  const [whiteboard, setWhiteboard] = useState<WhiteboardView | null>(null);
  const [whiteboardOpen, setWhiteboardOpen] = useState(false);
  const [meetingSummaryToken, setMeetingSummaryToken] = useState(() => (openMeeting?.summarize ? openMeeting.token : 0));
  const [meetingJump, setMeetingJump] = useState<{ ms: number; token: number }>();
  const [attachFile, setAttachFile] = useState<{ file: File; token: number }>();
  const [sideFollowUp, setSideFollowUp] = useState<SideFollowUpTarget | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<{
    key: string;
    groupKey: string;
    wasLatest: boolean;
    knownLatestKey: string;
  } | null>(null);
  const artifactDealt = useRef<{ convId: string; seen: DealtReplies } | null>(null);

  // Only finished agent messages can contribute artifacts: stabilize the array reference across streaming
  // token deltas so `collectArtifacts()`, `artifactVersionsByMsg`, and `React.memo(MessageItem)` stay warm.
  const finishedAgentMsgsRef = useRef<ChatMessage[]>([]);
  const finishedAgentMessages = useMemo(() => {
    const msgs = state.conv?.messages ?? [];
    const next: ChatMessage[] = [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]!;
      if (m.author.kind === 'agent' && m.status === 'done') next.push(m);
    }
    const prev = finishedAgentMsgsRef.current;
    if (prev.length === next.length && prev.every((m, i) => m === next[i])) return prev;
    finishedAgentMsgsRef.current = next;
    return next;
  }, [state.conv?.messages]);

  const artifacts = useMemo(
    () =>
      collectArtifacts(finishedAgentMessages, {
        html: t.generativeUi.canvasTitle,
        svg: t.generativeUi.svgTitle,
        mermaid: t.message.diagram,
      }),
    [finishedAgentMessages, t.generativeUi.canvasTitle, t.generativeUi.svgTitle, t.message.diagram],
  );
  const artifactsRef = useRef(artifacts);
  artifactsRef.current = artifacts;

  /** User tagged a member from the open artifact panel: follow the next artifact of the same kind even if renamed. */
  const [pendingArtifactUpdate, setPendingArtifactUpdate] = useState<{ kind: 'html' | 'svg' | 'mermaid'; afterKey: string } | null>(null);

  const closeArtifact = useCallback(() => {
    setActiveArtifact(null);
    setPendingArtifactUpdate(null);
  }, []);
  const openSideFollowUp = useCallback(
    (target: SideFollowUpTarget) => {
      setComputerOpen(false);
      setMeetingOpen(false);
      closeArtifact();
      setPreviewHidden(true);
      setSideFollowUp(target);
    },
    [closeArtifact],
  );

  const selectArtifact = useCallback((key: string | null) => {
    setPendingArtifactUpdate(null);
    if (!key) {
      setActiveArtifact(null);
      return;
    }
    const cur = artifactsRef.current;
    const ver = cur.byKey.get(key);
    const grp = ver ? cur.byGroup.get(ver.groupKey) : undefined;
    if (ver && grp) {
      setActiveArtifact({
        key: ver.key,
        groupKey: grp.groupKey,
        wasLatest: grp.latest.key === ver.key,
        knownLatestKey: grp.latest.key,
      });
    } else {
      setActiveArtifact({ key, groupKey: '', wasLatest: true, knownLatestKey: key });
    }
  }, []);

  const openArtifact = useCallback(
    (key: string) => {
      setComputerOpen(false);
      setMeetingOpen(false);
      setSideFollowUp(null);
      setPreviewHidden(true);
      selectArtifact(key);
    },
    [selectArtifact],
  );

  // Synchronously resolve the active key against the latest `artifacts` so the side panel never lags behind v2.
  const activeArtifactKey = useMemo(() => {
    if (!activeArtifact) return null;
    if (!activeArtifact.groupKey) {
      return artifacts.byKey.has(activeArtifact.key) ? activeArtifact.key : null;
    }
    return followArtifactUpdate(activeArtifact, artifacts, pendingArtifactUpdate);
  }, [activeArtifact, artifacts, pendingArtifactUpdate]);

  const latestFinishedReply = useMemo(() => {
    const msgs = state.conv?.messages;
    if (!msgs) return undefined;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!;
      if (m.author.kind === 'agent' && m.status === 'done') return m;
    }
    return undefined;
  }, [state.conv?.messages]);

  const artifactVersionsByMsg = useMemo(() => {
    const map = new Map<string, Map<string, { version: number; total: number }>>();
    for (const grp of artifacts.groups) {
      if (grp.versions.length <= 1) continue;
      for (const ver of grp.versions) {
        if (!ver.partId) continue;
        let inner = map.get(ver.messageId);
        if (!inner) {
          inner = new Map();
          map.set(ver.messageId, inner);
        }
        inner.set(ver.partId, { version: ver.version, total: grp.versions.length });
      }
    }
    return map;
  }, [artifacts]);

  // Keep activeArtifact state aligned whenever a newer version arrives or the group disappears.
  useEffect(() => {
    if (!activeArtifact) return;
    if (!activeArtifactKey) {
      setActiveArtifact(null);
      return;
    }
    const ver = artifacts.byKey.get(activeArtifactKey);
    const grp = ver ? artifacts.byGroup.get(ver.groupKey) : undefined;
    if (!ver || !grp) return;
    const nextWasLatest = grp.latest.key === ver.key;
    if (
      activeArtifact.key !== ver.key ||
      activeArtifact.groupKey !== grp.groupKey ||
      activeArtifact.wasLatest !== nextWasLatest ||
      activeArtifact.knownLatestKey !== grp.latest.key
    ) {
      setActiveArtifact({
        key: ver.key,
        groupKey: grp.groupKey,
        wasLatest: nextWasLatest,
        knownLatestKey: grp.latest.key,
      });
      if (pendingArtifactUpdate && ver.key !== pendingArtifactUpdate.afterKey) {
        setPendingArtifactUpdate(null);
      }
    }
  }, [activeArtifact, activeArtifactKey, artifacts, pendingArtifactUpdate]);

  useEffect(() => {
    const currentConv = state.conv;
    if (!currentConv) return;
    const finished = finishedReplies(currentConv.messages);
    if (artifactDealt.current?.convId !== currentConv.id) {
      artifactDealt.current = { convId: currentConv.id, seen: new DealtReplies(finished) };
      return;
    }
    const seen = artifactDealt.current.seen;
    const candidate = autoOpenHtmlArtifact(artifacts, {
      isFresh: (msgId) => seen.fresh(msgId),
      panelOpen: Boolean(
        (appPreview && !previewHidden) || computerOpen || meetingOpen || whiteboardOpen || activeArtifactKey || sideFollowUp,
      ),
      narrow: matchMedia('(max-width: 1100px)').matches,
    });
    seen.dealt(finished);
    if (candidate) openArtifact(candidate.key);
  }, [
    state.conv,
    artifacts,
    appPreview,
    previewHidden,
    computerOpen,
    meetingOpen,
    whiteboardOpen,
    activeArtifactKey,
    sideFollowUp,
    openArtifact,
  ]);

  const whiteboardScope = useMemo(() => {
    const convSummary = conversations?.find((c) => c.id === id);
    const projectGroup = convSummary?.groupId ? groups?.find((g) => g.id === convSummary.groupId && g.task) : undefined;
    return projectGroup ? { scope: 'project' as const, scopeId: projectGroup.id } : { scope: 'conversation' as const, scopeId: id };
  }, [conversations, groups, id]);

  useEffect(() => {
    let live = true;
    setWhiteboard(null);
    api.getWhiteboard(whiteboardScope.scope, whiteboardScope.scopeId).then(
      (r) => {
        if (live) setWhiteboard(r.board);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [whiteboardScope.scope, whiteboardScope.scopeId]);

  useEffect(() => {
    if (!openMeeting) return;
    setAppPreview(null);
    setComputerOpen(false);
    setWhiteboardOpen(false);
    closeArtifact();
    setSideFollowUp(null);
    setMeetingOpen(true);
    if (openMeeting.summarize) setMeetingSummaryToken(openMeeting.token);
  }, [openMeeting, closeArtifact]);

  useEffect(() => {
    let live = true;
    api.getMeeting(id).then(
      (r) => {
        if (!live) return;
        setMeeting(r.meeting);
        meetingManager.syncFromMeeting(r.meeting);
        if (r.meeting && (r.meeting.status === 'recording' || r.meeting.status === 'paused')) {
          closeArtifact();
          setSideFollowUp(null);
          setWhiteboardOpen(false);
          setMeetingOpen(true);
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, closeArtifact]);
  useEffect(() => {
    if (meeting) meetingManager.syncFromMeeting(meeting);
  }, [meeting]);
  useEffect(() => {
    const open = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id) return;
      setAppPreview(null);
      setMeetingOpen(false);
      setWhiteboardOpen(false);
      closeArtifact();
      setSideFollowUp(null);
      setComputerOpen(true);
    };
    window.addEventListener(OPEN_COMPUTER, open);
    return () => window.removeEventListener(OPEN_COMPUTER, open);
  }, [id, closeArtifact]);
  useEffect(() => {
    if (appPreview) {
      setComputerOpen(false);
      setMeetingOpen(false);
      setWhiteboardOpen(false);
      closeArtifact();
      setSideFollowUp(null);
    }
  }, [appPreview, closeArtifact]);
  useEffect(() => {
    closeArtifact();
    setSideFollowUp(null);
    setWhiteboardOpen(false);
  }, [id, closeArtifact]);
  const openFilePreview = useCallback((target: PreviewSelection) => {
    setFilesOpen(false);
    setPreviewHidden(false);
    setAppPreview(target);
  }, []);
  const openReplyPreview = useCallback((messageId: string, agentName: string, path: string) => {
    const request = filePreviewTarget(path);
    if (!request) return;
    setPreviewHidden(false);
    setAppPreview({ request: { ...request, messageId }, label: '@' + agentName, agentName });
  }, []);
  // The width the divider was dragged to, on this browser.
  const [previewWidth, setPreviewWidth] = useState<number | undefined>(() => {
    try {
      return storedPreviewWidth(localStorage.getItem(PREVIEW_WIDTH_KEY));
    } catch {
      return undefined;
    }
  });
  const resizePreview = useCallback((width: number | undefined, final: boolean) => {
    setPreviewWidth(width);
    if (!final) return;
    try {
      if (width === undefined) localStorage.removeItem(PREVIEW_WIDTH_KEY);
      else localStorage.setItem(PREVIEW_WIDTH_KEY, String(width));
    } catch {
      /* no storage: for this page only */
    }
  }, []);
  const [filesOpen, setFilesOpen] = useState(false);
  /** A reply's result card's Open: the Files panel, on that file. */
  const openFileInPanel = useCallback(
    (place: FilePlace) => {
      placeFiles(id, place.root, place.path);
      setFilesOpen(true);
    },
    [id],
  );
  /** The share dialog is open: for the whole conversation, or up to and including one reply (`upTo`). */
  const [share, setShare] = useState<{ upTo?: string } | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const [diff, setDiff] = useState<{ title: string; load: () => Promise<string> } | null>(null);
  const [lead, setLead] = useState<LeadAgentSettings | null>(null);
  const [followUpChoice, setFollowUpChoice] = useState<{ id: string }>();
  const chooseFollowUp = useCallback((id?: string) => setFollowUpChoice(id ? { id } : undefined), []);
  /** A withdrawn message's text, going back into the composer to be edited. */
  const [restore, setRestore] = useState<{ text: string; once?: boolean }>();
  const scroller = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  // The team row fades out on the right while more chips are hidden there.
  const [moreChips, setMoreChips] = useState(false);
  useEffect(() => {
    const row = chipsRef.current;
    if (!row) return;
    const check = () => setMoreChips(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(row);
    row.addEventListener('scroll', check, { passive: true });
    return () => {
      observer.disconnect();
      row.removeEventListener('scroll', check);
    };
  }, [state.conv?.agents.length]);

  // Keep whoever is speaking visible in the team row (it scrolls when the team is large).
  useEffect(() => {
    const row = chipsRef.current;
    const chip = row?.querySelector<HTMLElement>('.team-chip.speaking');
    if (!row || !chip || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo({ left: chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2, behavior: 'smooth' });
  }, [state.active]);

  const ttsSnap = useTtsSnapshot();
  const autoReadSeenRef = useRef<{ convId: string; ids: Set<string>; cursors: Map<string, StreamSpeechCursor> }>({
    convId: '',
    ids: new Set(),
    cursors: new Map(),
  });
  useEffect(() => {
    const c = state.conv;
    if (!c) return;
    // On first load of a conversation, seed every already-finished message so old history is never replayed.
    if (autoReadSeenRef.current.convId !== c.id) {
      autoReadSeenRef.current = {
        convId: c.id,
        ids: new Set(c.messages.filter((m) => m.status === 'done' || m.status === 'error').map((m) => m.id)),
        cursors: new Map(),
      };
      return;
    }
    const roster = c.agents.map((a) => a.id);
    for (const m of c.messages) {
      if (m.author.kind !== 'agent') continue;
      if (autoReadSeenRef.current.ids.has(m.id)) continue;
      const finished = m.status === 'done' || m.status === 'error';
      const agent = c.agents.find((a) => a.id === (m.author.kind === 'agent' ? m.author.agentId : ''));
      const speakerName = agent?.name ?? m.agentName ?? m.author.agentId;
      const existingCursor = autoReadSeenRef.current.cursors.get(m.id);

      if (ttsSnap.streamRead || existingCursor) {
        let cursor = existingCursor;
        if (!cursor) {
          cursor = createStreamSpeechCursor();
          autoReadSeenRef.current.cursors.set(m.id, cursor);
        }
        const segments = extractStreamingMessageDelta(m, cursor, {
          lang,
          depth: ttsSnap.depth,
          speakerName,
          leadLabel: t.tts.strip.leadSpeaker,
          finished,
        });
        if (segments.length > 0 || finished) {
          ttsPlayer.streamPush({
            sourceId: m.id,
            conversationId: c.id,
            conversationTitle: c.title,
            messageId: m.id,
            speakerKey: m.author.agentId,
            speakerName,
            provider: m.provider,
            lang,
            roster,
            segments,
            done: finished,
            sourceMessage: finished ? m : undefined,
          });
        }
        if (finished) {
          autoReadSeenRef.current.ids.add(m.id);
          autoReadSeenRef.current.cursors.delete(m.id);
        }
        continue;
      }

      if (!finished) continue;
      autoReadSeenRef.current.ids.add(m.id);
      ttsPlayer.enqueueAutoRead(m, {
        conversationId: c.id,
        conversationTitle: c.title,
        lang,
        roster,
        speakerName,
        leadLabel: t.tts.strip.leadSpeaker,
      });
    }
  }, [state.conv, lang, t.tts.strip.leadSpeaker, ttsSnap.streamRead, ttsSnap.depth]);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  /** Closes the menu; with `refocus`, focus goes to ⋯ (the menu's buttons are about to be hidden). */
  const closeMenu = useCallback((refocus: boolean) => {
    if (refocus) moreRef.current?.focus();
    setMenuOpen(false);
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    // A tap or Tab elsewhere closes it, and focus stays where it went. Focus outside the app is
    // left alone: copying over plain http focuses a textarea put in <body> for a moment (copy.ts).
    const app = document.getElementById('root');
    const onOutside = (e: Event) => {
      const target = e.target as Node;
      if (e.type === 'focusin' && !app?.contains(target)) return;
      if (!moreRef.current?.contains(target) && !actionsRef.current?.contains(target)) closeMenu(false);
    };
    // Clicks inside a preview iframe stay in its document. Check after focus has moved into it.
    let frameCheck: number | undefined;
    const onBlur = () => {
      window.clearTimeout(frameCheck);
      frameCheck = window.setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) closeMenu(false);
      }, 0);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeMenu(true);
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('focusin', onOutside);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('focusin', onOutside);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(frameCheck);
    };
  }, [menuOpen, closeMenu]);
  /**
   * Opens a drawer from the header. From the menu, focus moves to ⋯ first: the drawer gives focus
   * back on close to whatever had it, and the button that was clicked is hidden by then.
   */
  const openFromHead = (open: (value: boolean) => void) => () => {
    closeMenu(true);
    open(true);
  };

  // Focus reading (src/web/focus.ts), set in Settings → Members → Lead member: as this browser last saw it until
  // the server says, so that a chat opens as it will stay; never seen here, every reply whole until then.
  const [focusOn, setFocusOn] = useState(() => focusReading(browserStorage()));
  const [globalTechDepth, setGlobalTechDepth] = useState<TechDepth>('plain');
  const [coachingSnapshot, setCoachingSnapshot] = useState<CoachingSnapshot | null>(null);
  const [dismissedNudges, setDismissedNudges] = useState<Set<CoachingNudgeKind>>(() => readDismissedNudges());
  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (!live) return;
        setFocusOn(s.focusReading);
        saveFocusReading(browserStorage(), s.focusReading);
        if (s.techDepth) setGlobalTechDepth(s.techDepth);
      },
      () => {
        /* kept as last seen: asked again when a chat opens */
      },
    );
    return () => {
      live = false;
    };
  }, [id]);
  const doneReplyCount = state.conv?.messages.filter((m) => m.author.kind === 'agent' && m.status === 'done').length ?? 0;
  useEffect(() => {
    if (!focusOn || state.running || doneReplyCount === 0) return;
    let live = true;
    api
      .coaching(id)
      .then((snap) => {
        if (live) setCoachingSnapshot(snap);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, focusOn, state.running, doneReplyCount]);
  // What came in since the user last read this chat to its end in this browser, read as it opens and as
  // the page comes back in front: the note under the header (until dismissed) and the line where they
  // left off (until they send).
  const [revisit, setRevisit] = useState<Revisit>();
  const [revisitNote, setRevisitNote] = useState(false);
  const readConv = useRef(state.conv);
  readConv.current = state.conv;
  /** The message this chat is kept as read up to (''), once the note was worked out; undefined before. */
  const readUpTo = useRef<string | undefined>(undefined);
  /**
   * Where the list stopped at the digest, for which review, and its scroll then: while the digest stays there, the
   * round counts as read (`atReadingEnd()`).
   */
  const landed = useRef<{ id: string; top: number }>(undefined);
  /** Keep the chat read up to this message in this browser. */
  const keepRead = (convId: string, id: string) => {
    readUpTo.current = id;
    const storage = browserStorage();
    try {
      storage?.setItem(READ_KEY, JSON.stringify(withReadPosition(readPositions(storage.getItem(READ_KEY)), convId, id, Date.now())));
    } catch {
      // Not kept (storage full or refused): the next visit has no note.
    }
  };
  /** Keep the chat read up to its latest finished message while the list is at its end and the page is in front. */
  const recordRead = (el: HTMLElement) => {
    const conv = readConv.current;
    if (!conv || readUpTo.current === undefined) return;
    // The message it was read up to is being written again (a review's card reviewed again): read up to the one
    // before it, so that what it says comes back as new to a reader who was away.
    const now = readUpToNow(conv.messages, readUpTo.current)!;
    if (now !== readUpTo.current) keepRead(conv.id, now);
    // A reply still being written is read once it is done, at the end of the list.
    const last = conv.messages.findLast((m) => m.status !== 'streaming');
    if (!last || last.id === readUpTo.current) return;
    const known = conv.messages.findIndex((m) => m.id === readUpTo.current);
    const atEnd = atReadingEnd({
      distance: scrollSpot(el).distance,
      slack: BOTTOM_SLACK,
      scrollTop: el.scrollTop,
      lastId: last.id,
      landedId: landed.current?.id,
      landing: landed.current ? digestLandingIn(el) : undefined,
    });
    const visible = document.visibilityState === 'visible';
    if (!recordsRead({ visible, atEnd, newer: conv.messages.indexOf(last) > known })) return;
    keepRead(conv.id, last.id);
  };

  /** The messages follow new output (see `followsAfterScroll`). */
  const stick = useRef(true);
  /**
   * The lead member's review a settled round ends with (`landingReview()`), the last one the list decided for, and a
   * review's card being written: once for each, as it settles, it stops at the digest above it (`digestLanding()`),
   * and again for a card written again (`landingStep()`).
   */
  const landing = useRef<{ review?: string | undefined; decided?: string | undefined; writing?: string | undefined }>({});
  /** The list's follow step while it is mounted, for a round settling with nothing resized. */
  const followRef = useRef<(() => void) | undefined>(undefined);
  /** Where the messages stood last, to tell the reader scrolling up or down from more coming in. */
  const lastSpot = useRef({ top: 0, distance: 0 });
  /** The button above the message box that takes the messages to their end shows (see `showsToEnd`). */
  const [behind, setBehind] = useState(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    let es: EventSource;
    let timer: number | undefined;
    let rafId: number | undefined;
    let pendingDeltas: Extract<ServerEvent, { type: 'delta' | 'side_follow_up_delta' }>[] = [];
    let closed = false;
    const flushDeltas = () => {
      if (rafId !== undefined) {
        window.cancelAnimationFrame(rafId);
        rafId = undefined;
      }
      if (!pendingDeltas.length) return;
      const batch = pendingDeltas;
      pendingDeltas = [];
      dispatch({ type: 'delta-batch', deltas: batch });
    };
    const connect = () => {
      if (closed) return;
      flushDeltas();
      es?.close();
      window.clearTimeout(timer);
      timer = undefined;
      setConnected(false);
      const source = new EventSource(api.eventsUrl(id));
      es = source;
      source.onmessage = (ev) => {
        if (closed || source !== es) return;
        const e = JSON.parse(ev.data) as ServerEvent;
        if (e.type === 'delta' || e.type === 'side_follow_up_delta') {
          // Coalesce consecutive deltas targeting the same message/part in-place so background tabs (where
          // requestAnimationFrame pauses) never accumulate tens of thousands of queued delta objects.
          const last = pendingDeltas[pendingDeltas.length - 1];
          if (last && last.type === e.type) {
            if (last.type === 'delta' && e.type === 'delta' && last.messageId === e.messageId && last.partIndex === e.partIndex) {
              last.text += e.text;
            } else if (
              last.type === 'side_follow_up_delta' &&
              e.type === 'side_follow_up_delta' &&
              last.threadId === e.threadId &&
              last.messageId === e.messageId
            ) {
              last.text += e.text;
            } else {
              pendingDeltas.push({ ...e });
            }
          } else {
            pendingDeltas.push({ ...e });
          }
          if (rafId === undefined) {
            rafId = window.requestAnimationFrame(() => {
              rafId = undefined;
              if (!closed && source === es) flushDeltas();
            });
          }
          return;
        }
        if (e.type === 'snapshot') {
          // A fresh snapshot supersedes any queued deltas from before it; drop without an extra render.
          if (rafId !== undefined) {
            window.cancelAnimationFrame(rafId);
            rafId = undefined;
          }
          pendingDeltas = [];
          setConnected(true);
        } else {
          // Flush any queued deltas before non-delta events so exact event ordering is always preserved.
          flushDeltas();
        }
        if (e.type === 'whiteboard') {
          setWhiteboard(e.board);
          return;
        }
        if (e.type === 'meeting') {
          setMeeting(e.meeting);
          meetingManager.syncFromMeeting(e.meeting);
          return;
        }
        if (e.type === 'meeting-segment') {
          setMeeting((cur) => {
            if (!cur || cur.id !== e.meetingId) return cur;
            const idx = cur.segments.findIndex((s) => s.id === e.segment.id);
            const segments = idx >= 0 ? cur.segments.map((s, i) => (i === idx ? e.segment : s)) : [...cur.segments, e.segment];
            const next: MeetingView = {
              ...cur,
              segments,
              segmentCount: segments.filter((s) => !s.gap).length,
              starredCount: segments.filter((s) => s.starred && !s.gap).length,
              elapsedMs: Math.max(cur.elapsedMs, e.segment.endMs),
              updatedAt: e.segment.createdAt,
            };
            return next;
          });
          return;
        }
        dispatch(e);
        if (e.type === 'status' || e.type === 'conversation') onChangedRef.current();
      };
      source.onopen = () => {
        // Connected again after a restart, the server may have other limits (Restart server…).
        refreshLimits();
      };
      source.onerror = () => {
        if (closed || source !== es) return;
        setConnected(false);
        // Only a 404 means the conversation is gone; anything else (e.g. the server restarting) is retried.
        const decide = (err: unknown) => {
          if (closed || source !== es) return;
          const next = afterStreamError(err, source.readyState === EventSource.CLOSED);
          if (next === 'stop') {
            source.close();
            closed = true;
            setGone(true);
            setError((err as Error).message);
          } else if (next === 'reconnect' && timer === undefined) {
            timer = window.setTimeout(() => {
              timer = undefined;
              if (!closed) connect();
            }, RECONNECT_MS);
          }
        };
        api.getConversation(id).then(() => decide(undefined), decide);
      };
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') connect();
      else setConnected(false);
    };
    const offline = () => {
      es.close();
      window.clearTimeout(timer);
      timer = undefined;
      setConnected(false);
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) connect();
    };
    connect();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', connect);
    window.addEventListener('offline', offline);
    window.addEventListener('pageshow', restored);
    window.addEventListener('relay:refresh-chat', connect);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', connect);
      window.removeEventListener('offline', offline);
      window.removeEventListener('pageshow', restored);
      window.removeEventListener('relay:refresh-chat', connect);
      closed = true;
      if (rafId !== undefined) {
        window.cancelAnimationFrame(rafId);
        rafId = undefined;
      }
      pendingDeltas = [];
      window.clearTimeout(timer);
      es.close();
    };
  }, [id]);

  // Who designs the team, for auto-team conversations.
  const autoTeam = Boolean(state.conv?.settings.autoTeam);
  useEffect(() => {
    if (autoTeam)
      api.getSettings().then(
        (s) => setLead(s.lead),
        () => {},
      );
  }, [autoTeam]);

  /**
   * Notes where the messages stand. While they follow, the browser must not move them itself when
   * something above shrinks (scroll anchoring): that would read as the reader scrolling up. Once they
   * stop, anchoring keeps the reader's place as content above changes.
   */
  const settle = (el: HTMLElement) => {
    lastSpot.current = scrollSpot(el);
    el.style.overflowAnchor = stick.current ? 'none' : '';
    setBehind(showsToEnd(stick.current, lastSpot.current));
    recordRead(el);
  };
  /** Stop following: the reader is about to look at something else in the messages. */
  const stopFollowing = () => {
    stick.current = false;
    // Nor does it stop at the digest again: the reader goes elsewhere.
    landed.current = undefined;
    if (scroller.current) settle(scroller.current);
  };
  /**
   * The button above the message box: to the end of the messages, following new output again from now
   * (a scroll down never stops it). A mouse or a finger never focuses it (its `onMouseDown`), so what
   * was being typed keeps the focus, and a phone's keyboard stays as it was. Focused, it was reached
   * from the keyboard or a screen reader: focus goes on to the message box, as the button is gone once
   * the messages follow.
   */
  const toEnd = (e: MouseEvent<HTMLButtonElement>) => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    settle(el);
    if (document.activeElement === e.currentTarget) {
      chatRef.current?.querySelector<HTMLTextAreaElement>('.composer-row textarea')?.focus({ preventScroll: true });
    }
  };

  // Follow the stream unless the user scrolled up to read. It follows when the messages change size (a
  // reply streaming, an image loading, the message box growing), at that moment, and never on a render
  // that changes nothing: the sidebar's list, fetched every few seconds, used to pull a reader down then.
  const loaded = state.conv !== null;
  const revealedRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const el = scroller.current;
    const inner = el?.firstElementChild;
    if (!el || !inner) return;
    if (messageId && revealedRef.current !== messageId && document.getElementById(replyElementId(messageId))) {
      stick.current = false;
    }
    const follow = () => {
      // A scroll whose event has not come yet (the reader's, or a message scrolled into view) counts first.
      stick.current = followsAfterScroll(stick.current, lastSpot.current, el);
      // A round that settled with the lead member's review under the digest: once, the list that follows
      // stops at the digest's top rather than the review's end, and follows no more (the reader reads on).
      const at = landing.current;
      const step = landingStep(at.decided, at.review, at.writing);
      at.decided = step.decided;
      if (step.decided === undefined) landed.current = undefined;
      const land = step.land && stick.current ? digestLandingIn(el) : undefined;
      if (land !== undefined) {
        el.scrollTop = land;
        stick.current = false;
        landed.current = { id: at.review!, top: el.scrollTop };
      } else if (!stick.current && landed.current && landed.current.id === at.review) {
        // Still where it stopped (anything that takes the reader elsewhere forgets it, `stopFollowing()`): something
        // came in above the digest (the line where the reader left off, a formula typeset, a preview) and a browser
        // without scroll anchoring (WebKit) moved the digest down with it, so the list stops at it again; where the
        // browser kept it in place, that is the spot from now on.
        const spot = digestLandingIn(el);
        if (spot !== undefined && Math.abs(el.scrollTop - landed.current.top) <= 1 && Math.abs(spot - el.scrollTop) > 1)
          el.scrollTop = spot;
        if (spot !== undefined && Math.abs(spot - el.scrollTop) <= 1) landed.current = { id: landed.current.id, top: el.scrollTop };
      } else if (stick.current) el.scrollTop = el.scrollHeight;
      settle(el);
    };
    followRef.current = follow;
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    observer.observe(inner);
    return () => {
      observer.disconnect();
      followRef.current = undefined;
    };
  }, [loaded]);
  // The round settling may resize nothing: the list decides then too.
  const landReview = state.conv ? landingReview(state.conv.messages, { focus: Boolean(focusOn), running: state.running }) : undefined;
  landing.current.review = landReview;
  // A review's card being written (reviewed again from its button): the list stops at the digest again once it is done.
  const lastMessage = state.conv?.messages.at(-1);
  const writingReview = lastMessage?.review && lastMessage.status === 'streaming' ? lastMessage.id : undefined;
  landing.current.writing = writingReview;
  useLayoutEffect(() => {
    followRef.current?.();
  }, [landReview, writingReview]);

  // As the chat opens: what came in since it was last read to its end here, before reading it now.
  useEffect(() => {
    const conv = readConv.current;
    if (!loaded || !conv || readUpTo.current !== undefined) return;
    let kept: string | undefined;
    try {
      kept = readPositions(browserStorage()?.getItem(READ_KEY))[conv.id]?.id;
    } catch {
      kept = undefined;
    }
    const since = revisitSince(conv.messages, kept);
    setRevisit(since);
    setRevisitNote(Boolean(since));
    readUpTo.current = kept ?? '';
    if (scroller.current) recordRead(scroller.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the chat opens
  }, [loaded]);

  // A reply finishing, or the page coming back in front, while the list is at its end: read.
  const lastDone = state.conv?.messages.findLast((m) => m.status !== 'streaming')?.id;
  useEffect(() => {
    if (scroller.current) recordRead(scroller.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recordRead reads refs only
  }, [lastDone]);
  useEffect(() => {
    const seen = () => {
      // Back in front after replies came while the page was away: said as when the chat opens, before they count as read.
      const conv = readConv.current;
      if (document.visibilityState === 'visible' && conv && readUpTo.current) {
        const since = revisitSince(conv.messages, readUpTo.current);
        if (since) {
          setRevisit(since);
          setRevisitNote(true);
        }
      }
      if (scroller.current) recordRead(scroller.current);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recordRead reads refs only
  }, []);

  useEffect(() => {
    if (!messageId) {
      revealedRef.current = undefined;
      return;
    }
    if (!loaded || revealedRef.current === messageId) return;
    const el = document.getElementById(replyElementId(messageId));
    if (!el) return;
    revealedRef.current = messageId;
    stopFollowing();
    revealMessage(replyElementId(messageId));
    if (scroller.current) settle(scroller.current);
  }, [loaded, messageId]);

  // Read through a ref so the callbacks stay stable while messages stream (MessageItem is memoised).
  const convRef = useRef(state.conv);
  convRef.current = state.conv;
  const tRef = useRef(t);
  tRef.current = t;
  // A project's chat working in its folder: its team's result is shared with the project, not applied.
  const projectFolder = chatProjectFolder(state.conv ?? undefined, conversations, groups);
  const projectFolderRef = useRef(projectFolder);
  projectFolderRef.current = projectFolder;

  const onDiff = useCallback((msg: ChatMessage, scope: 'turn' | 'agent') => {
    const c = convRef.current;
    if (!c) return;
    const name = msg.agentName ?? 'agent';
    if (scope === 'turn') setDiff({ title: tRef.current.chat.turnDiffTitle(name), load: () => api.messageDiff(c.id, msg.id) });
    else if (isTeamResult(msg.changes)) {
      // Made in the team's own worktrees: the team's result, whoever wrote this turn.
      setDiff({ title: tRef.current.chat.teamDiffTitle, load: () => api.agentDiff(c.id, TEAM_WORKTREE) });
    } else if (msg.author.kind === 'agent') {
      const agentId = msg.author.agentId;
      setDiff({ title: tRef.current.chat.agentDiffTitle(name), load: () => api.agentDiff(c.id, agentId) });
    }
  }, []);

  const onApply = useCallback(async (agentId: string): Promise<string | void> => {
    const c = convRef.current;
    if (!c) return;
    try {
      if (agentId === TEAM_WORKTREE && projectFolderRef.current) {
        // Shared as the board's Share is: secrets, check-config drift and failed team checks each ask before override.
        const k = tRef.current.taskGroup;
        let opts: { force?: boolean; skipChecks?: boolean; confirmChecks?: boolean } = {};
        let r = await api.shareWithProject(c.id, opts);
        if (r.status === 'refused' && r.reason === 'secret' && confirm(k.shareAnyway(r.detail ?? ''))) {
          opts = { ...opts, force: true };
          r = await api.shareWithProject(c.id, opts);
        }
        if (r.status === 'refused' && r.reason === 'check-config' && confirm(tRef.current.checks.confirmRunAsk(r.detail ?? ''))) {
          opts = { ...opts, confirmChecks: true };
          r = await api.shareWithProject(c.id, opts);
        }
        if (r.status === 'refused' && r.reason === 'checks' && confirm(k.shareAnywayChecks(r.detail ?? ''))) {
          opts = { ...opts, skipChecks: true };
          r = await api.shareWithProject(c.id, opts);
        }
        return r.status === 'shared' ? k.part.shared(r.files?.length ?? 0) : k.part.notShared[r.reason ?? 'nothing'];
      }
      await api.applyAgent(c.id, agentId);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onResend = useCallback(
    async (messageId: string, text: string) => {
      const c = convRef.current;
      if (!c) return false;
      const index = c.messages.findIndex((m) => m.id === messageId);
      const changed = c.messages.slice(index + 1).filter((m) => m.changes?.some((c) => c.files.length > 0)).length;
      if (changed > 0 && !confirm(tRef.current.chat.resendConfirm(changed))) return false;
      const hadBriefSynthesis = Boolean(c.briefSynthesis || convRef.current?.briefSynthesis);
      try {
        setError('');
        stick.current = true;
        await api.resend(c.id, messageId, text);
        closeBriefDialog(c.id);
        if (hadBriefSynthesis) onChangedRef.current();
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
    [closeBriefDialog],
  );

  const onConfirmPlan = useCallback(async (messageId: string, applyRecommendations?: string[]) => {
    const c = convRef.current;
    if (!c) return;
    try {
      setError('');
      await api.confirmPlan(c.id, messageId, applyRecommendations);
      onChangedRef.current(); // the sidebar stops asking
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onApplyPlanRec = useCallback(async (messageId: string, itemIds: string[]) => {
    const c = convRef.current;
    if (!c) return;
    try {
      setError('');
      await api.applyPlanRecommendations(c.id, messageId, itemIds);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onDismissPlanRec = useCallback(async (messageId: string, itemId: string, disable = false) => {
    const c = convRef.current;
    if (!c) return;
    try {
      setError('');
      await api.dismissPlanRecommendation(c.id, messageId, itemId, disable);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onDeclinePlan = useCallback(async (messageId: string) => {
    const c = convRef.current;
    if (!c) return;
    try {
      setError('');
      await api.declinePlan(c.id, messageId);
      onChangedRef.current(); // the sidebar stops asking
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onSavePlan = useCallback(async (messageId: string, name: string) => {
    const c = convRef.current;
    if (!c) return;
    try {
      await api.savePlan(c.id, messageId, name);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onAdjustTeam = useCallback(() => setTeamOpen(true), []);

  const onEditProposal = useCallback((messageId: string, proposal: ScheduleProposal) => {
    setProposalForm({ messageId, draft: proposalDraft(proposal, Date.now()) });
    setScheduleOpen(true);
  }, []);

  const retrying = useRef(false);
  const onRetry = useCallback(
    async (messageId: string) => {
      const c = convRef.current;
      if (!c || retrying.current) return; // a double click would get "busy" for the second request
      const later = c.messages.slice(c.messages.findIndex((m) => m.id === messageId) + 1);
      const changed = later.filter((m) => m.changes?.some((c) => c.files.length > 0)).length;
      if (later.length > 0 && !confirm(tRef.current.chat.retryConfirm(later.length, changed))) return;
      const hadBriefSynthesis = Boolean(c.briefSynthesis || convRef.current?.briefSynthesis);
      retrying.current = true;
      try {
        setError('');
        stick.current = true;
        await api.retry(c.id, messageId);
        closeBriefDialog(c.id);
        if (hadBriefSynthesis) onChangedRef.current();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        retrying.current = false;
      }
    },
    [closeBriefDialog],
  );

  /** Have the replies reviewed again, from the card of a review that failed or was skipped (`reviewAgain()`). */
  const onReviewAgain = useCallback(async (messageId: string) => {
    const c = convRef.current;
    if (!c || retrying.current) return;
    retrying.current = true;
    try {
      setError('');
      stick.current = true;
      await api.reviewAgain(c.id, messageId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      retrying.current = false;
    }
  }, []);

  const onShare = useCallback((messageId: string) => setShare({ upTo: messageId }), []);

  const onBranch = useCallback(
    (messageId: string) => {
      const conv = convRef.current;
      if (conv) chooseBranch(conv.id, conv.title, messageId);
    },
    [chooseBranch],
  );

  // Continue: the team goes on without the answer an agent asked for.

  const onSkipQuestion = useCallback(() => {
    const c = convRef.current;
    if (!c) return;
    setError('');
    const req = c.pause?.clarifyDesign ? api.skipDesignClarify(c.id) : api.send(c.id, '', []);
    req.catch((e: Error) => setError(e.message));
  }, []);

  const onDelegateAsk = useCallback(() => {
    const c = convRef.current;
    if (!c) return;
    setError('');
    api.send(c.id, buildDelegateReplyMessage(lang, 'ask'), []).catch((e: Error) => setError(e.message));
  }, [lang]);

  const onApproval = useCallback(async (approvalId: string, answer: ApprovalAnswer) => {
    const c = convRef.current;
    if (!c) return;
    try {
      await api.answerApproval(c.id, approvalId, answer);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        window.dispatchEvent(new Event('relay:refresh-chat'));
        return;
      }
      setError((e as Error).message);
    }
  }, []);

  const onExplainApproval = useCallback(async (approvalId: string) => {
    const c = convRef.current;
    if (!c) return;
    try {
      await api.explainApproval(c.id, approvalId);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        window.dispatchEvent(new Event('relay:refresh-chat'));
        return;
      }
      setError((e as Error).message);
    }
  }, []);

  // Only each agent's (or the team's) latest result from its current worktree can be applied.
  const messages = state.conv?.messages;
  const worktrees = state.conv?.worktrees;
  const applyStates = useMemo(
    () => findApplyStates(messages ?? [], worktrees ?? {}, projectFolder ? TEAM_WORKTREE : undefined),
    [messages, worktrees, projectFolder],
  );
  // A string, so that it changes only when a card saves a command: a proposed schedule reads the commands again then.
  const commandsKey = useMemo(() => savedCommandsKey(messages ?? []), [messages]);
  // A string, so that it changes only when a worktree comes or goes: result cards look for their files again then.
  const resultWorktrees = useMemo(() => worktreesKey(worktrees), [worktrees]);

  // Stable while messages stream, so MessageItem (memoised) only re-renders the message that changed.
  const agents = state.conv?.agents;
  const allowsFollowUpRoute = Boolean(
    state.conv && discoveryShowsFollowUpRoute(state.conv.taskRole === 'discovery', state.conv.agents.length),
  );
  const canFollowUp = Boolean(
    allowsFollowUpRoute &&
    state.conv &&
    !state.running &&
    !state.held &&
    !state.conv.pause &&
    !state.conv.queue?.length &&
    !pendingPlan(state.conv.messages),
  );
  const leadSource = useMemo(
    () => (lead ? { id: LEAD_SKILL_AGENT_ID, name: t.settings.lead, provider: lead.provider, role: '' } : undefined),
    [lead, t.settings.lead],
  );
  const sources = useMemo(
    () => (canFollowUp && state.conv ? followUpSources(state.conv, leadSource) : []),
    [canFollowUp, state.conv, leadSource],
  );
  const memberIds = useMemo(() => new Set(agents?.map((a) => a.id)), [agents]);
  const cutoff = state.conv?.branch?.independent ? topicCutoff(state.conv) : -1;
  const mentionNames = useMemo(() => (agents ?? []).map((a) => a.name), [agents]);

  // What the lead agent's reviews point out, by reply: worked out again only when a review is added
  // or goes (a ready review never changes), so a reply's marks keep their identity while others stream.
  const reviewIds = (messages ?? []).flatMap((m) => (m.review?.status === 'ready' ? [m.id] : [])).join(' ');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the review ids say when `messages` matters
  const marks = useMemo(() => highlightsByReply(messages ?? []), [reviewIds]);

  // A next step the lead agent suggests goes in the message box, ahead of anything typed there.
  const onUseStep = useCallback((text: string) => setRestore({ text, once: true }), []);

  // Lead review on or off, from the latest team design card (the conversation event brings the setting).
  const onLeadReview = useCallback(async (on: boolean) => {
    const c = convRef.current;
    if (!c) return false;
    setError('');
    try {
      await api.setLeadReview(c.id, on);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, []);

  // Team checks: the latest result's card. Errors show on the card itself (it rethrows them).
  const onRecheckChecks = useCallback(async (messageId: string, confirm?: boolean) => {
    const c = convRef.current;
    if (c) await api.recheckChecks(c.id, messageId, confirm);
  }, []);
  const onSkipChecks = useCallback(async (messageId: string) => {
    const c = convRef.current;
    if (c) await api.skipChecks(c.id, messageId);
  }, []);
  const onApplyAnyway = useCallback(async (agentId: string, how: 'force' | 'confirm') => {
    const c = convRef.current;
    if (!c) return;
    if (agentId === TEAM_WORKTREE && projectFolderRef.current) {
      const k = tRef.current.taskGroup;
      let opts: { force?: boolean; skipChecks?: boolean; confirmChecks?: boolean } =
        how === 'force' ? { skipChecks: true } : { confirmChecks: true };
      let r = await api.shareWithProject(c.id, opts);
      if (r.status === 'refused' && r.reason === 'secret' && confirm(k.shareAnyway(r.detail ?? ''))) {
        opts = { ...opts, force: true };
        r = await api.shareWithProject(c.id, opts);
      }
      if (r.status === 'refused') throw new Error(k.part.notShared[r.reason ?? 'failed']);
      return;
    }
    await api.applyAgent(c.id, agentId, how === 'force' ? { force: true } : { confirm: true });
  }, []);
  const onFixChecks = useCallback(async (messageId: string, agentId: string) => {
    const c = convRef.current;
    if (!c) return;
    stick.current = true;
    await api.fixChecks(c.id, messageId, agentId);
  }, []);

  const sideFollowUpsByMsg = useMemo(() => {
    const map = new Map<string, NonNullable<Conversation['sideFollowUps']>>();
    for (const th of state.conv?.sideFollowUps ?? []) {
      const list = map.get(th.messageId);
      if (list) list.push(th);
      else map.set(th.messageId, [th]);
    }
    return map;
  }, [state.conv?.sideFollowUps]);

  const sideFollowUpReply = useMemo(
    () => (sideFollowUp && state.conv ? state.conv.messages.find((m) => m.id === sideFollowUp.messageId) : undefined),
    [sideFollowUp, state.conv],
  );
  // Close the side follow-up panel automatically if its anchored reply was deleted (e.g. resend/retry).
  useEffect(() => {
    if (sideFollowUp && state.conv && !sideFollowUpReply) setSideFollowUp(null);
  }, [sideFollowUp, state.conv, sideFollowUpReply]);

  // The app the team made last (see `previewSuggestion`), once the server says it runs: the card,
  // the header's button, and the panel opening by itself.
  const suggestion = useMemo(() => (state.conv ? previewSuggestion(state.conv.messages) : undefined), [state.conv]);
  const [ready, setReady] = useState<PreviewReady>();
  /** The app the team just made cannot run in a preview: why (the server's sentence), and who made it. */
  const [notReady, setNotReady] = useState<PreviewSuggestion & { problem: string }>();
  const previewOpen = useRef(false);
  previewOpen.current = appPreview !== null || sideFollowUp !== null;
  const latest = useRef(state.conv);
  latest.current = state.conv;
  /** The finished replies the page has dealt with (see `DealtReplies`). */
  const handled = useRef<DealtReplies | undefined>(undefined);
  /** The folders opened by themselves already: each app opens once by itself. */
  const autoOpened = useRef(new Set<string>());
  useEffect(() => {
    if (state.conv && !handled.current) handled.current = new DealtReplies(finishedReplies(state.conv.messages));
  }, [state.conv]);
  const finished = state.conv ? finishedReplies(state.conv.messages).length : 0;
  // Looked up again after every finished reply: the next turn may add what this one lacked (a lockfile).
  const lookKey = state.conv && suggestion ? `${state.conv.id}\0${suggestion.messageId}\0${suggestion.path ?? ''}\0${finished}` : '';
  useEffect(() => {
    const c = latest.current;
    if (!c || !suggestion) {
      setReady(undefined);
      setNotReady(undefined);
      return;
    }
    const fresh = handled.current?.fresh(suggestion.messageId) ?? false;
    // The replies there now: dealt with once this lookup ends (a newer one gets a lookup of its own).
    const there = finishedReplies(c.messages);
    const messageId = suggestion.messageId;
    const link = suggestion.path !== undefined ? filePreviewTarget(suggestion.path) : undefined;
    const lookup = new AbortController();
    type Found = { folder: string; mode: AppPreviewRequest['mode']; entry: string; shown: string };
    const byChanges = (): Promise<Found> => api.appPreviewChanged(c.id, messageId, lookup.signal);
    // A link's folder as written (the server's path is the real one, which a symlinked working
    // directory does not start), or where the app is in its working directory.
    const byLink = (): Promise<Found> =>
      api.appPreviewTarget(c.id, { ...link!, messageId }, lookup.signal).then((resolved) => ({
        ...resolved,
        shown: !/^(?:[a-z]:)?[\\/]/i.test(link!.folder)
          ? [link!.folder, resolved.entry].filter(Boolean).join('/')
          : shownApp(resolved.folder, resolved.entry, cwdsOf(c.settings)),
      }));
    // A link that leads nowhere runnable: the app its turn changed, if any.
    const found = link
      ? byLink().catch((error) => (suggestion.changed && !lookup.signal.aborted ? byChanges() : Promise.reject(error)))
      : byChanges();
    const dealt = () => handled.current?.dealt(there);
    found.then(
      (resolved) => {
        if (lookup.signal.aborted) return;
        const request = { mode: resolved.mode, folder: resolved.folder, entry: resolved.entry, messageId };
        setReady({ ...suggestion, request, shown: resolved.shown });
        setNotReady(undefined);
        const opens = opensByItself(
          { changed: suggestion.changed, fresh, folder: resolved.folder },
          {
            opened: autoOpened.current,
            panelOpen: previewOpen.current,
            narrow: matchMedia('(max-width: 1100px)').matches,
            local: localPage(location.hostname),
          },
        );
        dealt();
        if (!opens) return;
        autoOpened.current.add(resolved.folder);
        setPreviewHidden(false);
        setAppPreview({
          request,
          label: '@' + suggestion.agentName,
          agentName: suggestion.agentName,
          auto: true,
          autoStart: startsByItself(resolved.mode, c.settings.permission),
          permission: c.settings.permission,
        });
      },
      (error: unknown) => {
        if (lookup.signal.aborted) return;
        // Nothing that runs there (yet): nothing in the header; a card says why when the team just made an app.
        setReady(undefined);
        setNotReady(error instanceof ApiError && error.code === PREVIEW_NOT_READY ? { ...suggestion, problem: error.message } : undefined);
        dealt();
      },
    );
    return () => lookup.abort();
    // The key says when to look again; the reply it names is read through `latest`.
  }, [lookKey]);
  const openReady = useCallback(() => {
    if (!ready) return;
    setPreviewHidden(false);
    setAppPreview({ request: ready.request, label: '@' + ready.agentName, agentName: ready.agentName });
  }, [ready]);

  // The cards waiting for the user's decision, and whether one is on screen: the reminder above the
  // message box goes back to them, and stays neutral while one shows (the card has the colour then).
  const decisions = useMemo(() => (state.conv ? waitingDecisions(state.conv.messages) : []), [state.conv]);
  const decisionInView = useAnyInView(decisions.map((d) => d.anchor).join(' '));

  // Still at work after 10 seconds (8.8, 9.3): a line says so; the message box stays usable.
  const slow = useSlow(state.running);
  // A run starting (a question sent, sent again, edited, retried, an automation): a reply picked to
  // follow up on, or the whole team, was for before it.
  useEffect(() => {
    if (state.running) setFollowUpChoice(undefined);
  }, [state.running]);

  // The message box's `/` menu, asked for this chat.
  const loadSkills = useCallback((signal: AbortSignal) => api.skills(id, signal), [id]);

  // The task group this chat is a thread of (the sidebar's list says which group it is in), and what it handles there.
  const listed = conversations?.find((c) => c.id === id);
  const taskGroup = listed?.groupId ? groups?.find((g) => g.id === listed.groupId && g.task) : undefined;
  const taskGroupId = taskGroup?.id;
  const onReadTaskMessages = useCallback(async () => {
    if (!taskGroupId) return;
    setError('');
    try {
      await api.readTaskMessages(taskGroupId, id);
      onChangedRef.current();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [taskGroupId, id]);

  const onApproveTask = useCallback(async () => {
    setError('');
    try {
      await api.approveTask(id);
      onChangedRef.current();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  const onShareTask = useCallback(async () => {
    setError('');
    try {
      const res = await api.shareWithProject(id);
      if (res.status === 'refused') setError(res.detail || t.taskGroup.part.notShared[res.reason ?? 'failed']);
      onChangedRef.current();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  const { conv, running, active, command, held } = state;
  if (!conv) return <div className="page-center muted">{error || <Loading page />}</div>;

  // Approval requests still waiting for an answer (only while the agent's turn is running), but those
  // the lead agent still reviews ("Approve for me"): they wait for nobody yet. And the browser handed to
  // the user (`browser_hand_over`), waiting for them to take it over.
  const pending = decisions.filter((d) => !d.anchor.startsWith('outbox-'));
  /** Back to the first card that waits for the user: centred, and focused for the keyboard. */
  const toDecision = () => {
    const el = decisions[0] && document.getElementById(decisions[0].anchor);
    if (!el) return;
    // Stop following first: another agent's output would pull the list back down mid-scroll.
    stopFollowing();
    scrollInContainer(el, { behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center', container: scroller.current });
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  };
  const hasUserMessage = conv.messages.some((m) => m.author.kind === 'user');
  const waitingForTeam = autoTeam && conv.agents.length === 0;
  const task = taskGroup ? { group: taskGroup, purpose: listed?.taskPurpose } : undefined;
  const isDiscovery = Boolean(taskGroup && conv.taskRole === 'discovery');
  const hasExecutionTasks = Boolean(taskGroup && conversations?.some((c) => c.groupId === taskGroup.id && c.taskRole !== 'discovery'));
  const discoveryMode = isDiscovery
    ? discoveryBarMode({
        synthState: conv.briefSynthesis?.state,
        planState: taskGroup?.task?.planState,
        hasExecutionTasks,
      })
    : 'initial';
  const showComposer = discoveryShowsComposer(isDiscovery, discoveryMode, running || held || command || Boolean(conv.queue?.length));
  // The lead agent's team design waits for the user: once they confirm it, the team answers.
  const awaitingConfirm = Boolean(pendingPlan(conv.messages));
  // An active hand-back note whose pending project messages can be processed directly from the chat.
  const activeHandBack = handBackNote(conv.messages);
  const lastAgentReply = conv.messages.findLast((m) => m.author.kind === 'agent');
  const canReadTaskNow = offersChatReadNow({
    inProject: Boolean(taskGroup),
    connected,
    hasTeam: conv.agents.length > 0 || autoTeam,
    running,
    commandRunning: command,
    held,
    queued: Boolean(conv.queue?.length),
    paused: Boolean(conv.pause),
    awaitingConfirm,
    waitingApproval: decisions.length > 0 || Boolean(listed?.waiting),
    blocked: replyBlocksGoal(lastAgentReply),
    reason: activeHandBack ? handBackOf(activeHandBack) : undefined,
  });
  // The task's finished work waits for the user's review: approved from its note, the project goes on.
  const canApproveTask = Boolean(taskGroup && connected && !running && activeHandBack && handBackOf(activeHandBack) === 'task-review');
  // The task holds unshared worktree changes blocking dependent tasks (`task-unshared`): share directly from its note.
  const canShareTask = Boolean(taskGroup && connected && !running && activeHandBack && handBackOf(activeHandBack) === 'task-unshared');
  // The lead agent is designing the team: what the user sends meanwhile waits for the confirmed team.
  const designing = running && conv.messages.some((m) => m.plan?.status === 'planning' && m.status === 'streaming');
  // The lead agent is reviewing the team's replies: what the user sends meanwhile stops the review and goes now.
  const reviewing = running && conv.messages.some((m) => m.review?.status === 'reviewing' && m.status === 'streaming');
  // Where the next review would start reading: a stopped or failed review card before it says its
  // replies are read then, the others nothing of a next review.
  const usage = questionUsage(conv.messages);
  const nextReview = conv.messages.some((m) => m.review && m.review.status !== 'ready') ? nextReviewStart(conv.messages) : Infinity;
  // Focus reading's digest of the round: above the lead member's review when the list ends with it, so the
  // review's whole card comes after it; else after the last message (`digestBefore()`).
  const digestAt = focusOn ? digestBefore(conv.messages) : undefined;
  const focusNeeds = focusOn ? needsYou({ messages: conv.messages, pause: conv.pause, running }) : [];
  const activeCoachingNudge = (() => {
    if (!focusOn || !coachingSnapshot) return null;
    const userTurnTexts = conv.messages
      .filter((m) => m.author.kind === 'user')
      .map((m) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' '));
    return selectCoachingNudge({
      enabled: coachingSnapshot.enabled,
      running,
      hasPendingNeed: focusNeeds.length > 0,
      signals: coachingSnapshot.signals,
      dismissed: dismissedNudges,
      conversationUserTurns: userTurnTexts.length,
      conversationInProject: Boolean(taskGroup),
      conversationCoherent: isCoherentMultiStepChat(userTurnTexts),
    });
  })();
  const focusDigest = focusOn ? (
    <FocusDigest
      convId={id}
      convTitle={conv.title}
      items={focusNeeds}
      digest={roundDigest(conv.messages)}
      running={running}
      leadReview={Boolean(conv.settings.leadReview)}
      coachingEnabled={Boolean(coachingSnapshot?.enabled)}
      coachingNudge={activeCoachingNudge}
      onDismissCoachingNudge={(kind) => setDismissedNudges(dismissCoachingNudge(kind))}
      onOpenMindsetTour={onOpenMindsetTour}
      onStartCoachingPlaybook={onStartCoachingPlaybook}
    />
  ) : null;
  const latestPlanId = conv.messages.findLast((m) => m.plan?.status === 'ready')?.id;
  const latestChecksId = latestChecks(conv.messages)?.id;
  // Team checks that did not pass hold what the user wrote meanwhile, until they decide.
  const checksHeld = !running && Boolean(checksHold(conv.messages)) && (conv.queue ?? []).some((m) => !m.scheduled);
  const leadText = leadLabel(lead ?? { provider: 'claude' });
  // An agent asked the user something and the team waits: its latest questions, and who asked.
  const lastUser = conv.messages.findLastIndex((m) => m.author.kind === 'user');
  const questions = running || !showComposer ? [] : askingReplies(conv.messages, conv.pause);
  // Still waited for while the team replies to another card's answer: answered once that is over.
  const answerLaterIds = new Set(running ? askingReplies(conv.messages, conv.pause).map((m) => m.id) : []);
  // Each of them gave the user steps to take (a steps card), and asked nothing else.
  const stepsOnly = questions.length > 0 && questions.every((m) => stepsOfMessage(m));
  // The team has answered, and made or pointed at an app since the user last wrote.
  const readyCard = !running && ready !== undefined && ready.index > lastUser;
  // The team checks' card says it already, with its own Fix, when they check the app preview.
  const notReadyCard = !running && !readyCard && notReady !== undefined && notReady.index > lastUser && !conv.settings.checks?.previewApp;
  const previewShown = appPreview !== null && !previewHidden;
  const summary = conversations?.find((c) => c.id === id);
  const isPinned = summary !== undefined && pinnedAt(summary, pins) !== undefined;
  const pinLabel = isPinned ? t.chat.unpin : t.chat.pin;
  const askIds = new Set(questions.map((m) => m.id));
  const askerLabel = (m: ChatMessage) =>
    m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID ? (m.agentName ?? t.settings.lead) : `@${m.agentName ?? 'agent'}`;
  const askers = questions.map(askerLabel).join(t.common.listSeparator);
  /** The agents besides this reply's that wait for an answer too ('' when none). */
  const othersWaiting = (id: string) =>
    questions
      .filter((m) => m.id !== id)
      .map(askerLabel)
      .join(t.common.listSeparator);

  // An earlier card is history as soon as the next question or design arrives.
  const lastDesignOrQuestion = conv.messages.findLast((m) => m.plan || m.author.kind === 'user');
  const fallback = lastDesignOrQuestion?.plan;
  let fallbackStatus: string | undefined;
  if (fallback?.status === 'ready' && fallback.source === 'fallback' && !fallback.awaitingConfirmation && !fallback.declinedAt) {
    if (pending.length) fallbackStatus = pending.every((p) => p.handover) ? t.browserHandover.banner : t.sidebar.waiting;
    else if (questions.length) fallbackStatus = t.chat.asking(askers);
    else if (reviewing) fallbackStatus = t.review.reviewing(leadText);
    else if (running) fallbackStatus = t.plan.teamWorking;
    else if (fallback.forSchedule) fallbackStatus = conv.schedule ? t.plan.scheduleReady : undefined;
    else fallbackStatus = t.plan.canContinue;
  }

  /** Who answered a team design's question since: the design folds into one line once they do (MessageItem's PlanCard). */
  const planAnswer = (m: ChatMessage, i: number) => {
    if (m.plan?.status !== 'ready') return {};
    const { names, live } = answeredAfter(conv.messages, i);
    const leadNames = new Set<string>();
    for (const r of conv.messages.slice(i + 1)) {
      if (r.author.kind === 'user') break;
      if (r.author.kind === 'agent' && r.author.agentId === LEAD_SKILL_AGENT_ID) leadNames.add(r.agentName ?? 'agent');
    }
    return names.length
      ? { answeredBy: names.map((n) => (leadNames.has(n) ? n : `@${n}`)).join(t.common.listSeparator), answering: live }
      : {};
  };

  const selectedMessage = allowsFollowUpRoute && followUpChoice ? conv.messages.find((m) => m.id === followUpChoice.id) : undefined;
  const selectedAuthor = selectedMessage?.author;
  const selectedMember =
    selectedAuthor?.kind === 'agent'
      ? (conv.agents.find((a) => a.id === selectedAuthor.agentId) ??
        (selectedAuthor.agentId === LEAD_SKILL_AGENT_ID
          ? { id: LEAD_SKILL_AGENT_ID, name: selectedMessage?.agentName ?? t.settings.lead }
          : undefined))
      : undefined;

  const send = async (
    text: string,
    attachments: AttachmentUpload[],
    interrupt = false,
    followUp?: string,
    skills?: SkillRequest[],
    since?: number,
  ) => {
    // Protect a pending held opening message from being silently discarded by an accidental user message.
    if (conv.heldOpening && (text.trim() || attachments.length) && !confirm(t.taskGroup.heldOpening.confirmOverwrite)) {
      return false;
    }
    setError('');
    try {
      stick.current = true;
      try {
        await api.send(conv.id, text, attachments, interrupt, followUp, skills, since);
      } catch (e) {
        // Sent as an ordinary message, it queues, when the team started something meanwhile (`sendsAgainPlain()`).
        if (!sendsAgainPlain(e, followUp, Boolean(followUpChoice), Boolean(skills))) throw e;
        await api.send(conv.id, text, attachments, interrupt, undefined, undefined, since);
      }
      setFollowUpChoice(undefined);
      // A new question: where the user left off last time no longer says what is new.
      setRevisit(undefined);
      setRevisitNote(false);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const withdraw = async (msg: ChatMessage, edit: boolean) => {
    setError('');
    try {
      const taken = await api.withdraw(conv.id, msg.id);
      if (edit) {
        const text = taken.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
        setRestore({ text });
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const heading = conversationHeading(conv);
  const rename = async () => {
    const title = prompt(t.chat.renamePrompt, heading);
    if (!title?.trim() || title.trim() === heading) return;
    await api.updateConversation(conv.id, { title }).catch((e: Error) => setError(e.message));
  };
  const canDelete = canDeleteFromChatMenu({ hasConversation: Boolean(conv), hasHandler: Boolean(onDeleted), deleting });
  const deleteCurrent = async () => {
    if (!canDelete || !onDeleted) return;
    closeMenu(true);
    const branches = branchCount(conversations ?? [], conv.id);
    const message =
      chatDeleteConfirmKind(branches) === 'branched'
        ? t.sidebar.confirmDeleteBranched(conv.title, branches)
        : t.sidebar.confirmDelete(conv.title);
    if (!confirm(message)) return;
    setDeleting(true);
    setError('');
    try {
      await api.deleteConversation(conv.id);
    } catch (e) {
      setDeleting(false);
      setError(t.sidebar.deleteFailed((e as Error).message));
      return;
    }
    setGone(true);
    onDeleted(conv.id);
  };

  return (
    <div
      className={`${(appPreview && !previewHidden) || computerOpen || meetingOpen || whiteboardOpen || activeArtifactKey || (sideFollowUp && sideFollowUpReply) ? 'chat previewing' : 'chat'}${focusOn ? ' focus-reading' : ''}`}
      ref={chatRef}
      style={previewWidth === undefined ? undefined : { ['--preview-width' as string]: `${previewWidth}px` }}
    >
      <header className="chat-head">
        <div className="chat-head-top">
          {/* The title and a branch's "Continued from" share the row by what they need (styles.css). */}
          <div className="chat-title-row">
            {task && (
              <a
                className="chat-project-back"
                href={hashFor({ page: 'task', id: task.group.id })}
                aria-label={t.taskGroup.backToProject(task.group.name)}
                title={t.taskGroup.backToProject(task.group.name)}
              >
                <svg
                  width={15}
                  height={15}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M10.25 3.5L5.75 8l4.5 4.5" />
                </svg>
                <span className="chat-project-back-name">{task.group.name}</span>
              </a>
            )}
            <button
              type="button"
              className={`icon-button chat-pin ${isPinned ? 'pinned' : ''}`}
              disabled={!summary || id in pins}
              aria-pressed={isPinned}
              aria-label={isPinned ? t.sidebar.unpin(conv.title) : t.sidebar.pin(conv.title)}
              title={isPinned ? t.sidebar.unpin(conv.title) : t.sidebar.pin(conv.title)}
              onClick={() => onPin(id, !isPinned)}
            >
              <PinIcon size={14} upright={isPinned} />
            </button>
            {(meeting || summary?.hasMeeting) && (
              <span className="chat-meeting-icon" title={t.meeting.panelTitle} aria-hidden="true">
                <MeetingIcon size={17} />
              </span>
            )}
            <button className="chat-title" onClick={rename} title={t.chat.rename}>
              {heading}
            </button>
            {conv.branch && <BranchFrom branch={conv.branch} conversations={conversations} className="head-branch" />}
            {conv.settings.permission === 'full' && (
              <span className="badge danger head-warning" title={t.permissions.full.hint}>
                {t.permissions.full.label}
              </span>
            )}
          </div>
          {/* The dot on ⋯ reflects the active automation while its action is hidden. */}
          <button
            ref={moreRef}
            type="button"
            className={`ghost small-button more-button ${conv.schedule?.enabled ? 'schedule-on' : ''}`}
            aria-label={t.chat.more}
            title={t.chat.more}
            aria-expanded={menuOpen}
            aria-controls={menuId}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreIcon size={18} />
          </button>
          <div className="chat-head-actions" id={menuId} ref={actionsRef} hidden={!menuOpen}>
            <button
              type="button"
              className={`ghost small-button head-button ${isPinned ? 'pinned' : ''}`}
              disabled={!summary || id in pins}
              title={isPinned ? t.sidebar.unpin(conv.title) : t.sidebar.pin(conv.title)}
              onClick={openFromHead(() => onPin(id, !isPinned))}
            >
              <PinIcon size={16} upright={isPinned} />
              <span className="button-label">{pinLabel}</span>
            </button>
            <button
              type="button"
              className={`ghost small-button head-button ${ttsSnap.autoRead ? 'on' : ''}`}
              aria-pressed={ttsSnap.autoRead}
              title={ttsSnap.autoRead ? t.tts.autoReadOn : t.tts.autoReadOff}
              onClick={openFromHead(() => ttsPlayer.setAutoRead(!ttsSnap.autoRead))}
            >
              <SpeakerIcon size={16} />
              <span className="button-label">{ttsSnap.autoRead ? t.tts.autoReadOn : t.tts.autoReadOff}</span>
            </button>
            <button
              type="button"
              className={`ghost small-button head-button ${ttsSnap.streamRead ? 'on' : ''}`}
              aria-pressed={ttsSnap.streamRead}
              title={ttsSnap.streamRead ? t.tts.streamReadOn : t.tts.streamReadOff}
              onClick={openFromHead(() => ttsPlayer.setStreamRead(!ttsSnap.streamRead))}
            >
              <SpeakerIcon size={16} />
              <span className="button-label">{ttsSnap.streamRead ? t.tts.streamReadOn : t.tts.streamReadOff}</span>
            </button>
            <button
              className="ghost small-button head-button"
              onClick={openFromHead(() => setShare({}))}
              title={t.share.buttonTitle}
              disabled={conv.messages.length === 0}
            >
              <ShareIcon size={16} />
              <span className="button-label">{t.share.button}</span>
            </button>
            <button className="ghost small-button head-button" onClick={openFromHead(setFilesOpen)} title={t.chat.filesTitle}>
              <FolderIcon size={16} />
              <span className="button-label">{t.chat.files}</span>
            </button>
            <button
              className={`ghost small-button head-button ${conv.schedule?.enabled ? 'has-schedule' : ''}`}
              onClick={openFromHead(setScheduleOpen)}
              title={
                conv.schedule
                  ? `${describeRepeat(conv.schedule.repeat, t, lang)} · ${scheduleState(conv.schedule, t, lang)}`
                  : t.schedule.buttonTitle
              }
            >
              <ClockIcon size={16} />
              <span className="button-label">{t.schedule.button}</span>
            </button>
            <button className="ghost small-button head-button" onClick={openFromHead(setTeamOpen)} title={t.chat.teamSettings}>
              <UsersIcon size={16} />
              <span className="button-label">{t.chat.teamSettings}</span>
            </button>
            <button
              className={`ghost small-button head-button preview-head-button ${previewShown ? 'on' : ''}`}
              aria-pressed={previewShown}
              disabled={!appPreview && !ready}
              title={appPreview || ready ? t.appPreview.headTitle : t.appPreview.headNothing}
              onClick={openFromHead(() => {
                if (appPreview) {
                  if (previewHidden) {
                    closeArtifact();
                    setSideFollowUp(null);
                  }
                  setPreviewHidden((hidden) => !hidden);
                } else {
                  openReady();
                }
              })}
            >
              <PreviewIcon size={16} />
              <span className="button-label">{t.appPreview.headButton}</span>
            </button>
            {artifacts.groups.length > 0 && (
              <button
                type="button"
                className={`ghost small-button head-button artifacts-head-button ${activeArtifactKey ? 'on' : ''}`}
                aria-pressed={Boolean(activeArtifactKey)}
                title={t.generativeUi.panelHeadTitle}
                onClick={openFromHead(() => {
                  if (activeArtifactKey) {
                    closeArtifact();
                  } else {
                    const latest = artifacts.groups[artifacts.groups.length - 1]?.latest;
                    if (latest) openArtifact(latest.key);
                  }
                })}
              >
                <PanelIcon size={16} />
                <span className="button-label">
                  {artifacts.groups.length > 1 ? t.generativeUi.panelHeadCount(artifacts.groups.length) : t.generativeUi.panelHeadButton}
                </span>
              </button>
            )}
            {(() => {
              const hasMeeting = Boolean(meeting || summary?.hasMeeting);
              const tip = hasMeeting ? t.meeting.headTitle : t.meeting.headDisabledHint;
              return (
                <span className="head-button-tip" title={tip}>
                  <button
                    type="button"
                    className={`ghost small-button head-button ${meetingOpen ? 'on' : ''}`}
                    aria-pressed={meetingOpen}
                    disabled={!hasMeeting}
                    title={tip}
                    onClick={openFromHead(() => {
                      if (!hasMeeting) return;
                      if (!meetingOpen) {
                        setAppPreview(null);
                        setComputerOpen(false);
                        setWhiteboardOpen(false);
                        closeArtifact();
                        setSideFollowUp(null);
                      }
                      setMeetingOpen((open) => !open);
                    })}
                  >
                    <MeetingIcon size={16} />
                    <span className="button-label">{t.meeting.headButton}</span>
                  </button>
                </span>
              );
            })()}
            <button
              type="button"
              className={`ghost small-button head-button whiteboard-head-button ${whiteboardOpen ? 'on' : ''}`}
              aria-pressed={whiteboardOpen}
              title={t.whiteboard.buttonTitle}
              data-testid="chat-whiteboard-btn"
              onClick={openFromHead(() => {
                if (!whiteboardOpen) {
                  setAppPreview(null);
                  setComputerOpen(false);
                  setMeetingOpen(false);
                  closeArtifact();
                  setSideFollowUp(null);
                }
                setWhiteboardOpen((open) => !open);
              })}
            >
              <WhiteboardIcon size={16} />
              <span className="button-label">{t.whiteboard.button}</span>
            </button>
            <button
              type="button"
              className={`ghost small-button head-button computer-head-button ${computerOpen ? 'on' : ''}`}
              aria-pressed={computerOpen}
              title={t.computer.buttonTitle}
              onClick={openFromHead(() => {
                if (!computerOpen) {
                  setAppPreview(null);
                  setMeetingOpen(false);
                  setWhiteboardOpen(false);
                  closeArtifact();
                  setSideFollowUp(null);
                }
                setComputerOpen((open) => !open);
              })}
            >
              <ComputerIcon size={16} />
              <span className="button-label">{t.computer.button}</span>
            </button>
            {onDeleted && (
              <>
                <hr className="chat-head-actions-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="ghost small-button head-button danger delete-head-button"
                  disabled={!canDelete}
                  title={t.sidebar.deleteConversation}
                  onClick={() => void deleteCurrent()}
                >
                  <TrashIcon size={16} />
                  <span className="button-label">{t.sidebar.deleteConversation}</span>
                </button>
              </>
            )}
          </div>
        </div>
        <div className="chat-head-sub">
          {/* One row that scrolls sideways when the team is large (the wheel scrolls it too). */}
          <div
            className={`team-chips ${moreChips ? 'more' : ''}`}
            ref={chipsRef}
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {waitingForTeam && <span className="team-chip auto-chip">✦ {t.chat.autoTeam}</span>}
            {conv.agents.map((a) => {
              const mPerm = effectiveMemberPermission(conv.settings.permission, a.permission);
              const capped = mPerm !== conv.settings.permission;
              const chipTitle = `${providerLabel(a.provider, providers)}${modelSummary(a, t) ? ` · ${modelSummary(a, t)}` : ''}${capped ? ` · ${t.permissions[mPerm].label}` : ''}\n${a.role}`;
              return (
                <span
                  key={a.id}
                  className={`team-chip ${active.includes(a.id) ? 'speaking' : ''}`}
                  style={{ ['--accent' as string]: providerColor(a.provider) }}
                  title={chipTitle}
                >
                  <MemberIdentity
                    target={{
                      provider: a.provider,
                      name: a.name,
                      role: a.role,
                      modelSummary: modelSummary(a, t) || undefined,
                      permissionLabel: capped ? t.permissions[mPerm].label : undefined,
                      providers,
                    }}
                    size="sm"
                    as="span"
                    className="team-chip-identity"
                    title={chipTitle}
                    after={capped ? <span className="muted small"> · {t.permissions[mPerm].label}</span> : undefined}
                  />
                </span>
              );
            })}
          </div>
          <div className="chat-head-badges">
            {task && (
              <a
                className="badge task-badge"
                href={hashFor({ page: 'task', id: task.group.id })}
                title={t.taskGroup.openProject(task.group.name)}
              >
                <BoardIcon size={12} />
                <span>{task.group.name}</span>
              </a>
            )}
            {!waitingForTeam && (
              <span className="badge" title={t.modes[conv.settings.mode].hint}>
                {t.modes[conv.settings.mode].label} ·{' '}
                {conv.settings.mode === 'relay' ? t.chat.hops(conv.settings.maxHops) : t.chat.rounds(conv.settings.rounds)}
              </span>
            )}
            <span className={`badge ${conv.settings.permission === 'full' ? 'danger' : ''}`}>
              {t.permissions[permissionLevel(conv.settings)].label}
            </span>
            {conv.schedule && (
              <button
                type="button"
                className={`badge schedule-badge ${scheduleTrouble(conv.schedule) ? 'warn' : ''} ${conv.schedule.enabled ? '' : 'off'}`}
                onClick={() => setScheduleOpen(true)}
                title={scheduleBadgeTitle(conv.schedule, t, lang)}
              >
                <ClockIcon size={12} />
                {/* Cut with an ellipsis when long (a condition can be): the whole of it is in the title. */}
                <span className="schedule-badge-text">
                  {describeRepeat(conv.schedule.repeat, t, lang)}
                  {/* The next time, and how the checks of what it waits for go, are in the title: the header has little room. */}
                  {conv.schedule.repeat.kind === 'event'
                    ? !conv.schedule.enabled && ` · ${t.schedule.paused}`
                    : !(conv.schedule.enabled && conv.schedule.nextRunAt !== undefined) && ` · ${scheduleState(conv.schedule, t, lang)}`}
                </span>
              </button>
            )}
            {conv.budgetStatuses?.map((bs) => (
              <BudgetBadge
                key={`${bs.scope}${bs.safetyNet ? ':safety' : ''}`}
                status={bs}
                onClick={
                  bs.scope === 'schedule'
                    ? () => setScheduleOpen(true)
                    : bs.scope === 'conversation'
                      ? () => {
                          setTeamFocusBudget(true);
                          setTeamOpen(true);
                        }
                      : undefined
                }
              />
            ))}
          </div>
        </div>
      </header>

      {/* Neutral, its dot amber, or blue while a card waits for the user (one amber place on the screen). The draft stays. */}
      {!connected && !gone && (
        <div className="banner offline-banner" role="status">
          <i className={decisions.length ? 'info' : 'warn'} aria-hidden />
          <span>{t.chat.offline}</span>
          <small>{t.chat.reconnecting}</small>
        </div>
      )}
      {/* What came in since the user last read this chat to its end: neutral, the colour stays on the cards. */}
      {revisit && revisitNote && (
        <div className="banner revisit-banner" role="status">
          {/* The words and Read from there wrap together (it goes under them where they would be too narrow); × stays at the end. */}
          <div className="revisit-main">
            <span className="revisit-text">
              {t.focus.revisit.since(
                revisit.members.map((m) => (m.lead ? m.name : `@${m.name}`)).join(t.common.listSeparator),
                revisit.replies,
                revisit.reviewed,
              )}
            </span>
            <button
              type="button"
              className="ghost small-button revisit-read"
              onClick={() => {
                // At once, before the note goes: the list grows as it goes, and from its end would follow new output again.
                stopFollowing();
                scrollInContainer(document.getElementById(REVISIT_LINE), { block: 'start', container: scroller.current });
                setRevisitNote(false);
              }}
            >
              {t.focus.revisit.read}
            </button>
          </div>
          <button
            type="button"
            className="icon-button revisit-dismiss"
            aria-label={t.focus.revisit.dismiss}
            title={t.focus.revisit.dismiss}
            onClick={() => setRevisitNote(false)}
          >
            ×
          </button>
        </div>
      )}

      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = followsAfterScroll(stick.current, lastSpot.current, el);
          settle(el);
        }}
        onClickCapture={(e) => {
          // Opening or folding part of a message (an activity row, Show more) leaves it where the reader
          // is looking: following would scroll what just opened out of view.
          // So does jumping between a reply and the lead agent's review of it.
          // So does going to something from focus reading's digest.
          if ((e.target as Element).closest('summary, [aria-expanded], [aria-pressed], .review-reply-link, .review-mark-tag, .focus-go'))
            stopFollowing();
          // Clicking a `[MM:SS]` inline code timestamp in a meeting summary jumps straight to that quote.
          if (meeting && meeting.segments.length) {
            const codeEl = (e.target as Element).closest('code');
            const raw = codeEl?.textContent?.trim();
            if (raw) {
              const cleaned = raw.replace(/^\[|\]$/g, '');
              const ms = parseMeetingTime(cleaned);
              if (ms !== undefined) {
                setAppPreview(null);
                setComputerOpen(false);
                setMeetingOpen(true);
                setMeetingJump({ ms, token: Date.now() });
              }
            }
          }
        }}
      >
        <div className="messages-inner">
          {meeting && (
            <MeetingCard
              meeting={meeting}
              panelOpen={meetingOpen}
              onOpenPanel={() => {
                setAppPreview(null);
                setComputerOpen(false);
                closeArtifact();
                setSideFollowUp(null);
                setMeetingOpen(true);
              }}
              onPauseToggle={() => {
                if (meeting.status === 'recording') {
                  void meetingManager.pause(conv.id).then(setMeeting, (err: Error) => setError(err.message));
                } else {
                  setAppPreview(null);
                  setComputerOpen(false);
                  closeArtifact();
                  setSideFollowUp(null);
                  setMeetingOpen(true);
                }
              }}
              onRequestSummarize={() => {
                setAppPreview(null);
                setComputerOpen(false);
                closeArtifact();
                setSideFollowUp(null);
                setMeetingOpen(true);
                setMeetingSummaryToken(Date.now());
              }}
            />
          )}
          {task?.purpose && (
            <div className="msg-system task-purpose-note">
              <span>{t.taskGroup.part.purpose(task.purpose)}</span>
            </div>
          )}
          {conv.messages.length === 0 && conv.agents.length > 0 && <TeamIntro conv={conv} />}
          {conv.messages.map((m, i) => {
            const item = (
              <MessageItem
                key={m.id}
                msg={m}
                convId={conv.id}
                cwd={conv.settings.cwd}
                permission={conv.settings.permission}
                agents={conv.agents}
                mentionNames={mentionNames}
                showRound={conv.settings.mode !== 'relay' && conv.settings.rounds > 1}
                applyState={running ? undefined : applyStates.get(m.id)}
                sharesTeam={Boolean(projectFolder)}
                running={running}
                onPreview={openReplyPreview}
                onPrefill={showComposer ? onUseStep : undefined}
                onExpandArtifact={openArtifact}
                artifactVersions={artifactVersionsByMsg.get(m.id)}
                onDiff={onDiff}
                onApply={onApply}
                onOpenFile={openFileInPanel}
                worktreesKey={resultWorktrees}
                onResend={showComposer ? onResend : undefined}
                onConfirmPlan={onConfirmPlan}
                onApplyPlanRec={onApplyPlanRec}
                onDismissPlanRec={onDismissPlanRec}
                onDeclinePlan={onDeclinePlan}
                latestPlan={m.id === latestPlanId}
                {...planAnswer(m, i)}
                fallbackStatus={m.id === lastDesignOrQuestion?.id ? fallbackStatus : undefined}
                scheduleText={m.plan ? conv.schedule?.text : undefined}
                onSavePlan={onSavePlan}
                onAdjustTeam={onAdjustTeam}
                onApproval={connected ? onApproval : undefined}
                onExplainApproval={connected ? onExplainApproval : undefined}
                showApproveForMeTip={conv.settings.permission === 'edit' && (conv.settings.approvals ?? 'ask') === 'ask'}
                onRetry={showComposer ? onRetry : undefined}
                waitingAnswer={askIds.has(m.id)}
                clarifyDesign={askIds.has(m.id) && Boolean(conv.pause?.clarifyDesign)}
                othersWaiting={askIds.has(m.id) ? othersWaiting(m.id) : undefined}
                answerLater={answerLaterIds.has(m.id)}
                onSkipQuestion={showComposer ? onSkipQuestion : undefined}
                onDelegateAsk={showComposer && connected && !running ? onDelegateAsk : undefined}
                connected={connected}
                onSideFollowUp={openSideFollowUp}
                canSideFollowUp={explainSideActionAllowed({
                  replyExists: true,
                  isAgentReply: m.author.kind === 'agent',
                  isDone: m.status === 'done',
                  isPassed: Boolean(m.passed),
                  hasReplyText: m.parts.some((p) => p.type === 'text' && Boolean(p.text.trim())),
                  afterCutoff: i > cutoff,
                  memberPresent: m.author.kind === 'agent' && (memberIds.has(m.author.agentId) || m.author.agentId === LEAD_SKILL_AGENT_ID),
                  threadBusy: false,
                  convDeleted: false,
                  budgetExceeded: false,
                })}
                sideFollowUps={sideFollowUpsByMsg.get(m.id)}
                activeSideFollowUp={sideFollowUp && sideFollowUp.messageId === m.id ? sideFollowUp : null}
                onShare={onShare}
                onBranch={onBranch}
                marks={marks.get(m.id)}
                focus={focusOn}
                onUseStep={showComposer ? onUseStep : undefined}
                leadReview={m.plan || m.review ? Boolean(conv.settings.leadReview) : undefined}
                readNext={m.review && m.review.status !== 'ready' ? i > nextReview : undefined}
                onReviewAgain={
                  showComposer &&
                  connected &&
                  mayReviewAgain({
                    busy: running,
                    paused: Boolean(conv.pause),
                    queued: Boolean(conv.queue?.length),
                    unfinished: unfinishedReview(m.review),
                    last: i === conv.messages.length - 1,
                  })
                    ? onReviewAgain
                    : undefined
                }
                onReadTaskMessages={canReadTaskNow && activeHandBack?.id === m.id ? onReadTaskMessages : undefined}
                onApproveTask={canApproveTask && activeHandBack?.id === m.id ? onApproveTask : undefined}
                onShareTask={canShareTask && activeHandBack?.id === m.id ? onShareTask : undefined}
                onLeadReview={onLeadReview}
                latestChecks={m.checks ? m.id === latestChecksId : undefined}
                onRecheckChecks={onRecheckChecks}
                onSkipChecks={onSkipChecks}
                onFixChecks={onFixChecks}
                onApplyAnyway={onApplyAnyway}
                onEditProposal={onEditProposal}
                hasSchedule={Boolean(conv.schedule)}
                commandsKey={commandsKey}
              />
            );
            // A branch: a line after the messages copied from the conversation it comes from (a shared
            // page skips it: see messageElements).
            const stages = usage.get(m.id);
            return (
              <Fragment key={m.id}>
                {m.id === digestAt && focusDigest}
                {item}
                {stages && <QuestionUsage messages={stages} />}
                {conv.branch?.afterId === m.id && (
                  <div className="branch-divider">
                    <BranchFrom branch={conv.branch} conversations={conversations} className="branch-divider-label" />
                  </div>
                )}
                {revisit?.afterId === m.id && i < conv.messages.length - 1 && (
                  <div className="revisit-divider" id={REVISIT_LINE}>
                    <span>{t.focus.revisit.divider}</span>
                  </div>
                )}
              </Fragment>
            );
          })}
          {notReadyCard && notReady && (
            <section className="preview-ready not-ready" aria-label={t.appPreview.notReadyTitle}>
              <span className="preview-ready-icon" aria-hidden="true">
                <PreviewIcon size={22} />
              </span>
              <div className="preview-ready-text">
                <strong>{t.appPreview.notReadyTitle}</strong>
                <span className="muted small">{notReady.problem}</span>
              </div>
              {showComposer && (
                <button
                  type="button"
                  className="ghost preview-fix"
                  onClick={() => onUseStep(`@${notReady.agentName} ${t.appPreview.notReadyDraft(notReady.problem)}`)}
                >
                  {t.appPreview.askFix(notReady.agentName)}
                </button>
              )}
            </section>
          )}
          {readyCard && ready && (
            <section className="preview-ready" aria-label={t.appPreview.readyTitle}>
              <span className="preview-ready-icon" aria-hidden="true">
                <PreviewIcon size={22} />
              </span>
              <div className="preview-ready-text">
                <strong>{t.appPreview.readyTitle}</strong>
                <span className="muted small">
                  <code dir="auto">{ready.shown}</code> · @{ready.agentName}
                </span>
              </div>
              <button type="button" className="primary" onClick={openReady}>
                {t.appPreview.open}
              </button>
            </section>
          )}
          {focusOn && !digestAt && focusDigest}
        </div>
      </div>

      <div className="composer-dock">
        {/* In the middle above the message box, over the messages' last lines (styles.css). */}
        {behind && (
          <button
            type="button"
            className="to-end"
            onMouseDown={(e) => e.preventDefault()}
            onClick={toEnd}
            aria-label={t.chat.toEnd}
            title={t.chat.toEnd}
          >
            <ArrowDownIcon size={18} />
          </button>
        )}
        {questions.length > 0 && pending.length === 0 && (
          <button
            type="button"
            className="approval-banner"
            onClick={() => {
              stopFollowing();
              scrollInContainer(document.getElementById(`ask-${questions[0]!.id}`), {
                behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                block: 'center',
                container: scroller.current,
              });
            }}
          >
            {stepsOnly ? `☑ ${t.stepCard.banner(askers)}` : `❓ ${t.chat.asking(askers)}`}
          </button>
        )}
        {error && (
          <div className="error-line" role="alert">
            {error}
            <button className="icon-button" onClick={() => setError('')} aria-label={t.common.close}>
              ×
            </button>
          </div>
        )}
        {state.preparing && (
          <p className="preparing-line" role="status">
            {t.chat.preparingTracking}
          </p>
        )}
        {/* Who works now, while the team answers (not while the lead agent designs or reviews). */}
        {(() => {
          // While the team answers (not while the lead member designs or reviews); after it, while a member failed.
          const states = memberStates(
            conv.messages,
            conv.agents,
            active,
            lead ? { provider: lead.provider, name: t.settings.lead } : undefined,
          );
          if (running && !designing && !reviewing && states.length)
            return <TeamStatus states={states} running onRetry={showComposer ? (id) => void onRetry(id) : undefined} />;
          if (!running && !designing && failedRound(states))
            return (
              <TeamStatus
                states={states.filter((s) => s.state !== 'wait')}
                running={false}
                onRetry={showComposer ? (id) => void onRetry(id) : undefined}
              />
            );
          return null;
        })()}
        {/* Not while a card waits for the user: then it is the user the team waits for. */}
        {slow && running && !decisions.length && (
          <p className="still-working" role="status">
            <span>{t.chat.stillWorking}</span>
          </p>
        )}
        <QueueTray
          queue={conv.queue ?? []}
          state={awaitingConfirm || designing ? 'confirm' : reviewing ? 'review' : running ? 'busy' : checksHeld ? 'checks' : 'stopped'}
          onSendNow={() => send('', [], sendsStop(true, { running, locked: awaitingConfirm || designing, reviewing }))}
          onWithdraw={withdraw}
        />
        {taskGroup && conv.heldOpening && (
          <div
            className={`discovery-bar held-opening-bar${conv.heldOpening.error ? ' warn' : ''}`}
            role="region"
            aria-label={t.taskGroup.heldOpening.barLabel}
          >
            <div className="discovery-bar-copy">
              <strong>
                {conv.heldOpening.error
                  ? t.taskGroup.heldOpening.titleFailed
                  : conv.heldOpening.waitsFor.length
                    ? t.taskGroup.heldOpening.title
                    : t.taskGroup.heldOpening.titleReady}
              </strong>
              {conv.heldOpening.error ? (
                <span className="task-review-undone">{t.taskGroup.heldFailed(conv.heldOpening.error)}</span>
              ) : (
                conv.heldOpening.waitsFor.length > 0 && (
                  <span className="muted small">{t.taskGroup.heldOpening.waitsFor(conv.heldOpening.waitsFor)}</span>
                )
              )}
              <details className="task-plan-message held-opening-preview">
                <summary className="small">{t.taskGroup.heldOpening.preview}</summary>
                <p>{conv.heldOpening.message}</p>
              </details>
            </div>
            <div className="held-opening-actions">
              <button
                type="button"
                className="ghost small-button"
                disabled={!connected || running || openingBusy}
                onClick={async () => {
                  setOpeningBusy(true);
                  setError('');
                  try {
                    await api.discardTaskOpening(conv.id);
                    await onChanged();
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setOpeningBusy(false);
                  }
                }}
              >
                {t.taskGroup.heldOpening.discard}
              </button>
              <button
                type="button"
                className="primary small-button"
                disabled={!connected || running || openingBusy}
                onClick={async () => {
                  setOpeningBusy(true);
                  setError('');
                  try {
                    await api.openTaskNow(conv.id);
                    await onChanged();
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setOpeningBusy(false);
                  }
                }}
              >
                {conv.heldOpening.error ? t.taskGroup.heldOpening.retryStart : t.taskGroup.heldOpening.startNow}
              </button>
            </div>
          </div>
        )}
        {isDiscovery &&
          taskGroup &&
          (() => {
            const d = t.taskGroup.discovery;
            const synth = conv.briefSynthesis;
            const synthState = synth?.state;
            const mode = discoveryMode;
            const hasLeadReply = hasDiscoveryLeadReply(conv.messages);
            const answeredLead = hasUserAnsweredDiscoveryLead(conv.messages);
            const canAct = discoveryBarActionAllowed(true, connected, running, answeredLead, Boolean(synthState));
            const barClass =
              mode === 'ready' || mode === 'plan-proposed' || mode === 'with-tasks'
                ? 'discovery-bar ready'
                : mode === 'failed'
                  ? 'discovery-bar warn'
                  : 'discovery-bar';
            const showSpinner = mode === 'synthesizing' || mode === 'plan-planning' || mode === 'plan-starting';
            const title =
              mode === 'synthesizing'
                ? d.barSynthesizingTitle
                : mode === 'ready'
                  ? d.barReadyTitle
                  : mode === 'failed'
                    ? d.barFailedTitle
                    : mode === 'plan-planning'
                      ? d.barPlanPlanningTitle
                      : mode === 'plan-starting'
                        ? d.barPlanStartingTitle
                        : mode === 'plan-proposed'
                          ? d.barPlanProposedTitle
                          : mode === 'with-tasks'
                            ? d.barCompletedTitle
                            : d.barTitle;
            const hint =
              mode === 'synthesizing'
                ? d.barSynthesizingHint
                : mode === 'ready'
                  ? synth?.draft?.summary || d.barReadyHint
                  : mode === 'failed'
                    ? synth?.error || d.barFailedTitle
                    : mode === 'plan-planning'
                      ? d.barPlanPlanningHint
                      : mode === 'plan-starting'
                        ? d.barPlanStartingHint
                        : mode === 'plan-proposed'
                          ? d.barPlanProposedHint
                          : mode === 'with-tasks'
                            ? d.barCompletedHint
                            : !answeredLead
                              ? hasLeadReply
                                ? d.barNeedAnswerHint
                                : d.barWaitingLeadHint
                              : d.barHint;
            const openBriefDialog = () => {
              setBriefOpenedFromLink(false);
              setBriefDialogOpen(true);
            };
            const startBriefInBackground = (force = false) => {
              if (briefStartingRef.current) return;
              briefStartingRef.current = true;
              setBriefStarting(true);
              setError('');
              void api
                .synthesizeProjectBrief(taskGroup.id, conv.id, force)
                .then(() => onChanged())
                .catch((e: Error) => setError(e.message))
                .finally(() => {
                  briefStartingRef.current = false;
                  setBriefStarting(false);
                });
            };
            return (
              <div className={barClass} role="region" aria-label={d.barLabel}>
                <div className="discovery-bar-copy">
                  <strong className="discovery-bar-heading">
                    {showSpinner && <LogoSpinner size={14} />}
                    <span>{title}</span>
                  </strong>
                  <span className="muted small">{hint}</span>
                </div>
                <div className="discovery-bar-actions">
                  {mode === 'synthesizing' && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={!connected || briefStopping}
                      onClick={() => {
                        setBriefStopping(true);
                        void api
                          .cancelProjectBriefSynthesis(taskGroup.id, conv.id)
                          .then(() => onChanged())
                          .catch((e: Error) => setError(e.message))
                          .finally(() => setBriefStopping(false));
                      }}
                    >
                      {d.stopSynthesize}
                    </button>
                  )}
                  {(mode === 'plan-planning' || mode === 'plan-starting') && (
                    <a className="primary small-button" href={hashFor({ page: 'task', id: taskGroup.id })}>
                      {d.barOpenProject}
                    </a>
                  )}
                  {mode === 'plan-proposed' && (
                    <>
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={!canAct || briefStarting}
                        onClick={() => startBriefInBackground(false)}
                      >
                        {d.barUpdateGoal}
                      </button>
                      <a className="primary small-button" href={hashFor({ page: 'task', id: taskGroup.id })}>
                        {d.barReviewPlan}
                      </a>
                    </>
                  )}
                  {mode === 'with-tasks' && (
                    <a className="primary small-button" href={hashFor({ page: 'task', id: taskGroup.id, adjustments: true })}>
                      {d.barOpenAdjustments}
                    </a>
                  )}
                  {(mode === 'initial' || mode === 'ready' || mode === 'failed') && (
                    <>
                      {mode === 'initial' &&
                        hasLeadReply &&
                        !answeredLead &&
                        delegateAskAllowed({
                          waiting: true,
                          running,
                          connected,
                          unattended: false,
                          restrictedCard: false,
                        }) && (
                          <button
                            type="button"
                            className="ghost small-button"
                            title={d.delegateTechTitle}
                            onClick={() => {
                              setError('');
                              api.send(conv.id, buildDelegateReplyMessage(lang, 'discovery'), []).catch((e: Error) => setError(e.message));
                            }}
                          >
                            {d.delegateTech}
                          </button>
                        )}
                      <button
                        type="button"
                        className="primary small-button"
                        disabled={!canAct || (mode === 'initial' && briefStarting)}
                        onClick={() => (mode === 'initial' ? startBriefInBackground(false) : openBriefDialog())}
                      >
                        {mode === 'ready' ? d.barReviewDraft : mode === 'failed' ? d.barReviewError : d.finalize}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })()}
        {showComposer && (
          <Composer
            sources={sources}
            followUpChoice={allowsFollowUpRoute ? followUpChoice : undefined}
            selectedName={allowsFollowUpRoute ? selectedMember?.name : undefined}
            selectedAgentId={allowsFollowUpRoute ? selectedMember?.id : undefined}
            onChooseFollowUp={chooseFollowUp}
            autoFocus={focusComposer}
            agents={conv.agents}
            leadKey={lead ? `${lead.provider}:${lead.account ?? ''}` : ''}
            running={running}
            commandRunning={command}
            held={held}
            canContinue={hasUserMessage}
            locked={awaitingConfirm || designing}
            reviewing={reviewing}
            steering={Boolean(conv.settings.steer)}
            skipQuestion={questions.length > 0}
            queued={Boolean(conv.queue?.length)}
            autoTeam={autoTeam}
            decisions={decisions.length}
            decisionInView={decisionInView}
            onDecisions={toDecision}
            placeholder={
              // Nothing can be sent while its folder is held: say why, and how it ends.
              held
                ? command
                  ? t.chat.placeholderCommand
                  : t.chat.placeholderHeld
                : designing
                  ? t.chat.placeholderDesigning
                  : awaitingConfirm
                    ? t.chat.placeholderConfirm
                    : questions.length > 0
                      ? t.chat.placeholderAnswer(askers)
                      : reviewing
                        ? t.chat.placeholderReviewing
                        : running
                          ? conv.settings.steer
                            ? t.chat.placeholderSteer
                            : t.chat.placeholderBusy
                          : waitingForTeam
                            ? t.chat.placeholderAuto
                            : autoTeam
                              ? t.chat.placeholderNext
                              : conv.settings.mode === 'relay' && conv.agents[0]
                                ? t.chat.placeholderRelay(conv.agents[0].name)
                                : t.chat.placeholder
            }
            onSend={send}
            loadSkills={loadSkills}
            onStop={() => api.stop(conv.id).catch((e: Error) => setError(e.message))}
            chatId={conv.id}
            onContinue={() => send('', [])}
            restore={restore}
            attachFile={attachFile}
          />
        )}
      </div>

      {diff && <DiffModal title={diff.title} load={diff.load} onClose={() => setDiff(null)} />}

      {scheduleOpen && (
        <Deferred
          onClose={() => {
            setScheduleOpen(false);
            setProposalForm(undefined);
          }}
        >
          <ScheduleDrawer
            key={proposalForm?.messageId ?? 'schedule'}
            conv={conv}
            running={running}
            leadKey={lead ? `${lead.provider}:${lead.account ?? ''}` : ''}
            proposal={proposalForm}
            onClose={() => {
              setScheduleOpen(false);
              setProposalForm(undefined);
            }}
            onEditTeam={() => {
              setScheduleOpen(false);
              setProposalForm(undefined);
              setTeamOpen(true);
            }}
          />
        </Deferred>
      )}
      {briefDialogOpen &&
        briefDialogAllowed &&
        taskGroup &&
        conv.taskRole === 'discovery' &&
        (() => {
          let latestMessageId: string | undefined;
          for (let i = conv.messages.length - 1; i >= 0; i--) {
            const m = conv.messages[i]!;
            if (m.author.kind === 'user' && !m.taskWake && !m.autoFix && m.eventSource !== 'job') {
              latestMessageId = m.id;
              break;
            }
            if (m.author.kind === 'agent' && m.status === 'done') {
              latestMessageId = m.id;
              break;
            }
          }
          return (
            <ProjectBriefDialog
              group={taskGroup}
              convId={conv.id}
              synthesis={conv.briefSynthesis}
              openedFromLink={briefOpenedFromLink}
              latestMessageId={latestMessageId}
              answeredLead={hasUserAnsweredDiscoveryLead(conv.messages)}
              hasExecutionTasks={Boolean(conversations?.some((c) => c.groupId === taskGroup.id && c.taskRole !== 'discovery'))}
              onClose={() => closeBriefDialog(conv.id)}
              onSaved={onChanged}
            />
          );
        })()}
      {teamOpen && (
        <TeamDrawer
          conv={conv}
          inProject={Boolean(taskGroup?.task?.root)}
          inheritedTechDepth={resolveTechDepth(undefined, taskGroup?.task?.techDepth, globalTechDepth)}
          providers={providers}
          catalog={catalog}
          running={running}
          reviewing={reviewing}
          leadText={leadText}
          focusBudget={teamFocusBudget}
          onClose={() => {
            setTeamOpen(false);
            setTeamFocusBudget(false);
          }}
          onError={setError}
        />
      )}
      {filesOpen && (
        <Deferred onClose={() => setFilesOpen(false)}>
          <FileBrowser conv={conv} onPreview={openFilePreview} onClose={() => setFilesOpen(false)} />
        </Deferred>
      )}
      {share && (
        <Deferred onClose={() => setShare(null)}>
          <ShareDialog conv={conv} upTo={share.upTo} chat={() => chatRef.current} onClose={() => setShare(null)} />
        </Deferred>
      )}
      {whiteboardOpen && (
        <Deferred onClose={() => setWhiteboardOpen(false)}>
          <WhiteboardPanel
            scope={whiteboardScope.scope}
            scopeId={whiteboardScope.scopeId}
            board={whiteboard}
            onBoardChange={setWhiteboard}
            variant="panel"
            targetConversationId={conv.id}
            onClose={() => setWhiteboardOpen(false)}
            onResize={resizePreview}
            onProjectAction={(res) => {
              if (res.kind === 'project' && res.groupId) {
                onChangedRef.current();
                location.hash = hashFor({ page: 'task', id: res.groupId });
              }
            }}
          />
        </Deferred>
      )}
      {meetingOpen && (
        <Deferred onClose={() => setMeetingOpen(false)}>
          <MeetingPanel
            conv={conv}
            meeting={meeting}
            onMeeting={(next) => {
              setMeeting(next);
              meetingManager.syncFromMeeting(next);
            }}
            jumpTarget={meetingJump}
            openSummaryToken={meetingSummaryToken}
            onClose={() => setMeetingOpen(false)}
            onResize={resizePreview}
            onAskTeam={(draft, frameFile) => {
              setRestore({ text: draft, once: true });
              if (frameFile) setAttachFile({ file: frameFile, token: Date.now() });
            }}
            onAttachFrame={(frameFile) => setAttachFile({ file: frameFile, token: Date.now() })}
            onError={setError}
          />
        </Deferred>
      )}
      {activeArtifactKey && (
        <HtmlWidgetPanel
          convId={conv.id}
          artifacts={artifacts}
          activeKey={activeArtifactKey}
          agents={conv.agents}
          latestReplyId={latestFinishedReply?.id}
          onSelectKey={(key) => selectArtifact(key)}
          onPrefill={showComposer ? onUseStep : undefined}
          onSendMessage={showComposer && connected ? (text, attachments) => send(text, attachments ?? []) : undefined}
          onMemberRequested={(kind, afterKey) => setPendingArtifactUpdate({ kind, afterKey })}
          onPreviewFile={(messageId, path) => {
            const msg = conv.messages.find((m) => m.id === messageId);
            openReplyPreview(messageId, msg?.agentName ?? '', path);
          }}
          onResize={resizePreview}
          onClose={closeArtifact}
        />
      )}
      {sideFollowUp && sideFollowUpReply && (
        <SideFollowUpPanel
          convId={conv.id}
          target={sideFollowUp}
          reply={sideFollowUpReply}
          agents={conv.agents}
          threads={conv.sideFollowUps}
          canSend={
            conv.messages.findIndex((m) => m.id === sideFollowUpReply.id) > cutoff &&
            sideFollowUpReply.author.kind === 'agent' &&
            sideFollowUpReply.status === 'done' &&
            !sideFollowUpReply.passed &&
            (memberIds.has(sideFollowUpReply.author.agentId) || sideFollowUpReply.author.agentId === LEAD_SKILL_AGENT_ID)
          }
          connected={connected}
          onSelectTarget={setSideFollowUp}
          onResize={resizePreview}
          onClose={() => setSideFollowUp(null)}
        />
      )}
      {computerOpen && (
        <Deferred onClose={() => setComputerOpen(false)}>
          <ComputerPanel convId={conv.id} onClose={() => setComputerOpen(false)} onResize={resizePreview} />
        </Deferred>
      )}
      {appPreview && (
        <Deferred onClose={() => setAppPreview(null)}>
          <AppPreview
            key={JSON.stringify(appPreview.request)}
            convId={conv.id}
            target={appPreview}
            agents={conv.agents}
            latestFinishedReply={latestFinishedReply}
            worktrees={conv.worktrees}
            permission={conv.settings.permission}
            collapsed={previewHidden}
            onCollapse={setPreviewHidden}
            onResize={resizePreview}
            onClose={() => {
              setAppPreview(null);
              setPreviewHidden(false);
            }}
            onFeedback={showComposer ? onUseStep : undefined}
            onSendMessage={showComposer && connected ? (text, attachments) => send(text, attachments ?? []) : undefined}
          />
        </Deferred>
      )}
    </div>
  );
}

function DiffModal({ title, load, onClose }: { title: string; load: () => Promise<string>; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, onClose);

  useEffect(() => {
    load().then(setText, (e: Error) => setError(e.message));
  }, [load]);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        ref={dialog}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{title}</h2>
          <DialogClose onClick={onClose} />
        </header>
        {error ? (
          <p className="error-line">{error}</p>
        ) : text === null ? (
          <Loading />
        ) : text.trim() ? (
          <DiffView text={text} />
        ) : (
          <p className="muted">{t.chat.noDiff}</p>
        )}
      </div>
    </div>
  );
}

/**
 * "Continued from <the conversation it was branched from>", a link while that conversation is there:
 * after the chat's title, and after the messages copied from it.
 */
function BranchFrom({
  branch,
  conversations,
  className,
}: {
  branch: ConversationBranch;
  conversations?: ConversationSummary[];
  className: string;
}) {
  const t = useT();
  const source = branchSource(branch, conversations);
  return (
    <span className={className}>
      <BranchIcon size={14} />
      <span className="branch-from">{t.message.continuedFrom}</span>
      {source.gone ? (
        <span className="branch-source" title={`${source.title}${t.message.branchGone} · ${t.message.branchGoneTitle}`}>
          {source.title}
          {t.message.branchGone}
        </span>
      ) : (
        <a className="branch-source" href={hashFor({ page: 'chat', id: branch.fromId })} title={source.title}>
          <span className="branch-source-text">{source.title}</span>
          <span className="inline-link-icon" aria-hidden="true">
            <ArrowUpRightIcon size={13} />
          </span>
        </a>
      )}
    </span>
  );
}

function TeamIntro({ conv }: { conv: Conversation }) {
  const t = useT();
  return (
    <div className="team-intro">
      <h2>{t.chat.teamReady}</h2>
      <p className="muted">{t.modes[conv.settings.mode].hint}</p>
      <div className="intro-grid">
        {conv.agents.map((a, i) => {
          const target = {
            provider: a.provider,
            name: a.name,
            role: a.role,
            modelSummary: modelSummary(a, t) || undefined,
          };
          return (
            <div key={a.id} className="intro-card" style={{ ['--accent' as string]: providerColor(a.provider) }}>
              <div className="intro-head">
                <MemberAvatarButton target={target} size="md" />
                <div className="intro-head-text">
                  <MemberIdentity target={target} showAvatar={false} className="intro-name-identity" />
                  <div className="muted small">
                    {providerLabel(a.provider)}
                    {modelSummary(a, t) ? ` · ${modelSummary(a, t)}` : ''}
                    {conv.settings.mode === 'relay' && i === 0 ? ` · ${t.chat.leader}` : ''}
                  </div>
                </div>
              </div>
              {a.role.trim() ? <RoleText text={a.role.trim()} lines={6} /> : <p className="intro-role">{t.chat.noRole}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TeamDrawer({
  conv,
  providers,
  catalog,
  running,
  reviewing,
  leadText,
  onClose,
  onError,
  inProject,
  inheritedTechDepth,
  focusBudget,
}: {
  conv: Conversation;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  running: boolean;
  /** The chat works in a folder of a project's: Full access asks first. */
  inProject?: boolean;
  /** Effective inherited technical explanation depth (project default or global default) for the "Use default" label. */
  inheritedTechDepth?: TechDepth;
  /** Scroll to and focus the soft budget limit input when opened from the header budget badge. */
  focusBudget?: boolean;
  /** The team has answered and the lead agent reviews its replies. */
  reviewing: boolean;
  leadText: string;
  onClose: () => void;
  onError: (s: string) => void;
}) {
  const { t, lang } = useI18n();
  const { maxTeamAgents } = useLimits();
  // While the lead agent's design waits for confirmation, the drawer edits that design: saving it
  // settles the design with the team as edited.
  const pending = pendingPlan(conv.messages)?.plan;
  const { team: current, proposed } = useMemo(
    () => teamToEdit({ agents: conv.agents, settings: conv.settings }, pending),
    [conv.agents, conv.settings, pending],
  );
  /** The team as it was when the draft was copied from it. */
  const [base, setBase] = useState<Team>(current);
  const [team, setTeam] = useState<Team>(current);
  const [budgetDraft, setBudgetDraft] = useState(() => budgetToDraft(conv.budget));
  const parsedBudget = parseBudgetDraft(budgetDraft);
  const budgetChanged = !parsedBudget.error && !sameBudget(parsedBudget.value, conv.budget);
  const [checksEditorVersion, setChecksEditorVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  /** The lead agent is changing the team at the user's request. */
  const [revising, setRevising] = useState(false);
  /** The lead agent writes the team checks (in the editor's advanced settings): Save waits for it. */
  const [checksDrafting, setChecksDrafting] = useState(false);
  // Auto team: there are members to edit once the lead agent has designed a team.
  const members = !conv.settings.autoTeam || current.agents.length > 0;
  const problems = teamProblems(team, t, { members, maxAgents: maxTeamAgents });
  const dialog = useRef<HTMLElement>(null);
  const budgetInputRef = useRef<HTMLInputElement>(null);
  useDialog(dialog, onClose);
  useEffect(() => {
    if (!focusBudget) return;
    requestAnimationFrame(() => {
      scrollInContainer(budgetInputRef.current, { block: 'center' });
      budgetInputRef.current?.focus({ preventScroll: true });
    });
  }, [focusBudget]);

  // The team can change while the drawer is open (e.g. the lead agent designs it): follow it until
  // the user edits; after that, saving would overwrite it, so ask to reload first.
  const status = draftStatus(base, team, current);
  // While the team replies, the lead review and steering boxes alone are saved on their own (the rest waits for it).
  const switches = savesSwitchesAlone(base, team, running, proposed);
  const reviewOnly = switches.length > 0;
  const reload = useCallback(() => {
    setBase(current);
    setTeam(current);
    setBudgetDraft(budgetToDraft(conv.budget));
    // The checks editor keeps its own text and unfinished rows until the draft is reloaded.
    setChecksEditorVersion((version) => version + 1);
  }, [current, conv.budget]);
  useEffect(() => {
    if (status === 'refresh') reload();
  }, [status, reload]);

  const budgetOnly = running && !proposed && budgetChanged && JSON.stringify(base) === JSON.stringify(team);

  const save = async () => {
    if (parsedBudget.error) return;
    setSaving(true);
    try {
      if (reviewOnly || budgetOnly) {
        if (switches.includes('leadReview')) await api.setLeadReview(conv.id, Boolean(team.settings.leadReview));
        if (switches.includes('steer')) await api.setSteer(conv.id, Boolean(team.settings.steer));
        if (budgetChanged) await api.updateConversation(conv.id, { budget: parsedBudget.value ?? null });
        onClose();
        return;
      }
      // While the lead agent has not designed a team yet, only the settings can change.
      const change = {
        ...(members ? { agents: team.agents, settings: team.settings } : { settings: team.settings }),
        ...(budgetChanged ? { budget: parsedBudget.value ?? null } : {}),
      };
      await orCreateCwd(
        (createCwd) => api.updateConversation(conv.id, { ...change, createCwd }),
        (missing) => confirm(t.chat.confirmCreateCwd(missing)),
      );
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="drawer-scrim" onClick={onClose}>
      <aside
        ref={dialog}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t.chat.teamSettings}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{t.chat.teamSettings}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <p className="muted small">{t.chat.drawerNote}</p>
        {proposed && <p className="small drawer-pending">{t.chat.drawerPending}</p>}
        {conv.schedule?.enabled && (
          <p className="schedule-note small">
            <ClockIcon size={14} />
            {t.schedule.teamNote(describeRepeat(conv.schedule.repeat, t, lang))}
          </p>
        )}
        {/* Before the lead agent has designed a team there are no members to change. */}
        {members && (
          <TeamReviser
            convId={conv.id}
            team={team}
            base={base}
            blocked={status === 'conflict'}
            leadText={leadText}
            onChange={setTeam}
            onBusy={setRevising}
          />
        )}
        {/* While the lead agent changes the team, it holds still. */}
        <fieldset className="team-fieldset" disabled={revising}>
          <TeamEditor
            value={team}
            onChange={setTeam}
            providers={providers}
            catalog={catalog}
            members={members}
            proposed={proposed}
            leadLabel={leadText}
            schedule={conv.schedule}
            convId={conv.id}
            inProject={inProject}
            inheritedTechDepth={inheritedTechDepth}
            onDrafting={setChecksDrafting}
            checksEditorVersion={checksEditorVersion}
            beforeChecks={
              <BudgetFields
                value={budgetDraft}
                onChange={setBudgetDraft}
                disabled={revising}
                error={parsedBudget.error}
                costInputRef={budgetInputRef}
              />
            }
          />
        </fieldset>
        <footer className="drawer-foot">
          {status === 'conflict' ? (
            <span className="error-line">
              {t.chat.drawerChanged}{' '}
              <button type="button" className="link-button" onClick={reload}>
                {t.chat.drawerReload}
              </button>
            </span>
          ) : (
            problems[0] && <span className="error-line">{problems[0]}</span>
          )}
          {running && (
            <span className="muted small">
              {reviewing ? t.chat.drawerReviewing : t.chat.drawerBusy}
              {!proposed && status !== 'conflict' && t.chat.drawerBusyReview}
            </span>
          )}
          <button className="ghost" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            className="primary"
            disabled={
              saving ||
              revising ||
              checksDrafting ||
              Boolean(parsedBudget.error) ||
              status === 'conflict' ||
              (!(reviewOnly || budgetOnly) && (running || problems.length > 0))
            }
            onClick={save}
          >
            {t.common.save}
          </button>
        </footer>
      </aside>
    </div>
  );
}

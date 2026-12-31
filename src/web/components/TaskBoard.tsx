import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import {
  LEDGER_CATEGORIES,
  LEDGER_LIMITS,
  PROJECT_ASK_LIMITS,
  PROJECT_ASK_TARGET,
  PROJECT_BRIEF_FILENAME,
  TASK_CARD_STATUSES,
  TASK_LIMITS,
  TASK_PROGRESS_BUCKETS,
  cwdSettings,
  isFolderAttachment,
  projectRootsOf,
  type Conversation,
  type ConversationGroup,
  type ConversationSummary,
  type LedgerCategory,
  type PlannedThread,
  type ProjectAskEntryKind,
  type ProjectAskThread,
  type ProjectLedgerEntry,
  type ProjectPlan,
  type TaskAutomation,
  type TaskPartAction,
  type TaskBoard as Board,
  type TaskCard,
  type TaskCardStatus,
  type TaskThread,
  type TechDepth,
  type WhiteboardView,
} from '../../shared/types';
import {
  buildPlanQuestionExplainPrompt,
  planTechDefaultsBlocking,
  resolveTechDepth,
  techDefaultsCollapsedByDefault,
} from '../../shared/communication';
import {
  composerShowsIdleBroadcastHint,
  defaultProjectMessageTarget,
  messageTargetKind,
  projectAskEntryWakesTask,
  projectAskScenario,
  projectAskShowsDiagnose,
  resolveAutoOpenProjectAsk,
  summarizeProjectAsks,
} from '../../shared/projectAsk';
import { api, projectFilesId, type AttachmentUpload } from '../api';
import { PREVIEW_WIDTH_KEY, storedPreviewWidth, type PreviewSelection } from '../appPreview';
import { navigate } from '../App';
import {
  buildProjectDiagnosePrompt,
  buildProjectPrioritizePrompt,
  projectAskStarters,
  readProjectAskSeen,
  writeProjectAskSeen,
} from '../projectAsk';
import { BudgetBadge } from './BudgetFields';
import { checkBudgetScope, emptyBudgetUsage } from '../../shared/budget';
import { OPEN_ADJUSTMENTS, OPEN_PENDING_LEDGER, OPEN_PENDING_MESSAGE } from '../alerts';
import { useI18n, useT } from '../i18n';
import { hashFor, type ProjectSection } from '../route';
import { parseScrollEdge, prefersReducedMotion, scrollInContainer } from '../scroll';
import { siteDocUrl } from '../siteDocs';
import {
  CARD_SORTS,
  COLUMN_CARDS,
  DESKTOP,
  PROJECT_GOAL_FOLD_LINES,
  adjustmentJumpAlign,
  adjustmentJumpFollowsResize,
  awaitsReview,
  heldBy,
  boardCardsHeight,
  boardColumns,
  boardProgress,
  cardsByThread,
  decisionThreads,
  previewCardCount,
  projectGoalExceedsLines,
  projectGoalFolds,
  projectGoalShowsToggle,
  projectProgress,
  offersReadNow,
  taskAutomationState,
  taskDecision,
  taskFinished,
  taskThreads,
  type CardSort,
  type HeldStatus,
} from '../taskGroups';
import { describeRepeat, scheduleTrouble } from '../schedule';
import { hasUnshared, type TaskView } from '../taskMap';
import { convStatus, formatBytes, relativeTime, statusLabel } from '../util';
import { insertTranscript } from '../voice';
import '../taskBoard.css';
import {
  INITIAL_LEDGER_PANEL_STATE,
  hasActiveLedgerFilters,
  ledgerCategoryCounts,
  ledgerEmptyKind,
  ledgerPanelReducer,
  shownLedgerEntries,
  type LedgerCategoryFilter,
} from '../projectLedger';
import {
  ArrowUpRightIcon,
  BoardIcon,
  ChevronIcon,
  ClockIcon,
  FolderIcon,
  MailIcon,
  MoreIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  SlidersIcon,
  SparkleIcon,
  TrashIcon,
  WhiteboardIcon,
} from './icons';
import { Deferred, lazyPart } from './Deferred';
import { ProjectMessages } from './ProjectMessages';
import { CrossProjectPanel } from './CrossProjectPanel';
import { ProjectAskPanel } from './ProjectAskPanel';
import { ProjectSectionNav } from './ProjectSectionNav';
import { PendingProjectMessages } from './PendingProjectMessages';
import { ProjectAdjustments, ProjectAdjustmentToggle } from './ProjectAdjustments';
import { ProjectFolderDialog, ProjectSettingsDrawer } from './TaskDialogs';
import { ProjectShareDialog } from './ProjectShareDialog';
import { ProjectBriefViewerDialog } from './ProjectBriefDialog';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';
import { AttachmentPicker, AttachmentTray, readUploads, useMessageFiles, type PendingFile } from './MessageFiles';
import { MenuButton, type MenuItem } from './MenuButton';
import { VoiceButton } from './VoiceInput';
import { TaskMap } from './TaskMap';
import { DependsEditor } from './TaskDepends';
import { PlanThreadEditor } from './PlanThreadEditor';
import { dependsGraph, type DependsGraph } from '../../shared/taskDepends';

/** The Files and App preview panels, loaded when first opened (as the chat's). */
const FileBrowser = lazyPart(() => import('./FileBrowser').then((m) => m.FileBrowser));
const AppPreview = lazyPart(() => import('./AppPreview').then((m) => m.AppPreview));
const WhiteboardPanel = lazyPart(() => import('./WhiteboardPanel').then((m) => m.WhiteboardPanel));

/** How often the board looks again while it is on screen (the sidebar's list is polled as often). */
const POLL_MS = 4000;

interface Props {
  /** The task group's id. */
  id: string;
  conversations: ConversationSummary[];
  groups?: ConversationGroup[];
  seen: Record<string, number>;
  /** The section a link opened the page at (#/task/<id>/board: a reply's Board link). */
  section?: ProjectSection;
  /** Opened from a project adjustment notification (#/task/<id>/adjustments): expand and jump to the panel. */
  adjustments?: true;
  /** Opened from Sidebar's "Share project" menu (#/task/<id>/share): open ProjectShareDialog immediately. */
  share?: true;
  /** Opened from an inbox `to-user` attention item (#/task/<id>/pending/<seq>): scroll to and highlight it. */
  pendingSeq?: number;
  /** Opened from an inbox `ledger-review` attention item (#/task/<id>/pending/ledger/<entryId>): scroll to and highlight it. */
  pendingLedgerId?: string;
  /** Whether this project is pinned in the sidebar. */
  pinned?: boolean;
  /** Whether a pin/unpin write is in flight for this project. */
  pinDisabled?: boolean;
  /** Pin or unpin this project in the sidebar. */
  onPin?: (pinned: boolean) => void;
  /** Refresh the sidebar's conversation list after an action that changes a task's status. */
  onChanged?: () => void | Promise<void>;
}

/**
 * A task group's board (#/task/<id>, docs/architecture.md "Task groups"): its goal, its threads (the
 * group's chats) with what each one handles and the task messages waiting for it, the cards in their
 * columns, and the messages the threads send each other. The board's data is the server's
 * (`GET /api/groups/:id/task`), looked at again every few seconds; the threads' state is the sidebar's list.
 */
/** The project's folder(s) as the Files panel takes them: reads go to the project's own routes (`projectFilesId()`). */
function projectConv(id: string, name: string, root: string, extraRoots?: readonly string[]): Conversation {
  return {
    id: projectFilesId(id),
    title: name,
    createdAt: 0,
    updatedAt: 0,
    agents: [],
    settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', ...cwdSettings([root, ...(extraRoots ?? [])]) },
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

/** Project goal in the page header: folds past 5 lines behind "Show full goal", like folded member replies in chat. */
function ProjectGoal({ groupId, goal }: { groupId: string; goal: string }) {
  const t = useT();
  const k = t.taskGroup;
  const textId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLParagraphElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [cutPx, setCutPx] = useState<number | undefined>(undefined);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    setOpened(false);
  }, [groupId]);

  useEffect(() => {
    if (!overflows) setOpened(false);
  }, [overflows]);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!goal || !el) {
      setOverflows(false);
      setCutPx(undefined);
      return;
    }
    let live = true;
    const measure = () => {
      if (!live || !el.isConnected) return;
      const style = getComputedStyle(el);
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.75;
      const next = projectGoalExceedsLines(el.scrollHeight, lineHeight, PROJECT_GOAL_FOLD_LINES);
      const nextCut = next ? Math.ceil(lineHeight * PROJECT_GOAL_FOLD_LINES) : undefined;
      setOverflows(next);
      setCutPx((was) => (was === nextCut ? was : nextCut));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts?.ready.then(() => {
      if (live) measure();
    });
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [goal, k.goal]);

  const folds = projectGoalFolds(Boolean(goal), overflows, opened);
  const showToggle = projectGoalShowsToggle(Boolean(goal), overflows);

  const toggle = () => {
    if (opened) requestAnimationFrame(() => scrollInContainer(boxRef.current, { block: 'nearest' }));
    setOpened((o) => !o);
  };

  return (
    <div ref={boxRef} className={`task-goal-box${folds ? ' folded' : ''}`}>
      <p
        ref={textRef}
        id={textId}
        className={goal ? `task-goal task-goal-text${folds ? ' task-goal-folded' : ''}` : 'task-goal task-goal-text muted'}
        style={folds && cutPx !== undefined ? { ['--goal-cut' as string]: `${cutPx}px` } : undefined}
      >
        <span className="task-goal-label">{k.goal}</span>
        {goal || k.noGoal}
      </p>
      {showToggle && (
        <button type="button" className="show-more task-goal-toggle" onClick={toggle} aria-expanded={!folds} aria-controls={textId}>
          {folds ? k.showFullGoal : k.collapseGoal}
        </button>
      )}
    </div>
  );
}

function ProjectProgress({
  board,
  threads,
  showDiagnose = false,
  diagnoseBusy = false,
  onDiagnose,
}: {
  board: Board;
  threads: readonly ConversationSummary[];
  showDiagnose?: boolean;
  diagnoseBusy?: boolean;
  onDiagnose?: () => void;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const summary = projectProgress(board, threads);
  const heading = useId();
  const percentText = summary.percent !== undefined ? (summary.percent / 100).toLocaleString(lang, { style: 'percent' }) : undefined;
  const notes: string[] = [];
  if (summary.phase === 'active') {
    if (summary.planPending) notes.push(k.progressPlanPending);
    if (summary.cards.unassignedIncomplete > 0) notes.push(k.progressUnassignedCards(summary.cards.unassignedIncomplete));
    if (summary.cards.total > 0 && summary.tasksWithoutCards > 0) notes.push(k.progressTasksWithoutCards(summary.tasksWithoutCards));
  }
  return (
    <section className="project-progress" aria-labelledby={heading}>
      <div className={`project-progress-head${summary.phase === 'active' ? '' : ' is-phase'}`}>
        <h2 id={heading}>{k.projectProgress}</h2>
        {summary.phase === 'active' ? (
          percentText !== undefined && (
            <strong className="project-progress-value">
              {k.progressTasks(summary.tasks.done, summary.tasks.total)} · {percentText}
            </strong>
          )
        ) : (
          <span className="project-progress-phase muted small">{k.progressPhase[summary.phase]}</span>
        )}
      </div>
      {summary.phase === 'active' && summary.percent !== undefined && percentText !== undefined && (
        <>
          <div
            className="project-progress-bar"
            role="progressbar"
            aria-labelledby={heading}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={summary.percent}
            aria-valuetext={k.progressPercent(summary.tasks.done, summary.tasks.total, percentText)}
          >
            {TASK_PROGRESS_BUCKETS.map(
              (bucket) =>
                summary.segments[bucket] > 0 && (
                  <span
                    key={bucket}
                    className={`project-progress-seg project-progress-${bucket}`}
                    style={{ flexGrow: summary.segments[bucket] }}
                  />
                ),
            )}
          </div>
          <ul className="project-status-counts">
            {TASK_PROGRESS_BUCKETS.map((bucket) => (
              <li key={bucket}>
                <span aria-hidden="true" className={`task-column-dot project-progress-dot-${bucket}`} />
                {k.progressBuckets[bucket]} <b>{summary.tasks[bucket]}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      {notes.length > 0 && <p className="project-progress-note muted small">{notes.join(' · ')}</p>}
      {(summary.cards.total > 0 || summary.phase === 'active') && (
        <div className="project-card-summary">
          <span className="project-card-summary-label">{k.progressCardsLabel}</span>
          {summary.cards.total > 0 ? (
            <ul className="project-status-counts project-card-counts">
              {TASK_CARD_STATUSES.map((status) => (
                <li key={status}>
                  <span aria-hidden="true" className={`task-column-dot task-status-${status}`} />
                  {k.columns[status]} <b>{summary.cards.counts[status]}</b>
                </li>
              ))}
            </ul>
          ) : (
            <span className="muted small">{k.noProgress}</span>
          )}
        </div>
      )}
      {showDiagnose && onDiagnose && (
        <div className="project-progress-ask-row">
          <button
            type="button"
            className="link-button task-inline-link project-progress-diagnose"
            disabled={diagnoseBusy}
            title={k.askProject.diagnoseTitle}
            onClick={onDiagnose}
          >
            <SparkleIcon size={13} />
            <span className="task-link-text">{k.askProject.diagnoseBtn}</span>
          </button>
        </div>
      )}
    </section>
  );
}

function ProjectAutomations({ automations }: { automations: TaskAutomation[] }) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const heading = useId();
  if (!automations.length) return null;
  return (
    <section className={`project-automations${automations.length === 1 ? ' single' : ''}`} aria-labelledby={heading}>
      <div className="project-automations-head">
        <h2 id={heading}>{k.automations}</h2>
        <span className="group-count">{automations.length}</span>
      </div>
      <ul className="project-automation-list">
        {automations.map((item) => {
          const when = describeRepeat(item.repeat, t, lang);
          const trouble = scheduleTrouble(item);
          const state = taskAutomationState(item, t, lang);
          return (
            <li key={item.threadId}>
              <a
                className={`project-automation-card${!item.enabled ? ' off' : ''}${trouble ? ' warn' : ''}`}
                href={hashFor({ page: 'chat', id: item.threadId })}
              >
                <div className="project-automation-top">
                  <span className="project-automation-cadence">
                    <ClockIcon size={13} />
                    <span>{when}</span>
                  </span>
                  <span className={`project-automation-state${trouble ? ' warn' : !item.enabled ? ' muted' : ''}`}>{state}</span>
                </div>
                <p className="project-automation-summary">{item.text}</p>
                {item.goal && <p className="project-automation-goal muted small">{k.automationGoal(item.goal)}</p>}
                <div className="project-automation-foot muted small">
                  <span className="ellipsis">{item.threadTitle}</span>
                  <span className="project-automation-arrow" aria-hidden="true">
                    →
                  </span>
                </div>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TaskBoard({
  id,
  conversations,
  groups = [],
  seen,
  section,
  adjustments,
  share,
  pendingSeq,
  pendingLedgerId,
  pinned = false,
  pinDisabled = false,
  onPin,
  onChanged,
}: Props) {
  const { t, lang } = useI18n();
  const cardTime = useMemo(() => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }), [lang]);
  const k = t.taskGroup;
  const [board, setBoard] = useState<Board | null | undefined>(undefined);
  const [error, setError] = useState('');
  /** The project's Files panel, an app preview opened from it, and the dialog that sets an older project's folder. */
  const [files, setFiles] = useState(false);
  const [appPreview, setAppPreview] = useState<PreviewSelection | null>(null);
  const [askPanel, setAskPanel] = useState<{ open: boolean; askId: string | null }>({ open: false, askId: null });
  const [openAskSeed, setOpenAskSeed] = useState<ProjectAskThread | null>(null);
  const [askSeenAt, setAskSeenAt] = useState<number>(() => readProjectAskSeen(id));
  const [quickAskBusy, setQuickAskBusy] = useState(false);
  const quickAskBusyRef = useRef(false);
  const currentGroupIdRef = useRef(id);
  currentGroupIdRef.current = id;
  const projectSessionRef = useRef(0);
  const panelIntentRef = useRef(0);
  const openAsk = useCallback((askId: string | null, seed: ProjectAskThread | null = null) => {
    panelIntentRef.current += 1;
    setAppPreview(null);
    setOpenAskSeed(seed);
    setAskPanel({ open: true, askId });
  }, []);
  const closeAsk = useCallback(() => {
    panelIntentRef.current += 1;
    setAskPanel({ open: false, askId: null });
    setOpenAskSeed(null);
  }, []);
  const markAskSeen = useCallback(
    (updatedAt: number) => {
      const next = writeProjectAskSeen(id, updatedAt);
      setAskSeenAt((prev) => Math.max(prev, next));
    },
    [id],
  );
  const [routedAskKeys, setRoutedAskKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [requestedAdjustmentKeys, setRequestedAdjustmentKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [sentRelayAskKeys, setSentRelayAskKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [jumpMessage, setJumpMessage] = useState<{ id: string; seq: number } | null>(null);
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
      /* storage unavailable */
    }
  }, []);
  const [viewingBriefId, setViewingBriefId] = useState<string | null>(null);
  const [settingRoot, setSettingRoot] = useState(false);
  /** Share project dialog open (`#/task/<id>/share` or clicking Share in the header). */
  const [sharing, setSharing] = useState(Boolean(share));
  useEffect(() => {
    if (share) setSharing(true);
  }, [share]);
  const [addingCard, setAddingCard] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(Boolean(adjustments));
  const [reviewJumpSeq, setReviewJumpSeq] = useState(() => (adjustments ? 1 : 0));
  const jumpedReviewSeq = useRef(0);
  const openAdjustments = useCallback(() => {
    setReviewOpen(true);
    setReviewJumpSeq((n) => n + 1);
  }, []);
  /** Pending `to-user` message jumped to from the notification inbox: expanded, scrolled into view, and highlighted. */
  const [pendingJump, setPendingJump] = useState<{ seq: number; token: number } | null>(() =>
    pendingSeq !== undefined ? { seq: pendingSeq, token: 1 } : null,
  );
  const [highlightedPendingSeq, setHighlightedPendingSeq] = useState<number | undefined>(pendingSeq);
  const jumpedPendingToken = useRef(0);
  const pendingHighlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusPendingMessage = useCallback((seq: number) => {
    setHighlightedPendingSeq(seq);
    setPendingJump((prev) => ({ seq, token: (prev?.token ?? 0) + 1 }));
  }, []);
  /** Pending working-state ledger entry jumped to from the notification inbox: scrolled into view and highlighted. */
  const [pendingLedgerJump, setPendingLedgerJump] = useState<{ entryId: string; token: number } | null>(() =>
    pendingLedgerId ? { entryId: pendingLedgerId, token: 1 } : null,
  );
  const [highlightedLedgerId, setHighlightedLedgerId] = useState<string | undefined>(pendingLedgerId);
  const jumpedLedgerToken = useRef(0);
  const ledgerHighlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusPendingLedger = useCallback((entryId: string) => {
    setHighlightedLedgerId(entryId);
    setPendingLedgerJump((prev) => ({ entryId, token: (prev?.token ?? 0) + 1 }));
  }, []);
  /** Project settings' drawer, open (for this project's page only). */
  const [adjustingFor, setAdjustingFor] = useState<string | null>(null);
  /** Card jumped to from a task row (list or map details): briefly highlighted and scrolled into view on the board. */
  const [jumpTarget, setJumpTarget] = useState<{ cardId: string; seq: number } | null>(null);
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    projectSessionRef.current += 1;
    panelIntentRef.current += 1;
    clearTimeout(highlightTimer.current);
    clearTimeout(pendingHighlightTimer.current);
    clearTimeout(ledgerHighlightTimer.current);
    setHighlightedCardId(null);
    setJumpTarget(null);
    setViewingBriefId(null);
    setAppPreview(null);
    setAskPanel({ open: false, askId: null });
    setOpenAskSeed(null);
    setAskSeenAt(readProjectAskSeen(id));
    setQuickAskBusy(false);
    quickAskBusyRef.current = false;
    setRoutedAskKeys(new Set());
    setRequestedAdjustmentKeys(new Set());
    setSentRelayAskKeys(new Set());
    setJumpMessage(null);
    return () => {
      projectSessionRef.current += 1;
      panelIntentRef.current += 1;
      clearTimeout(highlightTimer.current);
      clearTimeout(pendingHighlightTimer.current);
      clearTimeout(ledgerHighlightTimer.current);
    };
  }, [id]);
  useEffect(() => {
    if (!board?.root) setAppPreview(null);
  }, [board?.root]);
  const jumpToCard = useCallback((cardId: string) => {
    setJumpTarget((was) => ({ cardId, seq: (was?.seq ?? 0) + 1 }));
    setHighlightedCardId(cardId);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightedCardId(null), 2000);
  }, []);
  /** The tasks as their map or as a list, always opening on the map. */
  const [view, setView] = useState<TaskView>('map');
  const adjustButton = useRef<HTMLButtonElement>(null);
  const bandAdjustButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);
  const lastBoardJson = useRef('');

  const load = useCallback(async () => {
    const n = ++asked.current;
    try {
      const next = await api.taskBoard(id);
      if (n === asked.current) {
        const json = JSON.stringify(next);
        if (json !== lastBoardJson.current) {
          lastBoardJson.current = json;
          setBoard(next);
        }
      }
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (n === asked.current && (status === 404 || status === 409)) {
        lastBoardJson.current = '';
        setBoard(null);
      }
    }
  }, [id]);

  const [ledger, setLedger] = useState<ProjectLedgerEntry[]>([]);
  const [ledgerLoaded, setLedgerLoaded] = useState(false);
  const [ledgerPanel, dispatchLedger] = useReducer(ledgerPanelReducer, INITIAL_LEDGER_PANEL_STATE);
  const [ledgerBusy, setLedgerBusy] = useState(false);
  const [ledgerError, setLedgerError] = useState('');
  const ledgerAsked = useRef(0);
  const [rootsOpen, setRootsOpen] = useState(false);
  const rootsListId = useId();
  const ledgerSearchRef = useRef<HTMLInputElement>(null);
  const ledgerFilterRefs = useRef<Partial<Record<LedgerCategoryFilter, HTMLButtonElement | null>>>({});

  const ledgerCounts = useMemo(() => ledgerCategoryCounts(ledger), [ledger]);
  const isLedgerFiltered = hasActiveLedgerFilters(ledgerPanel.search);
  const shownLedger = useMemo(() => shownLedgerEntries(ledger, ledgerPanel.search), [ledger, ledgerPanel.search]);
  const ledgerEmpty = ledgerEmptyKind(ledgerPanel.search);

  const applyLedger = useCallback((entries: ProjectLedgerEntry[]) => {
    ledgerAsked.current += 1;
    setLedger(entries);
    setLedgerLoaded(true);
  }, []);

  const loadLedger = useCallback(async () => {
    const n = ++ledgerAsked.current;
    try {
      const res = await api.projectLedger(id);
      if (n !== ledgerAsked.current) return;
      setLedger(res.entries);
    } catch {
      /* ignore when not a task group */
    } finally {
      if (n === ledgerAsked.current) setLedgerLoaded(true);
    }
  }, [id]);

  const [projectWhiteboard, setProjectWhiteboard] = useState<WhiteboardView | null | undefined>(undefined);
  const wbAsked = useRef(0);
  const loadWhiteboard = useCallback(async () => {
    const n = ++wbAsked.current;
    try {
      const res = await api.getWhiteboard('project', id);
      if (n !== wbAsked.current) return;
      setProjectWhiteboard(res.board);
    } catch {
      /* keep current whiteboard state on transient poll/SSE error */
    }
  }, [id]);

  const hasStreamingAsk = Boolean(
    board?.asks?.some((a) => a.status === 'streaming') || board?.messages.some((m) => m.ask?.status === 'streaming'),
  );
  useEffect(() => {
    lastBoardJson.current = '';
    setBoard(undefined);
    setProjectWhiteboard(undefined);
    setRootsOpen(false);
    setLedger([]);
    setLedgerLoaded(false);
    setLedgerError('');
    dispatchLedger({ type: 'reset-all' });
    void load();
    void loadLedger();
    void loadWhiteboard();
    // P2 B9: subscribe to global SSE push events for immediate TaskBoard, Ledger & Whiteboard refresh (with polling fallback).
    let es: EventSource | undefined;
    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(api.globalEventsUrl(id));
        es.onmessage = (ev) => {
          if (document.visibilityState !== 'visible') return;
          try {
            const parsed = JSON.parse(ev.data) as { type?: string };
            if (parsed.type === 'whiteboard_changed') {
              void loadWhiteboard();
              return;
            }
          } catch {
            /* refresh all on unrecognized payload */
          }
          void load();
          void loadLedger();
        };
      } catch {
        /* fallback to polling */
      }
    }
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
        void loadLedger();
        void loadWhiteboard();
      }
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      es?.close();
    };
  }, [id, load, loadLedger, loadWhiteboard]);

  // Poll slightly faster while any Ask-the-Project run is answering in the background so status updates promptly.
  useEffect(() => {
    if (!hasStreamingAsk) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 1200);
    return () => clearInterval(timer);
  }, [hasStreamingAsk, load]);

  // Opened from a notification or clarification CTA (#/task/<id>/adjustments, or clicking it again while already there): expand and focus.
  const boardLoaded = useRef(false);
  boardLoaded.current = Boolean(board);
  const openedWithAdjustments = useRef(Boolean(adjustments));
  useEffect(() => {
    if (!adjustments) return;
    openedWithAdjustments.current = true;
    openAdjustments();
    if (boardLoaded.current) void load();
  }, [adjustments, load, openAdjustments]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const target = (e as CustomEvent<string>).detail;
      if (target && target !== id) return;
      openAdjustments();
      void load();
    };
    window.addEventListener(OPEN_ADJUSTMENTS, onOpen);
    return () => window.removeEventListener(OPEN_ADJUSTMENTS, onOpen);
  }, [id, load, openAdjustments]);
  const pageRef = useRef<HTMLDivElement>(null);
  const hasBoard = Boolean(board);
  useEffect(() => {
    if (!hasBoard || !reviewOpen || reviewJumpSeq <= jumpedReviewSeq.current) return;
    const panel = document.getElementById(`${id}-adjustments`);
    const scroller = pageRef.current;
    if (!panel || panel.hidden || !scroller) return;
    jumpedReviewSeq.current = reviewJumpSeq;
    const fromRoute = openedWithAdjustments.current;
    openedWithAdjustments.current = false;
    const alignPanel = (behavior: ScrollBehavior) => {
      const cs = getComputedStyle(scroller);
      const viewHeight =
        scroller.clientHeight -
        parseScrollEdge(cs.scrollPaddingTop, scroller.clientHeight, false) -
        parseScrollEdge(cs.scrollPaddingBottom, scroller.clientHeight, false);
      const block = adjustmentJumpAlign(panel.getBoundingClientRect().height, viewHeight);
      scrollInContainer(panel, { block, behavior, container: scroller });
    };
    const reduced = prefersReducedMotion();
    const immediate = fromRoute || reduced;
    alignPanel(immediate ? 'instant' : 'smooth');
    panel.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
    if (!immediate) return;
    // Keep the panel centered while async content above or inside it settles (goal fold, task map, ledger, fonts),
    // stopping immediately on the first user scroll, touch, click, or key press.
    let interacted = false;
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const frame = requestAnimationFrame(() => {
      if (adjustmentJumpFollowsResize(Boolean(panel.hidden), interacted)) alignPanel('instant');
    });
    const resize = new ResizeObserver(() => {
      if (adjustmentJumpFollowsResize(Boolean(panel.hidden), interacted)) alignPanel('instant');
    });
    for (const child of scroller.children) resize.observe(child);
    resize.observe(panel);
    const stop = () => {
      interacted = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resize.disconnect();
      for (const e of events) scroller.removeEventListener(e, stop);
    };
    for (const e of events) scroller.addEventListener(e, stop, { passive: true });
    const timer = setTimeout(stop, 2500);
    return stop;
  }, [hasBoard, reviewOpen, reviewJumpSeq, id]);

  // Opened from an inbox `to-user` item (#/task/<id>/pending/<seq>, or re-clicked while already there):
  // reveal it in For me to handle, scroll it into view, and highlight it clearly.
  const openedWithPendingSeq = useRef(pendingSeq !== undefined);
  useEffect(() => {
    if (pendingSeq === undefined) return;
    openedWithPendingSeq.current = true;
    focusPendingMessage(pendingSeq);
    if (boardLoaded.current) void load();
  }, [pendingSeq, load, focusPendingMessage]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ groupId?: string; seq?: number }>).detail;
      if (!detail || (detail.groupId && detail.groupId !== id) || detail.seq === undefined) return;
      focusPendingMessage(detail.seq);
      void load();
    };
    window.addEventListener(OPEN_PENDING_MESSAGE, onOpen);
    return () => window.removeEventListener(OPEN_PENDING_MESSAGE, onOpen);
  }, [id, load, focusPendingMessage]);
  useEffect(() => {
    if (!hasBoard || !pendingJump || pendingJump.token <= jumpedPendingToken.current) return;
    const scroller = pageRef.current;
    if (!scroller) return;
    const targetEl = document.getElementById(`${id}-pending-msg-${pendingJump.seq}`) ?? document.getElementById(`${id}-pending`);
    if (!targetEl) return;
    jumpedPendingToken.current = pendingJump.token;
    const fromRoute = openedWithPendingSeq.current;
    openedWithPendingSeq.current = false;
    const alignTarget = (behavior: ScrollBehavior) => {
      const currentEl = document.getElementById(`${id}-pending-msg-${pendingJump.seq}`) ?? document.getElementById(`${id}-pending`);
      if (!currentEl) return;
      const cs = getComputedStyle(scroller);
      const viewHeight =
        scroller.clientHeight -
        parseScrollEdge(cs.scrollPaddingTop, scroller.clientHeight, false) -
        parseScrollEdge(cs.scrollPaddingBottom, scroller.clientHeight, false);
      const block = adjustmentJumpAlign(currentEl.getBoundingClientRect().height, viewHeight);
      scrollInContainer(currentEl, { block, behavior, container: scroller });
    };
    const reduced = prefersReducedMotion();
    const immediate = fromRoute || reduced;
    alignTarget(immediate ? 'instant' : 'smooth');
    document.getElementById(`${id}-pending`)?.focus({ preventScroll: true });
    clearTimeout(pendingHighlightTimer.current);
    pendingHighlightTimer.current = setTimeout(() => setHighlightedPendingSeq(undefined), 4000);
    if (!immediate) return;
    let interacted = false;
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const frame = requestAnimationFrame(() => {
      if (adjustmentJumpFollowsResize(false, interacted)) alignTarget('instant');
    });
    const resize = new ResizeObserver(() => {
      if (adjustmentJumpFollowsResize(false, interacted)) alignTarget('instant');
    });
    for (const child of scroller.children) resize.observe(child);
    resize.observe(targetEl);
    const stop = () => {
      interacted = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resize.disconnect();
      for (const e of events) scroller.removeEventListener(e, stop);
    };
    for (const e of events) scroller.addEventListener(e, stop, { passive: true });
    const timer = setTimeout(stop, 2500);
    return stop;
  }, [hasBoard, pendingJump, id]);

  // Opened from an inbox `ledger-review` item (#/task/<id>/pending/ledger/<entryId>, or re-clicked while already there):
  // scroll to and highlight the pending working-state ledger entry inside For me to handle.
  const openedWithPendingLedger = useRef(Boolean(pendingLedgerId));
  useEffect(() => {
    if (!pendingLedgerId) return;
    openedWithPendingLedger.current = true;
    focusPendingLedger(pendingLedgerId);
    if (boardLoaded.current) {
      void load();
      void loadLedger();
    }
  }, [pendingLedgerId, load, loadLedger, focusPendingLedger]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ groupId?: string; entryId?: string }>).detail;
      if (!detail || (detail.groupId && detail.groupId !== id) || !detail.entryId) return;
      focusPendingLedger(detail.entryId);
      void load();
      void loadLedger();
    };
    window.addEventListener(OPEN_PENDING_LEDGER, onOpen);
    return () => window.removeEventListener(OPEN_PENDING_LEDGER, onOpen);
  }, [id, load, loadLedger, focusPendingLedger]);
  useEffect(() => {
    if (!hasBoard || !ledgerLoaded || !pendingLedgerJump || pendingLedgerJump.token <= jumpedLedgerToken.current) return;
    const scroller = pageRef.current;
    if (!scroller) return;
    const targetEl =
      document.getElementById(`${id}-pending-ledger-${pendingLedgerJump.entryId}`) ?? document.getElementById(`${id}-pending`);
    if (!targetEl) return;
    jumpedLedgerToken.current = pendingLedgerJump.token;
    const fromRoute = openedWithPendingLedger.current;
    openedWithPendingLedger.current = false;
    const alignTarget = (behavior: ScrollBehavior) => {
      const currentEl =
        document.getElementById(`${id}-pending-ledger-${pendingLedgerJump.entryId}`) ?? document.getElementById(`${id}-pending`);
      if (!currentEl) return;
      const cs = getComputedStyle(scroller);
      const viewHeight =
        scroller.clientHeight -
        parseScrollEdge(cs.scrollPaddingTop, scroller.clientHeight, false) -
        parseScrollEdge(cs.scrollPaddingBottom, scroller.clientHeight, false);
      const block = adjustmentJumpAlign(currentEl.getBoundingClientRect().height, viewHeight);
      scrollInContainer(currentEl, { block, behavior, container: scroller });
    };
    const reduced = prefersReducedMotion();
    const immediate = fromRoute || reduced;
    alignTarget(immediate ? 'instant' : 'smooth');
    document.getElementById(`${id}-pending`)?.focus({ preventScroll: true });
    clearTimeout(ledgerHighlightTimer.current);
    ledgerHighlightTimer.current = setTimeout(() => setHighlightedLedgerId(undefined), 4000);
    if (!immediate) return;
    let interacted = false;
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const frame = requestAnimationFrame(() => {
      if (adjustmentJumpFollowsResize(false, interacted)) alignTarget('instant');
    });
    const resize = new ResizeObserver(() => {
      if (adjustmentJumpFollowsResize(false, interacted)) alignTarget('instant');
    });
    for (const child of scroller.children) resize.observe(child);
    resize.observe(targetEl);
    const stop = () => {
      interacted = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resize.disconnect();
      for (const e of events) scroller.removeEventListener(e, stop);
    };
    for (const e of events) scroller.addEventListener(e, stop, { passive: true });
    const timer = setTimeout(stop, 2500);
    return stop;
  }, [hasBoard, ledgerLoaded, pendingLedgerJump, id]);

  // On a phone the page keeps a band of its colour at its top as it scrolls, under the menu button
  // (design 10.8), so that nothing passes beneath the button: a hairline under it once the page has
  // scrolled, and the task's name in it once the title has gone under it.
  const [globalTechDepth, setGlobalTechDepth] = useState<TechDepth>('plain');
  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (live && s.techDepth) setGlobalTechDepth(s.techDepth);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id]);
  const bandRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const planBannerRef = useRef<HTMLDivElement>(null);
  const [band, setBand] = useState<'top' | 'scrolled' | 'named'>('top');
  const shown = Boolean(board);
  const planWorking = board?.plan?.state === 'planning' || board?.plan?.state === 'starting';
  const adjustmentWorking = board?.adjustmentPlan?.state === 'planning' || board?.adjustmentPlan?.state === 'applying';
  const hasPinnedBanner = planWorking || adjustmentWorking;
  useEffect(() => {
    const page = pageRef.current;
    if (!shown || !page) return;
    const check = () => {
      const bandBottom = bandRef.current?.getBoundingClientRect().bottom ?? 0;
      const titleBottom = titleRef.current?.getBoundingClientRect().bottom ?? Infinity;
      setBand(page.scrollTop <= 0 ? 'top' : titleBottom <= bandBottom ? 'named' : 'scrolled');
    };
    check();
    page.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      page.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [shown]);

  // Keep scroll-padding-top clear of the pinned planning banner while it is shown, so section jumps
  // (ProjectSectionNav, Board links) never land behind it on any viewport width.
  useEffect(() => {
    const page = pageRef.current;
    const banner = planBannerRef.current;
    if (!page || !hasPinnedBanner || !banner) {
      page?.style.removeProperty('--task-plan-banner-h');
      return;
    }
    const sync = () => page.style.setProperty('--task-plan-banner-h', `${Math.ceil(banner.getBoundingClientRect().height)}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(banner);
    return () => {
      ro.disconnect();
      page.style.removeProperty('--task-plan-banner-h');
    };
  }, [hasPinnedBanner]);

  // The plan's card with a chat being changed: a new plan, its start or Not now from elsewhere closes the editors,
  // and the board says that what they held was not kept (from this page, Plan again and Not now close them first).
  const planEditing = useRef(false);
  const onPlanEditing = useCallback((on: boolean) => {
    planEditing.current = on;
  }, []);
  const planKey = board?.plan?.state === 'proposed' ? `${board.plan.at}|${board.plan.retryStart ? 1 : 0}` : undefined;
  const shownPlan = useRef(planKey);
  useEffect(() => {
    if (planKey === shownPlan.current) return;
    shownPlan.current = planKey;
    if (!planEditing.current) return;
    planEditing.current = false;
    setError(k.plan.editLost);
  }, [planKey, k]);

  /** Runs a change, shows its error (unless `silentError` is set), and loads the board again; resolves with `{ ok, error }`. */
  const actResult = async (
    change: () => Promise<unknown>,
    opts?: { silentError?: boolean },
  ): Promise<{ ok: true } | { ok: false; error?: string }> => {
    if (!opts?.silentError) setError('');
    let result: { ok: true } | { ok: false; error?: string } = { ok: true };
    try {
      await change();
    } catch (e) {
      const msg = (e as Error).message;
      if (!opts?.silentError) setError(k.failed(msg));
      result = { ok: false, error: msg };
    }
    await Promise.all([load(), result.ok ? onChanged?.() : undefined]);
    return result;
  };

  /** Runs a change, shows its error, and loads the board again; resolves with whether the change was made. */
  const act = async (change: () => Promise<unknown>): Promise<boolean> => (await actResult(change)).ok;

  if (board === undefined) return <Loading page />;
  if (board === null) {
    return (
      <div className="page scroll task-page">
        <div className="page-inner task-board">
          <p className="task-empty">{k.gone}</p>
          <a href={hashFor({ page: 'home' })}>{k.backHome}</a>
        </div>
      </div>
    );
  }

  const threads = taskThreads(conversations, id);
  const purposes = new Map(board.threads.map((th) => [th.id, th]));
  const graph = dependsGraph(board.threads);
  const assignedCards = cardsByThread(board.cards);
  // A task's row: in the list, and in the map's details drawer for the task selected there (`inMap`).
  const row = (c: ConversationSummary, inMap = false, onJumpCard?: () => void) => (
    <ThreadRow
      key={c.id}
      conv={c}
      thread={purposes.get(c.id)}
      status={convStatus(c, seen[c.id])}
      waiting={board.waiting[c.id] ?? 0}
      cards={assignedCards.get(c.id) ?? []}
      tasks={board.threads}
      graph={graph}
      inMap={inMap}
      onSelectCard={(cardId) => {
        onJumpCard?.();
        jumpToCard(cardId);
      }}
      onPurpose={(purpose) => act(() => api.setTaskPurpose(c.id, purpose))}
      onDepends={(dependsOn) => act(() => api.setTaskDepends(c.id, dependsOn))}
      onReadNow={() => act(() => api.readTaskMessages(id, c.id))}
      onApprove={() => act(() => api.approveTask(c.id))}
      onStartNow={() => act(() => api.openTaskNow(c.id))}
      held={heldBy(purposes.get(c.id), threads, board.threads)}
      onShare={async (opts) => {
        let r: Extract<TaskPartAction, { kind: 'share' }> | undefined;
        await act(async () => {
          r = await api.shareWithProject(c.id, opts);
        });
        return r;
      }}
    />
  );
  const titleOf = (threadId: string | undefined) =>
    threadId ? (conversations.find((c) => c.id === threadId)?.title ?? purposes.get(threadId)?.title) : undefined;

  const progressSummary = projectProgress(board, threads);
  const decisions = decisionThreads(threads);
  const openingFailed = board.threads.filter((th) => Boolean(th.held && th.openingError));
  const stalledBlockers = board.threads.filter((th) => Boolean(th.stalled));
  const blockedCards = board.cards.filter((c) => c.status === 'blocked').length;
  const hasTrouble = blockedCards > 0 || stalledBlockers.length > 0 || openingFailed.length > 0 || decisions.length > 0;
  const askScenario = projectAskScenario(progressSummary.phase, hasTrouble, progressSummary.percent === 100);
  const askStarters = projectAskStarters(askScenario, k.askProject);
  const showDiagnose = projectAskShowsDiagnose(progressSummary.phase, hasTrouble);
  const askOverview = summarizeProjectAsks(board.messages, askSeenAt, askPanel.open ? askPanel.askId : null, board.asks);

  /** Starts a read-only Ask-the-Project question and auto-opens the right-hand side panel on success. */
  const startProjectAsk = async (
    question: string,
    attachments?: AttachmentUpload[],
    opts?: { silentError?: boolean; entry?: ProjectAskEntryKind },
  ): Promise<{ ok: true } | { ok: false; error?: string }> => {
    const session = projectSessionRef.current;
    const intent = panelIntentRef.current;
    // Verified invariant: every Ask-the-Project entry point is read-only and never wakes tasks.
    void projectAskEntryWakesTask(opts?.entry ?? 'quick-bar');
    let startedRes: { thread: ProjectAskThread } | undefined;
    const res = await actResult(async () => {
      startedRes = await api.askProject(id, question, undefined, attachments);
    }, opts);
    const stillActive = session === projectSessionRef.current && intent === panelIntentRef.current;
    const autoOpen = resolveAutoOpenProjectAsk('ask-lead', startedRes, stillActive, currentGroupIdRef.current);
    if (res.ok && autoOpen) openAsk(autoOpen.id, autoOpen);
    return res;
  };

  const submitQuickAsk = async (
    question: string,
    opts?: { silentError?: boolean; entry?: ProjectAskEntryKind },
  ): Promise<{ ok: true } | { ok: false; error?: string }> => {
    if (quickAskBusyRef.current) return { ok: false };
    const session = projectSessionRef.current;
    quickAskBusyRef.current = true;
    setQuickAskBusy(true);
    try {
      return await startProjectAsk(question, undefined, opts);
    } finally {
      if (session === projectSessionRef.current) {
        quickAskBusyRef.current = false;
        setQuickAskBusy(false);
      }
    }
  };

  const askHeaderTitle =
    askOverview.buttonStatus === 'streaming'
      ? k.askProject.headerBtnStreaming
      : askOverview.buttonStatus === 'unread-done'
        ? k.askProject.headerBtnUnread
        : askOverview.buttonStatus === 'unread-error'
          ? k.askProject.headerBtnError
          : k.askProject.headerBtnTitle;

  const toggleAskPanel = () => {
    if (askPanel.open) {
      closeAsk();
      return;
    }
    openAsk(askOverview.headerTargetId);
  };

  const sidePanelOpen = askPanel.open || Boolean(appPreview && board.root);
  return (
    <>
      <div
        ref={pageRef}
        className={`page scroll task-page${hasPinnedBanner ? ' has-plan-banner' : ''}${band === 'named' ? ' band-named' : ''}${sidePanelOpen ? ' previewing' : ''}`}
        style={previewWidth === undefined ? undefined : { ['--preview-width' as string]: `${previewWidth}px` }}
      >
        {/* Sticky top bar: shows the project icon + name (visual only, title is h1) plus pinned Ask lead, Files, and Project settings once scrolled past the header. */}
        <div ref={bandRef} className={`task-band ${band}`}>
          <div className="task-band-inner">
            <span className="task-band-title" aria-hidden="true">
              <span className="task-band-icon">
                <BoardIcon size={15} />
              </span>
              <span className="task-band-name">{board.name}</span>
            </span>
            {band === 'named' && (
              <div className="task-band-actions">
                <button
                  type="button"
                  className={`ghost small-button task-ask-lead-btn${askPanel.open ? ' active' : ''}${askOverview.buttonStatus === 'unread-done' || askOverview.buttonStatus === 'unread-error' ? ' unread' : ''}`}
                  aria-expanded={askPanel.open}
                  aria-label={
                    askOverview.buttonStatus !== 'idle' ? `${k.askProject.headerBtn} · ${askHeaderTitle}` : k.askProject.headerBtn
                  }
                  title={askHeaderTitle}
                  onClick={toggleAskPanel}
                >
                  {askOverview.buttonStatus === 'streaming' ? <LogoSpinner size={14} /> : <SparkleIcon size={14} />}
                  <span className="task-band-btn-label">{k.askProject.headerBtn}</span>
                  {(askOverview.buttonStatus === 'unread-done' || askOverview.buttonStatus === 'unread-error') && (
                    <span
                      className={`status-dot ${askOverview.buttonStatus === 'unread-error' ? 'error' : 'unread'} task-ask-btn-dot`}
                      aria-hidden="true"
                    />
                  )}
                </button>
                <button
                  type="button"
                  className="ghost small-button task-whiteboard-btn"
                  onClick={() => scrollInContainer(document.getElementById(`${id}-whiteboard`), { behavior: 'smooth', block: 'start' })}
                  title={t.whiteboard.buttonTitle}
                >
                  <WhiteboardIcon size={14} />
                  <span className="task-band-btn-label">{t.whiteboard.button}</span>
                </button>
                {board.root && (
                  <button
                    type="button"
                    className="ghost small-button task-files"
                    onClick={() => setFiles(true)}
                    aria-label={k.filesTitle(board.name)}
                    title={k.filesTitle(board.name)}
                  >
                    <FolderIcon size={14} />
                    <span className="task-band-btn-label">{k.files}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="ghost small-button task-share"
                  onClick={() => setSharing(true)}
                  aria-haspopup="dialog"
                  aria-label={t.share.project.button}
                  title={t.share.project.buttonTitle}
                >
                  <ShareIcon size={14} />
                  <span className="task-band-btn-label">{t.share.project.button}</span>
                </button>
                <button
                  ref={bandAdjustButton}
                  type="button"
                  className="ghost small-button task-adjust"
                  onClick={() => setAdjustingFor(id)}
                  aria-haspopup="dialog"
                  aria-label={k.settings.open}
                  title={k.settings.open}
                >
                  <SlidersIcon size={14} />
                  <span className="task-band-btn-label">{k.settings.open}</span>
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="page-inner task-board">
          {hasPinnedBanner && (
            <div ref={planBannerRef} className="task-plan-sticky">
              {planWorking && board.plan && (
                <PlanWorkingBanner
                  plan={board.plan}
                  onDismiss={() => {
                    onPlanEditing(false);
                    return act(() => api.dropProjectPlan(id));
                  }}
                />
              )}
              {adjustmentWorking && board.adjustmentPlan && (
                <AdjustmentWorkingBanner
                  plan={board.adjustmentPlan}
                  onDismiss={() => act(() => api.discardProjectAdjustments(id, board.adjustmentPlan!.version))}
                />
              )}
            </div>
          )}
          <header className="page-head task-head">
            <div className="task-head-top">
              <span className="task-kicker">
                <BoardIcon size={14} /> {k.label}
              </span>
              <div className="task-head-actions" aria-hidden={band === 'named' || undefined} inert={band === 'named' || undefined}>
                <button
                  type="button"
                  className={`ghost small-button task-ask-lead-btn${askPanel.open ? ' active' : ''}${askOverview.buttonStatus === 'unread-done' || askOverview.buttonStatus === 'unread-error' ? ' unread' : ''}`}
                  aria-expanded={askPanel.open}
                  title={askHeaderTitle}
                  onClick={toggleAskPanel}
                >
                  {askOverview.buttonStatus === 'streaming' ? <LogoSpinner size={14} /> : <SparkleIcon size={14} />}
                  <span>{k.askProject.headerBtn}</span>
                  {(askOverview.buttonStatus === 'unread-done' || askOverview.buttonStatus === 'unread-error') && (
                    <span
                      className={`status-dot ${askOverview.buttonStatus === 'unread-error' ? 'error' : 'unread'} task-ask-btn-dot`}
                      aria-hidden="true"
                    />
                  )}
                  {askOverview.buttonStatus !== 'idle' && <span className="visually-hidden"> · {askHeaderTitle}</span>}
                </button>
                <button
                  type="button"
                  className="ghost small-button task-whiteboard-btn"
                  onClick={() => scrollInContainer(document.getElementById(`${id}-whiteboard`), { behavior: 'smooth', block: 'start' })}
                  title={t.whiteboard.buttonTitle}
                  data-testid="project-whiteboard-jump"
                >
                  <WhiteboardIcon size={14} />
                  <span className="ellipsis">{t.whiteboard.button}</span>
                </button>
                {/* The whole project's files, every chat's folder in it (only read here). */}
                {board.root && (
                  <button
                    type="button"
                    className="ghost small-button task-files"
                    onClick={() => setFiles(true)}
                    aria-label={k.filesTitle(board.name)}
                    title={k.filesTitle(board.name)}
                  >
                    <FolderIcon size={14} />
                    <span className="ellipsis">{k.files}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="ghost small-button task-share"
                  onClick={() => setSharing(true)}
                  aria-haspopup="dialog"
                  aria-label={t.share.project.button}
                  title={t.share.project.buttonTitle}
                >
                  <ShareIcon size={14} />
                  <span className="ellipsis task-share-label">{t.share.project.button}</span>
                </button>
                {/* Its name, goal, default permission, how it starts and its task review, in a drawer as a chat's team settings. */}
                <button
                  ref={adjustButton}
                  type="button"
                  className="ghost small-button task-adjust"
                  onClick={() => setAdjustingFor(id)}
                  aria-haspopup="dialog"
                  title={k.settings.open}
                >
                  <SlidersIcon size={14} />
                  <span className="ellipsis">{k.settings.open}</span>
                </button>
              </div>
            </div>
            <div className="page-title-row task-title-row">
              {onPin && (
                <button
                  type="button"
                  className={`icon-button task-pin ${pinned ? 'pinned' : ''}`}
                  disabled={pinDisabled}
                  aria-pressed={pinned}
                  aria-label={pinned ? t.sidebar.unpin(board.name) : t.sidebar.pin(board.name)}
                  title={pinned ? t.sidebar.unpin(board.name) : t.sidebar.pin(board.name)}
                  onClick={() => onPin(!pinned)}
                >
                  <PinIcon size={15} upright={pinned} />
                </button>
              )}
              <h1 ref={titleRef} id={`${id}-overview`} tabIndex={-1}>
                {board.name}
              </h1>
            </div>
            <ProjectGoal groupId={id} goal={board.goal} />
            <dl className="project-dates">
              <div>
                <dt>{k.projectCreated}</dt>
                <dd>
                  <time dateTime={new Date(board.since).toISOString()}>{cardTime.format(board.since)}</time>
                </dd>
              </div>
              <div>
                <dt>{k.projectUpdated}</dt>
                <dd>
                  <time dateTime={new Date(board.updatedAt).toISOString()}>{cardTime.format(board.updatedAt)}</time>
                </dd>
              </div>
              {/* How the project runs, without opening its settings (Project settings changes them). */}
              <div>
                <dt>{k.settings.permissionTerm}</dt>
                <dd>{t.permissions[board.permission ?? 'auto'].label}</dd>
              </div>
              <div>
                <dt>{k.settings.leadReviewTerm}</dt>
                <dd>{k.settings.leadReviewValue[board.leadReview ? 'on' : 'off']}</dd>
              </div>
              <div>
                <dt>{k.settings.reviewTerm}</dt>
                <dd>{k.settings.reviewValue[board.review ?? 'auto']}</dd>
              </div>
              {board.budget && (
                <div>
                  <dt>{t.budget.scope.project}</dt>
                  <dd>
                    <BudgetBadge
                      status={{
                        scope: 'project',
                        limit: board.budget,
                        usage: board.budgetUsage ?? emptyBudgetUsage(),
                        exceeded: checkBudgetScope('project', board.budget, board.budgetUsage ?? emptyBudgetUsage()),
                      }}
                      onClick={() => setAdjustingFor(id)}
                    />
                  </dd>
                </div>
              )}
            </dl>
            {board.goalAttachments && board.goalAttachments.length > 0 && (
              <div className="task-goal-files">
                {board.goalAttachments.map((file) => {
                  const folder = isFolderAttachment(file);
                  const isBrief = !folder && file.name === PROJECT_BRIEF_FILENAME;
                  const label = isBrief
                    ? k.discovery.briefViewAction
                    : folder
                      ? t.message.downloadFolder(file.name)
                      : t.message.download(file.name);
                  return (
                    <button
                      type="button"
                      key={file.id}
                      className="file-chip"
                      aria-label={label}
                      title={label}
                      onClick={async () => {
                        if (isBrief) {
                          setViewingBriefId(file.id);
                          return;
                        }
                        try {
                          const blob = await api.goalAttachment(id, file.id);
                          const link = document.createElement('a');
                          link.href = URL.createObjectURL(blob);
                          link.download = folder ? `${file.name}.zip` : file.name;
                          link.click();
                          setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
                        } catch (e) {
                          setError(k.failed((e as Error).message));
                        }
                      }}
                    >
                      {folder ? <FolderIcon size={14} /> : <PaperclipIcon size={14} />}
                      <span className="ellipsis">{isBrief ? k.discovery.briefChip : file.name}</span>
                      <span className="muted">{formatBytes(file.size)}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="task-root muted small">
              {board.root ? (
                (() => {
                  const roots = projectRootsOf(board);
                  if (roots.length === 1) {
                    return (
                      <>
                        <span className="task-root-label">{k.rootLine}</span>
                        <div className="task-root-list">
                          <code className="task-root-chip" dir="auto">
                            {roots[0]}
                          </code>
                        </div>
                      </>
                    );
                  }
                  return (
                    <>
                      <button
                        type="button"
                        className="task-root-toggle"
                        aria-expanded={rootsOpen}
                        aria-controls={rootsListId}
                        onClick={() => setRootsOpen((o) => !o)}
                      >
                        <ChevronIcon size={13} />
                        <span>{k.rootSummary(roots.length)}</span>
                      </button>
                      {rootsOpen && (
                        <div id={rootsListId} className="task-root-list">
                          {roots.map((dir) => (
                            <code key={dir} className="task-root-chip" dir="auto">
                              {dir}
                            </code>
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()
              ) : (
                <>
                  {k.noRoot}{' '}
                  <button type="button" className="link-button" onClick={() => setSettingRoot(true)}>
                    {k.setRoot}
                  </button>
                </>
              )}
            </div>
            <ProjectProgress
              board={board}
              threads={threads}
              showDiagnose={showDiagnose}
              diagnoseBusy={quickAskBusy}
              onDiagnose={() =>
                void submitQuickAsk(
                  buildProjectDiagnosePrompt(
                    {
                      blockedCards,
                      stalledTasks: stalledBlockers.map((th) => th.title),
                      failedTasks: openingFailed.map((th) => th.title),
                      attentionTasks: decisions.length,
                    },
                    k.askProject,
                  ),
                  { entry: 'diagnose' },
                )
              }
            />
            <ProjectAutomations automations={board.automations} />
          </header>
          {files && board.root && (
            <Deferred onClose={() => setFiles(false)}>
              <FileBrowser
                conv={projectConv(id, board.name, board.root, board.extraRoots)}
                onClose={() => setFiles(false)}
                onPreview={(target) => {
                  setFiles(false);
                  closeAsk();
                  setAppPreview(target);
                }}
              />
            </Deferred>
          )}
          {settingRoot && <ProjectFolderDialog groupId={id} onClose={() => setSettingRoot(false)} onDone={() => void load()} />}
          {sharing && (
            <ProjectShareDialog
              board={board}
              threads={threads}
              ledger={ledger}
              onClose={() => {
                setSharing(false);
                if (share) navigate({ page: 'task', id });
              }}
            />
          )}
          {adjustingFor === id && (
            <ProjectSettingsDrawer
              board={board}
              globalTechDepth={globalTechDepth}
              onClose={() => {
                setAdjustingFor(null);
                requestAnimationFrame(() => (bandAdjustButton.current ?? adjustButton.current)?.focus({ preventScroll: true }));
              }}
              onDone={() => void Promise.all([load(), loadLedger(), onChanged?.()])}
            />
          )}

          {error && (
            <p className="group-error" role="alert">
              {error}
            </p>
          )}
          <PendingProjectMessages
            heading={`${id}-pending`}
            adjustments={board.adjustmentPlan}
            onReviewAdjustments={openAdjustments}
            decisions={decisions}
            openingFailed={openingFailed}
            stalledBlockers={stalledBlockers}
            scheduleProposals={board.scheduleProposals}
            pendingLedger={ledger.filter((e) => e.state === 'pending')}
            highlightedLedgerId={highlightedLedgerId}
            waiting={board.waiting}
            messages={board.pendingForUser}
            targetSeq={pendingJump?.seq}
            jumpToken={pendingJump?.token}
            highlightedSeq={highlightedPendingSeq}
            threads={board.threads}
            formatTime={cardTime.format}
            onHandle={(messageId) => act(() => api.handleTaskMessage(board.groupId, messageId))}
            onApproveLedger={(entryId) =>
              act(async () => {
                const res = await api.updateProjectLedger(id, entryId, { state: 'active' });
                applyLedger(res.entries);
              })
            }
            onDeleteLedger={(entryId) =>
              act(async () => {
                const res = await api.deleteProjectLedger(id, entryId);
                applyLedger(res.entries);
              })
            }
            onReadNow={(convId) => act(() => api.readTaskMessages(id, convId))}
            onApprove={(convId) => act(() => api.approveTask(convId))}
            onShare={(convId) =>
              act(async () => {
                const res = await api.shareWithProject(convId);
                if (res.status === 'refused') throw new Error(res.detail || k.part.notShared[res.reason ?? 'failed']);
              })
            }
            onStartNow={(convId) => act(() => api.openTaskNow(convId))}
            onPrioritize={(count) => void submitQuickAsk(buildProjectPrioritizePrompt(count, k.askProject), { entry: 'prioritize' })}
            prioritizing={quickAskBusy}
          />

          {board.clarificationPending && !board.plan && (
            <div className="discovery-bar task-clarify-banner" role="region" aria-label={k.discovery.barLabel}>
              <div className="discovery-bar-copy">
                <strong className="discovery-bar-heading">{k.discovery.boardPendingTitle}</strong>
                <span className="muted small">{k.discovery.boardPendingHint}</span>
              </div>
              <div className="discovery-bar-actions">
                {(() => {
                  const discoveryThread = board.threads.findLast((th) => th.role === 'discovery');
                  return discoveryThread ? (
                    <a className="primary small-button" href={hashFor({ page: 'chat', id: discoveryThread.id })}>
                      {k.discovery.boardOpenChat}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="primary small-button"
                      onClick={() =>
                        void act(async () => {
                          const res = await api.startProjectClarification(id);
                          navigate({ page: 'chat', id: res.conversationId });
                        })
                      }
                    >
                      {k.discovery.boardStartClarify}
                    </button>
                  );
                })()}
              </div>
            </div>
          )}

          {board.plan && !planWorking && (
            <PlanCard
              plan={board.plan}
              techDepth={resolveTechDepth(undefined, board.techDepth, globalTechDepth)}
              clarificationPending={Boolean(board.clarificationPending)}
              onStart={(threads, version) => act(() => api.startProjectPlan(id, threads, version))}
              onPlan={(ask) => act(() => api.planProject(id, board.plan?.mode ?? 'review', ask))}
              onExplainQuestion={(question) =>
                void startProjectAsk(buildPlanQuestionExplainPrompt(lang, question), undefined, { entry: 'quick-bar' })
              }
              onClarify={async () => {
                setError('');
                try {
                  const res = await api.startProjectClarification(id, true);
                  await onChanged?.();
                  navigate({ page: 'chat', id: res.conversationId });
                  return true;
                } catch (e) {
                  setError((e as Error).message);
                  return false;
                }
              }}
              onDismiss={() => act(() => api.dropProjectPlan(id))}
              projectTitles={board.threads.map((thread) => thread.title)}
              onEditing={onPlanEditing}
              onEdit={async (index, thread, renameMentions, version) => {
                // Said in the editor, which stays open with what was typed; the board shows the plan as it is now.
                try {
                  await api.editProjectPlan(id, index, version, thread, renameMentions);
                  return undefined;
                } catch (e) {
                  return (e as Error).message;
                } finally {
                  await load();
                }
              }}
            />
          )}

          <section className="task-section" aria-labelledby={`${id}-threads`}>
            <div className="task-section-head task-section-head-action">
              <div>
                <h2 id={`${id}-threads`} tabIndex={-1}>
                  {k.threads}
                </h2>
                <p className="muted small">{threads.length && view === 'map' ? k.map.help : k.threadsHelp}</p>
              </div>
              <div className="project-task-actions">
                <ProjectAdjustmentToggle
                  id={id}
                  plan={board.adjustmentPlan}
                  open={reviewOpen}
                  toggle={() => {
                    if (adjustmentWorking) {
                      pageRef.current?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
                      return;
                    }
                    setReviewOpen(!reviewOpen);
                  }}
                />
                <a className="ghost task-new-chat" href={hashFor({ page: 'new', group: id })} aria-label={k.newTaskIn(board.name)}>
                  <PlusIcon size={14} /> {k.newTask}
                </a>
              </div>
            </div>
            <ProjectAdjustments
              id={id}
              visible={reviewOpen}
              plan={board.adjustmentPlan}
              clarificationPending={Boolean(board.clarificationPending)}
              threads={board.threads}
              reload={async () => {
                await Promise.all([load(), onChanged?.()]);
              }}
            />
            {(() => {
              const viewSwitch = threads.length > 0 && (
                <div className="segmented task-views" role="radiogroup" aria-label={k.views}>
                  {(['map', 'list'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={view === v}
                      className={view === v ? 'on' : ''}
                      onClick={() => setView(v)}
                    >
                      {v === 'map' ? k.viewMap : k.viewList}
                    </button>
                  ))}
                </div>
              );
              return threads.length && view === 'map' ? (
                <TaskMap
                  name={board.name}
                  threads={threads}
                  board={board}
                  seen={seen}
                  viewSwitch={viewSwitch}
                  renderTask={(c: ConversationSummary, onJumpCard: () => void) => row(c, true, onJumpCard)}
                />
              ) : threads.length ? (
                <>
                  {viewSwitch}
                  <ul className="task-threads">{threads.map((c) => row(c))}</ul>
                </>
              ) : (
                <p className="task-empty">{k.noThreads}</p>
              );
            })()}
          </section>

          <section className="task-section project-whiteboard-section" aria-labelledby={`${id}-whiteboard`}>
            <h2 id={`${id}-whiteboard`}>{t.whiteboard.panelTitle}</h2>
            <Deferred>
              <WhiteboardPanel
                scope="project"
                scopeId={id}
                variant="inline"
                board={projectWhiteboard}
                onBoardChange={setProjectWhiteboard}
                projectThreads={threads}
                onProjectAction={() => {
                  void Promise.all([load(), loadWhiteboard(), onChanged?.()]);
                }}
              />
            </Deferred>
          </section>

          <section className="task-section project-ledger-section" aria-labelledby={`${id}-ledger`}>
            {(() => {
              const submitLedgerAdd = async () => {
                const text = ledgerPanel.add.text.trim();
                if (ledgerBusy || !text) return;
                setLedgerBusy(true);
                setLedgerError('');
                try {
                  const res = await api.addProjectLedger(id, { category: ledgerPanel.add.category, text });
                  applyLedger(res.entries);
                  dispatchLedger({ type: 'clear-add-after-submit' });
                } catch (err) {
                  setLedgerError(k.failed((err as Error).message));
                } finally {
                  setLedgerBusy(false);
                }
              };
              const filterChoices: readonly LedgerCategoryFilter[] = ['all', ...LEDGER_CATEGORIES];
              const onFilterKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
                let nextIdx: number | undefined;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % filterChoices.length;
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + filterChoices.length) % filterChoices.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = filterChoices.length - 1;
                if (nextIdx === undefined) return;
                e.preventDefault();
                const nextCat = filterChoices[nextIdx]!;
                dispatchLedger({ type: 'set-search-category', category: nextCat });
                const btn = ledgerFilterRefs.current[nextCat];
                if (btn) {
                  btn.focus();
                  scrollInContainer(btn, { block: 'nearest', inline: 'nearest', container: btn.parentElement });
                }
              };
              return (
                <>
                  <div className="task-section-head project-ledger-head">
                    <h2 id={`${id}-ledger`} tabIndex={-1}>
                      {t.longTerm.ledgerTitle}
                    </h2>
                    <div className="project-ledger-filter-status">
                      <span className="muted small" aria-live="polite">
                        {isLedgerFiltered
                          ? t.longTerm.matchCount(shownLedger.length, ledger.length)
                          : ledger.length > 0
                            ? t.longTerm.ledgerCount(ledger.length)
                            : ''}
                      </span>
                      {isLedgerFiltered && (
                        <button
                          type="button"
                          className="ghost small-button project-ledger-filter-reset"
                          onClick={() => dispatchLedger({ type: 'reset-search' })}
                        >
                          {t.longTerm.resetFilters}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="muted small">{board.review === 'manual' ? t.longTerm.ledgerHintManual : t.longTerm.ledgerHintAuto}</p>
                  <div className="project-ledger-card">
                    <div className="project-ledger-add">
                      <select
                        aria-label={t.longTerm.ledgerAddCategory}
                        value={ledgerPanel.add.category}
                        onChange={(e) => dispatchLedger({ type: 'set-add-category', category: e.target.value as LedgerCategory })}
                      >
                        {LEDGER_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {t.longTerm.ledgerCategories[cat]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={ledgerPanel.add.text}
                        maxLength={LEDGER_LIMITS.maxEntryChars}
                        placeholder={t.longTerm.ledgerAddPlaceholder}
                        aria-label={t.longTerm.ledgerAddPlaceholder}
                        onChange={(e) => dispatchLedger({ type: 'set-add-text', text: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
                          e.preventDefault();
                          void submitLedgerAdd();
                        }}
                      />
                      <button
                        type="button"
                        className="primary small-button"
                        disabled={ledgerBusy || !ledgerPanel.add.text.trim()}
                        onClick={() => void submitLedgerAdd()}
                      >
                        {t.longTerm.ledgerAdd}
                      </button>
                    </div>

                    {ledgerError && (
                      <p className="error-line" role="alert">
                        {ledgerError}
                      </p>
                    )}

                    <div className="project-ledger-controls">
                      <div
                        className="project-ledger-search-box"
                        role="search"
                        aria-label={t.longTerm.ledgerSearch}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('button')) return;
                          ledgerSearchRef.current?.focus();
                        }}
                      >
                        <SearchIcon size={16} />
                        <input
                          ref={ledgerSearchRef}
                          type="search"
                          className="project-ledger-search"
                          value={ledgerPanel.search.query}
                          placeholder={t.longTerm.ledgerSearchPlaceholder}
                          aria-label={t.longTerm.ledgerSearch}
                          enterKeyHint="search"
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => dispatchLedger({ type: 'set-search-query', query: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229 && ledgerPanel.search.query) {
                              e.preventDefault();
                              e.stopPropagation();
                              dispatchLedger({ type: 'set-search-query', query: '' });
                            }
                          }}
                        />
                        {ledgerPanel.search.query && (
                          <button
                            type="button"
                            className="icon-button project-ledger-search-clear"
                            aria-label={t.longTerm.ledgerClearSearch}
                            title={t.longTerm.ledgerClearSearch}
                            onClick={() => {
                              dispatchLedger({ type: 'set-search-query', query: '' });
                              ledgerSearchRef.current?.focus();
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>

                      <div
                        className="segmented project-ledger-category-filter"
                        role="radiogroup"
                        aria-label={t.longTerm.ledgerFilterCategory}
                      >
                        {filterChoices.map((cat, idx) => {
                          const count = ledgerCounts[cat];
                          const selected = ledgerPanel.search.category === cat;
                          return (
                            <button
                              key={cat}
                              ref={(el) => {
                                ledgerFilterRefs.current[cat] = el;
                              }}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              tabIndex={selected ? 0 : -1}
                              className={selected ? 'on' : ''}
                              onClick={() => dispatchLedger({ type: 'set-search-category', category: cat })}
                              onKeyDown={(e) => onFilterKeyDown(e, idx)}
                            >
                              <span>{cat === 'all' ? t.longTerm.ledgerAllCategories : t.longTerm.ledgerCategories[cat]}</span>
                              {count > 0 && <span className="project-ledger-filter-count">{count}</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      className="project-ledger-scroll"
                      role="region"
                      aria-label={t.longTerm.ledgerListLabel}
                      tabIndex={shownLedger.length > 0 ? 0 : undefined}
                    >
                      {shownLedger.length === 0 ? (
                        ledgerEmpty === 'no-match' ? (
                          <div className="project-ledger-empty-state">
                            <p className="muted small">{t.longTerm.ledgerNoMatch}</p>
                            <button
                              type="button"
                              className="ghost small-button project-ledger-filter-reset"
                              onClick={() => dispatchLedger({ type: 'reset-search' })}
                            >
                              {t.longTerm.resetFilters}
                            </button>
                          </div>
                        ) : (
                          <p className="muted small project-ledger-empty">{t.longTerm.ledgerEmpty}</p>
                        )
                      ) : (
                        <ul className="project-ledger-list">
                          {shownLedger.map((entry) => (
                            <li key={entry.id} className={`project-ledger-item project-ledger-${entry.state}`}>
                              <span className={`ledger-cat-badge ledger-cat-${entry.category}`}>
                                {t.longTerm.ledgerCategories[entry.category]}
                              </span>
                              {entry.state === 'pending' && <span className="ledger-pending-badge">{t.longTerm.ledgerPending}</span>}
                              {entry.state === 'active' && entry.shared && (
                                <span className="xp-badge xp-badge-shared">{k.crossProject.ledgerSharedBadge}</span>
                              )}
                              <span className="project-ledger-text">{entry.text}</span>
                              <div className="button-row">
                                {entry.state === 'active' && (
                                  <button
                                    type="button"
                                    className="ghost small-button"
                                    disabled={ledgerBusy}
                                    title={k.crossProject.ledgerShareTitle}
                                    onClick={async () => {
                                      setLedgerBusy(true);
                                      setLedgerError('');
                                      try {
                                        const res = await api.updateProjectLedger(id, entry.id, { shared: !entry.shared });
                                        applyLedger(res.entries);
                                        await onChanged?.();
                                      } catch (err) {
                                        setLedgerError(k.failed((err as Error).message));
                                      } finally {
                                        setLedgerBusy(false);
                                      }
                                    }}
                                  >
                                    {entry.shared ? k.crossProject.ledgerUnshareAction : k.crossProject.ledgerShareAction}
                                  </button>
                                )}
                                {entry.state === 'pending' && (
                                  <button
                                    type="button"
                                    className="primary small-button"
                                    disabled={ledgerBusy}
                                    onClick={async () => {
                                      setLedgerBusy(true);
                                      setLedgerError('');
                                      try {
                                        const res = await api.updateProjectLedger(id, entry.id, { state: 'active' });
                                        applyLedger(res.entries);
                                        await onChanged?.();
                                      } catch (err) {
                                        setLedgerError(k.failed((err as Error).message));
                                      } finally {
                                        setLedgerBusy(false);
                                      }
                                    }}
                                  >
                                    {t.longTerm.ledgerApprove}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="ghost small-button"
                                  disabled={ledgerBusy}
                                  onClick={async () => {
                                    setLedgerBusy(true);
                                    setLedgerError('');
                                    try {
                                      const res = await api.deleteProjectLedger(id, entry.id);
                                      applyLedger(res.entries);
                                      await onChanged?.();
                                    } catch (err) {
                                      setLedgerError(k.failed((err as Error).message));
                                    } finally {
                                      setLedgerBusy(false);
                                    }
                                  }}
                                >
                                  {t.longTerm.delete}
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}
          </section>

          <CrossProjectPanel
            groupId={id}
            groups={groups}
            linkedProjects={board.linkedProjects ?? []}
            relays={board.relays ?? []}
            onReload={async () => {
              await load();
              await onChanged?.();
            }}
          />

          <section className="task-section" aria-labelledby={`${id}-board`}>
            <div className="task-section-head task-card-section-head">
              <h2 id={`${id}-board`} tabIndex={-1}>
                {k.board}
              </h2>
              <button
                type="button"
                className="ghost task-card-disclosure"
                aria-expanded={addingCard}
                aria-controls={`${id}-add-card`}
                onClick={() => setAddingCard(!addingCard)}
              >
                {!addingCard && <PlusIcon size={14} />} {addingCard ? k.hideCardForm : k.addCard}
              </button>
            </div>
            <div id={`${id}-add-card`} className={addingCard ? undefined : 'task-card-form-folded'}>
              <NewCard threads={threads} onAdd={(card) => act(() => api.addTaskCard(id, card))} />
            </div>
            <CardBrowser
              key={board.groupId}
              cards={board.cards}
              threads={threads}
              titleOf={titleOf}
              jumpTarget={jumpTarget}
              onJumped={() => setJumpTarget(null)}
            >
              {(card, onEdit) => (
                <CardItem
                  key={card.id}
                  card={card}
                  highlighted={highlightedCardId === card.id}
                  onEdit={onEdit}
                  formatTime={cardTime.format}
                  threads={threads}
                  threadTitle={titleOf(card.threadId)}
                  onChange={(change) => act(() => api.updateTaskCard(id, card.id, change))}
                  onDelete={() => {
                    if (confirm(k.confirmDeleteCard(card.title))) void act(() => api.deleteTaskCard(id, card.id));
                  }}
                />
              )}
            </CardBrowser>
          </section>

          <ProjectMessages
            key={board.groupId}
            id={board.groupId}
            recent={board.messages}
            pending={board.pendingForUser}
            updatedAt={board.updatedAt}
            titleOf={titleOf}
            openAskId={askPanel.open ? askPanel.askId : null}
            onOpenAsk={(askId) => openAsk(askId)}
            jumpMessage={jumpMessage}
          >
            <MessageComposer
              projectId={board.groupId}
              threads={board.threads.filter((th) => th.role !== 'discovery')}
              anyTaskActive={threads.some(
                (c) => (purposes.get(c.id)?.role ?? c.taskRole) !== 'discovery' && (c.running || c.hasQueuedMessages),
              )}
              onSend={(text, to) => act(() => api.sendTaskMessage(id, text, to))}
              onAsk={(question, attachments) => startProjectAsk(question, attachments, { entry: 'composer-ask' }).then((r) => r.ok)}
            />
          </ProjectMessages>
        </div>
        {askPanel.open ? (
          <ProjectAskPanel
            groupId={id}
            projectName={board.name}
            askId={askPanel.askId}
            initialThread={openAskSeed}
            askThreads={askOverview.threads}
            starters={askStarters}
            threads={board.threads}
            linkedProjects={board.linkedProjects}
            adjustmentPlan={board.adjustmentPlan}
            clarificationPending={Boolean(board.clarificationPending)}
            routedKeys={routedAskKeys}
            onMarkRouted={(key) =>
              setRoutedAskKeys((prev) => {
                const next = new Set(prev);
                next.add(key);
                return next;
              })
            }
            onRoute={(task) => actResult(() => api.sendTaskMessage(id, task.followUp, task.threadId))}
            requestedAdjustmentKeys={requestedAdjustmentKeys}
            onMarkAdjustmentRequested={(key) =>
              setRequestedAdjustmentKeys((prev) => {
                const next = new Set(prev);
                next.add(key);
                return next;
              })
            }
            onRequestAdjustment={async (request) => {
              const res = await actResult(() => api.reviewProject(id, board.adjustmentPlan?.version ?? null, request));
              if (res.ok) openAdjustments();
              return res;
            }}
            sentRelayKeys={sentRelayAskKeys}
            onMarkRelaySent={(key) =>
              setSentRelayAskKeys((prev) => {
                const next = new Set(prev);
                next.add(key);
                return next;
              })
            }
            onSendRelay={(relay) =>
              actResult(() =>
                api.sendProjectRelay(id, {
                  targetGroupId: relay.targetGroupId,
                  intent: relay.intent,
                  text: relay.message,
                }),
              )
            }
            onSelectAsk={(nextId) => openAsk(nextId)}
            onCreatedAsk={(created) => openAsk(created.id, created)}
            onDeletedAsk={(deletedId) => {
              const nextRemaining = askOverview.threads.find((th) => th.threadId !== deletedId);
              openAsk(nextRemaining ? nextRemaining.threadId : null);
            }}
            onMarkSeen={markAskSeen}
            onJumpMessage={(messageId) => setJumpMessage((was) => ({ id: messageId, seq: (was?.seq ?? 0) + 1 }))}
            onUpdated={load}
            onResize={resizePreview}
            onClose={closeAsk}
          />
        ) : appPreview && board.root ? (
          <Deferred onClose={() => setAppPreview(null)}>
            <AppPreview
              key={JSON.stringify(appPreview.request)}
              convId={projectFilesId(id)}
              target={appPreview}
              onResize={resizePreview}
              onClose={() => setAppPreview(null)}
            />
          </Deferred>
        ) : null}
      </div>
      <ProjectSectionNav
        id={id}
        page={pageRef}
        start={pendingSeq !== undefined || pendingLedgerId !== undefined ? undefined : section}
        suppressOverviewReset={Boolean(adjustments || pendingSeq !== undefined || pendingLedgerId !== undefined)}
      />
      {viewingBriefId && (
        <ProjectBriefViewerDialog groupId={id} groupName={board.name} fileId={viewingBriefId} onClose={() => setViewingBriefId(null)} />
      )}
    </>
  );
}

/**
 * Pinned top-of-page waiting banner while the lead member is planning tasks or starting them:
 * sticks at the top of the project page (below the mobile menu band on narrow screens) so the
 * status and Stop action stay clearly visible even above long goals or while scrolling.
 */
function PlanWorkingBanner({ plan, onDismiss }: { plan: ProjectPlan; onDismiss: () => Promise<boolean> }) {
  const t = useT();
  const k = t.taskGroup.plan;
  const [busy, setBusy] = useState(false);
  return (
    <section className="task-plan working" role="status" aria-live="polite" aria-label={k.title}>
      <LogoSpinner size={18} />
      <p>{plan.state === 'starting' ? k.starting : plan.mode === 'auto' ? k.planningAuto : k.planning}</p>
      {plan.state === 'planning' && (
        <button
          type="button"
          className="ghost small-button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onDismiss().finally(() => setBusy(false));
          }}
        >
          {k.stop}
        </button>
      )}
    </section>
  );
}

/**
 * Pinned top-of-page waiting banner while the lead member is reviewing/planning project task adjustments
 * or applying accepted adjustments.
 */
function AdjustmentWorkingBanner({ plan, onDismiss }: { plan: NonNullable<Board['adjustmentPlan']>; onDismiss: () => Promise<boolean> }) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  const [busy, setBusy] = useState(false);
  return (
    <section className="task-plan working" role="status" aria-live="polite" aria-label={k.title}>
      <LogoSpinner size={18} />
      <p>{plan.state === 'applying' ? k.applying : k.planning}</p>
      {plan.state === 'planning' && (
        <button
          type="button"
          className="ghost small-button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onDismiss().finally(() => setBusy(false));
          }}
        >
          {t.taskGroup.plan.stop}
        </button>
      )}
    </section>
  );
}

/**
 * The lead member's plan for the project's chats (New project's choice): as proposed, for the user to pick
 * which chats start (each one's first message unfolds), change a chat by hand (its pencil: `PlanThreadEditor`),
 * plan again (with what should change) or set aside, and when it could not be made (why, and Plan again).
 * While it is planning or starting, `PlanWorkingBanner` renders pinned at the top of the project page instead.
 */
function PlanCard({
  plan,
  techDepth,
  clarificationPending = false,
  projectTitles,
  onStart,
  onPlan,
  onExplainQuestion,
  onClarify,
  onDismiss,
  onEdit,
  onEditing,
}: {
  plan: ProjectPlan;
  techDepth?: TechDepth;
  /** True while requirements clarification awaits the user's answer to the lead member before planning tasks. */
  clarificationPending?: boolean;
  /** The project's tasks' titles, which a planned chat renamed may not take. */
  projectTitles: readonly string[];
  onStart: (threads: PlannedThread[], version: string) => Promise<boolean>;
  onPlan: (ask: string) => Promise<boolean>;
  /** Opens Ask-the-Project with a plain-language explanation request for one open question. */
  onExplainQuestion?: (question: string) => void;
  /** Pivots from the proposed or failed plan into a read-only clarification chat with the lead member. */
  onClarify: () => Promise<boolean>;
  onDismiss: () => Promise<boolean>;
  /** Saves a chat as edited; answers why it was refused, or nothing once saved. */
  onEdit: (index: number, thread: PlannedThread, renameMentions: boolean, version: string) => Promise<string | undefined>;
  /** Told whether any chat is being changed, so the board can say so if the plan closes the editors. */
  onEditing: (editing: boolean) => void;
}) {
  const t = useT();
  const k = t.taskGroup.plan;
  const threads = plan.threads ?? [];
  const pencil = useId();
  /** The chats left out (by their index in the plan): the rest start. */
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  /** The chats being changed (by their index in the plan). */
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  // A new plan (Plan again) starts with every chat kept and none being changed. An edit keeps the plan's `at`
  // (only its `version` changes), so the chats left out and the other editors stay as they were.
  useEffect(() => {
    setLeft(new Set());
    setEditing(new Set());
  }, [plan.at, plan.retryStart]);
  // Its chats starting (from another page) close the editors too: what they held was not saved.
  useEffect(() => {
    if (plan.state !== 'proposed') setEditing(new Set());
  }, [plan.state]);
  useEffect(() => onEditing(editing.size > 0), [editing.size, onEditing]);
  const edit = (index: number, on: boolean) =>
    setEditing((was) => {
      const next = new Set(was);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });
  const closeEditor = (index: number) => {
    edit(index, false);
    // Back on its pencil, unless the focus moved elsewhere meanwhile.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(`${pencil}-${index}`)?.focus();
    });
  };
  const run = (f: () => Promise<boolean>) => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  /** Plan again or Not now from this page: the editors close first, as the user asked for another plan or none. */
  const replace = (f: () => Promise<boolean>) => {
    setEditing(new Set());
    onEditing(false);
    run(f);
  };
  const kept = plan.retryStart ? threads : threads.filter((_, i) => !left.has(i));
  const again = (
    <div className="task-plan-again">
      <input value={ask} maxLength={2000} placeholder={k.adjust} aria-label={k.adjust} onChange={(e) => setAsk(e.target.value)} />
      <button
        type="button"
        className="ghost small-button"
        disabled={busy || clarificationPending}
        onClick={() => replace(() => onPlan(ask.trim()).then((ok) => (setAsk(''), ok)))}
      >
        {k.again}
      </button>
    </div>
  );
  if (plan.state === 'failed') {
    return (
      <section className="task-plan" aria-label={k.title}>
        <h2>{k.title}</h2>
        <p className="group-error" role="alert">
          {k.failed(plan.error ?? '')}
        </p>
        {again}
        {clarificationPending && <p className="muted small task-plan-note">{t.taskGroup.discovery.planBlockedByClarify}</p>}
        <div className="task-plan-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => replace(onDismiss)}>
            {k.dismiss}
          </button>
          <button type="button" className="ghost" disabled={busy} title={k.clarifyHint} onClick={() => replace(onClarify)}>
            {k.clarify}
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="task-plan" aria-label={k.title}>
      <h2>{k.title}</h2>
      {plan.error && (
        <p role="alert" className="group-error">
          {plan.error}
        </p>
      )}
      {plan.direction && <p className="task-plan-direction">{plan.direction}</p>}
      {Boolean(plan.assumptions?.length) && (
        <div className="task-plan-notes">
          <p className="task-plan-notes-title small">{k.assumptions}</p>
          <ul>
            {plan.assumptions!.map((item, i) => (
              <li key={i} className="small muted">
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}
      {Boolean(plan.techDefaults?.length) && (
        <details className="task-plan-notes task-plan-tech-defaults" open={!techDefaultsCollapsedByDefault(techDepth ?? 'plain')}>
          <summary className="task-plan-notes-title small">{k.techDefaults(plan.techDefaults!.length)}</summary>
          <ul>
            {plan.techDefaults!.map((item, i) => (
              <li key={i} className="small muted">
                {item}
              </li>
            ))}
          </ul>
        </details>
      )}
      {Boolean(plan.openQuestions?.length) && (
        <div className="task-plan-notes task-plan-questions">
          <p className="task-plan-notes-title small">{k.openQuestions}</p>
          <ul className="task-plan-question-list">
            {plan.openQuestions!.map((item, i) => (
              <li key={i} className="small task-plan-question-row">
                <span className="task-plan-question-text">{item}</span>
                {onExplainQuestion && (
                  <button
                    type="button"
                    className="ghost small-button task-plan-explain-btn"
                    title={k.explainQuestionTitle}
                    onClick={() => onExplainQuestion(item)}
                  >
                    {k.explainQuestion}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ul className="task-plan-threads">
        {threads.map((th, i) =>
          editing.has(i) ? (
            <li key={`${plan.at}-${i}`} className="editing">
              <PlanThreadEditor
                threads={threads}
                index={i}
                projectTitles={projectTitles}
                version={plan.version ?? String(plan.at)}
                onSave={(thread, renameMentions, version) => onEdit(i, thread, renameMentions, version)}
                onClose={() => closeEditor(i)}
              />
            </li>
          ) : (
            <li key={`${plan.at}-${i}`} className={left.has(i) ? 'left-out' : undefined}>
              {/* Edit at the top right, in the middle of the title's first line, as a board card's (design 10.8). */}
              <div className="task-plan-head">
                <label className="task-plan-pick">
                  <span className="task-plan-box">
                    <input
                      type="checkbox"
                      checked={plan.retryStart || !left.has(i)}
                      disabled={plan.retryStart}
                      aria-label={k.keep(th.title)}
                      onChange={(e) =>
                        setLeft((was) => {
                          const next = new Set(was);
                          if (e.target.checked) next.delete(i);
                          else next.add(i);
                          return next;
                        })
                      }
                    />
                  </span>
                  <span className="task-plan-title">{th.title}</span>
                </label>
                {/* Its chats made already (a start to retry), the plan is what they are: nothing to change. */}
                {!plan.retryStart && (
                  <div className="task-plan-tools">
                    <button
                      id={`${pencil}-${i}`}
                      type="button"
                      className="icon-button"
                      aria-label={k.edit(th.title)}
                      title={k.edit(th.title)}
                      disabled={busy}
                      onClick={() => edit(i, true)}
                    >
                      <PencilIcon size={14} />
                    </button>
                  </div>
                )}
              </div>
              {th.purpose && <p className="muted small">{th.purpose}</p>}
              {/* What it depends on among the chats that start: one left out is no longer depended on. */}
              {(() => {
                const on = (th.dependsOn ?? []).filter((title) => kept.some((other) => other.title === title));
                return on.length > 0 && <p className="task-depends-line muted small">{t.taskGroup.depends.line(on)}</p>;
              })()}
              <details className="task-plan-message">
                <summary className="small">{k.firstMessage}</summary>
                <p>{th.message}</p>
              </details>
            </li>
          ),
        )}
      </ul>
      {again}
      {/* What starts is the plan as saved: a chat still being changed would start as it was. */}
      {editing.size > 0 && <p className="muted small task-plan-note">{k.finishEditing}</p>}
      {clarificationPending && <p className="muted small task-plan-note">{t.taskGroup.discovery.planBlockedByClarify}</p>}
      <div className="task-plan-actions">
        <button type="button" className="ghost" disabled={busy} onClick={() => replace(onDismiss)}>
          {k.dismiss}
        </button>
        {!plan.retryStart && (
          <button type="button" className="ghost" disabled={busy} title={k.clarifyHint} onClick={() => replace(onClarify)}>
            {k.clarify}
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={
            busy ||
            !kept.length ||
            editing.size > 0 ||
            (clarificationPending && !plan.retryStart) ||
            planTechDefaultsBlocking(Boolean(plan.techDefaults?.length), Boolean(plan.openQuestions?.length))
          }
          onClick={() => run(() => onStart(kept, plan.version ?? String(plan.at)))}
        >
          {plan.retryStart ? t.dialogs.retry : k.start(kept.length)}
        </button>
      </div>
    </section>
  );
}

/** Maximum number of assigned cards shown in a task row before collapsing the rest. */
const THREAD_ROW_MAX_CARDS = 5;

/**
 * One thread of the task: its state, title and members, what it handles (editable), the tasks it depends on
 * (editable), the cards assigned to it with each card's status, and the messages waiting for it. The map's
 * details show the selected task's row too (`inMap`: without the line of what it depends on, which they list).
 */
function ThreadRow({
  conv,
  thread,
  status,
  waiting,
  cards,
  tasks,
  graph,
  inMap,
  onSelectCard,
  onPurpose,
  onDepends,
  onReadNow,
  onApprove,
  onStartNow,
  held,
  onShare,
}: {
  conv: ConversationSummary;
  thread: TaskThread | undefined;
  status: ReturnType<typeof convStatus>;
  waiting: number;
  /** Cards assigned to this task, prioritized so blocked and in-progress cards surface first. */
  cards: readonly TaskCard[];
  /** The project's tasks, in its order, and what each depends on: the board's, as its dependencies are. */
  tasks: readonly { id: string; title: string; role?: TaskThread['role'] }[];
  graph: DependsGraph;
  inMap?: boolean;
  onSelectCard: (cardId: string) => void;
  onPurpose: (purpose: string) => Promise<boolean>;
  onDepends: (dependsOn: string[]) => Promise<boolean>;
  onReadNow: () => Promise<boolean>;
  /** The user approves its finished work (`task-review`): the project goes on. */
  onApprove: () => Promise<boolean>;
  /** The user starts it now, while it waits for the tasks it depends on (`TaskThread.held`). */
  onStartNow: () => Promise<boolean>;
  /** What it waits for before it starts (`heldBy()`), when it waits. */
  held?: HeldStatus;
  /** Its folder shared with the project's (user overrides for secrets / check-config / failed checks); what became of it. */
  onShare: (
    opts: boolean | { force?: boolean; skipChecks?: boolean; confirmChecks?: boolean },
  ) => Promise<Extract<TaskPartAction, { kind: 'share' }> | undefined>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [editing, setEditing] = useState(false);
  const [editingDepends, setEditingDepends] = useState(false);
  const [cardsExpanded, setCardsExpanded] = useState(false);
  const dependsOn = thread?.dependsOn ?? [];
  const titleOf = (id: string) => tasks.find((task) => task.id === id)?.title ?? '';
  /** What the last share said, under the row. */
  const [shared, setShared] = useState<string | undefined>(undefined);
  const share = async () => {
    setBusy(true);
    let opts: { force?: boolean; skipChecks?: boolean; confirmChecks?: boolean } = {};
    let r = await onShare(opts);
    // What looked like a secret: shown, and shared only if the user says so.
    if (r?.status === 'refused' && r.reason === 'secret' && confirm(k.shareAnyway(r.detail ?? ''))) {
      opts = { ...opts, force: true };
      r = await onShare(opts);
    }
    if (r?.status === 'refused' && r.reason === 'check-config' && confirm(t.checks.confirmRunAsk(r.detail ?? ''))) {
      opts = { ...opts, confirmChecks: true };
      r = await onShare(opts);
    }
    if (r?.status === 'refused' && r.reason === 'checks' && confirm(k.shareAnywayChecks(r.detail ?? ''))) {
      opts = { ...opts, skipChecks: true };
      r = await onShare(opts);
    }
    setBusy(false);
    if (r) setShared(r.status === 'shared' ? k.part.shared(r.files?.length ?? 0) : k.part.notShared[r.reason ?? 'nothing']);
  };
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editing || busy) return;
    const cancelOutside = (event: MouseEvent) => {
      if (row.current && !event.composedPath().includes(row.current)) setEditing(false);
    };
    document.addEventListener('click', cancelOutside, true);
    return () => document.removeEventListener('click', cancelOutside, true);
  }, [editing, busy]);
  const href = hashFor({ page: 'chat', id: conv.id });
  const decided = taskDecision(status);
  /** Its work done, waiting for the user's review: Approve and continue, beside the link to review it in its chat. */
  const reviewing = awaitsReview(conv);
  const decision = decided && (reviewing ? k.reviewTask : k.taskDecision[decided]);
  /** What its replies did not pass on, which approving goes on without: said before Approve, which it describes. */
  const undone = reviewing ? (conv.reviewUndone ?? 0) : 0;
  const reviewUnshared = reviewing && Boolean(conv.reviewUnshared);
  const undoneId = useId();
  const unsharedId = useId();
  const approveDescribedBy = [undone > 0 ? undoneId : '', reviewUnshared ? unsharedId : ''].filter(Boolean).join(' ') || undefined;
  /** Its cards all done and nothing going on: the messages waiting for it are kept for its next turn, said quietly. */
  const finished = taskFinished(conv, cards, decided);
  const act = (change: () => Promise<boolean>) => {
    setBusy(true);
    void change().finally(() => setBusy(false));
  };
  const purpose = thread?.purpose ?? conv.taskPurpose ?? '';
  const save = async () => {
    setBusy(true);
    const saved = draft.trim() === purpose || (await onPurpose(draft.trim()));
    setBusy(false);
    if (saved) {
      setEditing(false);
      more.current?.focus();
    }
  };
  const actions: MenuItem[] = [];
  if (offersReadNow(conv, waiting, decided)) {
    actions.push({
      key: 'process',
      label: k.readNow,
      icon: <MailIcon size={14} />,
      disabled: busy,
      onSelect: () => {
        setBusy(true);
        void onReadNow().finally(() => setBusy(false));
      },
    });
  }
  actions.push({
    key: 'purpose',
    label: editing ? t.common.cancel : k.editTaskPurpose,
    icon: editing ? undefined : <PencilIcon size={14} />,
    disabled: busy,
    onSelect: () => {
      if (!editing) setDraft(purpose);
      setEditingDepends(false);
      setEditing(!editing);
    },
  });
  actions.push({
    key: 'depends',
    label: editingDepends ? t.common.cancel : k.depends.edit,
    icon: editingDepends ? undefined : <PencilIcon size={14} />,
    disabled: busy,
    onSelect: () => {
      setEditing(false);
      setEditingDepends(!editingDepends);
    },
  });
  return (
    <li ref={row} className="task-thread">
      <div className="task-thread-main">
        <a className="task-thread-title" href={href}>
          {status && (
            <span className={`status-dot ${status}`} aria-hidden>
              {status === 'running' && <LogoSpinner size={12} />}
            </span>
          )}
          <span className="conv-title-text">{conv.title}</span>
          <span className="task-link-icon" aria-hidden="true">
            <ArrowUpRightIcon size={14} />
          </span>
        </a>
        {thread?.role === 'discovery' && <span className="task-tag">{k.discovery.tag}</span>}
        {status && <span className={`conv-status ${status}`}>{statusLabel(status, conv, t.sidebar)}</span>}
        <MemberDots agents={conv.agents} className="conv-dots" />
        <MenuButton triggerRef={more} className="icon-button task-thread-more" label={t.sidebar.moreFor(conv.title)} items={actions}>
          <MoreIcon size={16} />
        </MenuButton>
      </div>
      {editing ? (
        <form
          className="task-purpose-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopPropagation();
              if (!busy) {
                setEditing(false);
                more.current?.focus();
              }
            }
          }}
        >
          <input
            autoFocus
            value={draft}
            maxLength={TASK_LIMITS.purposeChars}
            placeholder={k.purposePlaceholder}
            aria-label={k.editPurpose(conv.title)}
            enterKeyHint="done"
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="primary small-button" disabled={busy}>
            {t.common.save}
          </button>
        </form>
      ) : (
        <div className="task-purpose">
          <span className={purpose ? '' : 'muted'}>{purpose || k.noPurpose}</span>
          {purpose && thread?.purposeBy === 'agent' && <span className="task-tag">{k.purposeByAgent}</span>}
        </div>
      )}
      {editingDepends ? (
        <DependsEditor
          title={conv.title}
          self={conv.id}
          tasks={tasks}
          graph={graph}
          current={dependsOn}
          onSave={onDepends}
          onClose={(_, focused) => {
            setEditingDepends(false);
            if (focused) more.current?.focus();
          }}
        />
      ) : (
        !inMap &&
        dependsOn.length > 0 && <p className="task-depends-line muted small">{k.depends.line(dependsOn.map(titleOf).filter(Boolean))}</p>
      )}
      {cards.length > 0 &&
        (() => {
          const { counts, total } = boardProgress(cards);
          const previewCount = previewCardCount(total, THREAD_ROW_MAX_CARDS);
          const shownCards = cardsExpanded ? cards : cards.slice(0, previewCount);
          const hiddenCount = total - previewCount;
          return (
            <div className="task-thread-cards">
              <div className="task-thread-cards-head">
                <span className="task-thread-cards-label">
                  {k.assignedCards} <span className="task-thread-cards-count">{total}</span>
                </span>
                <ul className="task-thread-cards-counts">
                  {TASK_CARD_STATUSES.filter((s) => counts[s] > 0).map((s) => (
                    <li key={s}>
                      <span aria-hidden="true" className={`task-column-dot task-status-${s}`} />
                      {k.columns[s]} <b>{counts[s]}</b>
                    </li>
                  ))}
                </ul>
              </div>
              <ul className="task-thread-card-list">
                {shownCards.map((card) => (
                  <li key={card.id}>
                    <button
                      type="button"
                      className={`task-thread-card-item task-status-${card.status}`}
                      aria-label={k.jumpToCard(card.title, k.columns[card.status])}
                      onClick={() => onSelectCard(card.id)}
                    >
                      <span className={`task-card-status-pill task-status-${card.status}`}>
                        <span className={`task-column-dot task-status-${card.status}`} aria-hidden="true" />
                        {k.columns[card.status]}
                      </span>
                      <span className="task-thread-card-title">{card.title}</span>
                      <span className="task-link-icon task-thread-card-icon" aria-hidden="true">
                        <ArrowUpRightIcon size={14} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="link-button small task-thread-cards-toggle"
                  aria-expanded={cardsExpanded}
                  onClick={() => setCardsExpanded(!cardsExpanded)}
                >
                  {cardsExpanded ? k.showFewerCards : k.showMoreCards(hiddenCount)}
                </button>
              )}
            </div>
          );
        })()}
      {/* Only while it has something to share (or it is not known yet), and while what the last share said shows. */}
      {thread?.folder && (thread.unshared !== false || shared) && (
        <div className="task-share-row">
          <button type="button" className="ghost small-button" disabled={busy || conv.running} onClick={() => void share()}>
            {k.share}
          </button>
          {shared ? (
            <span className="muted small" role="status">
              {shared}
            </span>
          ) : (
            hasUnshared(thread) && <span className="muted small">{k.unshared}</span>
          )}
        </div>
      )}
      {thread?.stalled && (
        <div className="task-held-row">
          <span className="task-review-undone">{k.stalledReason[thread.stalled](thread.blockingCount ?? 1)}</span>
          <a className="task-inline-link" href={href}>
            <span className="task-link-text">{k.resolveBlocker}</span>
            <span className="task-link-icon" aria-hidden="true">
              <ArrowUpRightIcon size={13} />
            </span>
          </a>
        </div>
      )}
      {held && (
        <div className="task-held-row">
          <span className={held.kind === 'failed' || held.kind === 'stalled' ? 'task-review-undone' : 'muted small'}>
            {held.kind === 'failed'
              ? k.heldFailed(held.error ?? '')
              : held.kind === 'review'
                ? k.heldReview(held.titles)
                : held.kind === 'unshared'
                  ? k.heldUnshared(held.titles)
                  : held.kind === 'stalled'
                    ? k.heldStalled(held.titles)
                    : held.kind === 'waiting'
                      ? k.held(held.titles)
                      : k.heldReady}
          </span>
          <button
            type="button"
            className={held.kind === 'failed' ? 'primary small-button' : 'ghost small-button'}
            disabled={busy}
            aria-label={k.decideIn(held.kind === 'failed' ? k.retryStart : k.startNow, conv.title)}
            onClick={() => act(onStartNow)}
          >
            {held.kind === 'failed' ? k.retryStart : k.startNow}
          </button>
        </div>
      )}
      {(waiting > 0 || decision) && (
        <div className="task-waiting">
          {waiting > 0 &&
            (finished ? (
              <span className="task-waiting-later">{k.waitingLater(waiting)}</span>
            ) : (
              <span className="task-waiting-count">{k.waiting(waiting)}</span>
            ))}
          {undone > 0 && (
            <span id={undoneId} className="task-review-undone">
              {k.reviewUndone(undone)}
            </span>
          )}
          {reviewUnshared && (
            <span id={unsharedId} className="task-review-undone">
              {k.reviewUnshared}
            </span>
          )}
          {decision && (
            <a className="task-inline-link" href={href}>
              <span className="task-link-text">{decision}</span>
              <span className="task-link-icon" aria-hidden="true">
                <ArrowUpRightIcon size={13} />
              </span>
            </a>
          )}
          {reviewing && (
            <button
              type="button"
              className="primary small-button"
              disabled={busy}
              aria-label={k.decideIn(k.approve, conv.title)}
              aria-describedby={approveDescribedBy}
              onClick={() => act(onApprove)}
            >
              {k.approve}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** Search and sorting belong to the board being viewed and survive its regular refresh. */
function CardBrowser({
  cards,
  threads,
  titleOf,
  jumpTarget,
  onJumped,
  children,
}: {
  cards: TaskCard[];
  threads: ConversationSummary[];
  titleOf: (threadId: string | undefined) => string | undefined;
  jumpTarget: { cardId: string; seq: number } | null;
  onJumped: () => void;
  children: (card: TaskCard, onEdit: (editing: boolean) => void) => ReactNode;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const labels = k.cardSearch;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<CardSort>('board');
  // When jumping to a card from a task row, clear any active search filter first so the card mounts,
  // then scroll it into view and move focus once it is in the DOM.
  useEffect(() => {
    if (!jumpTarget) return;
    if (query) {
      setQuery('');
      return;
    }
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(`task-card-${jumpTarget.cardId}`);
      if (el) {
        const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
        scrollInContainer(el, { block: 'center', inline: 'nearest', behavior });
        el.focus({ preventScroll: true });
      }
      onJumped();
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTarget, query, onJumped]);
  const search = useRef<HTMLInputElement>(null);
  // Keep each open editor mounted in its original column when a poll changes a card or its search match.
  const [editing, setEditing] = useState<ReadonlyMap<string, TaskCardStatus>>(new Map());
  const columns = boardColumns(cards, { query, sort, lang, threads, titleOf, editing });
  const renderCard = (card: TaskCard) =>
    children(card, (open) =>
      setEditing((current) => {
        const next = new Map(current);
        if (open) next.set(card.id, card.status);
        else next.delete(card.id);
        return next;
      }),
    );
  const filtering = Boolean(query.trim());
  const shown = columns.reduce((total, column) => total + column.cards.length, 0);
  return (
    <>
      {(cards.length > 0 || query) && (
        <div className="task-card-tools-row">
          <div role="search" aria-label={labels.search} className="task-card-search">
            <input
              ref={search}
              type="search"
              aria-label={labels.search}
              placeholder={labels.placeholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  setQuery('');
                  search.current?.focus();
                }}
              >
                {labels.clear}
              </button>
            )}
          </div>
          <label className="task-card-sort small">
            <span>{labels.sort}</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as CardSort)}>
              {CARD_SORTS.map((mode) => (
                <option key={mode} value={mode}>
                  {labels.orders[mode]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {filtering && (
        <p className="task-card-match-count muted small" role="status">
          {labels.count(shown, cards.length)}
        </p>
      )}
      <BoardColumns cards={columns.map((column) => column.cards.map((card) => card.id).join(' ')).join('|')}>
        {columns.map((column) => (
          <section key={column.status} className={`task-column task-status-${column.status}`} aria-label={k.columns[column.status]}>
            <h3>
              <span className={`task-column-dot task-status-${column.status}`} aria-hidden />
              {k.columns[column.status]}
              <span className="group-count">{filtering ? `${column.cards.length}/${column.total}` : column.total}</span>
            </h3>
            {column.cards.length ? (
              <div className="task-column-cards">{column.cards.map(renderCard)}</div>
            ) : (
              <p className="task-column-empty muted small">{column.total ? labels.noMatches : k.emptyColumn}</p>
            )}
          </section>
        ))}
      </BoardColumns>
    </>
  );
}

/**
 * The board's columns, side by side, their cards limited to one height for all of them (`boardCardsHeight()`):
 * at most two and a half cards shown on a desktop, one and a half on phones and tablets (`COLUMN_CARDS`),
 * the rest scrolling inside each column, every column that scrolls ending on the same line. The height
 * follows the cards' own (a long title, a card being edited), measured again whenever one changes size.
 * `cards`: every card's id by column, to observe the cards there now.
 */
function BoardColumns({ cards, children }: { cards: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const desktop = matchMedia(DESKTOP);
    const lists = () => [...row.querySelectorAll<HTMLElement>('.task-column-cards')];
    const fit = () => {
      const columns = lists().map((list) =>
        [...list.children].map((c) => ({ top: (c as HTMLElement).offsetTop, height: (c as HTMLElement).offsetHeight })),
      );
      const height = boardCardsHeight(columns, desktop.matches ? COLUMN_CARDS.desktop : COLUMN_CARDS.other);
      for (const list of lists()) list.style.maxHeight = height === undefined ? '' : `${height}px`;
    };
    fit();
    const sizes = new ResizeObserver(fit);
    for (const list of lists()) for (const card of list.children) sizes.observe(card);
    desktop.addEventListener('change', fit);
    return () => {
      sizes.disconnect();
      desktop.removeEventListener('change', fit);
    };
  }, [cards]);
  return (
    <div ref={ref} className="task-columns">
      {children}
    </div>
  );
}

/** The form that adds a card to To do: its title, and the thread that handles it (none by default). */
function NewCard({
  threads,
  onAdd,
}: {
  threads: ConversationSummary[];
  onAdd: (card: { title: string; threadId?: string }) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [title, setTitle] = useState('');
  const [thread, setThread] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="task-new-card"
      onSubmit={(e) => {
        e.preventDefault();
        const value = title.trim();
        if (!value || busy) return;
        setBusy(true);
        void onAdd({ title: value, ...(thread ? { threadId: thread } : {}) }).then((added) => {
          setBusy(false);
          if (added) setTitle('');
        });
      }}
    >
      <input
        value={title}
        maxLength={TASK_LIMITS.cardTitleChars}
        placeholder={k.cardTitle}
        aria-label={k.cardTitle}
        enterKeyHint="done"
        onChange={(e) => setTitle(e.target.value)}
      />
      <select value={thread} aria-label={k.cardThread} onChange={(e) => setThread(e.target.value)}>
        <option value="">{k.nobody}</option>
        {threads.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title}
          </option>
        ))}
      </select>
      <button type="submit" className="primary" disabled={busy || !title.trim()}>
        {k.addCard}
      </button>
    </form>
  );
}

/** Card fields stay read-only until the user opens the editor and saves their changes together. */
function CardItem({
  card,
  highlighted,
  onEdit,
  formatTime,
  threads,
  threadTitle,
  onChange,
  onDelete,
}: {
  card: TaskCard;
  highlighted?: boolean;
  onEdit: (editing: boolean) => void;
  formatTime: (ms: number) => string;
  threads: ConversationSummary[];
  threadTitle: string | undefined;
  onChange: (change: {
    title?: string;
    notes?: string;
    status?: TaskCardStatus;
    threadId?: string | null;
    approve?: boolean;
  }) => Promise<boolean>;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [draft, setDraft] = useState<Partial<Pick<TaskCard, 'title' | 'notes' | 'status' | 'threadId'>> | null>(null);
  const [busy, setBusy] = useState(false);
  const titleField = useId();
  const notesField = useId();
  const editId = `edit-${card.id}`;
  const close = () => {
    onEdit(false);
    setDraft(null);
    // Saving can move the card to a different column and mount a new pencil.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(editId)?.focus();
    });
  };

  if (draft) {
    const title = draft.title ?? card.title;
    const notes = draft.notes ?? card.notes ?? '';
    const status = draft.status ?? card.status;
    const thread = draft.threadId ?? card.threadId ?? '';
    return (
      <article
        id={`task-card-${card.id}`}
        tabIndex={-1}
        className={`task-card task-status-${card.status}${highlighted ? ' task-card-highlight' : ''}`}
      >
        <form
          className="task-card-form"
          onSubmit={(e) => {
            e.preventDefault();
            const value = title.trim();
            if (!value || busy) return;
            const change = {
              ...(value !== card.title ? { title: value } : {}),
              ...(notes.trim() !== (card.notes ?? '') ? { notes: notes.trim() } : {}),
              ...(status !== card.status ? { status } : {}),
              ...(thread !== (card.threadId ?? '') ? { threadId: thread || null } : {}),
            };
            if (!Object.keys(change).length) return close();
            setBusy(true);
            void onChange(change).then((saved) => {
              setBusy(false);
              // Kept open on a failure, with what was typed.
              if (saved) close();
            });
          }}
          onKeyDown={(e) => {
            if (!busy && e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              close();
            }
          }}
        >
          <label htmlFor={titleField} className="visually-hidden">
            {k.cardTitle}
          </label>
          <input
            id={titleField}
            autoFocus
            value={title}
            maxLength={TASK_LIMITS.cardTitleChars}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <label htmlFor={notesField} className="visually-hidden">
            {k.cardNotes}
          </label>
          <textarea
            id={notesField}
            rows={2}
            value={notes}
            placeholder={k.cardNotes}
            maxLength={TASK_LIMITS.cardNotesChars}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
          />
          <div className="task-card-actions">
            <label>
              {k.cardStatus}
              <select value={status} disabled={busy} onChange={(e) => setDraft({ ...draft, status: e.target.value as TaskCardStatus })}>
                {TASK_CARD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {k.columns[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {k.cardAssignee}
              <select value={thread} disabled={busy} onChange={(e) => setDraft({ ...draft, threadId: e.target.value })}>
                <option value="">{k.nobody}</option>
                {threads.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="task-form-actions">
            <button type="button" className="ghost small-button" onClick={close} disabled={busy}>
              {t.common.cancel}
            </button>
            <button type="submit" className="primary small-button" disabled={busy || !title.trim()}>
              {t.common.save}
            </button>
          </div>
        </form>
      </article>
    );
  }

  const threadIds = new Set(threads.map((c) => c.id));
  const target: { threadId: string; messageId?: string } | undefined =
    card.source && threadIds.has(card.source.threadId)
      ? card.source
      : card.threadId && threadIds.has(card.threadId)
        ? { threadId: card.threadId }
        : card.author.kind === 'agent' && threadIds.has(card.author.threadId)
          ? { threadId: card.author.threadId }
          : undefined;
  const href = target ? hashFor({ page: 'chat', id: target.threadId, messageId: target.messageId }) : undefined;

  return (
    <article
      id={`task-card-${card.id}`}
      tabIndex={-1}
      className={`task-card task-status-${card.status}${href ? ' task-card-linked' : ''}${highlighted ? ' task-card-highlight' : ''}`}
    >
      {/* Edit and Delete at the top right, in the middle of the title's first line (design 10.8). */}
      <div className="task-card-head">
        <p className="task-card-title">
          {href ? (
            <a className="task-card-link" href={href} aria-label={k.openCard(card.title)}>
              <span className="task-card-link-text">{card.title}</span>
              <span className="task-link-icon task-card-link-icon" aria-hidden="true">
                <ArrowUpRightIcon size={13} />
              </span>
            </a>
          ) : (
            card.title
          )}
        </p>
        <div className="task-card-tools">
          <button
            id={editId}
            type="button"
            className="icon-button"
            aria-label={k.editCard(card.title)}
            title={k.editCard(card.title)}
            onClick={() => {
              onEdit(true);
              setDraft({});
            }}
          >
            <PencilIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button danger task-card-delete"
            aria-label={k.deleteCard(card.title)}
            title={k.deleteCard(card.title)}
            onClick={onDelete}
          >
            <TrashIcon size={14} />
          </button>
        </div>
      </div>
      {card.notes && <p className="task-card-notes muted small">{card.notes}</p>}
      {card.status === 'done' && (
        <div className="task-card-evidence">
          <span className={`task-tag task-evidence-${card.evidence?.kind ?? 'self-reported'}`} title={card.evidence?.summary}>
            {card.evidence?.kind === 'approved'
              ? card.evidence.ref
                ? k.cardEvidence.approvedRef(card.evidence.ref)
                : k.cardEvidence.approved
              : card.evidence?.kind === 'verified'
                ? card.evidence.ref
                  ? k.cardEvidence.verifiedRef(card.evidence.ref)
                  : k.cardEvidence.verified
                : k.cardEvidence.selfReported}
          </span>
          {card.evidence?.kind !== 'approved' && (
            <button
              type="button"
              className="ghost small-button task-card-approve"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onChange({ approve: true }).finally(() => setBusy(false));
              }}
            >
              {k.cardEvidence.approveAction}
            </button>
          )}
        </div>
      )}
      <p className="task-card-meta">
        <span className="task-card-credit">
          {k.columns[card.status]} · {threadTitle ?? k.nobody}
          {card.author.kind === 'agent' && <> · {k.byAgent(card.author.name)}</>}
        </span>
        <span>
          {k.cardCreated} <time dateTime={new Date(card.createdAt).toISOString()}>{formatTime(card.createdAt)}</time>
        </span>
        <span className="task-card-updated">
          {k.cardUpdated} <time dateTime={new Date(card.updatedAt).toISOString()}>{formatTime(card.updatedAt)}</time>
        </span>
      </p>
    </article>
  );
}

/** Send a message to the lead member (Ask the project, default), all tasks, or one specific task. */
function MessageComposer({
  projectId,
  threads,
  anyTaskActive,
  onSend,
  onAsk,
}: {
  projectId: string;
  threads: TaskThread[];
  anyTaskActive: boolean;
  onSend: (text: string, to?: string) => Promise<boolean>;
  onAsk: (question: string, attachments?: AttachmentUpload[]) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [notice, setNotice] = useState('');
  const [pickedTo, setPickedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, setFiles, setNotice);

  useEffect(() => {
    setPickedTo(null);
    setText('');
    setFiles([]);
    setNotice('');
  }, [projectId]);

  const defaultTo = defaultProjectMessageTarget(threads.length > 0, anyTaskActive) === 'ask-lead' ? PROJECT_ASK_TARGET : '';
  const to = pickedTo ?? defaultTo;
  const targetKind = messageTargetKind(to);
  const askMode = targetKind === 'ask-lead';
  const maxChars = askMode ? PROJECT_ASK_LIMITS.questionChars : TASK_LIMITS.messageChars;
  const toRef = useRef(to);
  toRef.current = to;
  const pickedToRef = useRef(pickedTo);
  pickedToRef.current = pickedTo;
  const maxCharsRef = useRef(maxChars);
  maxCharsRef.current = maxChars;
  useEffect(() => {
    if (pickedTo === null && askMode && files.length > 0) setPickedTo(PROJECT_ASK_TARGET);
  }, [pickedTo, askMode, files.length]);
  const composerSessionRef = useRef(0);
  useEffect(() => {
    composerSessionRef.current += 1;
    return () => {
      composerSessionRef.current += 1;
    };
  }, [projectId]);
  useEffect(() => {
    if (!askMode) {
      setFiles([]);
      setNotice('');
    }
  }, [askMode]);
  const insertVoice = (spoken: string) => {
    if (busyRef.current) return;
    const el = inputRef.current;
    const from = el?.selectionStart ?? textRef.current.length;
    const end = el?.selectionEnd ?? from;
    const next = insertTranscript(textRef.current, from, end, spoken);
    const bounded = next.text.slice(0, maxCharsRef.current);
    if (pickedToRef.current === null && bounded.trim()) setPickedTo(toRef.current);
    setText(bounded);
    setNotice('');
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      const pos = Math.min(next.caret, bounded.length);
      el?.setSelectionRange(pos, pos);
    });
  };
  const recipientGone = Boolean(
    (targetKind === 'named-task' && !threads.some((thread) => thread.id === to)) || (targetKind === 'all-tasks' && !threads.length),
  );
  const selectedThread = targetKind === 'named-task' ? threads.find((thread) => thread.id === to) : undefined;
  const idleBroadcast = threads.length > 0 && composerShowsIdleBroadcastHint(targetKind, anyTaskActive);
  const canSubmit = !busy && !recipientGone && (Boolean(text.trim()) || (askMode && files.length > 0));

  return (
    <form
      className={`task-composer${askMode && dragging ? ' dragging' : ''}`}
      {...(askMode ? dropZone : {})}
      onSubmit={(e) => {
        e.preventDefault();
        const value = text.trim();
        if (!canSubmit) return;
        const submitSession = composerSessionRef.current;
        setBusy(true);
        setNotice('');
        void (async () => {
          try {
            let sent: boolean;
            if (askMode) {
              const uploads = files.length ? await readUploads(files, t.composer.readFailed) : undefined;
              if (composerSessionRef.current !== submitSession) return;
              sent = await onAsk(value, uploads);
            } else {
              sent = await onSend(value, to || undefined);
            }
            if (composerSessionRef.current !== submitSession) return;
            if (sent) {
              setText('');
              setFiles([]);
              setNotice('');
            }
          } catch (err) {
            if (composerSessionRef.current === submitSession) setNotice((err as Error).message);
          } finally {
            if (composerSessionRef.current === submitSession) setBusy(false);
          }
        })();
      }}
    >
      <div className="task-composer-to">
        <label htmlFor={`${field}-to`} className="small">
          {k.messageTo}
        </label>
        <select
          id={`${field}-to`}
          disabled={busy}
          value={to}
          onChange={(e) => {
            const next = e.target.value;
            setPickedTo(next);
            setNotice('');
            if (messageTargetKind(next) !== 'ask-lead') {
              setFiles([]);
            }
          }}
        >
          {recipientGone && (
            <option value={to} disabled>
              {k.chooseRecipient}
            </option>
          )}
          <option value={PROJECT_ASK_TARGET}>{k.askProject.option}</option>
          {threads.length > 0 && <option value="">{k.toAll}</option>}
          {threads.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      </div>
      {askMode && <p className="task-composer-hint muted small">{k.askProject.hint}</p>}
      {idleBroadcast && (
        <p className="task-composer-hint warn small" role="status">
          {k.askProject.idleBroadcastHint}
        </p>
      )}
      {selectedThread && (
        <p className="task-composer-hint muted small">
          {selectedThread.purpose ? k.askProject.namedTaskHintWithPurpose(selectedThread.purpose) : k.askProject.namedTaskHint}
        </p>
      )}
      {notice && (
        <div className="error-line" role="alert">
          <span>{notice}</span>
          <button
            type="button"
            className="icon-button side-follow-up-alert-close"
            onClick={() => setNotice('')}
            aria-label={t.common.close}
          >
            <svg
              width={14}
              height={14}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      )}
      {askMode && <AttachmentTray files={files} removeFile={removeFile} />}
      <textarea
        ref={inputRef}
        rows={2}
        value={text}
        disabled={busy}
        maxLength={maxChars}
        placeholder={askMode ? k.askProject.placeholder : k.messagePlaceholder}
        aria-label={askMode ? k.askProject.placeholder : k.messagePlaceholder}
        onPaste={askMode ? onPaste : undefined}
        onChange={(e) => {
          const next = e.target.value;
          if (pickedTo === null && next.trim()) setPickedTo(to);
          setText(next);
          if (notice) setNotice('');
        }}
      />
      <div className={`task-form-actions${askMode ? ' task-composer-actions-ask' : ''}`}>
        {askMode && <AttachmentPicker addFiles={addFiles} onNotice={setNotice} />}
        <div className="task-composer-right">
          <VoiceButton onText={insertVoice} onError={setNotice} />
          <button type="submit" className="primary" disabled={!canSubmit}>
            {askMode ? k.askProject.ask : k.send}
          </button>
        </div>
      </div>
    </form>
  );
}

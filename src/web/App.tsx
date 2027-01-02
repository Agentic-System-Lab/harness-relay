import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { needsOf } from '../shared/notify';
import { firstRunSpotlightStep } from '../shared/coaching';
import { workspaceAskButtonStatus } from '../shared/workspaceAsk';
import {
  cwdsOf,
  type CoachingNudgeKind,
  type CoachingPlaybookId,
  type CoachingSnapshot,
  type ConversationGroup,
  ConversationSummary,
  GitRequirement,
  InboxSummary,
  ProviderModels,
  Provider,
  ProviderStatus,
  SettingsView,
  UpdateStatus,
} from '../shared/types';
import { GIT_INSTALL_EVENT, LICENSE_QUOTA_EVENT, SIGNED_OUT_EVENT, api } from './api';
import { keyArrived } from './auth';
import { ChatView } from './components/ChatView';
import { Deferred, lazyPart } from './components/Deferred';
import { DraftAppStatus } from './draftAppStatus';
import { autoTeam, startingPermission } from './autoTeam';
import { lastAutoConfirm } from './autoConfirm';
import { GlobalMeetingStrip } from './components/GlobalMeetingStrip';
import { GlobalBriefStrip } from './components/GlobalBriefStrip';
import { TtsPlaybackStrip } from './components/TtsPlaybackStrip';
import { meetingManager } from './meetingManager';
import { ttsPlayer } from './ttsPlayer';
import { replyElementId, revealMessage } from './review';
import { Home } from './components/Home';
import { FirstRunSpotlight } from './components/FirstRunSpotlight';
import { taskGroupName, taskThreads } from './taskGroups';
import { InboxButton } from './components/InboxButton';
import { LogoSpinner } from './components/Logo';
import { GitInstallDialog } from './components/GitInstallDialog';
import { LicenseQuotaDialog } from './components/LicenseSettings';
import { NewChat, emptyChatDraft } from './components/NewChat';
import { NewProject, emptyProjectDraft } from './components/NewProject';
import { NewSchedule, createAutomationDraft, type NewAutomationDraft } from './components/NewSchedule';
import { SignIn } from './components/SignIn';
import { SeasonalBackdrop } from './components/SeasonalBackdrop';
import { MemberProfileProvider } from './components/MemberAvatar';
import { TourNudge } from './components/TourNudge';
import { UpdateDialog } from './components/UpdateDialog';
import { hashFor, routeFromHash, settingsHref, type Route, type SettingsReturn } from './route';
import {
  askSignedIn,
  runFirstCheck,
  signInWhere,
  signInWithLink,
  type LinkDeps,
  type LinkResult,
  type PageStart,
  type SignInFailure,
} from './signin';
import { useBrowserSessions } from './browserSessions';
import { PhoneLink } from './components/PhoneLink';
import { providerState, Sidebar } from './components/Sidebar';
import { MenuIcon, PanelIcon, SparkleIcon } from './components/icons';
import { useI18n, useT } from './i18n';
import {
  OPEN_BRIEF,
  OPEN_INBOX,
  OPEN_LEAD_ASK,
  PUSH_RESYNC_MS,
  PageAlerts,
  SOUND_UNLOCK_EVENTS,
  alertPrefsNow,
  isIos,
  listenForClicks,
  opensInbox,
  opensLeadAsk,
  syncPush,
  unlockSound,
  useAlertPrefs,
} from './alerts';
import { PREVIEW_WIDTH_KEY, storedPreviewWidth } from './appPreview';
import { EMPTY_INBOX, inboxCounts, mobileMenuDotTone, readOnView, readViewKey, sameSummary } from './inbox';
import { refreshLimits } from './limits';
import { latestLoader, newerStatuses } from './refresh';
import { groupPinnedAt, pendingPinTime, pendingTopPinPosition, type PendingPins } from './sidebar';
import { askOnNewChat, readAsked, writeAsked } from './sandboxSetup';
import { readNoticeSeen, showNotice, withheldByCli, writeNoticeSeen } from './agentEnv';
import { useSandboxSetup } from './useSandboxSetup';
import {
  AFTER_UPDATE_MS,
  TYPING_PAUSE_MS,
  isAppWindow,
  offerShows,
  pollDelay,
  readDismissed,
  shouldOffer,
  typesText,
  writeDismissed,
} from './update';
import { useDialogsHeld, useDialogsOpen } from './components/useDialog';
import { useSidebarDrawer } from './components/useSidebarDrawer';
import { type ReportKind } from './report';
import { pendingTour, readGuide, shouldShowFirstRunSteps, type TopicId } from './tour';
import {
  dismissCoachingNudge,
  dismissHomeCoaching,
  dismissSpotlight,
  readDismissedNudges,
  readHomeCoachingDismissed,
  readSpotlightDismissed,
  resetHomeCoachingDismissed,
} from './coaching';

// Loaded when first opened, not with the page: Settings and its panels, and the guided tour.
const SettingsPage = lazyPart(() => import('./components/SettingsPage').then((m) => m.SettingsPage));
const TaskBoard = lazyPart(() => import('./components/TaskBoard').then((m) => m.TaskBoard));
const ProjectsMapView = lazyPart(() => import('./components/ProjectsMapView').then((m) => m.ProjectsMapView));
const VirtualOfficePage = lazyPart(() => import('./components/VirtualOfficePage').then((m) => m.VirtualOfficePage));
const Onboarding = lazyPart(() => import('./components/Onboarding').then((m) => m.Onboarding));
const ReportDialog = lazyPart(() => import('./components/ReportDialog').then((m) => m.ReportDialog));
const SandboxSetupDialog = lazyPart(() => import('./components/SandboxSetupDialog').then((m) => m.SandboxSetupDialog));
const WithheldEnvDialog = lazyPart(() => import('./components/WithheldEnvDialog').then((m) => m.WithheldEnvDialog));
const BranchDialog = lazyPart(() => import('./components/BranchDialog').then((m) => m.BranchDialog));
const InboxDialog = lazyPart(() => import('./components/InboxDialog').then((m) => m.InboxDialog));
const LeadAskPanel = lazyPart(() => import('./components/LeadAskPanel').then((m) => m.LeadAskPanel));

type SeenMap = Record<string, number>;
const SEEN_KEY = 'relay:seen';

function readSeen(): SeenMap | null {
  try {
    const v = localStorage.getItem(SEEN_KEY);
    return v ? (JSON.parse(v) as SeenMap) : null;
  } catch {
    return null;
  }
}

function writeSeen(m: SeenMap): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(m));
  } catch {
    /* storage unavailable */
  }
}

export type { Route };

const parseHash = (): Route => routeFromHash(window.location.hash);

const COLLAPSED_KEY = 'relay:sidebarCollapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function navigate(r: Route): void {
  window.location.hash = hashFor(r);
}

/** Signing in with a link's code, in this page's address, or restoring from an inherited HTTPS cookie. */
const LINK: LinkDeps = {
  status: api.authStatus,
  signIn: api.signIn,
  restore: api.restoreSession,
  hash: () => window.location.hash,
  dropCode: () => {
    const url = new URL(location.href);
    url.hash = url.searchParams.get('pair') === '1' ? '/settings/home-screen' : '/';
    url.searchParams.delete('pair');
    history.replaceState(null, '', url);
  },
};

/**
 * The app once this browser is signed in; before that, the sign-in page. A sign-in link's code
 * (`#code=…`) is taken out of the address first, so it stays in neither the history nor a shared link.
 */
export function App() {
  const [auth, setAuth] = useState<'checking' | 'in' | 'out'>('checking');
  const [error, setError] = useState<SignInFailure>();
  /** Started by the desktop app: the sign-in page points at its menu, not at a terminal. */
  const [desktopApp, setDesktopApp] = useState(false);
  const state = useRef(auth);
  state.current = auth;
  /** The page's first check while it runs, shared by both runs of the effect below in development (`runFirstCheck`). */
  const start = useRef<Promise<PageStart>>(undefined);

  useEffect(() => {
    let live = true;
    const show = (r: LinkResult) => {
      if (!live) return;
      setError(r.error);
      setAuth(r.signedIn ? 'in' : 'out');
    };
    // Whether the desktop app started the server, also when the page opens with a link: a link that
    // no longer works, or a sign-out later, shows the sign-in page, which then points at the app's
    // menu rather than a terminal.
    const first = runFirstCheck(start, LINK, (s) => {
      setDesktopApp(s.desktop);
      show(s);
    });
    // A link opened in a tab that shows the app already: only its fragment changes.
    const onHash = () => void signInWithLink(LINK, () => state.current === 'in' || askSignedIn(LINK)).then((r) => r && show(r));
    const out = () => setAuth('out');
    // Another tab kept a new key: it signed this browser in (the tabs share the cookie and the key).
    // The server is asked whatever this tab shows, as one just signed out may not show the sign-in page
    // yet, and the app is shown when the browser is signed in (with the first check, if it still runs).
    const onStorage = (e: StorageEvent) => {
      if (!keyArrived(e)) return;
      void askSignedIn(LINK).then((signedIn) => {
        if (signedIn && first.signedInElsewhere()) show({ signedIn: true });
      });
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener(SIGNED_OUT_EVENT, out);
    window.addEventListener('storage', onStorage);
    return () => {
      live = false;
      first.end();
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener(SIGNED_OUT_EVENT, out);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  if (auth === 'checking') return null;
  // Keyed by the error, so a link with a wrong code shows its message on a page already open.
  if (auth === 'out') {
    const where = signInWhere({ desktopServer: desktopApp, userAgent: navigator.userAgent });
    // Signed in with the form: a link's error goes, so a sign-out later does not show it again.
    const signedIn = () => {
      setError(undefined);
      setAuth('in');
    };
    return <SignIn key={error?.message} error={error} where={where} onSignedIn={signedIn} />;
  }
  return <RelayApp />;
}

function RelayApp() {
  const t = useT();
  // The guided tour: on a first visit the home page offers it beside a first question; else, with topics
  // left to read, the home page asks about them.
  const [tourStart, setTourStart] = useState(pendingTour);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourTopic, setTourTopic] = useState<TopicId | undefined>(undefined);
  const [tourAsk, setTourAsk] = useState(tourStart === 'ask');
  const [coachingSnapshot, setCoachingSnapshot] = useState<CoachingSnapshot | null>(null);
  const [homeCoachingDismissed, setHomeCoachingDismissed] = useState(() => readHomeCoachingDismissed());
  const [spotlightDismissed, setSpotlightDismissed] = useState(() => readSpotlightDismissed());
  const [spotlightMembersConfirmed, setSpotlightMembersConfirmed] = useState(false);
  const [showHomeWorkflows, setShowHomeWorkflows] = useState(false);
  const [dismissedNudges, setDismissedNudges] = useState<Set<CoachingNudgeKind>>(() => readDismissedNudges());
  const [reportOpen, setReportOpen] = useState<false | { kind?: ReportKind }>(false);
  const openReport = useCallback((kind?: ReportKind) => setReportOpen({ kind }), []);
  // Global read-only Ask the Lead Member right-hand side panel (runs in the background on the server).
  const [leadAskOpen, setLeadAskOpen] = useState(false);
  const [pendingLeadStage, setPendingLeadStage] = useState<{ stage: import('../shared/types').CoachingStageId; nonce: number } | undefined>(
    undefined,
  );
  const leadStageNonceRef = useRef(0);
  const leadAskOpenRef = useRef(leadAskOpen);
  leadAskOpenRef.current = leadAskOpen;
  const [leadAskWidth, setLeadAskWidth] = useState<number | undefined>(() => {
    try {
      return storedPreviewWidth(localStorage.getItem(PREVIEW_WIDTH_KEY));
    } catch {
      return undefined;
    }
  });
  const resizeLeadAsk = useCallback((width: number | undefined, final: boolean) => {
    setLeadAskWidth(width);
    if (!final) return;
    try {
      if (width === undefined) localStorage.removeItem(PREVIEW_WIDTH_KEY);
      else localStorage.setItem(PREVIEW_WIDTH_KEY, String(width));
    } catch {
      /* storage unavailable */
    }
  }, []);
  const toggleLeadAsk = useCallback(() => {
    setSidebarOpen(false);
    setLeadAskOpen((open) => !open);
  }, []);
  const openTour = () => {
    setTourTopic(undefined);
    setTourAsk(false);
    setTourOpen(true);
  };
  const openTourAt = useCallback((topic: TopicId) => {
    setTourTopic(topic);
    setTourAsk(false);
    setTourOpen(true);
  }, []);
  const closeTour = () => {
    setTourTopic(undefined);
    setTourAsk(false);
    setTourOpen(false);
    setTourStart(pendingTour());
  };
  const coachingReqSeqRef = useRef(0);
  const applyCoachingSnapshot = useCallback((snap: CoachingSnapshot | null) => {
    coachingReqSeqRef.current += 1;
    if (snap) setCoachingSnapshot(snap);
  }, []);
  const refreshCoaching = useCallback(() => {
    const seq = ++coachingReqSeqRef.current;
    api
      .coaching()
      .then((snap) => {
        if (seq === coachingReqSeqRef.current) setCoachingSnapshot(snap);
      })
      .catch(() => undefined);
  }, []);
  const startCoachingPlaybook = useCallback((playbook: CoachingPlaybookId) => {
    setChatDraft({ ...emptyChatDraft, pendingPlaybook: playbook });
    navigate({ page: 'new' });
  }, []);
  const startCoachingStage = useCallback((stage: import('../shared/types').CoachingStageId) => {
    setSidebarOpen(false);
    setLeadAskOpen(true);
    setPendingLeadStage({ stage, nonce: ++leadStageNonceRef.current });
  }, []);
  const applyLeadRouteDraft = useCallback(
    (
      target: import('../shared/workspaceAsk').WorkspaceAskDraftTarget,
      draft: import('../shared/types').WorkspaceAskRouteDraft,
      files: import('./components/MessageFiles').PendingFile[],
    ) => {
      if (target === 'new') {
        setChatDraft({
          ...emptyChatDraft,
          question: draft.prompt ?? '',
          files,
          ...(draft.cwds?.length || draft.leadReview ? { pendingHandoff: { cwds: draft.cwds, leadReview: draft.leadReview } } : {}),
        });
        navigate({ page: 'new' });
      } else if (target === 'new-project') {
        setProjectDraft({
          ...emptyProjectDraft,
          name: draft.projectName ?? '',
          goal: draft.prompt ?? '',
          files,
          ...(draft.cwds?.length ? { root: draft.cwds } : {}),
          leadReview: Boolean(draft.leadReview),
        });
        navigate({ page: 'newProject' });
      } else if (target === 'schedule') {
        setScheduleDraft(
          createAutomationDraft({
            text: draft.prompt ?? '',
            files,
            ...(draft.cwds?.length || draft.leadReview ? { pendingHandoff: { cwds: draft.cwds, leadReview: draft.leadReview } } : {}),
          }),
        );
        navigate({ page: 'schedule' });
      }
    },
    [],
  );
  const startNewMeeting = useCallback(async () => {
    setSidebarOpen(false);
    try {
      const settings = await api.getSettings();
      const team = autoTeam(
        cwdsOf({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds }),
        lastAutoConfirm(),
        settings.checksDefault,
        settings.defaultEditRefused,
      );
      const conv = await api.createConversation({
        title: t.meeting.defaultTitle,
        agents: [],
        settings: team.settings,
      });
      await api.ensureMeeting(conv.id, { title: t.meeting.defaultTitle });
      setOpenMeetingChat({ id: conv.id, token: Date.now() });
      setFocusChat(conv.id);
      navigate({ page: 'chat', id: conv.id });
    } catch (e) {
      alert((e as Error).message);
    }
  }, [t.meeting.defaultTitle]);
  const [route, setRoute] = useState<Route>(parseHash);
  const [branchSource, setBranchSource] = useState<{ id: string; title: string; messageId?: string }>();
  const [focusChat, setFocusChat] = useState<string>();
  const chooseBranch = useCallback((id: string, title: string, messageId?: string) => {
    setBranchSource({ id, title, messageId });
  }, []);
  const [appStatus] = useState(() => new DraftAppStatus());
  const [chatDraft, setChatDraft] = useState(emptyChatDraft);
  /** New project's form, kept while the user looks elsewhere (it is reset once the project is made). */
  const [projectDraft, setProjectDraft] = useState(emptyProjectDraft);
  const [startingChat, setStartingChat] = useState(false);
  const [chatError, setChatError] = useState('');
  const [scheduleDraft, setScheduleDraft] = useState<NewAutomationDraft | null>(null);
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [settingsReturn, setSettingsReturn] = useState<SettingsReturn>();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  useEffect(() => {
    if (route.page === 'home' || route.page === 'settings') refreshCoaching();
  }, [route.page, conversations.length, refreshCoaching]);
  /** The chats waiting for the user's decision: the menu button says so while the drawer is closed (10.6). */
  const deciding = conversations.filter((c) => c.waiting).length;
  const [pins, setPins] = useState<PendingPins>({});
  const [groupPins, setGroupPins] = useState<PendingPins>({});
  const [groups, setGroups] = useState<ConversationGroup[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [catalog, setCatalog] = useState<ProviderModels[]>([]);
  /** Mobile: the sidebar drawer is open. */
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** New group asked for from the home page: the sidebar opens its name field at each change. */
  const [newGroupToken, setNewGroupToken] = useState(0);
  /** Chat whose right-hand meeting panel (and optionally summary modal) should open on arrival. */
  const [openMeetingChat, setOpenMeetingChat] = useState<{ id: string; summarize?: boolean; token: number }>();
  // A swipe right opens the drawer (disabled on Virtual Office so touch panning never opens it),
  // a swipe left closes it, and a wide screen closes it.
  useSidebarDrawer(sidebarOpen, setSidebarOpen, { allowOpen: route.page !== 'office' });
  /** Wide screens: the sidebar is collapsed (remembered in this browser). */
  const [collapsed, setCollapsedState] = useState(readCollapsed);
  const mobile = isIos(navigator) || /Android/.test(navigator.userAgent);
  const browsers = useBrowserSessions(route.page === 'settings' || (!mobile && (!collapsed || route.page === 'home')));
  const phoneLink = !mobile && <PhoneLink phone={browsers.phone} />;
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    try {
      localStorage.setItem(COLLAPSED_KEY, v ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };

  useEffect(() => {
    let previous = parseHash();
    const onHash = () => {
      const next = parseHash();
      if (previous.page === 'settings' && next.page !== 'settings') appStatus.clear();
      setRoute(next);
      setBranchSource(undefined);
      setFocusChat((id) => (next.page === 'chat' && next.id === id ? id : undefined));
      if (next.page !== 'settings') setSettingsReturn(undefined);
      else if (previous.page === 'new') setSettingsReturn({ page: 'new', ...(previous.group ? { group: previous.group } : {}) });
      else if (previous.page === 'schedule') setSettingsReturn({ page: 'schedule' });
      else if (previous.page === 'newProject') setSettingsReturn({ page: 'newProject' });
      previous = next;
      setSidebarOpen(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [appStatus]);

  // Common apps' answers for the permission New chat and New automation usually start with (Approve for me's
  // Edit, `startingPermission()`), ready before either opens, without asking the server for its settings first;
  // where the default folders refuse edit mode, they start read-only and ask for its answers when they open.
  useEffect(() => {
    const timer = setTimeout(() => appStatus.warm(startingPermission()), 0);
    return () => {
      clearTimeout(timer);
      appStatus.clear();
    };
  }, [appStatus]);

  // What tells you of replies and needs (notifications and sound, `src/web/alerts.ts`): it hears each
  // list of the conversations, and says with each poll whether this page is in front.
  const routeNow = useRef(route);
  routeNow.current = route;
  const viewingBriefRef = useRef<string | undefined>(undefined);
  const messagesNow = useRef(t);
  messagesNow.current = t;
  const [alerts] = useState(
    () =>
      new PageAlerts({
        viewing: () => (routeNow.current.page === 'chat' ? routeNow.current.id : undefined),
        viewingProject: () => (routeNow.current.page === 'task' ? routeNow.current.id : undefined),
        viewingBrief: () => viewingBriefRef.current,
        viewingLeadAsk: () => leadAskOpenRef.current,
        conversation: (id) => api.getConversation(id),
        messages: () => messagesNow.current.notifications,
        suggestionMessages: () => messagesNow.current.suggestions,
      }),
  );

  const [loaded, setLoaded] = useState(false);
  const existingChatIds = useMemo(() => (loaded ? new Set(conversations.map((c) => c.id)) : undefined), [loaded, conversations]);
  /** The notification inbox (the bell): how many are unread and where, with each poll. */
  const [inbox, setInbox] = useState<InboxSummary>(EMPTY_INBOX);
  const inboxNow = useRef(inbox);
  inboxNow.current = inbox;
  /** What the bell counts: exact sum of Needs attention + unread Notifications + active Suggestions. */
  const inboxBreakdown = inboxCounts(inbox);
  const menuDot = mobileMenuDotTone(deciding, inboxBreakdown);
  const [inboxOpen, setInboxOpen] = useState(false);
  // The conversations and the groups they are in (the lead agent sorts new ones in the background).
  /** The last refresh failed: the server may be restarting (the desktop app's Restart server…). */
  const unreachable = useRef(false);
  /** The latest refresh asked for, and the latest shown: an answer older than the one shown is dropped. */
  const asked = useRef(0);
  const shown = useRef(0);
  /** When the list shown was asked for (the alerts start again only from a list asked for after the page came back). */
  const listAskedAt = useRef(0);
  const lastListJson = useRef('');
  const lastGroupsJson = useRef('');
  const refreshConversations = useCallback(() => {
    const n = ++asked.current;
    const askedAt = Date.now();
    return Promise.allSettled([
      api.listConversations({ id: alerts.id, inFront: alerts.inFront() }),
      api.listGroups(),
      api.notificationSummary(),
    ]).then(([list, g, box]) => {
      if (n < shown.current) return;
      if (list.status === 'rejected') {
        unreachable.current = true;
        console.error(list.reason);
        return;
      }
      shown.current = n;
      listAskedAt.current = askedAt;
      const listJson = JSON.stringify(list.value);
      if (listJson !== lastListJson.current) {
        lastListJson.current = listJson;
        setConversations(list.value);
      }
      if (g.status === 'fulfilled') {
        const groupsJson = JSON.stringify(g.value);
        if (groupsJson !== lastGroupsJson.current) {
          lastGroupsJson.current = groupsJson;
          setGroups(g.value);
        }
      } else console.error(g.reason);
      if (box.status === 'fulfilled') setInbox((was) => (sameSummary(was, box.value) ? was : box.value));
      else console.error(box.reason);
      setLoaded(true);
      // Back after a restart, perhaps with other limits in its environment.
      if (unreachable.current) refreshLimits();
      unreachable.current = false;
    });
  }, [alerts]);

  const pinConversation = async (id: string, pinned: boolean) => {
    if (id in pins) return;
    const at = pinned ? pendingPinTime(conversations, pins, Date.now(), groups, groupPins) : undefined;
    const pos = pinned ? pendingTopPinPosition(conversations, groups) : undefined;
    setPins((p) => ({ ...p, [id]: at ?? null }));
    try {
      await api.pinConversation(id, pinned);
      // The write is confirmed. Ignore any list requested before it, then refresh for the server's timestamp.
      shown.current = asked.current + 1;
      lastListJson.current = '';
      setConversations((list) =>
        list.map((c) => {
          if (c.id !== id) return c;
          if (!pinned) {
            const { pinnedAt: _a, pinPosition: _p, ...rest } = c;
            return rest;
          }
          return {
            ...c,
            pinnedAt: c.pinnedAt ?? at,
            ...(c.pinPosition !== undefined ? {} : pos !== undefined ? { pinPosition: pos } : {}),
          };
        }),
      );
    } catch (e) {
      alert(t.sidebar.pinFailed((e as Error).message));
    } finally {
      setPins(({ [id]: _done, ...others }) => others);
    }
    refreshConversations();
  };

  const pinGroup = async (id: string, pinned: boolean) => {
    if (id in groupPins) return;
    const at = pinned ? pendingPinTime(conversations, pins, Date.now(), groups, groupPins) : undefined;
    const pos = pinned ? pendingTopPinPosition(conversations, groups) : undefined;
    setGroupPins((p) => ({ ...p, [id]: at ?? null }));
    try {
      await api.pinGroup(id, pinned);
      shown.current = asked.current + 1;
      lastGroupsJson.current = '';
      setGroups((list) =>
        list.map((g) => {
          if (g.id !== id) return g;
          if (!pinned) {
            const { pinnedAt: _a, pinPosition: _p, ...rest } = g;
            return rest;
          }
          return {
            ...g,
            pinnedAt: g.pinnedAt ?? at,
            ...(g.pinPosition !== undefined ? {} : pos !== undefined ? { pinPosition: pos } : {}),
          };
        }),
      );
    } catch (e) {
      alert(t.sidebar.pinFailed((e as Error).message));
    } finally {
      setGroupPins(({ [id]: _done, ...others }) => others);
    }
    refreshConversations();
  };

  const showCreated = (page: SettingsReturn['page'], id: string, project = false) => {
    refreshConversations();
    if (parseHash().page === page) navigate(project ? { page: 'task', id } : { page: 'chat', id });
    else setSettingsReturn((from) => (from?.page === page ? { page, createdId: id, ...(project ? { createdProject: true } : {}) } : from));
  };

  // Each CLI's status as the server checked it last (`newerStatuses`): an answer that comes in after a
  // newer one (asked before an account was added, or from the server's cache) cannot put it back.
  const refreshProviders = useCallback((force = false) => {
    return api
      .providers(force)
      .then((list) => setProviders((shown) => newerStatuses(shown, list)))
      .catch(console.error);
  }, []);

  // The catalog is not dated by the server: answers are taken in the order they were asked for.
  const [refreshCatalog] = useState(() => latestLoader((force) => api.models(force), setCatalog, console.error));

  // Stable identity: the settings page re-checks on mount via an effect that depends on it.
  const refreshProviderInfo = useCallback(
    async (force = false) => {
      await Promise.all([refreshProviders(force), refreshCatalog(force)]);
    },
    [refreshProviders, refreshCatalog],
  );

  useEffect(() => {
    refreshConversations();
    void refreshProviderInfo();
    void api
      .tts()
      .then((s) => {
        ttsPlayer.syncStatus(s);
        if (s.mode === 'local' && s.local.ready && s.local.warmup?.state === 'idle' && s.local.job?.state !== 'running') {
          void api.prepareTts().catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }, [refreshConversations, refreshProviderInfo]);

  // What you have already seen of each conversation, to mark replies that arrived while you were elsewhere.
  const [seen, setSeen] = useState<SeenMap | null>(readSeen);
  useEffect(() => {
    if (!loaded) return;
    // First visit: everything that already exists counts as seen.
    const base = seen ?? Object.fromEntries(conversations.map((c) => [c.id, c.updatedAt]));
    const open = route.page === 'chat' ? conversations.find((c) => c.id === route.id) : undefined;
    const next = open && (base[open.id] ?? 0) < open.updatedAt ? { ...base, [open.id]: open.updatedAt } : base;
    if (next !== seen) {
      setSeen(next);
      writeSeen(next);
    }
  }, [loaded, conversations, route, seen]);

  // The chat or project on screen: what arrived there is seen, so its notifications are read (only while
  // the page is in front and its window focused; checked again with each poll, as on coming back).
  const marking = useRef<string>(undefined);
  useEffect(() => {
    const target = readOnView(
      route,
      inbox,
      { visible: document.visibilityState === 'visible', focused: document.hasFocus() },
      marking.current,
    );
    if (!target) return;
    const key = readViewKey(target);
    marking.current = key;
    api
      .readNotifications(target)
      .catch(() => undefined)
      .finally(() => {
        if (marking.current === key) marking.current = undefined;
        refreshConversations();
      });
  }, [route, inbox, conversations, refreshConversations]);

  // The tab title tells you when a conversation needs you: an approval, a team to confirm, a question, a goal held up,
  // a team Relay handed back at one of its limits.
  const waiting = conversations.filter((c) => needsOf(c)).length;
  useEffect(() => {
    document.title = waiting ? t.approval.pageTitle(waiting) : 'Harness Relay';
  }, [waiting, t]);

  // Notifications and sound when agents finish or need you (Settings → Notifications), from the same
  // lists as the sidebar; and this browser's push subscription, kept in step with its choices.
  // A new suggestion to explore is told as a reply is (before the list, which may end a return's pause).
  const newestSuggestion = inbox.suggestions?.newest;
  const newestProactive = inbox.proactive?.newest;
  const adjustmentNoticeKey = inbox.projectAdjustments?.map((a) => a.id).join(',') ?? '';
  const briefNoticeKey = inbox.projectBriefs?.map((b) => b.id).join(',') ?? '';
  const workspaceAskNoticeKey = inbox.workspaceAsks?.map((w) => w.id).join(',') ?? '';
  const workspaceAskSyncSignal = `${inbox.workspaceAskRunning ? '1' : '0'}:${workspaceAskNoticeKey}`;
  const leadAskStatus = workspaceAskButtonStatus(Boolean(inbox.workspaceAskRunning), inbox.workspaceAsks?.[0]?.kind);

  // Mark global Ask-the-Lead notifications read automatically while the side panel is open and focused,
  // including when returning window focus or tab visibility while the panel is already open.
  const markingLeadAsk = useRef(false);
  useEffect(() => {
    if (!leadAskOpen || !inbox.workspaceAsks?.length) return;
    const markIfFocused = () => {
      if (markingLeadAsk.current) return;
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      markingLeadAsk.current = true;
      api
        .readNotifications({ workspaceAsk: true })
        .catch(() => undefined)
        .finally(() => {
          markingLeadAsk.current = false;
          refreshConversations();
        });
    };
    markIfFocused();
    window.addEventListener('focus', markIfFocused);
    document.addEventListener('visibilitychange', markIfFocused);
    return () => {
      window.removeEventListener('focus', markIfFocused);
      document.removeEventListener('visibilitychange', markIfFocused);
    };
  }, [leadAskOpen, workspaceAskNoticeKey, inbox.workspaceAsks?.length, refreshConversations]);

  // Poll slightly faster while a global Ask-the-Lead run is working in the background so the
  // sidebar indicator flips to "new reply" and notifications fire promptly.
  useEffect(() => {
    if (!inbox.workspaceAskRunning) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshConversations();
    }, 1200);
    return () => clearInterval(timer);
  }, [inbox.workspaceAskRunning, refreshConversations]);

  useEffect(() => {
    if (loaded) alerts.heardSuggestions(inboxNow.current.suggestions);
  }, [loaded, newestSuggestion, alerts]);
  useEffect(() => {
    if (loaded) alerts.heardProactive(inboxNow.current.proactive);
  }, [loaded, newestProactive, alerts]);
  useEffect(() => {
    if (loaded) alerts.heardProjectAdjustments(inboxNow.current.projectAdjustments);
  }, [loaded, adjustmentNoticeKey, alerts]);
  useEffect(() => {
    if (loaded) alerts.heardProjectBriefs(inboxNow.current.projectBriefs);
  }, [loaded, briefNoticeKey, alerts]);
  useEffect(() => {
    if (loaded) alerts.heardWorkspaceAsks(inboxNow.current.workspaceAsks);
  }, [loaded, workspaceAskNoticeKey, alerts]);
  useEffect(() => {
    if (loaded) alerts.heard(conversations, listAskedAt.current);
  }, [loaded, conversations, alerts]);
  // A notification of suggestions opens the inbox over the page shown when it is clicked (`OPEN_INBOX`);
  // a global Ask-the-Lead notification opens the right-hand side panel (`OPEN_LEAD_ASK` / `#/ask-lead`).
  useEffect(() => {
    const openInbox = () => setInboxOpen(true);
    const openLeadAsk = () => {
      setSidebarOpen(false);
      setLeadAskOpen(true);
    };
    const onHash = () => {
      if (opensInbox(window.location.hash)) {
        openInbox();
        history.replaceState(null, '', hashFor({ page: 'home' }));
      } else if (opensLeadAsk(window.location.hash)) {
        openLeadAsk();
        history.replaceState(null, '', hashFor({ page: 'home' }));
      }
    };
    onHash();
    window.addEventListener(OPEN_INBOX, openInbox);
    window.addEventListener(OPEN_LEAD_ASK, openLeadAsk);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener(OPEN_INBOX, openInbox);
      window.removeEventListener(OPEN_LEAD_ASK, openLeadAsk);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);
  const alertPrefs = useAlertPrefs();
  const { lang } = useI18n();
  useEffect(() => {
    void syncPush(api, alertPrefs);
  }, [alertPrefs, lang]);
  // In the desktop app's own window, the app's menus and dialogs speak the language the chat shows:
  // told as the page opens (a language picked before the app knew to follow it) and at each pick.
  useEffect(() => {
    if (isAppWindow(navigator.userAgent)) api.desktopLang(lang).catch(() => {});
  }, [lang]);
  useEffect(() => {
    // The server holds this browser's push notifications while the page is in front: going to the
    // background (a phone locking), it sends them; coming back, the page starts again from the next
    // list, and its subscription is checked (the server may have dropped it).
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        api.presence(false, alerts.id);
        return;
      }
      alerts.returned();
      refreshConversations();
      void syncPush(api, alertPrefsNow());
    };
    const onHide = () => api.presence(false, alerts.id);
    const resync = setInterval(() => void syncPush(api, alertPrefsNow()), PUSH_RESYNC_MS);
    // Browsers let a page play a sound only after the user did something on it.
    // Keep the lightweight check attached so Safari/iOS AudioContext recovers from 'interrupted' after lock/background.
    const unlock = () => alertPrefsNow().sound && unlockSound();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onHide);
    for (const type of SOUND_UNLOCK_EVENTS) window.addEventListener(type, unlock, true);
    const stopClicks = listenForClicks();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onHide);
      for (const type of SOUND_UNLOCK_EVENTS) window.removeEventListener(type, unlock, true);
      clearInterval(resync);
      stopClicks();
    };
  }, [refreshConversations, alerts]);

  // Keep the sidebar's states fresh for every conversation, including runs started elsewhere
  // (another tab, or still going after you switched away). The list is a cheap local query.
  useEffect(() => {
    const timer = setInterval(refreshConversations, 3000);
    window.addEventListener('focus', refreshConversations);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshConversations);
    };
  }, [refreshConversations]);

  // This version and the desktop app's updates: asked now and then (often while one is under way).
  const [update, setUpdate] = useState<UpdateStatus>();
  const pollUpdate = useRef<() => void>(() => {});
  /** Asked often until then: Update was pressed, and the app's own dialog may start the update. */
  const fastUntil = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      clearTimeout(timer);
      let next: UpdateStatus | undefined;
      try {
        next = await api.update();
        if (!stopped) setUpdate(next);
      } catch {
        /* asked again later */
      }
      if (!stopped) timer = setTimeout(() => void tick(), pollDelay(next, Date.now(), fastUntil.current));
    };
    pollUpdate.current = () => void tick();
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  const checkUpdate = useCallback(async () => {
    try {
      setUpdate(await api.checkUpdate());
    } catch {
      /* shown as it was */
    }
  }, []);
  // The newer version, offered once with a dialog in the app's own window (src/web/update.ts).
  const [dismissed, setDismissed] = useState(readDismissed);
  const dismiss = (version: string) => {
    writeDismissed(version);
    setDismissed(version);
  };
  const installUpdate = useCallback(async () => {
    const version = update?.available?.version;
    await api.installUpdate();
    if (version) dismiss(version);
    fastUntil.current = Date.now() + AFTER_UPDATE_MS;
    pollUpdate.current();
  }, [update]);
  const rollbackUpdate = useCallback(async () => {
    await api.rollbackUpdate();
    fastUntil.current = Date.now() + AFTER_UPDATE_MS;
    pollUpdate.current();
  }, []);
  const [gitOffer, setGitOffer] = useState<{ requirement: GitRequirement; open: boolean; revision: number }>();
  useEffect(() => {
    const request = (event: Event) => {
      const requirement = (event as CustomEvent<GitRequirement>).detail;
      setGitOffer((previous) => ({
        requirement: previous?.open && previous.requirement === 'gitBash' ? previous.requirement : requirement,
        open: true,
        revision: previous?.open ? previous.revision : (previous?.revision ?? 0) + 1,
      }));
    };
    window.addEventListener(GIT_INSTALL_EVENT, request);
    return () => window.removeEventListener(GIT_INSTALL_EVENT, request);
  }, []);
  const closeGitInstall = () => setGitOffer((previous) => previous && { ...previous, open: false });
  const [quotaNotice, setQuotaNotice] = useState<string | null>(null);
  useEffect(() => {
    const onQuota = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      if (detail?.message) setQuotaNotice(detail.message);
    };
    window.addEventListener(LICENSE_QUOTA_EVENT, onQuota);
    return () => window.removeEventListener(LICENSE_QUOTA_EVENT, onQuota);
  }, []);

  // Shown only while no other dialog is open (it would take that one's keys), then kept while on offer.
  const dialogs = useDialogsOpen();
  const held = useDialogsHeld() > 0 || gitOffer?.open === true || quotaNotice !== null;
  // Closed without Later (Escape, ×): not offered again while the page is open.
  const [closedFor, setClosedFor] = useState<string>();
  const offerable = shouldOffer(update, dismissed, isAppWindow(navigator.userAgent), closedFor);
  // What the sandboxes lack here, asked as New chat opens, once in this browser (src/web/sandboxSetup.ts):
  // Not now or Install answers it for good, Escape or × for this page only; Settings → Advanced → Sandboxes keeps it.
  const [sandboxAsked, setSandboxAsked] = useState(readAsked);
  const [sandboxClosed, setSandboxClosed] = useState(false);
  const [envSeen, setEnvSeen] = useState(readNoticeSeen);
  // Only watch global typing bursts while an auto-shown dialog could actually open (avoids re-rendering RelayApp on every composer burst).
  const watchTyping = offerable || (route.page === 'new' && ((!sandboxAsked && !sandboxClosed) || !envSeen));
  // Typing into a text field holds the dialog back, so it takes no keys meant for it.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!watchTyping) {
      setTyping(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (!typesText(e.target as HTMLElement | null)) return;
      setTyping(true);
      clearTimeout(timer);
      timer = setTimeout(() => setTyping(false), TYPING_PAUSE_MS);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      clearTimeout(timer);
    };
  }, [watchTyping]);
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    setOffer((showing) => offerShows(showing, { offerable, tourOpen, dialogsOpen: dialogs, typing, held }));
  }, [offerable, tourOpen, dialogs, typing, held]);

  const sandbox = useSandboxSetup(route.page === 'new' && !sandboxAsked && !sandboxClosed);
  const [sandboxOpen, setSandboxOpen] = useState(false);
  /** What the notice of the keys a CLI is not given lists while it is open (below), taken as it opens. */
  const [envItems, setEnvItems] = useState<{ provider: Provider; names: string[] }[]>();
  useEffect(() => {
    // Not over the tour, another dialog, or what the user is typing or recording (it would take their keys).
    if (
      route.page === 'new' &&
      !sandboxOpen &&
      !envItems &&
      !tourOpen &&
      !offer &&
      dialogs === 0 &&
      !typing &&
      !held &&
      askOnNewChat(sandbox.view, sandboxAsked || sandboxClosed)
    )
      setSandboxOpen(true);
  }, [route.page, sandbox.view, sandboxAsked, sandboxClosed, sandboxOpen, envItems, tourOpen, offer, dialogs, typing, held]);

  // The keys of the server's environment some CLI is not given, said once in this browser as New chat
  // opens (src/web/agentEnv.ts), after the sandboxes' dialog and never beside it; Settings keeps them.
  const [envView, setEnvView] = useState<SettingsView>();
  const installedCli = (p: Provider) => providers.some((s) => s.provider === p && s.installed);
  // Asked again each time New chat opens while the notice is still to be seen: Settings may have changed it.
  useEffect(() => {
    if (route.page !== 'new' || envSeen) return;
    let live = true;
    api.getSettings().then(
      (v) => live && setEnvView(v),
      () => {
        /* asked again the next time New chat opens */
      },
    );
    return () => {
      live = false;
    };
  }, [route.page, envSeen]);
  // While this browser has not answered the sandboxes' question, wait for what they need: it goes first.
  const sandboxSettled = sandboxAsked || sandboxClosed || sandbox.view !== undefined;
  useEffect(() => {
    if (
      route.page === 'new' &&
      !envItems &&
      !sandboxOpen &&
      sandboxSettled &&
      !askOnNewChat(sandbox.view, sandboxAsked || sandboxClosed) &&
      !tourOpen &&
      !offer &&
      dialogs === 0 &&
      !typing &&
      !held &&
      showNotice(envView, envSeen, installedCli)
    )
      setEnvItems(withheldByCli(envView, installedCli));
  }, [
    route.page,
    envView,
    envSeen,
    envItems,
    sandboxOpen,
    sandboxSettled,
    sandbox.view,
    sandboxAsked,
    sandboxClosed,
    tourOpen,
    offer,
    dialogs,
    typing,
    held,
    providers,
  ]);
  const closeEnv = () => {
    writeNoticeSeen();
    setEnvSeen(true);
    setEnvItems(undefined);
  };

  const firstRunSteps = useMemo(() => shouldShowFirstRunSteps(readGuide(), conversations.length > 0), [conversations.length, tourOpen]);

  const handleBriefDialogChange = useCallback((convId: string | undefined) => {
    viewingBriefRef.current = convId;
  }, []);

  const openBriefFromStrip = useCallback(
    (convId: string, notificationId?: string) => {
      if (notificationId) {
        void api
          .readNotifications({ ids: [notificationId] })
          .catch(() => undefined)
          .finally(() => refreshConversations());
        const target = hashFor({ page: 'chat', id: convId, brief: true });
        if (window.location.hash === target) {
          window.dispatchEvent(new CustomEvent(OPEN_BRIEF, { detail: convId }));
        } else {
          navigate({ page: 'chat', id: convId, brief: true });
        }
        return;
      }
      navigate({ page: 'chat', id: convId });
    },
    [refreshConversations],
  );

  const dismissBriefStrip = useCallback(
    (notificationId: string) => {
      void api
        .readNotifications({ ids: [notificationId] })
        .catch(() => undefined)
        .finally(() => refreshConversations());
    },
    [refreshConversations],
  );

  const clearBriefRoute = useCallback((convId: string) => {
    const clean = hashFor({ page: 'chat', id: convId });
    if (window.location.hash === hashFor({ page: 'chat', id: convId, brief: true })) {
      history.replaceState(null, '', clean);
    }
    setRoute((r) => (r.page === 'chat' && r.id === convId && r.brief ? { page: 'chat', id: convId } : r));
  }, []);

  const handleConversationDeleted = (id: string) => {
    void meetingManager.onConversationDeleted(id);
    ttsPlayer.onConversationDeleted(id);
    refreshConversations();
    if (route.page === 'chat' && route.id === id) navigate({ page: 'home' });
  };

  return (
    <MemberProfileProvider signedIn providers={providers}>
      <div className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${collapsed ? 'sidebar-collapsed' : ''}`}>
        {branchSource && (
          <Deferred onClose={() => setBranchSource(undefined)}>
            <BranchDialog
              {...branchSource}
              taskGroup={taskGroupName(conversations, groups, branchSource.id)}
              onClose={() => setBranchSource(undefined)}
              onCreated={(id) => {
                setBranchSource(undefined);
                setFocusChat(id);
                refreshConversations();
                navigate({ page: 'chat', id });
              }}
            />
          </Deferred>
        )}
        <Sidebar
          appStatus={appStatus}
          onBranch={chooseBranch}
          phoneLink={phoneLink}
          onCollapse={() => setCollapsed(true)}
          inbox={inbox}
          onOpenInbox={() => setInboxOpen(true)}
          onHome={() => setSidebarOpen(false)}
          onOpenReport={() => openReport()}
          onOpenLeadAsk={toggleLeadAsk}
          leadAskOpen={leadAskOpen}
          leadAskStatus={leadAskStatus}
          newGroupToken={newGroupToken}
          onNewMeeting={() => void startNewMeeting()}
          route={route}
          conversations={conversations}
          pins={pins}
          onPin={pinConversation}
          groupPins={groupPins}
          onPinGroup={pinGroup}
          groups={groups}
          seen={seen ?? {}}
          providers={providers}
          onChanged={refreshConversations}
          onDeleted={handleConversationDeleted}
        />
        <div className="sidebar-scrim" onClick={() => setSidebarOpen(false)} />
        <div className="main-col">
          <GlobalMeetingStrip
            currentChatId={route.page === 'chat' ? route.id : undefined}
            existingChatIds={existingChatIds}
            onReturn={(id) => {
              setOpenMeetingChat({ id, token: Date.now() });
              navigate({ page: 'chat', id });
            }}
            onFinishAndReturn={(id) => {
              setOpenMeetingChat({ id, summarize: true, token: Date.now() });
              navigate({ page: 'chat', id });
            }}
          />
          <GlobalBriefStrip
            currentChatId={route.page === 'chat' ? route.id : undefined}
            notifications={inbox.projectBriefs}
            synthesizing={inbox.briefSynthesizing}
            onOpen={openBriefFromStrip}
            onDismiss={dismissBriefStrip}
          />
          <TtsPlaybackStrip
            currentChatId={route.page === 'chat' ? route.id : undefined}
            existingChatIds={existingChatIds}
            suppressSourcePrefix={leadAskOpen ? 'lead-ask:' : undefined}
            onGoToMessage={(convId, messageId) => {
              if (route.page !== 'chat' || route.id !== convId) {
                navigate({ page: 'chat', id: convId });
                if (messageId) setTimeout(() => revealMessage(replyElementId(messageId)), 250);
              } else if (messageId) {
                revealMessage(replyElementId(messageId));
              }
            }}
          />
          <main
            className={`main${leadAskOpen ? ' lead-ask-open' : ''}`}
            style={leadAskOpen && leadAskWidth !== undefined ? { ['--preview-width' as string]: `${leadAskWidth}px` } : undefined}
          >
            <SeasonalBackdrop intensity={route.page === 'home' ? 'hero' : 'subtle'} />
            <button
              className="menu-button"
              aria-label={
                deciding
                  ? t.app.openSidebarDecisions(deciding)
                  : menuDot !== 'none'
                    ? t.app.openSidebarInbox(inboxBreakdown)
                    : t.app.openSidebar
              }
              onClick={() => setSidebarOpen(true)}
            >
              <MenuIcon />
              {/* Needs attention / decision (amber), unread notifications (red), or unseen suggestions (info). */}
              {menuDot !== 'none' && (
                <span className={`menu-dot${menuDot === 'warn' ? ' warn' : menuDot === 'info' ? ' info' : ''}`} aria-hidden />
              )}
            </button>
            {collapsed && (
              <div className="sidebar-tools">
                {/* The expand button keeps the corner; the bell is beside it, on its inner side (as beside the collapse button). */}
                <button
                  className="icon-button"
                  onClick={() => setCollapsed(false)}
                  aria-label={t.app.expandSidebar}
                  title={t.app.expandSidebar}
                >
                  <PanelIcon />
                </button>
                <InboxButton summary={inbox} onOpen={() => setInboxOpen(true)} />
                {(() => {
                  const statusText =
                    leadAskStatus === 'running'
                      ? t.sidebar.askLeadStatusRunning
                      : leadAskStatus === 'unread'
                        ? t.sidebar.askLeadStatusUnread
                        : leadAskStatus === 'error'
                          ? t.sidebar.askLeadStatusError
                          : '';
                  const label = statusText ? `${t.sidebar.askLeadTitle} · ${statusText}` : t.sidebar.askLeadTitle;
                  return (
                    <button
                      type="button"
                      className={`icon-button lead-ask-tool-btn${leadAskStatus !== 'idle' ? ` is-${leadAskStatus}` : ''}`}
                      onClick={toggleLeadAsk}
                      aria-pressed={leadAskOpen}
                      aria-label={label}
                      title={label}
                    >
                      {leadAskStatus === 'running' ? <LogoSpinner size={15} /> : <SparkleIcon size={17} />}
                      {(leadAskStatus === 'unread' || leadAskStatus === 'error') && (
                        <span className={`lead-ask-corner-dot ${leadAskStatus}`} aria-hidden="true" />
                      )}
                    </button>
                  );
                })()}
              </div>
            )}
            {route.page === 'home' && (
              <>
                {phoneLink && <div className="home-phone-corner">{phoneLink}</div>}
                <Home
                  mobile={mobile}
                  waiting={conversations.find((c) => c.confirmTeam)}
                  welcome={tourStart === 'welcome' && !tourOpen ? { onTour: openTour } : undefined}
                  firstRunSteps={firstRunSteps}
                  // How many members can answer (undefined until the server said): none, and the first step is adding one.
                  members={providers.length ? providers.filter((p) => providerState(p) === 'ok').length : undefined}
                  coaching={
                    coachingSnapshot && (!firstRunSteps || spotlightDismissed)
                      ? {
                          snapshot: coachingSnapshot,
                          dismissed: homeCoachingDismissed,
                          dismissedNudges,
                          onCoachStage: startCoachingStage,
                          onStartPlaybook: startCoachingPlaybook,
                          onOpenMindsetTour: () => openTourAt('mindset'),
                          onDismissCard: () => {
                            dismissHomeCoaching();
                            setHomeCoachingDismissed(true);
                          },
                          onDismissNudge: (kind) => setDismissedNudges(dismissCoachingNudge(kind)),
                        }
                      : undefined
                  }
                  workflows={
                    showHomeWorkflows
                      ? {
                          onStartPlaybook: startCoachingPlaybook,
                          onDismiss: () => setShowHomeWorkflows(false),
                        }
                      : undefined
                  }
                  onNewMeeting={() => void startNewMeeting()}
                  onNewGroup={() => {
                    setCollapsed(false);
                    setSidebarOpen(true);
                    setNewGroupToken((n) => n + 1);
                  }}
                />
              </>
            )}
            {route.page === 'new' && (
              <NewChat
                project={route.group ? groups.find((g) => g.id === route.group && g.task) : undefined}
                tasks={route.group ? taskThreads(conversations, route.group) : undefined}
                appStatus={appStatus}
                draft={chatDraft}
                onDraft={setChatDraft}
                busy={startingChat}
                setBusy={setStartingChat}
                error={chatError}
                setError={setChatError}
                providers={providers}
                catalog={catalog}
                coachingSnapshot={coachingSnapshot}
                onCoachingLoaded={applyCoachingSnapshot}
                onCreated={(conv) => {
                  setChatDraft(emptyChatDraft);
                  showCreated('new', conv.id);
                }}
              />
            )}
            {route.page === 'newProject' && (
              <NewProject
                appStatus={appStatus}
                draft={projectDraft}
                onDraft={setProjectDraft}
                onChanged={refreshConversations}
                onCreated={(id, project) => showCreated('newProject', id, project)}
              />
            )}
            {route.page === 'schedule' && (
              <NewSchedule
                appStatus={appStatus}
                draft={scheduleDraft}
                onDraft={setScheduleDraft}
                busy={creatingSchedule}
                setBusy={setCreatingSchedule}
                error={scheduleError}
                setError={setScheduleError}
                providers={providers}
                catalog={catalog}
                onCreated={(conv) => {
                  setScheduleDraft(null);
                  showCreated('schedule', conv.id);
                }}
              />
            )}
            {route.page === 'chat' && (
              <ChatView
                key={route.id}
                focusComposer={focusChat === route.id}
                openMeeting={openMeetingChat?.id === route.id ? openMeetingChat : undefined}
                chooseBranch={chooseBranch}
                id={route.id}
                messageId={route.messageId}
                brief={route.brief}
                onClearBriefRoute={clearBriefRoute}
                onBriefDialogChange={handleBriefDialogChange}
                providers={providers}
                catalog={catalog}
                conversations={loaded ? conversations : undefined}
                groups={groups}
                pins={pins}
                onPin={pinConversation}
                onChanged={refreshConversations}
                onDeleted={handleConversationDeleted}
                onOpenMindsetTour={() => openTourAt('mindset')}
                onStartCoachingPlaybook={startCoachingPlaybook}
              />
            )}
            {route.page === 'task' && (
              <Deferred inPage>
                <TaskBoard
                  key={route.id}
                  id={route.id}
                  section={route.section}
                  adjustments={route.adjustments}
                  share={route.share}
                  pendingSeq={route.pendingSeq}
                  pendingLedgerId={route.pendingLedgerId}
                  conversations={conversations}
                  groups={groups}
                  providers={providers}
                  seen={seen ?? {}}
                  pinned={(() => {
                    const g = groups.find((x) => x.id === route.id);
                    return g ? groupPinnedAt(g, groupPins) !== undefined : false;
                  })()}
                  pinDisabled={route.id in groupPins}
                  onPin={(on) => pinGroup(route.id, on)}
                  onChanged={refreshConversations}
                />
              </Deferred>
            )}
            {route.page === 'projectsMap' && (
              <Deferred inPage>
                <ProjectsMapView onChanged={refreshConversations} />
              </Deferred>
            )}
            {route.page === 'office' && (
              <Deferred inPage>
                <VirtualOfficePage scope={route.scope} conversations={conversations} groups={groups} providers={providers} />
              </Deferred>
            )}
            {route.page === 'settings' && (
              <Deferred inPage>
                <SettingsPage
                  browsers={browsers}
                  settingsReturn={settingsReturn}
                  section={route.section}
                  item={route.item}
                  providers={providers}
                  catalog={catalog}
                  refreshProviders={refreshProviderInfo}
                  onWorkspaceChanged={refreshConversations}
                  onCoachingChanged={(enabled) => {
                    setCoachingSnapshot((prev) => (prev ? { ...prev, enabled } : prev));
                    refreshCoaching();
                  }}
                  onShowTour={openTour}
                  firstRunSteps={firstRunSteps}
                  onOpenReport={openReport}
                  update={update}
                  onCheckUpdate={checkUpdate}
                  onInstallUpdate={installUpdate}
                  onRollbackUpdate={rollbackUpdate}
                />
              </Deferred>
            )}
            {leadAskOpen && (
              <Deferred inPage onClose={() => setLeadAskOpen(false)}>
                <LeadAskPanel
                  hasReadyMember={providers.length ? providers.some((p) => providerState(p) === 'ok') : true}
                  conversations={conversations}
                  groups={groups}
                  syncSignal={workspaceAskSyncSignal}
                  pendingCoachingStage={pendingLeadStage}
                  onCoachingStageConsumed={() => setPendingLeadStage(undefined)}
                  onApplyRouteDraft={applyLeadRouteDraft}
                  onUpdated={refreshConversations}
                  onOpenInbox={() => setInboxOpen(true)}
                  onOpenTour={openTour}
                  onNavigated={() => setSidebarOpen(false)}
                  onResize={resizeLeadAsk}
                  onClose={() => setLeadAskOpen(false)}
                />
              </Deferred>
            )}
          </main>
        </div>
        {inboxOpen && (
          <Deferred onClose={() => setInboxOpen(false)}>
            <InboxDialog
              summary={inbox}
              onClose={() => setInboxOpen(false)}
              onChanged={refreshConversations}
              onOpened={() => setSidebarOpen(false)}
            />
          </Deferred>
        )}
        {tourOpen && (
          <Deferred onClose={closeTour}>
            <Onboarding
              onClose={closeTour}
              initialTopic={tourTopic}
              onShowHomeWorkflows={() => {
                resetHomeCoachingDismissed();
                setHomeCoachingDismissed(false);
                dismissSpotlight();
                setSpotlightDismissed(true);
                setShowHomeWorkflows(true);
              }}
            />
          </Deferred>
        )}
        {reportOpen && (
          <Deferred onClose={() => setReportOpen(false)}>
            <ReportDialog providers={providers} initialKind={reportOpen.kind} onClose={() => setReportOpen(false)} />
          </Deferred>
        )}
        {tourAsk && !tourOpen && route.page === 'home' && <TourNudge onShow={openTour} onLater={() => setTourAsk(false)} />}
        {sandboxOpen && sandbox.view && (
          <Deferred
            onClose={() => {
              setSandboxClosed(true);
              setSandboxOpen(false);
            }}
          >
            <SandboxSetupDialog
              view={sandbox.view}
              onView={sandbox.setView}
              onAnswered={() => {
                writeAsked();
                setSandboxAsked(true);
              }}
              onClose={() => {
                setSandboxClosed(true);
                setSandboxOpen(false);
              }}
            />
          </Deferred>
        )}
        {envItems && (
          <Deferred onClose={closeEnv}>
            <WithheldEnvDialog items={envItems} onClose={closeEnv} />
          </Deferred>
        )}
        {offer && update?.available && (
          <UpdateDialog
            version={update.available.version}
            current={update.current}
            changes={update.available.changes}
            busy={conversations.some((c) => c.running)}
            onUpdate={installUpdate}
            onLater={() => dismiss(update.available!.version)}
            onClose={() => setClosedFor(update.available!.version)}
          />
        )}
        {gitOffer && (
          <GitInstallDialog
            key={`${gitOffer.requirement}:${gitOffer.revision}`}
            requirement={gitOffer.requirement}
            open={gitOffer.open}
            onClose={closeGitInstall}
          />
        )}
        {quotaNotice && (
          <LicenseQuotaDialog
            message={quotaNotice}
            onOpenPlan={() => {
              setQuotaNotice(null);
              location.hash = settingsHref('plan');
            }}
            onClose={() => setQuotaNotice(null)}
          />
        )}
        {(() => {
          const readyCount = providers.filter((p) => providerState(p) === 'ok').length;
          return (
            <FirstRunSpotlight
              step={firstRunSpotlightStep({
                coachingMode: Boolean(coachingSnapshot?.enabled),
                firstRunSteps,
                providersLoaded: providers.length > 0,
                hasReadyMember: readyCount > 0,
                membersConfirmed: spotlightMembersConfirmed,
                dismissed: spotlightDismissed,
                modalOpen: Boolean(
                  dialogs > 0 ||
                  tourOpen ||
                  inboxOpen ||
                  reportOpen ||
                  sandboxOpen ||
                  envItems ||
                  offer ||
                  gitOffer?.open ||
                  quotaNotice ||
                  leadAskOpen ||
                  branchSource,
                ),
                route: route.page === 'home' || route.page === 'settings' || route.page === 'new' ? route.page : 'other',
              })}
              settingsSection={route.page === 'settings' ? route.section : undefined}
              readyCount={readyCount}
              onConfirmMembers={() => {
                setSpotlightMembersConfirmed(true);
                if (route.page === 'settings' && route.section && route.section !== 'overview' && route.section !== 'members') {
                  location.hash = settingsHref('overview');
                }
              }}
              onDismiss={() => {
                dismissSpotlight();
                setSpotlightDismissed(true);
              }}
            />
          );
        })()}
      </div>
    </MemberProfileProvider>
  );
}

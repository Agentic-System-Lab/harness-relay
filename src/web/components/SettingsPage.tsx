import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  AGENT_LIMITS,
  LANGS,
  LEAD_RUN_KINDS,
  MAX_ACCOUNT_LABEL,
  OPEN_PROVIDERS,
  PROVIDERS,
  PROVIDER_LABEL,
  SANDBOX_TERMINAL_SUPPORT,
  TECH_DEPTHS,
  accountUsable,
  agentLimitValid,
  catalogFor,
  customAcpSlug,
  cwdsOf,
  keyOnlyAccount,
  inheritedEffort,
  isBuiltinProvider,
  isCustomAcpProvider,
  isEndpointCli,
  isOpenProvider,
  providerLabel,
  type AccountStatus,
  type AgentLimits,
  type BuiltinProvider,
  type CliInstallView,
  type Lang,
  type LeadAgentSettings,
  type LeadNativeConfig,
  type LeadRunKind,
  type LoginMethod,
  type LoginSessionView,
  type OpenDryRunResult,
  type OpenProvider,
  type Provider,
  type ProviderAccountView,
  type ProviderModels,
  type ProviderSettingsView,
  type ProviderStatus,
  type SettingsUpdate,
  type SettingsView,
  type TechDepth,
  type UpdateStatus,
} from '../../shared/types';
import { api, orCreateCwd } from '../api';
import { autoSaveShowsRetry, autoSaveStep, type AutoSavePhase } from '../autoSave';
import { LANG_NAMES, useI18n, useT, type Messages } from '../i18n';
import {
  leadCardShown,
  leadConfigurable,
  leadNativeCounts,
  leadSettingsPatch,
  routingWithModel,
  routingWithProvider,
  switchLeadNative,
  toggleLeadNative,
  type KeptLeadNative,
  type LeadCardSettingsSnapshot,
} from '../leadCard';
import { useLimits } from '../limits';
import { scrollInContainer } from '../scroll';
import { setSeasonalEnabled, useSeasonalEnabled, useSeasonalTheme } from '../seasonal';
import { setThemeChoice, THEMES, useThemeChoice } from '../theme';
import {
  SETTINGS_CATEGORIES,
  categoryOf,
  isCategory,
  markCard,
  openAnchor,
  openItem,
  peekPendingAnchor,
  scrollToSection,
  sectionId,
  hashFor,
  settingsHref,
  takePendingAnchor,
  type SettingsCategory,
  type SettingsItem,
  type SettingsSection,
  type SettingsReturn,
} from '../route';
import type { ReportKind } from '../report';
import { hasNativePanel, hasSubagents } from '../native';
import {
  LEAD_ROWS,
  MEMBER_AVATARS_ANCHOR,
  envAnchor,
  entryHref,
  entryShown,
  limitAnchor,
  searchSettings,
  settingsEntries,
  type SettingsEntry,
} from '../settingsSearch';
import { browserStorage, saveFocusReading } from '../focus';
import { siteDocUrl } from '../siteDocs';
import { avatarStorage, memberAvatarsPref, saveMemberAvatarsPref } from '../avatars';
import { MemberAvatar } from './MemberAvatar';
import { SettingsSearchField, SettingsSearchResults } from './SettingsSearch';
import { CliFeatures } from './CliFeatures';
import { AgentEnvSettings } from './AgentEnvSettings';
import { assistantReadiness, cliUpdate, statusBeforeInstall } from '../clis';
import { useCliInstalls } from '../useCliInstalls';
import {
  PROVIDER_COLOR,
  accountName,
  accountOf,
  accountState,
  inheritModelLabel,
  providerColor,
  switchProvider,
  type ModelChoice,
} from '../util';
import { AccountPicker } from './AccountPicker';
import { BackendsCard } from './BackendsSettings';
import { ChannelsCard } from './ChannelsSettings';
import { CustomAcpMemberCard, CustomAcpSettings } from './CustomAcpSettings';
import { LabsCard } from './LabsSettings';
import { LimitsCard } from './LimitsSettings';
import { LongTermMemorySection } from './LongTermMemory';
import { CliInstall } from './CliInstall';
import { CwdInput } from './CwdInput';
import { LoginLinks, LoginOutput } from './LoginLinks';
import { CliPicker } from './CliPicker';
import { ModelPicker } from './ModelPicker';
import { NotificationsCard } from './NotificationsSettings';
import { RemotePreviewCard } from './RemotePreviewSettings';
import { SandboxSetupCard } from './SandboxSetup';
import { NativeSetupPanel } from './NativeSetupPanel';
import { UsagePanel } from './UsagePanel';
import { SectionTitle } from './SectionTitle';
import type { BrowserSessions } from '../browserSessions';
import { BrowsersCard } from './BrowsersSettings';
import { HomeScreenGuide } from './HomeScreenGuide';
import { SessionsCard } from './SessionsSettings';
import { SharesCard } from './SharesSettings';
import { SuggestionsSection } from './SuggestionsSection';
import { ExperienceSection } from './ExperienceSection';
import { PublishCard } from './PublishSettings';
import { HandoffsCard } from './HandoffsSettings';
import { AccountSignInProvider } from './OAuthAccounts';
import { RecommendedTools } from './RecommendedTools';
import { TemplateLibrary } from './TemplateLibrary';
import { LibraryCategory, ToolsCard, useToolLibrary } from './ToolsSettings';
import { LicenseCard } from './LicenseSettings';
import { VersionCard } from './VersionSettings';
import { VoiceCard } from './VoiceSettings';
import { TtsCard } from './TtsSettings';
import { memberStaysInOverview } from '../../shared/memberPause';
import { DRY_RUN_CUSTOM_VALUE, defaultDryRunModel, dryRunButtonEnabled, dryRunModelOptions, formatDryRunDuration } from '../openDryRun';
import { CheckIcon, ChevronIcon, PauseIcon, PlayIcon } from './icons';
import { LogoSpinner } from './Logo';

interface Props {
  browsers: BrowserSessions;
  /** The card to scroll to (#/settings/<section>). */
  section?: SettingsSection;
  /** The row of Apps and tools to open in it, and scroll to (#/settings/apps/<item>, #/settings/tools/<item>). */
  item?: SettingsItem;
  settingsReturn?: SettingsReturn;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  refreshProviders: (force?: boolean) => Promise<void>;
  onShowTour: () => void;
  firstRunSteps?: boolean;
  onOpenReport?: (kind?: ReportKind) => void;
  /** This version and the desktop app's updates (undefined until the server answered). */
  update?: UpdateStatus;
  /** Has the desktop app check GitHub for a new version now. */
  onCheckUpdate: () => Promise<void>;
  /** Has the desktop app update (it asks the user first). */
  onInstallUpdate: () => Promise<void>;
  /** Has the desktop app roll back to the previous version (it asks the user first). */
  onRollbackUpdate?: () => Promise<void>;
  /** Refreshes the sidebar conversations/groups when starter packs or channel tests create chats. */
  onWorkspaceChanged?: () => void;
  /** Syncs the global coaching snapshot immediately when Collaboration coaching is toggled. */
  onCoachingChanged?: (enabled: boolean) => void;
}

/** The CLIs with a sign-in of their own, and so with accounts and API keys (not the open agents). */
type SignInCli = Exclude<BuiltinProvider, OpenProvider>;

/** The variable each CLI reads its API key from, as the server's own environment may set it (Codex keeps its key itself). */
const KEY_ENV: Record<SignInCli, string> = {
  claude: 'ANTHROPIC_API_KEY',
  codex: 'CODEX_API_KEY',
  grok: 'XAI_API_KEY',
  antigravity: 'GEMINI_API_KEY',
  copilot: 'COPILOT_GITHUB_TOKEN',
  muse: 'META_API_KEY',
};

/** How each CLI's API keys start, as the key box's placeholder. */
const KEY_PLACEHOLDER: Record<SignInCli, string> = {
  claude: 'sk-ant-…',
  codex: 'sk-…',
  grok: 'xai-…',
  antigravity: 'AIza…',
  copilot: 'github_pat_…',
  muse: 'meta-…',
};

export function SettingsPage({
  browsers,
  section,
  item,
  settingsReturn,
  providers,
  catalog,
  refreshProviders,
  onShowTour,
  firstRunSteps,
  onOpenReport,
  update,
  onCheckUpdate,
  onInstallUpdate,
  onRollbackUpdate,
  onWorkspaceChanged,
  onCoachingChanged,
}: Props) {
  const { t, lang, setLang } = useI18n();
  /** Commercial licensing enforcement flag from `/api/license`: hides the Plan & license category when false. */
  const [licenseEnforced, setLicenseEnforced] = useState(false);
  useEffect(() => {
    let live = true;
    api.license().then(
      (v) => {
        if (live) setLicenseEnforced(v.enforced);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const rawCategory = categoryOf(section);
  const category = !licenseEnforced && rawCategory === 'plan' ? 'members' : rawCategory;
  const visibleCategories = useMemo(
    () => (licenseEnforced ? SETTINGS_CATEGORIES : SETTINGS_CATEGORIES.filter((c) => c !== 'plan')),
    [licenseEnforced],
  );
  /** A language chosen whose words could not be loaded. */
  const [langFailed, setLangFailed] = useState<Lang | null>(null);
  const [backendsTick, setBackendsTick] = useState(0);
  const returnText = settingsReturn?.page === 'new' ? t.newChat : t.newSchedule;
  // New project's page has a draft to return to, or the project (or its first chat) it made meanwhile.
  const returnLabel = settingsReturn?.createdId
    ? settingsReturn.createdProject
      ? t.taskGroup.openCreated
      : settingsReturn.page === 'newProject'
        ? t.newChat.openCreated
        : returnText.openCreated
    : settingsReturn?.page === 'newProject'
      ? t.taskGroup.returnToDraft
      : returnText.returnToDraft;
  // Above the categories, whichever one shows: back to the draft that came here (8.5).
  const draftLink = settingsReturn && (
    <a
      className="settings-return-draft"
      href={hashFor(
        settingsReturn.createdId
          ? { page: settingsReturn.createdProject ? 'task' : 'chat', id: settingsReturn.createdId }
          : settingsReturn.page === 'new'
            ? { page: 'new', ...(settingsReturn.group ? { group: settingsReturn.group } : {}) }
            : { page: settingsReturn.page },
      )}
    >
      <span aria-hidden="true">{settingsReturn.createdId ? '→' : '‹'}</span> <span aria-live="polite">{returnLabel}</span>
    </a>
  );
  const theme = useThemeChoice();
  const seasonalEnabled = useSeasonalEnabled();
  const seasonalTheme = useSeasonalTheme();
  const [settings, setSettings] = useState<SettingsView | null>(null);
  /** The default working directories, as the box has them (saved or not). */
  const [cwds, setCwds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean }>({ text: '' });
  const [cwdSaved, flashCwd] = useSavedNote();
  const installs = useCliInstalls(() => void cliChanged());
  const ready = new Set<Provider>([
    ...PROVIDERS.filter((p) => memberReady(providers, installs.views, p)),
    ...providers.filter((s) => isCustomAcpProvider(s.provider) && s.installed && s.auth.loggedIn && !s.paused).map((s) => s.provider),
  ]);
  const paused = new Set<Provider>(providers.filter((s) => s.paused).map((s) => s.provider));
  /** Whether the members not ready yet (and the model connections) show: "＋ Add a member" opened them. */
  // Open by default where nobody can start yet and where a link to the list arrives (the sidebar's ＋, the home
  // page's Add your first member); the user's own choice afterwards.
  const [adding, setAdding] = useState<boolean>();
  useEffect(() => {
    if (section === 'overview') setAdding(true);
  }, [section]);
  // None ready (a fresh installation): the choices show at once, once the statuses came.
  const noneReady = providers.length > 0 && ready.size === 0 && paused.size === 0;
  const addOpen = adding ?? noneReady;

  // Settings' search: while it has words, the settings that match show in place of the category. A result
  // chosen clears it and goes where the result's link does; `arrival` says what to open and focus once there
  // (a new one for each choice, so that choosing the result shown already goes there again).
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const searchInput = useRef<HTMLInputElement>(null);
  const [arrival, setArrival] = useState<{ entry: SettingsEntry; key: number }>();
  const arrivals = useRef(0);
  /** The result chosen, once the page shows its card (or row). */
  const landing = arrival && arrival.entry.section === section && arrival.entry.item === item ? arrival : undefined;

  // Account and CLI cards above a deep link fill in asynchronously. Keep the target in place
  // as its offset changes, until the reader takes over scrolling or follows a different link.
  // A row of Apps and tools is opened once it is on the page (the library loads by itself), and kept in
  // place instead of its card. A category's own link shows it from its top.
  const loaded = settings !== null;
  // A category (Apps and Notifications too, though their address is also their first card's): its top,
  // its name and first sentence in view, as for the others. Once, as its link is followed: not again when
  // the settings arrive (half a second on a slow computer), by which time the reader may have scrolled it.
  useEffect(() => {
    if ((!section || isCategory(section) || section === 'tour') && !item) {
      const scroller = document.querySelector<HTMLElement>('.settings-page');
      if (scroller) scroller.scrollTop = 0;
    }
  }, [section, item, landing?.key]);
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>('.settings-page');
    /** A search result's or tour link's folded row with no address of its own, and whether the card it leads to takes the focus. */
    const anchor = landing?.entry.anchor ?? peekPendingAnchor() ?? undefined;
    const mark = Boolean(landing && !item && !anchor);
    // A row of Apps and tools goes on to the row, and so does a search result's row in it (the sign-in
    // settings); a category alone stays at its top (above).
    if ((!section || isCategory(section)) && !item && !anchor && !mark) return;
    if (!loaded) return;
    const layout = scroller?.querySelector<HTMLElement>('.page-inner');
    if (!layout || !scroller) return;
    // The guided tour button lives in the Settings header at the top of the page: keep the page at its top
    // (below the floating menu button on narrow screens) rather than scrolling the button flush with y = 0.
    if (section === 'tour') {
      scroller.scrollTop = 0;
      const card = document.getElementById(sectionId('tour'));
      if (card && mark) markCard(card);
      return;
    }
    let previous: string | undefined;
    let row: HTMLElement | null = null;
    let marked = false;
    // Found again each time: a card can come after the settings (its own status first), and the page
    // grows when it does. Aligned again when it moves, or when the page grows under it: a page not yet
    // tall enough stopped it short of the top.
    const align = () => {
      const card = document.getElementById(sectionId(section!));
      if (!card) return;
      if (item && !row) row = openItem(item);
      if (anchor && !row) {
        row = openAnchor(anchor);
        if (row && !landing?.entry.anchor) takePendingAnchor(anchor);
      }
      if (mark && !marked) {
        marked = true;
        markCard(card);
      }
      const target = row ?? card;
      const offset = Math.round(target.getBoundingClientRect().top - layout.getBoundingClientRect().top);
      const where = `${offset}:${layout.offsetHeight}`;
      if (where === previous) return;
      previous = where;
      scrollInContainer(target, { block: 'start', behavior: 'instant', container: scroller });
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(align);
    const gestures = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;
    const stop = () => {
      watch.disconnect();
      for (const event of gestures) window.removeEventListener(event, stop, true);
    };
    watch.observe(layout);
    for (const event of gestures) window.addEventListener(event, stop, { capture: true, passive: true });
    return stop;
    // `landing` only by its key: the result chosen, once its card shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, item, loaded, landing?.key]);

  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (!live) return;
        setSettings(s);
        setCwds(cwdsOf({ cwd: s.defaultCwd, extraCwds: s.defaultExtraCwds }));
      },
      (e: Error) => {
        if (live) setMsg({ text: e.message, error: true });
      },
    );
    void refreshProviders(true).then(() => {
      if (live)
        api.getSettings().then(
          (s) => live && setSettings(s),
          () => {},
        );
    });
    return () => {
      live = false;
    };
  }, [refreshProviders]);

  // A CLI installed, signed in, or removed: refresh provider status first (which may adopt the first ready lead), then sync settings.
  const cliChanged = useCallback(async () => {
    await refreshProviders(true);
    await api.getSettings().then(setSettings, () => {});
  }, [refreshProviders]);
  /** A card's install, update, switch or removal changed (or was refused): its status, settings and install asked again. */
  const cardChanged = useCallback(async () => {
    await Promise.all([cliChanged(), installs.refresh()]);
  }, [cliChanged, installs.refresh]);

  const [pauseBusy, setPauseBusy] = useState<Provider | null>(null);
  const togglePause = useCallback(
    async (provider: Provider, nextPaused: boolean) => {
      setPauseBusy(provider);
      setMsg({ text: '' });
      try {
        if (isCustomAcpProvider(provider)) {
          const slug = customAcpSlug(provider);
          if (slug) {
            const res = await api.customAcpUpdate(slug, { paused: nextPaused });
            setSettings((prev) => (prev ? { ...prev, customAcp: res.harnesses } : prev));
          }
        } else {
          const view = await api.updateProvider(provider, { paused: nextPaused });
          setSettings(view);
        }
        await cliChanged();
      } catch (e) {
        setMsg({ text: (e as Error).message, error: true });
      } finally {
        setPauseBusy(null);
      }
    },
    [cliChanged],
  );

  // The CLIs' status, and whether there is a new version (the desktop app asks GitHub now).
  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([cliChanged(), onCheckUpdate()]);
    } finally {
      setRefreshing(false);
    }
  };

  const saveCwd = async () => {
    let created = false;
    try {
      let missing = '';
      const s = await orCreateCwd(
        (createCwd) => api.updateSettings({ defaultCwd: cwds[0] ?? '', defaultExtraCwds: cwds.slice(1), createCwd }),
        (dirs) => (created = confirm(t.settings.confirmCreateCwd((missing = dirs)))),
      );
      setSettings(s);
      setCwds(cwdsOf({ cwd: s.defaultCwd, extraCwds: s.defaultExtraCwds }));
      if (created) setMsg({ text: t.settings.cwdCreated(missing.split('\n').join(', ')) });
      else {
        setMsg({ text: '' });
        flashCwd();
      }
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    }
  };

  /**
   * A member's card: always while ready or paused; the others once "＋ Add a member" opened them, or a link leads there.
   * A card that was ready, paused, or that a link led to, stays while Settings is open, so that it never goes from
   * under the reader (a wrong executable path, a sign-out: its card says why); those ＋ Add a member listed go
   * again when it closes.
   */
  const shownBefore = useRef(new Set<Provider>());
  const shown = (p: Provider) => {
    if (memberStaysInOverview({ ready: ready.has(p), paused: paused.has(p) }) || section === p) shownBefore.current.add(p);
    return addOpen || shownBefore.current.has(p);
  };
  /** Lead member card: hidden while no member is ready or paused yet (unless linked directly), kept once shown. */
  const leadShownBefore = useRef(false);
  const leadShown = leadCardShown(ready.size + paused.size, section, leadShownBefore.current);
  if (leadShown) leadShownBefore.current = true;
  const tools = useToolLibrary();

  // On a phone the categories stay at the top of the page as it scrolls (design 8.5), beside the menu
  // button: `stuck` once they reach it, so that they make room for the button.
  const categories = useRef<HTMLElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const nav = categories.current;
    const page = nav?.closest('.settings-page');
    if (!nav || !page) return;
    const check = () => setStuck(page.scrollTop > 0 && nav.getBoundingClientRect().top - page.getBoundingClientRect().top < 1);
    check();
    page.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      page.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, []);

  // The settings that match the search, of those the page shows now.
  const entries = useMemo(() => settingsEntries(t, settings?.customAcp), [t, settings?.customAcp]);
  const envShown = Boolean(settings?.providers.some((p) => !isOpenProvider(p.provider) && p.environment));
  const hits = useMemo(
    () => searchSettings(entries, query).filter((entry) => entryShown(entry, { settings: loaded, env: envShown, licenseEnforced })),
    [entries, query, loaded, envShown, licenseEnforced],
  );
  const shownCategory = searching ? undefined : category;
  /** Where the category was scrolled to when a search began: cleared, the search goes back there. */
  const scrolledTo = useRef(0);
  /**
   * Typing in the search: its results from their top (the page may have been scrolled down a category), a
   * result chosen before done with; cleared (Escape, ×), the category as it was.
   */
  const search = (next: string) => {
    const scroller = document.querySelector<HTMLElement>('.settings-page');
    const now = next.trim() !== '';
    if (now && !searching) {
      scrolledTo.current = scroller?.scrollTop ?? 0;
      setArrival(undefined);
    }
    setQuery(next);
    if (!scroller) return;
    if (now) scroller.scrollTop = 0;
    else if (searching) {
      const top = scrolledTo.current;
      requestAnimationFrame(() => (scroller.scrollTop = top));
    }
  };
  /** A result chosen: the search cleared, and the result's link followed, its card or row opened once there. */
  const choose = (entry: SettingsEntry, event?: MouseEvent) => {
    // A new tab or window (a modifier key, the middle button): the browser follows the link, the search stays.
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)) return;
    event?.preventDefault();
    setQuery('');
    setArrival({ entry, key: ++arrivals.current });
    const href = entryHref(entry);
    if (location.hash !== href) location.hash = href;
  };
  // Another way to another card (a link, Back): the search gives way to it, and a result chosen before is
  // done with once the page leaves it (a link back to its card later only shows the card).
  useEffect(() => {
    setQuery('');
    setArrival((last) => (last && last.entry.section === section && last.entry.item === item ? last : undefined));
  }, [section, item]);

  return (
    <div className="page scroll settings-page">
      <div className="page-inner settings-layout">
        {/* The title and its header actions share a row (wrapping cleanly on narrow phones). */}
        <header className="page-head">
          <div className="page-title-row">
            <h1>{t.settings.title}</h1>
            <div className="page-title-actions">
              <button type="button" className="ghost" id={sectionId('tour')} onClick={onShowTour}>
                {t.settings.tour}
              </button>
              <button type="button" className="ghost" onClick={refresh} disabled={refreshing}>
                {refreshing ? t.settings.checking : t.settings.recheck}
              </button>
            </div>
          </div>
        </header>

        {/* On a phone the link back to the draft is under the title, where it scrolls away: the
            categories alone stay at the top (one of the two copies shows, by the screen's width). */}
        {draftLink && <div className="settings-return-phone">{draftLink}</div>}
        <div className="settings-body">
          {/* The left column on a wide screen, kept in view as the page scrolls: the link back to the draft, the
              search, then the categories. On a phone its parts go apart: the search under the title, scrolling
              away, and the categories alone in the band kept at the top. */}
          <div className="settings-side">
            {draftLink}
            <SettingsSearchField
              query={query}
              found={hits.length}
              onQuery={search}
              onOpenFirst={() => hits[0] && choose(hits[0])}
              inputRef={searchInput}
            />
            <nav ref={categories} className={`settings-categories ${stuck ? 'stuck' : ''}`} aria-label={t.settings.categoriesLabel}>
              <ul>
                {visibleCategories.map((c) => {
                  // While searching no category shows: none is the current one.
                  const current = category === c && !searching;
                  return (
                    <li key={c}>
                      <a
                        href={settingsHref(c)}
                        className={current ? 'active' : undefined}
                        aria-current={current ? 'page' : undefined}
                        onClick={() => setQuery('')}
                      >
                        {t.settings.categories[c]}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </div>

          <div className="settings-panels">
            {searching && <SettingsSearchResults query={query} hits={hits} onChoose={choose} inputRef={searchInput} />}
            <CategoryPanel category="members" shown={shownCategory}>
              {/* The members who can start first, as the category's sentence says; then the lead member, one of them. */}
              <MembersOverview
                providers={providers}
                installs={installs.views}
                ready={ready}
                paused={paused}
                pauseBusy={pauseBusy}
                onTogglePause={togglePause}
                adding={addOpen}
                onAdd={() => setAdding(!addOpen)}
                firstRunSteps={firstRunSteps}
                memberAvatars={settings ? settings.memberAvatars : memberAvatarsPref(avatarStorage())}
                onSettings={setSettings}
              />
              {settings && leadShown && (
                <LeadCard
                  lead={settings.lead}
                  leadByKind={settings.leadByKind}
                  chatTitles={settings.chatTitles}
                  focusReading={settings.focusReading}
                  techDepth={settings.techDepth}
                  coachingMode={settings.coachingMode}
                  providers={providers}
                  providerSettings={settings.providers}
                  catalog={catalog}
                  onSettings={setSettings}
                  onCoachingChanged={onCoachingChanged}
                />
              )}
              <div className="provider-list" id="settings-add-members">
                {PROVIDERS.filter((p) => !isOpenProvider(p)).map((p) => (
                  <ProviderCard
                    key={p}
                    hidden={!shown(p)}
                    provider={p}
                    status={providers.find((x) => x.provider === p)}
                    catalog={catalog.filter((x) => x.provider === p)}
                    settings={settings?.providers.find((x) => x.provider === p)}
                    install={installs.views.find((x) => x.provider === p)}
                    pauseBusy={pauseBusy === p}
                    onTogglePause={(next) => togglePause(p, next)}
                    onInstallView={installs.update}
                    onCliChanged={cardChanged}
                    onSettings={setSettings}
                    onRefresh={() => cliChanged()}
                    onDefaults={() => refreshProviders()}
                  />
                ))}
                {OPEN_PROVIDERS.map((p) => (
                  <OpenAgentCard
                    key={p}
                    hidden={!shown(p)}
                    provider={p}
                    status={providers.find((x) => x.provider === p)}
                    catalog={catalog.find((x) => x.provider === p)}
                    settings={settings?.providers.find((x) => x.provider === p)}
                    install={installs.views.find((x) => x.provider === p)}
                    pauseBusy={pauseBusy === p}
                    onTogglePause={(next) => togglePause(p, next)}
                    onInstallView={installs.update}
                    onCliChanged={cardChanged}
                    onSettings={setSettings}
                    onRefresh={() => cliChanged()}
                    onDefaults={() => refreshProviders()}
                  />
                ))}
                {(settings?.customAcp ?? []).map((h) => (
                  <CustomAcpMemberCard
                    key={h.id}
                    hidden={!shown(h.provider)}
                    harness={h}
                    status={providers.find((x) => x.provider === h.provider)}
                    catalog={catalog.find((x) => x.provider === h.provider)}
                    pauseBusy={pauseBusy === h.provider}
                    onTogglePause={(next) => togglePause(h.provider, next)}
                    onHarnesses={(harnesses) => {
                      setSettings((prev) => (prev ? { ...prev, customAcp: harnesses } : prev));
                      void tools.reloadTools();
                    }}
                    onChanged={() => {
                      void api.getSettings().then(setSettings, () => undefined);
                      void tools.reloadTools();
                      void cliChanged();
                    }}
                    onDefaults={() => refreshProviders()}
                  />
                ))}
              </div>
              {/* Connect a new custom ACP harness: alongside other unadded members when "+ Add a member" is open or linked directly. */}
              <div hidden={providers.length === 0 || (!addOpen && section !== 'custom-acp')}>
                <CustomAcpSettings
                  harnesses={settings?.customAcp ?? []}
                  onChanged={() => {
                    void api.getSettings().then(setSettings, () => undefined);
                    void tools.reloadTools();
                    void cliChanged();
                  }}
                />
              </div>
              {/* The open agents run on them, and the other CLIs on their endpoints too: with the members being added. */}
              <div hidden={!addOpen && section !== 'backends'}>
                <BackendsCard
                  onChanged={() => {
                    setBackendsTick((n) => n + 1);
                    void cliChanged();
                  }}
                />
              </div>
            </CategoryPanel>

            <CategoryPanel category="teams" shown={shownCategory}>
              <TemplateLibrary providers={providers} catalog={catalog} active={category === 'teams'} />
            </CategoryPanel>

            <CategoryPanel category="apps" shown={shownCategory}>
              <AccountSignInProvider>
                <RecommendedTools
                  lib={tools.lib}
                  customHarnesses={settings?.customAcp ?? []}
                  onLibraryChanged={tools.setLib}
                  autoExpand={section === 'apps' && !item}
                  onSuggest={onOpenReport ? () => onOpenReport('idea') : undefined}
                  selectedKitRequest={landing?.entry.kit ? { kit: landing.entry.kit, key: landing.key } : undefined}
                />
                <ToolsCard part="apps" tools={tools} activeApps={section === 'apps'} settings={settings} />
                <ToolsCard part="tools" tools={tools} activeApps={false} settings={settings} />
              </AccountSignInProvider>
            </CategoryPanel>

            <CategoryPanel category="notifications" shown={shownCategory}>
              <NotificationsCard
                quietRuns={settings?.quietRuns}
                onQuietRuns={async (on) => {
                  const view = await api.updateSettings({ quietRuns: on });
                  setSettings(view);
                }}
              />
              <HomeScreenGuide phone={browsers.phone} />
            </CategoryPanel>

            <CategoryPanel category="appearance" shown={shownCategory}>
              <section className="card" id={sectionId('language')}>
                <SectionTitle section="language">{t.settings.language}</SectionTitle>
                <p className="muted small">{t.settings.languageHint}</p>
                <div className="segmented lang-switch" role="radiogroup" aria-label={t.settings.language}>
                  {LANGS.map((l) => (
                    <button
                      key={l}
                      role="radio"
                      aria-checked={lang === l}
                      className={lang === l ? 'on' : ''}
                      onClick={() => {
                        setLangFailed(null);
                        setLang(l).catch(() => setLangFailed(l));
                      }}
                    >
                      {LANG_NAMES[l]}
                    </button>
                  ))}
                </div>
                {langFailed && (
                  <p className="error-line" role="alert">
                    {t.settings.languageFailed(LANG_NAMES[langFailed])}
                  </p>
                )}
              </section>

              <section className="card" id={sectionId('theme')}>
                <SectionTitle section="theme">{t.settings.appearance}</SectionTitle>
                <p className="muted small">{t.settings.appearanceHint}</p>
                <div className="segmented theme-switch" role="radiogroup" aria-label={t.settings.appearance}>
                  {THEMES.map((choice) => (
                    <button
                      key={choice}
                      role="radio"
                      aria-checked={theme === choice}
                      className={theme === choice ? 'on' : ''}
                      onClick={() => setThemeChoice(choice)}
                    >
                      {t.settings.themes[choice]}
                    </button>
                  ))}
                </div>
                <div className="seasonal-setting" id="settings-theme-seasonal">
                  <h4 className="seasonal-setting-title">{t.settings.seasonal.title}</h4>
                  <p className="muted small">{t.settings.seasonal.hint}</p>
                  <label className="check-row">
                    <input type="checkbox" checked={seasonalEnabled} onChange={(e) => setSeasonalEnabled(e.target.checked)} />
                    <span>{t.settings.seasonal.toggle}</span>
                  </label>
                  {seasonalTheme && (
                    <p className="muted small seasonal-setting-status">
                      {t.settings.seasonal.active(t.settings.seasonal.names[seasonalTheme])}
                    </p>
                  )}
                </div>
              </section>
            </CategoryPanel>

            <CategoryPanel category="advanced" shown={shownCategory}>
              {/* What is changed most first (the version, default folder, voice input), Labs last. */}
              <VersionCard status={update} onUpdate={onInstallUpdate} onRollback={onRollbackUpdate} />

              <section className="card" id={sectionId('cwd')}>
                <SectionTitle section="cwd">{t.settings.cwd}</SectionTitle>
                <p className="muted small">{t.settings.cwdHint}</p>
                <div className="input-row">
                  <CwdInput value={cwds} onChange={setCwds} ariaLabel={t.settings.cwd} />
                  <button
                    className="primary"
                    onClick={saveCwd}
                    disabled={
                      !settings ||
                      !cwds.length ||
                      cwds.join('\n') === cwdsOf({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds }).join('\n')
                    }
                  >
                    {t.common.save}
                  </button>
                </div>
                {msg.text ? <p className={msg.error ? 'error-line' : 'muted small'}>{msg.text}</p> : <SavedNote shown={cwdSaved} />}
              </section>

              <VoiceCard refreshKey={backendsTick} active={category === 'advanced'} />
              <TtsCard refreshKey={backendsTick} active={category === 'advanced'} />

              <SandboxSetupCard />
              <LimitsCard />
              <HandoffsCard />
              <ChannelsCard onConversationsChanged={onWorkspaceChanged} />
              {settings && <SessionsCard settings={settings} onSettings={setSettings} onHomeChanged={() => void refreshProviders(true)} />}
              <RemotePreviewCard />
              <PublishCard />
              <SharesCard />
              <BrowsersCard browsers={browsers} />
              <LabsCard providers={providers} catalog={catalog} />
            </CategoryPanel>

            {licenseEnforced && (
              <CategoryPanel category="plan" shown={shownCategory}>
                <LicenseCard />
              </CategoryPanel>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One of Settings' seven categories: its name, its first sentence and its cards. Every category stays on the
 * page, the others hidden, so that what is typed in one is kept while another is read (or while searching,
 * when none shows).
 */
function CategoryPanel({ category, shown, children }: { category: SettingsCategory; shown?: SettingsCategory; children: ReactNode }) {
  const t = useT();
  const headingId = useId();
  return (
    <section className="settings-category" id={`settings-category-${category}`} aria-labelledby={headingId} hidden={category !== shown}>
      <header className="settings-category-head">
        <h2 id={headingId}>{t.settings.categories[category]}</h2>
        <p>{t.settings.categoryLead[category]}</p>
      </header>
      {children}
    </section>
  );
}

/** A setting saved: "Saved" in small type where it was changed, for 2 seconds (8.5, 9.3). */
export const SAVED_MS = 2000;
function useSavedNote(): [boolean, () => void] {
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(true);
    timer.current = window.setTimeout(() => setShown(false), SAVED_MS);
  }, []);
  return [shown, flash];
}

/** The small "Saved" a setting shows for 2 seconds once saved. */
function SavedNote({ shown }: { shown: boolean }) {
  const t = useT();
  return (
    <p className="saved-note" role="status">
      {shown ? t.common.saved : ''}
    </p>
  );
}

/** Whether a member can start working now (signed in, installed, with what it runs on). */
function memberReady(providers: ProviderStatus[], installs: CliInstallView[], provider: Provider): boolean {
  const status = providers.find((s) => s.provider === provider);
  return (
    assistantReadiness(
      status,
      installs.find((i) => i.provider === provider),
    ).kind === 'ready'
  );
}

/**
 * The members who can start working, one row each, then "＋ Add a member", which lists the others with
 * what each needs and a "Connect" leading to its card (9.2, 9.3). Each row links to its card, so the same
 * links work bookmarked.
 */
function MembersOverview({
  providers,
  installs,
  ready,
  paused,
  pauseBusy,
  onTogglePause,
  adding,
  onAdd,
  firstRunSteps,
  memberAvatars,
  onSettings,
}: {
  providers: ProviderStatus[];
  installs: CliInstallView[];
  ready: Set<Provider>;
  paused: Set<Provider>;
  pauseBusy: Provider | null;
  onTogglePause: (provider: Provider, nextPaused: boolean) => Promise<void>;
  adding: boolean;
  onAdd: () => void;
  firstRunSteps?: boolean;
  memberAvatars: boolean;
  onSettings: (s: SettingsView) => void;
}) {
  const t = useT();
  const a = t.settings.assistants;
  const [avatarsOn, setAvatarsOn] = useState(memberAvatars);
  const [avatarsBusy, setAvatarsBusy] = useState(false);
  const [avatarsError, setAvatarsError] = useState('');
  const [avatarsSaved, flashAvatars] = useSavedNote();
  useEffect(() => {
    setAvatarsOn(memberAvatars);
  }, [memberAvatars]);
  const toggleAvatars = async (next: boolean) => {
    setAvatarsOn(next);
    setAvatarsBusy(true);
    setAvatarsError('');
    try {
      const view = await api.updateSettings({ memberAvatars: next });
      onSettings(view);
      setAvatarsOn(view.memberAvatars);
      saveMemberAvatarsPref(avatarStorage(), view.memberAvatars);
      flashAvatars();
    } catch (e) {
      setAvatarsOn(memberAvatars);
      setAvatarsError((e as Error).message);
    } finally {
      setAvatarsBusy(false);
    }
  };
  const states = PROVIDERS.map((provider) => {
    const status = providers.find((s) => s.provider === provider);
    const install = installs.find((i) => i.provider === provider);
    return {
      provider,
      state: assistantReadiness(status, install),
      installed: status?.installed,
      // A newer version checked for the copy Harness Relay installed: said on its row, offered on its card.
      update: cliUpdate(status, install),
    };
  });
  const addedStates = states.filter(({ provider }) => memberStaysInOverview({ ready: ready.has(provider), paused: paused.has(provider) }));
  const customStatuses = providers.filter((s) => isCustomAcpProvider(s.provider));
  const addedCustom = customStatuses.filter((s) => memberStaysInOverview({ ready: ready.has(s.provider), paused: paused.has(s.provider) }));
  const notReadyCustom = customStatuses.filter(
    (s) => !memberStaysInOverview({ ready: ready.has(s.provider), paused: paused.has(s.provider) }),
  );
  const readyNames = [
    ...states.filter(({ provider }) => ready.has(provider)).map(({ provider }) => PROVIDER_LABEL[provider]),
    ...customStatuses.filter((s) => ready.has(s.provider)).map((s) => s.customAcp?.name || providerLabel(s.provider)),
  ];
  const pausedNames = [
    ...states.filter(({ provider }) => paused.has(provider)).map(({ provider }) => PROVIDER_LABEL[provider]),
    ...customStatuses.filter((s) => paused.has(s.provider)).map((s) => s.customAcp?.name || providerLabel(s.provider)),
  ];
  const others = states
    .filter(({ provider }) => !memberStaysInOverview({ ready: ready.has(provider), paused: paused.has(provider) }))
    .sort((left, right) => Number(!!right.installed) - Number(!!left.installed));
  const checking = !providers.length;
  const go = (target: SettingsSection) => (e: React.MouseEvent) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) scrollToSection(target, true);
  };

  return (
    <section className="card settings-overview" id={sectionId('overview')} aria-label={a.title}>
      <SectionTitle section="overview">{a.title}</SectionTitle>
      <div className="settings-avatar-toggle" id={MEMBER_AVATARS_ANCHOR}>
        <label className="check-row settings-avatar-toggle-row">
          <input type="checkbox" checked={avatarsOn} disabled={avatarsBusy} onChange={(e) => void toggleAvatars(e.target.checked)} />
          <span className="settings-avatar-toggle-text">
            <strong>{a.characterAvatars}</strong>
            <span className="muted small">{a.characterAvatarsHint}</span>
          </span>
        </label>
        {avatarsSaved && <SavedNote shown />}
        {avatarsError && (
          <p className="small warn-text" role="alert">
            {avatarsError}
          </p>
        )}
      </div>
      {checking ? (
        <p className="muted small" role="status">
          {t.settings.checking}
        </p>
      ) : readyNames.length && pausedNames.length ? (
        <p className="muted small" role="status">
          {a.canStartWithPaused(readyNames.join(t.common.listSeparator), pausedNames.join(t.common.listSeparator))}
        </p>
      ) : readyNames.length ? (
        <p className="muted small" role="status">
          {a.canStart(readyNames.join(t.common.listSeparator))}
        </p>
      ) : pausedNames.length ? (
        <p className="muted small" role="status">
          {a.allPaused(pausedNames.join(t.common.listSeparator))}
        </p>
      ) : (
        <p className="muted small" role="status">
          {a.empty}
        </p>
      )}
      {addedStates.length + addedCustom.length > 0 && (
        <ul className="settings-member-list">
          {addedStates.map(({ provider, state, update }) => {
            const isPaused = paused.has(provider);
            const label = PROVIDER_LABEL[provider];
            return (
              <li
                key={provider}
                className={`settings-member-item${isPaused ? ' paused' : ''}`}
                style={{ ['--accent' as string]: PROVIDER_COLOR[provider] }}
              >
                <a href={settingsHref(provider)} onClick={go(provider)} className="settings-member-row settings-member-link">
                  {avatarsOn ? (
                    <MemberAvatar provider={provider} name={label} outfit="default" size="sm" forceShow />
                  ) : (
                    <i style={{ background: PROVIDER_COLOR[provider] }} aria-hidden="true" />
                  )}
                  <span className="settings-member-name">
                    {label}
                    {update?.to && <small>{a.updateAvailable(update.to)}</small>}
                  </span>
                  <span className={`settings-member-state${isPaused ? ' paused' : ''}`}>
                    {isPaused ? (
                      <>
                        <PauseIcon size={13} />
                        {a.paused}
                      </>
                    ) : (
                      <>
                        <CheckIcon size={13} />
                        {state.kind === 'ready' && state.account ? a.readyAccount(accountName(state.account, t)) : a.ready}
                      </>
                    )}
                  </span>
                  <ChevronIcon size={15} />
                </a>
                <button
                  type="button"
                  className="ghost small-button member-pause-btn"
                  disabled={pauseBusy === provider}
                  aria-label={isPaused ? a.resumeMember(label) : a.pauseMember(label)}
                  title={isPaused ? a.resumeMember(label) : a.pauseMember(label)}
                  onClick={() => void onTogglePause(provider, !isPaused)}
                >
                  {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
                  <span>{isPaused ? a.resume : a.pause}</span>
                </button>
              </li>
            );
          })}
          {addedCustom.map((s) => {
            const label = s.customAcp?.name || providerLabel(s.provider);
            const isPaused = paused.has(s.provider);
            return (
              <li
                key={s.provider}
                className={`settings-member-item${isPaused ? ' paused' : ''}`}
                style={{ ['--accent' as string]: providerColor(s.provider) }}
              >
                <a href={settingsHref(s.provider)} onClick={go(s.provider)} className="settings-member-row settings-member-link">
                  {avatarsOn ? (
                    <MemberAvatar provider={s.provider} name={label} outfit="default" size="sm" forceShow />
                  ) : (
                    <i style={{ background: providerColor(s.provider) }} aria-hidden="true" />
                  )}
                  <span className="settings-member-name">{label}</span>
                  <span className={`settings-member-state${isPaused ? ' paused' : ''}`}>
                    {isPaused ? (
                      <>
                        <PauseIcon size={13} />
                        {a.paused}
                      </>
                    ) : (
                      <>
                        <CheckIcon size={13} />
                        {a.ready}
                      </>
                    )}
                  </span>
                  <ChevronIcon size={15} />
                </a>
                <button
                  type="button"
                  className="ghost small-button member-pause-btn"
                  disabled={pauseBusy === s.provider}
                  aria-label={isPaused ? a.resumeMember(label) : a.pauseMember(label)}
                  title={isPaused ? a.resumeMember(label) : a.pauseMember(label)}
                  onClick={() => void onTogglePause(s.provider, !isPaused)}
                >
                  {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
                  <span>{isPaused ? a.resume : a.pause}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!checking && readyNames.length > 0 && firstRunSteps && (
        <div className="overview-next-step">
          <p className="small">{t.tools.recommendations.onboarding.memberNextHint}</p>
          <div className="overview-next-step-actions">
            <a className="primary small-button button-link" href={hashFor({ page: 'new' })}>
              {t.tools.recommendations.onboarding.startAsking}
            </a>
          </div>
        </div>
      )}
      {!checking && (
        <>
          <button type="button" className="settings-add-member" aria-expanded={adding} aria-controls="settings-add-members" onClick={onAdd}>
            {a.add}
          </button>
          {adding && (
            <ul className="settings-member-list not-ready" aria-label={a.notReadyList}>
              {others.map(({ provider, state }) => {
                const target: SettingsSection = state.kind === 'backend' ? 'backends' : provider;
                return (
                  <li key={provider} className="settings-member-row" style={{ ['--accent' as string]: PROVIDER_COLOR[provider] }}>
                    {avatarsOn ? (
                      <MemberAvatar provider={provider} name={PROVIDER_LABEL[provider]} outfit="default" size="sm" forceShow />
                    ) : (
                      <i style={{ background: PROVIDER_COLOR[provider] }} aria-hidden="true" />
                    )}
                    <span className="settings-member-name">
                      {PROVIDER_LABEL[provider]}
                      <small>{state.kind === 'checking' ? t.settings.checking : a[state.kind === 'ready' ? 'ready' : state.kind]}</small>
                    </span>
                    <span className="settings-member-state">{a.notReady}</span>
                    <a
                      className="ghost small-button button-link"
                      href={settingsHref(target)}
                      onClick={go(target)}
                      aria-label={a.connectMember(PROVIDER_LABEL[provider])}
                    >
                      {a.connectShort}
                    </a>
                  </li>
                );
              })}
              {notReadyCustom.map((s) => {
                const label = s.customAcp?.name || providerLabel(s.provider);
                const needsBackend = s.installed && s.customAcp?.authMode === 'backend' && !s.auth.loggedIn;
                const target: SettingsSection = needsBackend ? 'backends' : s.provider;
                const reason = !s.installed ? a.executable : needsBackend ? a.backend : a.unknown;
                return (
                  <li key={s.provider} className="settings-member-row" style={{ ['--accent' as string]: providerColor(s.provider) }}>
                    {avatarsOn ? (
                      <MemberAvatar provider={s.provider} name={label} outfit="default" size="sm" forceShow />
                    ) : (
                      <i style={{ background: providerColor(s.provider) }} aria-hidden="true" />
                    )}
                    <span className="settings-member-name">
                      {label}
                      <small>{reason}</small>
                    </span>
                    <span className="settings-member-state">{a.notReady}</span>
                    <a
                      className="ghost small-button button-link"
                      href={settingsHref(target)}
                      onClick={go(target)}
                      aria-label={a.connectMember(label)}
                    >
                      {a.connectShort}
                    </a>
                  </li>
                );
              })}
              <li className="settings-member-row" style={{ ['--accent' as string]: 'var(--acp)' }}>
                {avatarsOn ? (
                  <MemberAvatar provider="acp:custom" name={t.settings.customAcp.title} outfit="default" size="sm" forceShow />
                ) : (
                  <i style={{ background: 'var(--acp)' }} aria-hidden="true" />
                )}
                <span className="settings-member-name">
                  {t.settings.customAcp.title}
                  <small>{a.customAcp}</small>
                </span>
                <span className="settings-member-state" aria-hidden="true" />
                <a
                  className="ghost small-button button-link"
                  href={settingsHref('custom-acp')}
                  onClick={go('custom-acp')}
                  aria-label={a.connectMember(t.settings.customAcp.title)}
                >
                  {a.connectShort}
                </a>
              </li>
            </ul>
          )}
        </>
      )}
    </section>
  );
}

const CUSTOM_ROUTING_MODEL = '__custom__';

/** Compact model dropdown for a single per-task lead routing row, populated from the selected member's catalog. */
function LeadRoutingModelSelect({
  label,
  provider,
  catalog,
  model,
  onChange,
}: {
  label: string;
  provider: Provider | '';
  catalog?: ProviderModels;
  model: string;
  onChange: (model: string) => void;
}) {
  const t = useT();
  const [customMode, setCustomMode] = useState(false);

  if (!provider) {
    return (
      <select aria-label={`${label} ${t.models.model}`} disabled value="">
        <option value="">{t.longTerm.routingModelPlaceholder}</option>
      </select>
    );
  }

  const models = catalog?.models ?? [];
  const own = models.filter((m) => !m.endpoint);
  const onEndpoints = models.filter((m) => m.endpoint);
  const option = (m: (typeof models)[number]) => (
    <option key={m.id} value={m.id}>
      {(m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id) + (m.latest ? ` · ${t.models.latest}` : '')}
    </option>
  );
  const known = !model || models.some((m) => m.id === model);
  const custom = customMode || !known;

  return (
    <div className="lead-routing-model">
      <select
        aria-label={`${label} ${t.models.model}`}
        value={custom ? CUSTOM_ROUTING_MODEL : model}
        onChange={(e) => {
          const v = e.target.value;
          if (v === CUSTOM_ROUTING_MODEL) {
            setCustomMode(true);
            return;
          }
          setCustomMode(false);
          onChange(v);
        }}
      >
        <option value="">{inheritModelLabel(catalog, provider, t)}</option>
        {own.map(option)}
        {onEndpoints.length > 0 && <optgroup label={t.models.endpointModels}>{onEndpoints.map(option)}</optgroup>}
        <option value={CUSTOM_ROUTING_MODEL}>{t.models.custom}</option>
      </select>
      {custom && (
        <input
          type="text"
          aria-label={`${label} ${t.models.custom}`}
          value={model}
          placeholder={t.models.modelIdPlaceholder}
          autoFocus={customMode && !model}
          onChange={(e) => onChange(e.target.value.trim())}
          spellCheck={false}
        />
      )}
    </div>
  );
}

/**
 * The agent that designs the team in auto-team conversations, and what it does besides, each on unless turned off
 * here, a folded row each: agent config, per-task routing, naming new chats (`ChatTitlesSection`), long-term memory
 * (`LongTermMemorySection`), suggestions to explore (`SuggestionsSection`), focus reading (`FocusReadingSection`),
 * technical explanation depth (`TechDepthSection`), and collaboration coaching (`CoachingModeSection`). Every change
 * saves immediately without a Save button (`src/web/autoSave.ts`, `src/web/leadCard.ts`).
 */
function LeadCard({
  lead: saved,
  leadByKind: savedLeadByKind,
  chatTitles,
  focusReading,
  techDepth: savedTechDepth,
  coachingMode: savedCoachingMode,
  providers,
  providerSettings,
  catalog,
  onSettings,
  onCoachingChanged,
}: {
  lead: LeadAgentSettings;
  leadByKind?: Partial<Record<LeadRunKind, LeadAgentSettings>>;
  /** Whether the lead agent names new chats, as saved. */
  chatTitles: boolean;
  /** Whether chats open in focus reading, as saved. */
  focusReading: boolean;
  /** Default technical explanation depth, as saved. */
  techDepth: TechDepth;
  /** Whether AI collaboration coaching mode is enabled, as saved. */
  coachingMode: boolean;
  providers: ProviderStatus[];
  providerSettings: ProviderSettingsView[];
  catalog: ProviderModels[];
  onSettings: (s: SettingsView) => void;
  onCoachingChanged?: (enabled: boolean) => void;
}) {
  const { lang, t } = useI18n();
  const makeSnapshot = (
    l: LeadAgentSettings,
    lbk: Partial<Record<LeadRunKind, LeadAgentSettings>> | undefined,
    ct: boolean,
    fr: boolean,
    td: TechDepth,
    cm: boolean,
  ): LeadCardSettingsSnapshot => ({
    lead: l,
    leadByKind: lbk ?? {},
    chatTitles: ct,
    focusReading: fr,
    techDepth: td,
    coachingMode: cm,
  });

  const initialSnap = makeSnapshot(saved, savedLeadByKind, chatTitles, focusReading, savedTechDepth, savedCoachingMode);
  const [current, setCurrent] = useState<LeadCardSettingsSnapshot>(initialSnap);
  const [savePhase, setSavePhase] = useState<AutoSavePhase>('idle');
  // A failed save is shown as an error with a Retry action, so it cannot pass for "saved".
  const [error, setError] = useState('');
  const [savedShown, flashSaved] = useSavedNote();

  const mountedRef = useRef(true);
  const savedRef = useRef<LeadCardSettingsSnapshot>(initialSnap);
  const currentRef = useRef<LeadCardSettingsSnapshot>(initialSnap);
  const phaseRef = useRef<AutoSavePhase>('idle');
  const onSettingsRef = useRef(onSettings);
  onSettingsRef.current = onSettings;
  const onCoachingChangedRef = useRef(onCoachingChanged);
  onCoachingChangedRef.current = onCoachingChanged;
  /** The model and effort picked for each CLI while switching between them, so switching back restores them. */
  const kept = useRef<Partial<Record<Provider, ModelChoice>>>({});
  /** The lead-only native config picked for each CLI while switching between them. */
  const keptNative = useRef<KeptLeadNative>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep synced with external settings refreshes only when idle (never clobber in-flight or failed edits).
  const savedNativeKey = JSON.stringify(saved.native ?? null);
  const savedRoutingKey = JSON.stringify(savedLeadByKind ?? null);
  useEffect(() => {
    const nextSaved = makeSnapshot(saved, savedLeadByKind, chatTitles, focusReading, savedTechDepth, savedCoachingMode);
    savedRef.current = nextSaved;
    if (phaseRef.current === 'idle') {
      currentRef.current = nextSaved;
      setCurrent(nextSaved);
    }
  }, [
    saved.provider,
    saved.model,
    saved.effort,
    saved.account,
    savedNativeKey,
    savedRoutingKey,
    chatTitles,
    focusReading,
    savedTechDepth,
    savedCoachingMode,
  ]);

  const dispatchSave = (patchToSend: SettingsUpdate) => {
    const prevCoaching = savedRef.current.coachingMode;
    void api.updateSettings(patchToSend).then(
      (view) => {
        if (!mountedRef.current) return;
        const confirmed = makeSnapshot(view.lead, view.leadByKind, view.chatTitles, view.focusReading, view.techDepth, view.coachingMode);
        savedRef.current = confirmed;
        // The next chat this browser opens opens as it will stay (`focusReading()`).
        saveFocusReading(browserStorage(), view.focusReading);
        onSettingsRef.current(view);
        if (view.coachingMode !== prevCoaching) onCoachingChangedRef.current?.(view.coachingMode);

        const nextPatch = leadSettingsPatch(confirmed, currentRef.current);
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-ok',
          stillChanged: Boolean(nextPatch),
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setError('');
        if (step.syncDraftFromServer) {
          currentRef.current = confirmed;
          setCurrent(confirmed);
        }
        if (step.showSaved) flashSaved();
        if (step.dispatch && nextPatch) dispatchSave(nextPatch);
      },
      (e: Error) => {
        if (!mountedRef.current) return;
        const nextPatch = leadSettingsPatch(savedRef.current, currentRef.current);
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-err',
          stillChanged: Boolean(nextPatch),
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setError('');
        if (step.showError) setError(e.message);
        if (step.dispatch && nextPatch) dispatchSave(nextPatch);
      },
    );
  };

  const applyEdit = (updater: (prev: LeadCardSettingsSnapshot) => LeadCardSettingsSnapshot) => {
    const next = updater(currentRef.current);
    currentRef.current = next;
    setCurrent(next);
    const patch = leadSettingsPatch(savedRef.current, next);
    const step = autoSaveStep(phaseRef.current, { kind: 'edit', valid: true, changed: Boolean(patch) });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setError('');
    if (step.dispatch && patch) dispatchSave(patch);
  };

  const retrySave = () => {
    const patch = leadSettingsPatch(savedRef.current, currentRef.current);
    const step = autoSaveStep(phaseRef.current, { kind: 'retry', valid: true, changed: Boolean(patch) });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setError('');
    if (step.dispatch && patch) dispatchSave(patch);
  };

  const { lead, leadByKind, chatTitles: titles, focusReading: focus, techDepth, coachingMode } = current;
  const status = providers.find((p) => p.provider === lead.provider);
  const ps = providerSettings.find((p) => p.provider === lead.provider);
  const accountSettings = ps?.accounts.find((a) => a.id === (lead.account ?? '')) ?? ps?.accounts[0];
  // As its account runs it: that account's models and defaults.
  const pm = catalogFor(catalog, lead.provider, lead.account);
  const account = accountOf(status, lead.account);

  const customProviders = providers.filter((p) => isCustomAcpProvider(p.provider));
  const leadName = providerLabel(lead.provider, providers);
  const leadSection: SettingsSection = lead.provider;
  return (
    <section className="card" id={sectionId('lead')} style={{ ['--accent' as string]: providerColor(lead.provider) }}>
      <SectionTitle section="lead">✦ {t.settings.lead}</SectionTitle>
      <p className="muted small">{t.settings.leadHint}</p>
      <CliPicker
        value={lead.provider}
        label={t.settings.lead}
        customProviders={customProviders}
        providers={providers}
        onPick={(p) => {
          applyEdit((prev) => {
            const own = switchLeadNative(keptNative.current, prev.lead.provider, prev.lead.native, p);
            keptNative.current = own.kept;
            const next = switchProvider(prev.lead, p, kept.current);
            kept.current = next.kept;
            return { ...prev, lead: { ...next.value, native: own.native } };
          });
        }}
      />
      <AccountPicker
        status={status}
        value={lead.account}
        onChange={(a) => applyEdit((prev) => ({ ...prev, lead: { ...prev.lead, account: a } }))}
      />
      <ModelPicker
        key={`${lead.provider}|${lead.account ?? ''}`}
        catalog={pm}
        model={lead.model ?? ''}
        effort={lead.effort ?? ''}
        onChange={(v) => applyEdit((prev) => ({ ...prev, lead: { ...prev.lead, model: v.model, effort: v.effort } }))}
        inheritModelLabel={inheritModelLabel(pm, lead.provider, t)}
        inheritEffortLabel={(model) => {
          const e = pm && inheritedEffort(pm, model);
          return t.team.defaultModel(e ? t.effortLabel(e) : t.team.cliDecides);
        }}
      />
      {status && accountState(status, lead.account) !== 'ok' && (
        <p className="warn-line">
          {/* Paused: its card (resume). Not installed: its card (the executable path). An open agent without a backend: API Key. Else: sign in. */}
          {status.paused ? (
            <>
              {t.settings.leadPaused(leadName)}{' '}
              <a href={settingsHref(lead.provider)} onClick={() => scrollToSection(leadSection)}>
                {t.settings.goCard(leadName)}
              </a>
            </>
          ) : !status.installed ? (
            <>
              {status.tooOld ? t.settings.leadTooOld(leadName, status.tooOld) : t.settings.leadNotInstalled(leadName)}{' '}
              <a href={settingsHref(lead.provider)} onClick={() => scrollToSection(leadSection)}>
                {t.settings.goCard(leadName)}
              </a>
            </>
          ) : isOpenProvider(lead.provider) ? (
            <>
              {t.settings.leadNoBackend(leadName)}{' '}
              <a href={settingsHref('backends')} onClick={() => scrollToSection('backends')}>
                {t.settings.open.goBackends}
              </a>
            </>
          ) : (
            <>
              {account && status.accounts.length > 1
                ? t.accounts.notLoggedIn(leadName, accountName(account, t))
                : t.settings.leadNotReady(leadName)}{' '}
              <a href={settingsHref(lead.provider)} onClick={() => scrollToSection(leadSection)}>
                {t.settings.goSignIn(leadName)}
              </a>
            </>
          )}
        </p>
      )}
      {/* What the lead member does by itself besides designing teams, each on unless turned off here: a folded row
          each, as the tool library's, opened on a click. */}
      <div className="library-categories lead-rows">
        <LibraryCategory id={LEAD_ROWS.config} title={t.settings.leadConfig.title} hint={t.settings.leadConfig.summary}>
          <LeadAgentConfigSection
            provider={lead.provider}
            account={accountSettings}
            value={lead.native}
            saved={saved.provider === lead.provider ? saved.native : undefined}
            onChange={(native) => applyEdit((prev) => ({ ...prev, lead: { ...prev.lead, native } }))}
          />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.routing} title={t.longTerm.routingTitle} hint={t.longTerm.routingSummary}>
          <div className="lead-routing-section">
            <p className="muted small">
              {t.longTerm.routingHint}{' '}
              <a href={siteDocUrl(lang, 'leadModelRouting')} target="_blank" rel="noreferrer">
                {t.longTerm.routingDocsLink}
              </a>
            </p>
            <div className="lead-routing-list">
              {LEAD_RUN_KINDS.map((kind) => {
                const eff = leadByKind[kind];
                const curProvider = eff?.provider ?? '';
                const curModel = eff?.model ?? '';
                const kindLabel = t.longTerm.routingKindLabels[kind] ?? kind;
                const rowCatalog = curProvider ? catalogFor(catalog, curProvider, eff?.account) : undefined;
                const available = providers.filter((p) => accountState(p, undefined) === 'ok' || p.provider === curProvider);
                return (
                  <div key={kind} className="lead-routing-row">
                    <span className="small lead-routing-label">{kindLabel}</span>
                    <select
                      aria-label={`${kindLabel} ${t.longTerm.routingMemberLabel}`}
                      value={curProvider}
                      onChange={(e) => {
                        const nextP = e.target.value as Provider | '';
                        applyEdit((prev) => {
                          const nextEntry = routingWithProvider(prev.leadByKind[kind], nextP);
                          const nextRouting = { ...prev.leadByKind };
                          if (nextEntry) nextRouting[kind] = nextEntry;
                          else delete nextRouting[kind];
                          return { ...prev, leadByKind: nextRouting };
                        });
                      }}
                    >
                      <option value="">{t.longTerm.routingInherit}</option>
                      {available.map((p) => (
                        <option key={p.provider} value={p.provider}>
                          {providerLabel(p.provider, providers)}
                        </option>
                      ))}
                    </select>
                    <LeadRoutingModelSelect
                      key={`${kind}|${curProvider}|${eff?.account ?? ''}`}
                      label={kindLabel}
                      provider={curProvider}
                      catalog={rowCatalog}
                      model={curModel}
                      onChange={(model) => {
                        if (!curProvider) return;
                        applyEdit((prev) => {
                          const nextEntry = routingWithModel(prev.leadByKind[kind], model);
                          const nextRouting = { ...prev.leadByKind };
                          if (nextEntry) nextRouting[kind] = nextEntry;
                          else delete nextRouting[kind];
                          return { ...prev, leadByKind: nextRouting };
                        });
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.chatTitles} title={t.settings.chatTitles} hint={t.settings.chatTitlesSummary}>
          <ChatTitlesSection on={titles} onChange={(next) => applyEdit((prev) => ({ ...prev, chatTitles: next }))} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.longTerm} title={t.longTerm.title} hint={t.longTerm.summary}>
          <LongTermMemorySection onSaved={flashSaved} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.experience} title={t.experience.title} hint={t.experience.summary}>
          <ExperienceSection onSaved={flashSaved} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.suggestions} title={t.suggestions.title} hint={t.suggestions.summary}>
          <SuggestionsSection onSaved={flashSaved} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.focus} title={t.focus.title} hint={t.focus.summary}>
          <FocusReadingSection on={focus} onChange={(next) => applyEdit((prev) => ({ ...prev, focusReading: next }))} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.techDepth} title={t.techDepth.title} hint={t.techDepth.summary}>
          <TechDepthSection value={techDepth} onChange={(next) => applyEdit((prev) => ({ ...prev, techDepth: next }))} />
        </LibraryCategory>
        <LibraryCategory id={LEAD_ROWS.coaching} title={t.coaching.settings.title} hint={t.coaching.settings.summary}>
          <CoachingModeSection on={coachingMode} onChange={(next) => applyEdit((prev) => ({ ...prev, coachingMode: next }))} />
        </LibraryCategory>
      </div>
      <div className="lead-save-footer">
        <SavedNote shown={savedShown} />
      </div>
      {error && (
        <div className="autosave-error-row" role="alert">
          <p className="error-line">{error}</p>
          {autoSaveShowsRetry(savePhase) && (
            <button type="button" className="ghost small-button" onClick={retrySave}>
              {t.common.retry}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Settings → Members → Lead member → Name new chats: whether the lead agent names new chats after their first
 * message (`AutoGrouper`), saved immediately on change by `LeadCard`.
 */
function ChatTitlesSection({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return (
    <div className="chat-titles">
      <p className="muted small">{t.settings.chatTitlesHint}</p>
      <label className="check-row">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
        <span>{t.settings.chatTitlesOn}</span>
      </label>
    </div>
  );
}

/**
 * Settings → Members → Lead member → Focus reading: whether chats open in focus reading (`src/web/focus.ts`: each
 * finished reply folded to its conclusion, the round's digest after it), saved immediately on change by `LeadCard`.
 */
function FocusReadingSection({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return (
    <div className="chat-titles">
      <p className="muted small">{t.focus.hint}</p>
      <label className="check-row">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
        <span>{t.focus.on}</span>
      </label>
    </div>
  );
}

/**
 * Settings → Members → Lead member → Technical explanation depth (`SettingsView.techDepth`):
 * controls whether members default to plain language, balanced explanations, or full engineering details.
 */
function TechDepthSection({ value, onChange }: { value: TechDepth; onChange: (depth: TechDepth) => void }) {
  const t = useT();
  return (
    <div className="chat-titles tech-depth-section">
      <p className="muted small">{t.techDepth.hint}</p>
      <div className="tech-depth-radios" role="radiogroup" aria-label={t.techDepth.title}>
        {TECH_DEPTHS.map((d) => {
          const opt = t.techDepth.options[d];
          return (
            <label key={d} className="tech-depth-radio">
              <input type="radio" name="settings-tech-depth" checked={value === d} onChange={() => onChange(d)} />
              <span className="tech-depth-radio-copy">
                <span className="tech-depth-radio-label">{opt.label}</span>
                <span className="small muted">{opt.hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Settings → Members → Lead member → Collaboration coaching (`SettingsView.coachingMode`):
 * controls 4-stage progress, real-work workflow playbooks, Lead Brief Coach, and quiet workflow tips.
 */
function CoachingModeSection({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return (
    <div className="chat-titles">
      <p className="muted small">{t.coaching.settings.hint}</p>
      <label className="check-row">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
        <span>{t.coaching.settings.on}</span>
      </label>
    </div>
  );
}

/**
 * Settings → Members → Lead member → Agent config: lead-only overrides for what its CLI loads by
 * itself (MCP servers, skills, hooks, built-in tools, instructions, memory, plugins, subagents and
 * workflows), independent of the chosen account's settings for regular team members. Saved
 * immediately on change by `LeadCard`.
 */
function LeadAgentConfigSection({
  provider,
  account,
  value,
  saved,
  onChange,
}: {
  provider: Provider;
  account?: ProviderAccountView;
  value: LeadNativeConfig | undefined;
  saved: LeadNativeConfig | undefined;
  onChange: (next: LeadNativeConfig | undefined) => void;
}) {
  const t = useT();
  const c = t.settings.leadConfig;
  const custom = value !== undefined;
  const acctCounts = leadNativeCounts(account);

  if (!leadConfigurable(provider))
    return (
      <div className="lead-config">
        <p className="muted small">{c.hint}</p>
        <p className="muted small">{c.noSwitches(providerLabel(provider))}</p>
      </div>
    );

  return (
    <div className="lead-config">
      <p className="muted small">{c.hint}</p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={custom}
          onChange={(e) => onChange(toggleLeadNative(provider, value, e.target.checked, account, saved))}
        />
        <span>{c.enable}</span>
      </label>
      {!custom ? (
        <p className="muted small">
          {acctCounts.offCount || acctCounts.onCount
            ? c.inheritSummary(providerLabel(provider), acctCounts.offCount, acctCounts.onCount)
            : c.inheritDefault(providerLabel(provider))}
        </p>
      ) : (
        <div className="lead-config-panels">
          {hasSubagents(provider) && (
            <CliFeatures
              provider={provider}
              account={account}
              onSettings={() => {}}
              leadDraft={{
                off: value.nativeOff,
                on: value.nativeOn,
                onChange: (patch) =>
                  onChange({
                    nativeOff: patch.nativeOff ?? value.nativeOff,
                    nativeItems: value.nativeItems,
                    nativeOn: patch.nativeOn ?? value.nativeOn,
                  }),
              }}
            />
          )}
          {hasNativePanel(provider) && (
            <NativeSetupPanel
              key={`${provider}|${account?.id ?? ''}`}
              provider={provider}
              account={account}
              onSettings={() => {}}
              leadDraft={{
                off: value.nativeOff,
                items: value.nativeItems,
                onChange: (patch) =>
                  onChange({
                    nativeOff: patch.nativeOff ?? value.nativeOff,
                    nativeItems: patch.nativeItems ?? value.nativeItems,
                    nativeOn: value.nativeOn,
                  }),
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function statusPill(
  s: (Pick<ProviderStatus, 'installed' | 'tooOld' | 'auth' | 'usingStoredApiKey'> & { provider?: Provider; paused?: boolean }) | undefined,
  t: Messages,
): { text: string; cls: string } {
  const p = t.settings.pill;
  if (!s) return { text: p.checking, cls: '' };
  if (s.tooOld) return { text: p.tooOld, cls: 'warn' };
  if (!s.installed) return { text: p.notInstalled, cls: 'off' };
  if (s.paused) return { text: p.paused, cls: 'paused' };
  // An open agent has no sign-in: it is ready once a model backend is set up (and its adapter is done).
  if (s.provider && isOpenProvider(s.provider))
    return s.auth.loggedIn ? { text: p.openReady, cls: 'ok' } : { text: p.openNotReady, cls: 'warn' };
  if (s.auth.expired) return { text: p.signInExpired, cls: 'warn' };
  if (s.usingStoredApiKey) return { text: p.apiKey, cls: 'ok' };
  if (s.auth.loggedIn) return { text: p.loggedIn, cls: 'ok' };
  if (s.auth.loggedIn === false) return { text: p.notLoggedIn, cls: 'warn' };
  return { text: p.unknown, cls: '' };
}

/**
 * Why a CLI that is there cannot run: older than Harness Relay supports (`tooOld`), with the version it
 * needs and how to get it (the buttons are `CliInstall`'s: Install for another copy, Update for one
 * Harness Relay installed); or its program could not start (it cannot be run, or it was killed as it
 * started), in the server's words. A CLI that is simply not found says nothing here (`CliInstall`).
 */
function CliProblemLine({
  provider,
  status,
  install,
  checking,
}: {
  provider: Provider;
  status?: ProviderStatus;
  install?: CliInstallView;
  /** Just installed, its status being checked again (`statusBeforeInstall`): what it said before is old. */
  checking: boolean;
}) {
  const t = useT();
  if (checking) return null;
  if (status && !status.installed && !status.tooOld && status.auth.detail) return <p className="warn-line">{status.auth.detail}</p>;
  if (!status?.tooOld) return null;
  const label = providerLabel(provider);
  return (
    <p className="warn-line">
      {t.settings.tooOld(label, status.version ?? '?', status.tooOld)}
      {/* Install is offered only while Harness Relay has no copy of its own (with one, Update or Remove),
          and can install it here (else the card says why not). */}
      {!install?.installed && !install?.blocked && <> {t.settings.tooOldUpdate}</>}
    </p>
  );
}

/** What a CLI's card needs to install it, or remove what Harness Relay installed (`CliInstall`). */
interface InstallProps {
  install?: CliInstallView;
  onInstallView: (view: CliInstallView) => void;
  onCliChanged: () => Promise<void>;
}

function ProviderCard({
  hidden,
  provider,
  status,
  catalog,
  settings,
  install,
  pauseBusy,
  onTogglePause,
  onInstallView,
  onCliChanged,
  onSettings,
  onRefresh,
  onDefaults,
}: InstallProps & {
  hidden?: boolean;
  provider: BuiltinProvider;
  status?: ProviderStatus;
  /** This CLI's models, one entry per account (`catalogFor`). */
  catalog: ProviderModels[];
  settings?: ProviderSettingsView;
  pauseBusy: boolean;
  onTogglePause: (nextPaused: boolean) => Promise<void>;
  onSettings: (s: SettingsView) => void;
  onRefresh: () => Promise<void>;
  /** An account's defaults changed: the models again, without asking the CLIs again. */
  onDefaults: () => Promise<void>;
}) {
  const { t, lang } = useI18n();
  const { maxAccounts } = useLimits();
  const [methods, setMethods] = useState<LoginMethod[]>([]);
  const [bin, setBin] = useState('');
  const [newName, setNewName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const accounts = settings?.accounts ?? [];
  /** More than one account: each says that what it loads and leaves out is its own. */
  const multi = accounts.length > 1;
  // Just installed from here, its status still being checked again: not "not installed".
  const checking = statusBeforeInstall(status, install);
  const pill = statusPill(checking ? undefined : status, t);
  const isPaused = Boolean(status?.paused ?? settings?.paused);
  const canPause =
    isPaused || Boolean(status?.installed && (status.usingStoredApiKey || status.auth.loggedIn || status.accounts.some(accountUsable)));

  // Method labels come from the server in the UI language.
  useEffect(() => {
    api.loginMethods(provider).then(setMethods, (e: Error) => setNote(e.message));
  }, [provider, lang]);

  useEffect(() => setBin(settings?.bin ?? ''), [settings?.bin]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setNote('');
    try {
      await fn();
      if (ok) setNote(ok);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // The executable every account of this CLI runs.
  const saveBin = () =>
    act(async () => {
      onSettings(await api.updateProvider(provider, { bin }));
      await onRefresh();
    }, t.settings.saved);

  // A name for the next account that no account has yet ("Account 2", "Account 3"…).
  const suggested = (() => {
    const taken = new Set(accounts.map((a) => accountName(a, t).toLowerCase()));
    let n = accounts.length + 1;
    while (taken.has(t.accounts.nextName(n).toLowerCase())) n++;
    return t.accounts.nextName(n);
  })();

  const addAccount = () => {
    const name = newName.trim() || suggested;
    void act(async () => {
      const r = await api.addAccount(provider, name);
      onSettings(r.settings);
      setNewName('');
      await onRefresh();
    }, t.accounts.added(name));
  };

  return (
    <section
      className={`card provider-card${isPaused ? ' paused' : ''}`}
      id={sectionId(provider)}
      hidden={hidden}
      style={{ ['--accent' as string]: PROVIDER_COLOR[provider] }}
    >
      <header className="provider-head">
        <span className="provider-swatch" />
        <SectionTitle section={provider}>{PROVIDER_LABEL[provider]}</SectionTitle>
        {/* Each account says how it is signed in, in its own block; here only whether the CLI is there or paused. */}
        {(!status?.installed || isPaused) && <span className={`pill ${pill.cls}`}>{pill.text}</span>}
        {/* A CLI that is not installed is explained once, in the line below. */}
        {(status?.installed || status?.tooOld) && status.version && <span className="muted small">v{status.version}</span>}
        {canPause && (
          <div className="provider-head-actions">
            <button
              type="button"
              className="ghost small-button member-pause-btn"
              disabled={pauseBusy || busy}
              aria-label={
                isPaused
                  ? t.settings.assistants.resumeMember(PROVIDER_LABEL[provider])
                  : t.settings.assistants.pauseMember(PROVIDER_LABEL[provider])
              }
              title={
                isPaused
                  ? t.settings.assistants.resumeMember(PROVIDER_LABEL[provider])
                  : t.settings.assistants.pauseMember(PROVIDER_LABEL[provider])
              }
              onClick={() => void onTogglePause(!isPaused)}
            >
              {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
              <span>{isPaused ? t.settings.assistants.resume : t.settings.assistants.pause}</span>
            </button>
          </div>
        )}
      </header>
      {isPaused && <p className="muted small paused-member-note">{t.settings.assistants.pausedHint}</p>}

      <CliProblemLine provider={provider} status={status} install={install} checking={checking} />
      <CliInstall provider={provider} status={status} view={install} onView={onInstallView} onChanged={onCliChanged} />

      {/* Once for the CLI: every account's members can run on the user's own endpoints. */}
      {isEndpointCli(provider) && (
        <p className="muted small">
          {t.settings.ownEndpoint[provider]}{' '}
          <a href={settingsHref('backends')} onClick={() => scrollToSection('backends')}>
            {t.settings.open.goBackends}
          </a>
        </p>
      )}

      {(accounts.length ? accounts : [undefined]).map((a) => (
        <AccountBlock
          key={a?.id ?? ''}
          provider={provider}
          account={a}
          status={status?.accounts.find((x) => x.id === (a?.id ?? '')) ?? (a?.id ? undefined : status?.accounts[0])}
          installed={Boolean(status?.installed)}
          tooOld={status?.tooOld}
          methods={methods}
          multi={multi}
          catalog={catalogFor(catalog, provider, a?.id)}
          onSettings={onSettings}
          onRefresh={onRefresh}
          onDefaults={onDefaults}
        />
      ))}

      <details className="sub">
        <summary>{t.accounts.add}</summary>
        <div className="sub-body">
          <p className="muted small">{t.accounts.addHint(PROVIDER_LABEL[provider])}</p>
          <div className="input-row">
            <input
              value={newName}
              placeholder={suggested}
              aria-label={t.accounts.nameLabel}
              maxLength={MAX_ACCOUNT_LABEL}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !busy && accounts.length < maxAccounts && addAccount()}
            />
            <button className="primary" onClick={addAccount} disabled={busy || !settings || accounts.length >= maxAccounts}>
              {t.accounts.add}
            </button>
          </div>
          {accounts.length >= maxAccounts && <p className="muted small">{t.accounts.limit(maxAccounts)}</p>}
        </div>
      </details>

      <details className="sub">
        <summary>
          {t.settings.bin}
          {settings?.bin && ` (${settings.bin})`}
        </summary>
        <div className="sub-body">
          <p className="muted small">{t.settings.binHint(PROVIDER_LABEL[provider], provider)}</p>
          <div className="input-row">
            <input
              value={bin}
              placeholder={provider}
              aria-label={t.settings.bin}
              onChange={(e) => setBin(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !busy && settings && bin !== settings.bin && void saveBin()}
              spellCheck={false}
            />
            <button className="ghost" onClick={() => void saveBin()} disabled={busy || !settings || bin === settings.bin}>
              {t.common.save}
            </button>
          </div>
        </div>
      </details>

      {settings?.environment && (
        <AgentEnvSettings id={envAnchor(provider)} provider={provider} view={settings.environment} onSettings={onSettings} />
      )}

      {note && <p className="muted small">{note}</p>}
    </section>
  );
}

/**
 * One account of a CLI, in a box of its own also while it is the only one: a head with its name, its
 * sign-in state, and renaming and removing it (the default account cannot be removed); signing it in
 * and out with the CLI's own flow, its API key, and how Harness Relay runs it: its default model and
 * effort, and what its runs leave out of what the CLI loads by itself in its home. `multi`: the CLI has
 * other accounts too.
 */
function AccountBlock({
  provider,
  account,
  status,
  installed,
  tooOld,
  methods,
  multi,
  catalog,
  onSettings,
  onRefresh,
  onDefaults,
}: {
  provider: Provider;
  /** Undefined until the settings have loaded (the default account then). */
  account?: ProviderAccountView;
  status?: AccountStatus;
  installed: boolean;
  /** The CLI is too old (the version it needs): its accounts say so, not that it is missing. */
  tooOld?: string;
  methods: LoginMethod[];
  multi: boolean;
  /** The models of the CLI in this account's home, with its defaults. */
  catalog?: ProviderModels;
  onSettings: (s: SettingsView) => void;
  onRefresh: () => Promise<void>;
  onDefaults: () => Promise<void>;
}) {
  const t = useT();
  const id = account?.id ?? '';
  const name = accountName({ id, label: account?.label ?? '' }, t);
  const [method, setMethod] = useState('');
  const [login, setLogin] = useState<LoginSessionView | null>(null);
  const [apiKey, setApiKey] = useState('');
  /** A saved key is shown masked with Replace (8.5): the box only once Replace was clicked. */
  const [replacingKey, setReplacingKey] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pill = statusPill(status && { installed, tooOld, auth: status.auth, usingStoredApiKey: status.usingStoredApiKey }, t);
  const loggedIn = Boolean(status?.auth.loggedIn);
  const keyOnly = keyOnlyAccount(provider, id);

  useEffect(() => setMethod((cur) => (methods.some((x) => x.id === cur) ? cur : (methods[0]?.id ?? ''))), [methods]);

  // Pick up a login still running from before (the page was left or reloaded). A finished one's
  // result was shown where it finished; coming back to the page starts clean.
  useEffect(() => {
    api.getLogin(provider, id).then(
      (v) => setLogin(v?.state === 'running' ? v : null),
      (e: Error) => setNote(e.message),
    );
  }, [provider, id]);

  // Poll the login session while it runs.
  const running = login?.state === 'running';
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const v = await api.getLogin(provider, id).catch(() => null);
      setLogin(v);
      if (v && v.state !== 'running') void onRefreshRef.current();
    }, 1000);
    return () => clearInterval(timer);
  }, [running, provider, id]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setNote('');
    try {
      await fn();
      if (ok) setNote(ok);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startLogin = () => {
    if (provider === 'codex' && loggedIn && !confirm(t.settings.confirmCodexRelogin)) return;
    void act(async () => setLogin(await api.startLogin(provider, method, id)));
  };

  const logout = () => {
    if (!confirm(id ? t.accounts.confirmLogout(name, providerLabel(provider)) : t.settings.confirmLogout(providerLabel(provider)))) return;
    void act(async () => {
      await api.logout(provider, id);
      await onRefresh();
    }, t.settings.loggedOut);
  };

  const saveKey = (remove = false) =>
    act(
      async () => {
        onSettings(await api.updateAccount(provider, id, { apiKey: remove ? null : apiKey }));
        setApiKey('');
        setReplacingKey(false);
        await onRefresh();
      },
      remove ? t.settings.keyRemoved : t.settings.keySaved,
    );

  const rename = () =>
    act(async () => {
      onSettings(await api.updateAccount(provider, id, { label: renaming ?? '' }));
      setRenaming(null);
      await onRefresh();
    }, t.accounts.renamed);

  const remove = () => {
    if (!confirm(t.accounts.confirmRemove(name, providerLabel(provider), account?.home ?? ''))) return;
    void act(async () => {
      onSettings(await api.removeAccount(provider, id));
      await onRefresh();
    });
  };

  const selected = methods.find((m) => m.id === method);

  return (
    <div className="login-block account-block">
      <div className="account-head">
        {renaming === null ? (
          <>
            <strong>{name}</strong>
            <span className={`pill ${pill.cls}`}>{pill.text}</span>
            {installed && status && (
              <span className="muted small">
                {[status.auth.account, status.auth.method, status.auth.detail].filter(Boolean).join(' · ')}
              </span>
            )}
            <span className="account-actions">
              <button className="ghost small-button" onClick={() => setRenaming(account?.label || name)} disabled={busy || !account}>
                {t.accounts.rename}
              </button>
              {id && (
                <button className="ghost small-button danger" onClick={remove} disabled={busy || running}>
                  {t.accounts.remove}
                </button>
              )}
            </span>
          </>
        ) : (
          <div className="input-row">
            <input
              value={renaming}
              aria-label={t.accounts.nameLabel}
              maxLength={MAX_ACCOUNT_LABEL}
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void rename();
                if (e.key === 'Escape') setRenaming(null);
              }}
            />
            <button className="primary" onClick={() => void rename()} disabled={busy}>
              {t.common.save}
            </button>
            <button className="ghost" onClick={() => setRenaming(null)} disabled={busy}>
              {t.common.cancel}
            </button>
          </div>
        )}
      </div>
      {id && account?.home && <p className="muted small mono-path">{t.accounts.folder(account.home)}</p>}

      <UsagePanel
        provider={provider}
        account={id}
        name={name}
        usable={installed && status !== undefined && accountUsable(status)}
        signIn={
          status
            ? [status.auth.loggedIn, status.auth.account, status.auth.method, status.usingStoredApiKey, account?.apiKeyMasked].join('|')
            : ''
        }
      />

      {keyOnly ? (
        <p className="muted small">{provider === 'antigravity' ? t.settings.keyOnlyAntigravity : t.settings.keyOnlyMuse}</p>
      ) : (
        <>
          <div className="method-list" role="radiogroup">
            {methods.map((m) => (
              <label key={m.id} className={`method ${method === m.id ? 'on' : ''}`}>
                <input type="radio" name={`m-${provider}-${id}`} checked={method === m.id} onChange={() => setMethod(m.id)} />
                <span>{m.label}</span>
              </label>
            ))}
          </div>
          {selected && <p className="muted small">{selected.description}</p>}
          <div className="button-row">
            <button className="primary" onClick={startLogin} disabled={busy || running || !installed}>
              {loggedIn ? t.settings.relogin : t.settings.login}
            </button>
            {loggedIn && (
              <button className="ghost" onClick={logout} disabled={busy || running}>
                {t.settings.logout}
              </button>
            )}
          </div>
        </>
      )}
      {login && <LoginPanel login={login} provider={provider} account={id} onUpdate={setLogin} onError={setNote} />}

      <details className="sub" open={keyOnly || undefined}>
        <summary>
          {t.settings.apiKey}
          {account?.apiKeyMasked ? t.settings.apiKeySet(account.apiKeyMasked) : ''}
        </summary>
        <div className="sub-body">
          <p className="muted small">
            {t.settings.apiKeyHelp[provider as SignInCli]}
            {account?.apiKeyStorage && t.settings.keyStorage(t.settings.keyStorageName[account.apiKeyStorage])}
            {/* The server's own environment is the default account's only. */}
            {!id &&
              (account?.apiKeyStorage === 'encrypted' || account?.apiKeyStorage === 'database') &&
              t.settings.keyEnvHint(KEY_ENV[provider as SignInCli])}
          </p>
          {account?.apiKeyMasked && !replacingKey ? (
            <div className="input-row secret-saved">
              <span>{t.settings.keySavedMasked(account.apiKeyMasked)}</span>
              <button className="ghost" onClick={() => setReplacingKey(true)} disabled={busy}>
                {t.settings.replaceKey}
              </button>
              <button className="ghost" onClick={() => saveKey(true)} disabled={busy}>
                {t.common.remove}
              </button>
            </div>
          ) : (
            <div className="input-row">
              <input
                type="password"
                value={apiKey}
                placeholder={KEY_PLACEHOLDER[provider as SignInCli]}
                onChange={(e) => setApiKey(e.target.value)}
                autoComplete="off"
                autoFocus={replacingKey}
              />
              <button className="primary" onClick={() => saveKey()} disabled={busy || !apiKey.trim()}>
                {t.common.save}
              </button>
              {account?.apiKeyMasked && (
                <button
                  className="ghost"
                  onClick={() => {
                    setApiKey('');
                    setReplacingKey(false);
                  }}
                  disabled={busy}
                >
                  {t.common.cancel}
                </button>
              )}
            </div>
          )}
        </div>
      </details>

      <AccountDefaults provider={provider} account={account} catalog={catalog} onSettings={onSettings} onSaved={onDefaults} />

      <AccountLimit
        id={id ? undefined : limitAnchor(provider)}
        provider={provider}
        account={account}
        onSettings={onSettings}
        onSaved={onDefaults}
      />

      {hasSubagents(provider) && <CliFeatures provider={provider} account={account} onSettings={onSettings} />}

      <NativeSetupPanel provider={provider} account={account} multi={multi} onSettings={onSettings} />

      {note && <p className="muted small">{note}</p>}
    </div>
  );
}

/**
 * An account's default model and effort: what its members (and the lead agent, when it runs as this
 * account) run when they leave them on "default". Empty: the CLI's own, from the config in its home.
 */
function AccountDefaults({
  provider,
  account,
  catalog,
  onSettings,
  onSaved,
}: {
  provider: Provider;
  account?: ProviderAccountView;
  catalog?: ProviderModels;
  onSettings: (s: SettingsView) => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean }>({ text: '' });
  const [busy, setBusy] = useState(false);
  const savedModel = account?.defaultModel ?? '';
  const savedEffort = account?.defaultEffort ?? '';

  useEffect(() => {
    setModel(savedModel);
    setEffort(savedEffort);
  }, [savedModel, savedEffort]);

  const save = async () => {
    if (!account) return;
    setBusy(true);
    setNote({ text: '' });
    try {
      onSettings(await api.updateAccount(provider, account.id, { defaultModel: model, defaultEffort: effort }));
      await onSaved();
      setNote({ text: t.settings.saved });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="sub">
      <summary>
        {t.settings.defaults}
        {(savedModel || savedEffort) && ` (${[savedModel, savedEffort && t.effortLabel(savedEffort)].filter(Boolean).join(' · ')})`}
      </summary>
      <div className="sub-body">
        <p className="muted small">{t.settings.defaultsHint(providerLabel(provider))}</p>
        {catalog?.error && <p className="warn-line">{t.settings.modelsError(catalog.error)}</p>}
        <ModelPicker
          key={`${savedModel}|${catalog?.models.length ?? 0}`}
          catalog={catalog}
          model={model}
          effort={effort}
          inheritedModel={catalog?.cliDefaultModel ?? ''}
          onChange={(v) => {
            setModel(v.model);
            setEffort(v.effort);
          }}
          inheritModelLabel={t.settings.cliDefault(catalog?.cliDefaultModel ?? t.settings.unknown)}
          inheritEffortLabel={(m) => {
            const e = catalog?.cliDefaultEffort ?? catalog?.models.find((x) => x.id === (m || catalog.cliDefaultModel))?.defaultEffort;
            return t.settings.cliDefault(e ? t.effortLabel(e) : t.settings.unknown);
          }}
        />
        <div className="button-row">
          <button
            className="ghost"
            onClick={() => void save()}
            disabled={busy || !account || (model === savedModel && effort === savedEffort)}
          >
            {t.common.save}
          </button>
        </div>
        {note.text && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
      </div>
    </details>
  );
}

/**
 * An account's default per-turn / per-session limit (for CLIs in `AGENT_LIMITS`, e.g. Claude Code's
 * per-turn USD cap): inherited by members on this account unless overridden in Team settings.
 */
function AccountLimit({
  id,
  provider,
  account,
  onSettings,
  onSaved,
}: {
  id?: string;
  provider: Provider;
  account?: ProviderAccountView;
  onSettings: (s: SettingsView) => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const spec = AGENT_LIMITS[provider];
  const savedVal = spec ? account?.defaultLimits?.[spec.key] : undefined;
  const savedText = savedVal !== undefined ? String(savedVal) : '';
  const [text, setText] = useState(savedText);
  const [note, setNote] = useState<{ text: string; error?: boolean }>({ text: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setText(savedText);
  }, [savedText]);

  if (!spec) return null;
  const cli = provider as keyof typeof t.team.limit.label;
  const trimmed = text.trim();
  const parsed = trimmed === '' ? undefined : Number(trimmed);
  const invalid = trimmed !== '' && !agentLimitValid(spec, parsed);
  const unchanged = parsed === savedVal;
  const formatVal = (v: number) => (spec.key === 'usd' ? `$${v}` : String(v));

  const save = async () => {
    if (!account || invalid || unchanged) return;
    setBusy(true);
    setNote({ text: '' });
    try {
      const defaultLimits: AgentLimits | null = parsed !== undefined ? { [spec.key]: parsed } : null;
      onSettings(await api.updateAccount(provider, account.id, { defaultLimits }));
      await onSaved();
      setNote({ text: t.settings.saved });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="sub agent-default-limit" id={id}>
      <summary>
        {t.team.limit.label[cli]}
        {savedVal !== undefined && ` (${formatVal(savedVal)})`}
      </summary>
      <div className="sub-body">
        <p className="muted small">
          {isOpenProvider(provider)
            ? t.settings.defaultLimitHintOpen(providerLabel(provider))
            : t.settings.defaultLimitHint(providerLabel(provider))}{' '}
          {t.team.limit.hint[cli](spec.min, spec.max)}
        </p>
        <div className="input-row">
          <input
            type="number"
            inputMode={spec.integer ? 'numeric' : 'decimal'}
            min={spec.min}
            max={spec.max}
            step={spec.integer ? 1 : 0.01}
            value={text}
            placeholder={t.team.limit.placeholder}
            aria-label={t.team.limit.label[cli]}
            aria-invalid={invalid ? true : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setNote({ text: '' });
            }}
            onKeyDown={(e) => e.key === 'Enter' && !busy && account && !invalid && !unchanged && void save()}
          />
          <button type="button" className="ghost" onClick={() => void save()} disabled={busy || !account || invalid || unchanged}>
            {t.common.save}
          </button>
        </div>
        {invalid && (
          <p className="error-line" role="alert">
            {t.settings.defaultLimitBad(spec.min, spec.max, spec.integer)}
          </p>
        )}
        {note.text && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
      </div>
    </details>
  );
}

/**
 * An open agent's card (OpenCode, Goose, Cline, OpenHands, Pi): no sign-in and no key of its own, since
 * it uses the model backends; its default model and effort, its executable, and what it loads by itself
 * once its adapter can ask it.
 */
function OpenAgentCard({
  hidden,
  provider,
  status,
  catalog,
  settings,
  install,
  pauseBusy,
  onTogglePause,
  onInstallView,
  onCliChanged,
  onSettings,
  onRefresh,
  onDefaults,
}: InstallProps & {
  hidden?: boolean;
  provider: OpenProvider;
  status?: ProviderStatus;
  catalog?: ProviderModels;
  settings?: ProviderSettingsView;
  pauseBusy: boolean;
  onTogglePause: (nextPaused: boolean) => Promise<void>;
  onSettings: (s: SettingsView) => void;
  onRefresh: () => Promise<void>;
  onDefaults: () => Promise<void>;
}) {
  const t = useT();
  const o = t.settings.open;
  const [bin, setBin] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // Just installed from here, its status still being checked again: not "not installed".
  const checking = statusBeforeInstall(status, install);
  const pill = statusPill(checking ? undefined : status, t);
  const label = providerLabel(provider);
  const isPaused = Boolean(status?.paused ?? settings?.paused);
  const canPause = isPaused || Boolean(status?.installed && status.auth.loggedIn);
  // An open agent has its default account only (no sign-in): its defaults and what it leaves out are that account's.
  const account = settings?.accounts[0];

  useEffect(() => {
    setBin(settings?.bin ?? '');
    setModel(account?.defaultModel ?? '');
    setEffort(account?.defaultEffort ?? '');
  }, [settings?.bin, account?.defaultModel, account?.defaultEffort]);

  // The terminal switch saves at once; what is being saved shows until then.
  const [terminal, setTerminal] = useState<boolean | null>(null);
  const saveTerminal = async (on: boolean) => {
    setTerminal(on);
    setNote('');
    try {
      onSettings(await api.updateProvider(provider, { sandboxTerminal: on }));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setTerminal(null);
    }
  };

  const save = async () => {
    setBusy(true);
    setNote('');
    try {
      await api.updateProvider(provider, { bin });
      onSettings(await api.updateAccount(provider, '', { defaultModel: model, defaultEffort: effort }));
      await onRefresh();
      setNote(t.settings.saved);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`card provider-card${isPaused ? ' paused' : ''}`}
      id={sectionId(provider)}
      hidden={hidden}
      style={{ ['--accent' as string]: PROVIDER_COLOR[provider] }}
    >
      <header className="provider-head">
        <span className="provider-swatch" />
        <SectionTitle section={provider}>{label}</SectionTitle>
        <span className={`pill ${pill.cls}`}>{pill.text}</span>
        <span className="muted small">
          {status?.version && `v${status.version}`}
          {status?.installed && status.auth.detail && ` · ${status.auth.detail}`}
        </span>
        {canPause && (
          <div className="provider-head-actions">
            <button
              type="button"
              className="ghost small-button member-pause-btn"
              disabled={pauseBusy || busy}
              aria-label={isPaused ? t.settings.assistants.resumeMember(label) : t.settings.assistants.pauseMember(label)}
              title={isPaused ? t.settings.assistants.resumeMember(label) : t.settings.assistants.pauseMember(label)}
              onClick={() => void onTogglePause(!isPaused)}
            >
              {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
              <span>{isPaused ? t.settings.assistants.resume : t.settings.assistants.pause}</span>
            </button>
          </div>
        )}
      </header>
      {isPaused && <p className="muted small paused-member-note">{t.settings.assistants.pausedHint}</p>}

      <CliProblemLine provider={provider} status={status} install={install} checking={checking} />
      <CliInstall provider={provider} status={status} view={install} onView={onInstallView} onChanged={onCliChanged} />

      <p className="muted small">
        {o.intro(label)}{' '}
        <a href={settingsHref('backends')} onClick={() => scrollToSection('backends')}>
          {o.goBackends}
        </a>
      </p>
      <p className="muted small">{o.noSubscription}</p>
      <p className="muted small">{o.sandbox}</p>
      {o.notes[provider] && <p className="muted small">{o.notes[provider]}</p>}

      <OpenAgentDryRun
        provider={provider}
        status={checking ? undefined : status}
        catalog={catalog}
        cardModel={model}
        cardEffort={effort}
        savedDefault={account?.defaultModel}
      />

      <details className="sub">
        <summary>
          {t.settings.defaults}
          {(account?.defaultModel || account?.defaultEffort) &&
            ` (${[account.defaultModel, account.defaultEffort && t.effortLabel(account.defaultEffort)].filter(Boolean).join(' · ')})`}
        </summary>
        <div className="sub-body">
          <p className="muted small">{t.settings.defaultsHint(label)}</p>
          {catalog?.error && <p className="warn-line">{t.settings.modelsError(catalog.error)}</p>}
          <ModelPicker
            key={`${account?.defaultModel}|${catalog?.models.length ?? 0}`}
            catalog={catalog}
            model={model}
            effort={effort}
            inheritedModel={catalog?.cliDefaultModel ?? ''}
            onChange={(v) => {
              setModel(v.model);
              setEffort(v.effort);
            }}
            inheritModelLabel={
              catalog?.cliDefaultModel
                ? t.settings.cliDefault(catalog.cliDefaultModel)
                : catalog
                  ? o.noCliDefault
                  : t.settings.cliDefault(t.settings.unknown)
            }
            inheritEffortLabel={() =>
              t.settings.cliDefault(catalog?.cliDefaultEffort ? t.effortLabel(catalog.cliDefaultEffort) : t.settings.unknown)
            }
          />
          <label className="field">
            <span>{t.settings.bin}</span>
            <input value={bin} placeholder={provider} onChange={(e) => setBin(e.target.value)} spellCheck={false} />
          </label>
          <div className="button-row">
            <button className="ghost" onClick={save} disabled={busy}>
              {t.common.save}
            </button>
          </div>
        </div>
      </details>

      <AccountLimit id={limitAnchor(provider)} provider={provider} account={account} onSettings={onSettings} onSaved={onDefaults} />

      {SANDBOX_TERMINAL_SUPPORT.includes(provider) && (
        <div className="sandbox-terminal">
          <label className="check-row">
            <input
              type="checkbox"
              checked={terminal ?? settings?.sandboxTerminal ?? false}
              disabled={terminal !== null || !settings}
              onChange={(e) => void saveTerminal(e.target.checked)}
            />
            <span>{o.sandboxTerminal.label}</span>
          </label>
          <p className="muted small">{o.sandboxTerminal.detail}</p>
        </div>
      )}

      {hasSubagents(provider) && <CliFeatures provider={provider} account={account} onSettings={onSettings} />}

      {hasNativePanel(provider) && <NativeSetupPanel provider={provider} account={account} onSettings={onSettings} />}

      {note && <p className="muted small">{note}</p>}
    </section>
  );
}

/**
 * Isolated, read-only model connection dry-run test inside an open-source coding agent's card.
 * Sends a minimal ping through the real CLI (inside Harness Relay's OS sandbox and an empty temp
 * directory) so users can confirm their API key or custom endpoint works before starting a chat.
 */
function OpenAgentDryRun({
  provider,
  status,
  catalog,
  cardModel,
  cardEffort,
  savedDefault,
}: {
  provider: OpenProvider;
  status?: ProviderStatus;
  catalog?: ProviderModels;
  cardModel: string;
  cardEffort: string;
  savedDefault?: string;
}) {
  const t = useT();
  const d = t.settings.open.dryRun;
  const selectId = useId();
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [customModel, setCustomModel] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<OpenDryRunResult | null>(null);
  const [requestError, setRequestError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
        void api.cancelOpenDryRun(provider).catch(() => undefined);
      }
    },
    [provider],
  );

  const suggested = defaultDryRunModel({ cardModel, savedDefault, catalog });
  const options = useMemo(() => dryRunModelOptions(catalog, suggested), [catalog, suggested]);
  const isCustom = selectedModel === DRY_RUN_CUSTOM_VALUE;
  const effectiveModel = isCustom ? customModel.trim() : (selectedModel ?? suggested);
  const selectValue = isCustom
    ? DRY_RUN_CUSTOM_VALUE
    : options.some((m) => m.id === effectiveModel)
      ? effectiveModel
      : options.length > 0
        ? options[0]!.id
        : DRY_RUN_CUSTOM_VALUE;
  const showCustomInput = isCustom || options.length === 0;
  const targetModel = showCustomInput ? (isCustom ? customModel.trim() : customModel.trim() || effectiveModel) : selectValue;

  const readyToRun = dryRunButtonEnabled(status, running);
  const canClick = readyToRun && Boolean(targetModel);

  const disabledHint = !status
    ? undefined
    : status.tooOld
      ? d.needUpdate
      : !status.installed
        ? d.needInstall
        : status.auth.loggedIn !== true
          ? d.needBackend
          : !targetModel
            ? d.needModel
            : undefined;

  const runDryRun = async () => {
    if (!canClick) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setRequestError('');
    try {
      const res = await api.dryRunOpenAgent(
        provider,
        {
          model: targetModel,
          ...(cardEffort && targetModel === (cardModel || savedDefault || '') ? { effort: cardEffort } : {}),
        },
        ctrl.signal,
      );
      setResult(res);
    } catch (err) {
      if (ctrl.signal.aborted) {
        setResult({
          ok: false,
          outcome: 'cancelled',
          provider,
          model: targetModel,
          durationMs: 0,
          error: d.outcomes.cancelled,
          checkedAt: Date.now(),
        });
      } else {
        setResult(null);
        setRequestError((err as Error).message);
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setRunning(false);
    }
  };

  const cancelDryRun = () => {
    abortRef.current?.abort();
    void api.cancelOpenDryRun(provider).catch(() => undefined);
  };

  const resultTone = result ? (result.ok ? 'pass' : result.outcome === 'cancelled' ? 'cancelled' : 'fail') : '';

  return (
    <div className="open-dry-run" data-open-dry-run={provider}>
      <div className="open-dry-run-head">
        <strong>{d.title}</strong>
        <p className="muted small">{d.hint}</p>
      </div>

      <div className="open-dry-run-controls">
        <div className="open-dry-run-model">
          <label className="visually-hidden" htmlFor={selectId}>
            {d.modelLabel}
          </label>
          <select
            id={selectId}
            value={selectValue}
            disabled={running}
            onChange={(e) => {
              const v = e.target.value;
              setSelectedModel(v);
              setRequestError('');
              const seed = selectValue !== DRY_RUN_CUSTOM_VALUE ? selectValue : effectiveModel;
              if (v === DRY_RUN_CUSTOM_VALUE && !customModel && seed) setCustomModel(seed);
            }}
          >
            {options.length === 0 && <option value={DRY_RUN_CUSTOM_VALUE}>{d.noModelsOption}</option>}
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              </option>
            ))}
            {options.length > 0 && <option value={DRY_RUN_CUSTOM_VALUE}>{d.customOption}</option>}
          </select>
          {showCustomInput && (
            <input
              type="text"
              value={customModel}
              placeholder={d.customPlaceholder}
              disabled={running}
              spellCheck={false}
              autoComplete="off"
              aria-label={d.modelLabel}
              onChange={(e) => {
                setCustomModel(e.target.value);
                setRequestError('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canClick) void runDryRun();
              }}
            />
          )}
        </div>

        <div className="open-dry-run-actions">
          {running ? (
            <>
              <span className="open-dry-run-running small muted" role="status">
                <LogoSpinner />
                <span>{d.running}</span>
              </span>
              <button type="button" className="ghost small-button" onClick={cancelDryRun}>
                {d.cancel}
              </button>
            </>
          ) : (
            <button type="button" className="ghost open-dry-run-btn" disabled={!canClick} onClick={() => void runDryRun()}>
              {result ? d.rerun : d.run}
            </button>
          )}
        </div>
      </div>

      {disabledHint && !running && <p className="muted small open-dry-run-hint">{disabledHint}</p>}

      {requestError && (
        <p className="error-line" role="alert">
          {requestError}
        </p>
      )}

      {result && !running && (
        <div className={`open-dry-run-result ${resultTone}`} role={result.ok ? 'status' : 'alert'} aria-live="polite">
          <div className="open-dry-run-result-head">
            <strong>
              {result.ok ? '✓ ' : result.outcome === 'cancelled' ? '' : '✕ '}
              {d.outcomes[result.outcome]}
            </strong>
            <span className="muted small open-dry-run-meta">
              {[
                result.model,
                result.backendLabel,
                result.effort && t.effortLabel(result.effort),
                result.durationMs > 0 ? formatDryRunDuration(result.durationMs) : undefined,
                result.inputTokens !== undefined && result.outputTokens !== undefined
                  ? d.tokens(result.inputTokens, result.outputTokens)
                  : undefined,
                result.costUsd !== undefined && result.costUsd > 0 ? d.cost(result.costUsd) : undefined,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          {result.ok && result.reply && (
            <p className="small open-dry-run-reply">
              <span className="muted">{d.replyLabel}:</span> <code>{result.reply}</code>
            </p>
          )}
          {!result.ok && result.error && <p className="small open-dry-run-error">{result.error}</p>}
        </div>
      )}
    </div>
  );
}

function LoginPanel({
  login,
  provider,
  account,
  onUpdate,
  onError,
}: {
  login: LoginSessionView;
  provider: Provider;
  /** Empty for the default account. */
  account: string;
  onUpdate: (v: LoginSessionView | null) => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const running = login.state === 'running';
  // Claude's flow prints a URL and then waits for the code shown after authorising.
  const askForCode = running && (login.wantsInput || provider === 'claude');

  const submitCode = async () => {
    if (!code.trim()) return;
    try {
      onUpdate(await api.loginInput(provider, code, account));
      setCode('');
    } catch (e) {
      onError((e as Error).message);
    }
  };

  const cancel = () =>
    api
      .cancelLogin(provider, account)
      .then(() => api.getLogin(provider, account))
      .then(onUpdate, (e: Error) => onError(e.message));

  return (
    <div className={`login-panel ${login.state}`}>
      <div className="login-state">
        {running && <LogoSpinner />}
        <strong>{t.settings.loginState[login.state]}</strong>
        {running && (
          <button className="ghost small-button" onClick={cancel}>
            {t.common.cancel}
          </button>
        )}
      </div>

      <LoginLinks login={login} />

      {askForCode && (
        <div className="login-step">
          <span className="step-no">2</span>
          <div className="grow">
            <p>{t.settings.pasteCode}</p>
            <div className="input-row">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submitCode()}
                placeholder={t.settings.codePlaceholder}
                autoComplete="off"
                spellCheck={false}
              />
              <button className="primary" onClick={submitCode} disabled={!code.trim()}>
                {t.settings.submit}
              </button>
            </div>
          </div>
        </div>
      )}

      <LoginOutput login={login} />
    </div>
  );
}

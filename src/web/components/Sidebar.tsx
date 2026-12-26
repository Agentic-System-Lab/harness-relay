import type { DraftAppStatus } from '../draftAppStatus';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  PROVIDERS,
  PROVIDER_LABEL,
  accountUsable,
  isCustomAcpProvider,
  isOpenProvider,
  providerLabel,
  type ConversationGroup,
  type Provider,
  type ConversationSummary,
  type InboxSummary,
  type ProviderStatus,
} from '../../shared/types';
import type { WorkspaceAskButtonStatus } from '../../shared/workspaceAsk';
import { api } from '../api';
import { navigate, type Route } from '../App';
import { hashFor, settingsHref } from '../route';
import { useT, type Messages } from '../i18n';
import { branchCount, readHealthNames, readyCount, writeHealthNames, type PendingPins } from '../sidebar';
import { Deferred, lazyPart } from './Deferred';
import { InboxButton } from './InboxButton';
import { inboxCount } from '../suggestions';
import {
  ArrowDownIcon,
  ChevronIcon,
  MicIcon,
  PanelIcon,
  PlusIcon,
  ReportIcon,
  SearchIcon,
  SettingsIcon,
  SparkleIcon,
  StarIcon,
} from './icons';
import { MenuButton } from './MenuButton';
import { createItems } from './createMenu';
import { Logo, LogoSpinner } from './Logo';
import { NewGroupBox, SidebarGroups } from './SidebarGroups';
import { SearchDialog } from './SidebarSearch';

// Loaded when first opened, not with the page.
const StarDialog = lazyPart(() => import('./StarDialog').then((m) => m.StarDialog));
const GroupOrganizer = lazyPart(() => import('./GroupOrganizer').then((m) => m.GroupOrganizer));

interface Props {
  appStatus: DraftAppStatus;
  onBranch: (id: string, title: string) => void;
  phoneLink: ReactNode;
  route: Route;
  conversations: ConversationSummary[];
  pins: PendingPins;
  onPin: (id: string, pinned: boolean) => void;
  groups: ConversationGroup[];
  /** When the user last saw each conversation (its updatedAt then). */
  seen: Record<string, number>;
  providers: ProviderStatus[];
  onDeleted: (id: string) => void;
  /** Groups or conversations changed: load them again. */
  onChanged: () => void;
  /** Hide the sidebar (wide screens). */
  onCollapse: () => void;
  /** The notification inbox's summary: the bell's unread count. */
  inbox: InboxSummary;
  /** The bell was clicked: open the notification inbox. */
  onOpenInbox: () => void;
  /** New group asked for elsewhere (the home page's ▾): each change opens its name field here. */
  newGroupToken: number;
  /** Starts a fresh conversation ready for local meeting notes. */
  onNewMeeting?: () => void;
  /** Whether the App-level voice control bar is open. */
  voiceControlOpen?: boolean;
  /** Whether voice control is actively listening or in a live Realtime session. */
  voiceControlActive?: boolean;
  /** Toggle the App-level voice control bar. */
  onToggleVoiceControl?: () => void;
  /** The logo and name were clicked: on a phone the sidebar closes, also when the home page is open already. */
  onHome: () => void;
  /** Opens the problem/suggestion email report dialog. */
  onOpenReport: () => void;
  /** Opens or toggles the global read-only Ask the Lead Member side panel. */
  onOpenLeadAsk: () => void;
  /** Whether the global Ask the Lead Member side panel is currently open. */
  leadAskOpen?: boolean;
  /** Live background status indicator for the Ask Lead button (`running`, `unread`, `error`, or `idle`). */
  leadAskStatus?: WorkspaceAskButtonStatus;
}

export function providerState(p?: ProviderStatus): 'ok' | 'paused' | 'warn' | 'off' {
  if (!p || !p.installed) return 'off';
  if (p.paused) return 'paused';
  if (p.auth.loggedIn === false && !p.usingStoredApiKey) return 'warn';
  return 'ok';
}

export function Sidebar({
  appStatus,
  phoneLink,
  route,
  conversations,
  pins,
  onPin,
  groups,
  seen,
  providers,
  onDeleted,
  onChanged,
  onCollapse,
  inbox,
  onOpenInbox,
  onHome,
  onBranch,
  newGroupToken,
  onNewMeeting,
  voiceControlOpen,
  voiceControlActive,
  onToggleVoiceControl,
  onOpenReport,
  onOpenLeadAsk,
  leadAskOpen = false,
  leadAskStatus = 'idle',
}: Props) {
  const t = useT();
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(false);
  /** The lead agent's suggestions for the groups, in their dialog. */
  const [organizing, setOrganizing] = useState(false);
  /** The CLIs' names beside their dots at the sidebar's foot (else the dots alone, on one line). */
  const [healthNames, setHealthNames] = useState(readHealthNames);
  const [starring, setStarring] = useState(false);

  const openSearch = () => {
    setCreating(false);
    setSearching(true);
  };
  const closeSearch = () => {
    setSearching(false);
  };

  const remove = async (c: ConversationSummary) => {
    // The conversations branched from it stay, under its place in the sidebar.
    const branches = branchCount(conversations, c.id);
    if (!confirm(branches ? t.sidebar.confirmDeleteBranched(c.title, branches) : t.sidebar.confirmDelete(c.title))) return;
    try {
      await api.deleteConversation(c.id);
    } catch (e) {
      alert(t.sidebar.deleteFailed((e as Error).message));
      return;
    }
    onDeleted(c.id);
  };

  /** Whether the list has more below what shows: the arrow at its foot says so. */
  const top = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const checkMore = () => {
    const el = list.current;
    setMoreBelow(Boolean(el && el.scrollHeight - el.scrollTop - el.clientHeight > 8));
  };
  // Again when what it holds or its height changes (a group folded, a chat added, the window resized).
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    checkMore();
    const sized = new ResizeObserver(checkMore);
    sized.observe(el);
    const changed = new MutationObserver(checkMore);
    changed.observe(el, { childList: true, subtree: true });
    return () => {
      sized.disconnect();
      changed.disconnect();
    };
  }, []);

  const newGroup = () => {
    setSearching(false);
    setCreating(true);
  };
  useEffect(() => {
    if (newGroupToken) newGroup();
  }, [newGroupToken]);
  /** What the ▾ beside New chat offers, as on the home page. */
  const more = createItems(t, { newMeeting: onNewMeeting, newGroup });

  const closeNewGroup = () => {
    setCreating(false);
    requestAnimationFrame(() => top.current?.querySelector<HTMLElement>('.new-more')?.focus());
  };

  return (
    <aside className="sidebar">
      <div ref={top} className="sidebar-top">
        <div className="brand">
          {/* The logo and the name lead back to the home page. */}
          <a
            className="brand-home"
            href={hashFor({ page: 'home' })}
            onClick={onHome}
            aria-current={route.page === 'home' ? 'page' : undefined}
          >
            <Logo seasonal />
            Harness Relay
          </a>
          {/* The notification inbox, left of the collapse button (alone at the row's end on a phone). */}
          <InboxButton unread={inboxCount(inbox)} onOpen={onOpenInbox} />
          <button
            className="icon-button collapse-sidebar"
            onClick={onCollapse}
            aria-label={t.app.collapseSidebar}
            title={t.app.collapseSidebar}
          >
            <PanelIcon />
          </button>
        </div>
        {/* New chat, the main action (design 8.4), and beside it ▾ with the rest that can be made.
            Creating a group replaces this whole row, keeping Search below it in place. */}
        {creating ? (
          <NewGroupBox onClose={closeNewGroup} onCreated={onChanged} />
        ) : (
          <div className="new-row">
            <button className="new-chat" onClick={() => navigate({ page: 'new' })}>
              <PlusIcon size={15} />
              <span className="new-label">{t.sidebar.newChat}</span>
            </button>
            <MenuButton className="new-chat new-more" label={t.sidebar.moreToCreate} items={more}>
              <ChevronIcon size={15} />
            </MenuButton>
          </div>
        )}
        <div className="sidebar-actions">
          <button type="button" className="sidebar-action" aria-haspopup="dialog" onClick={openSearch}>
            <SearchIcon size={15} /> <span>{t.sidebar.search}</span>
          </button>
          {(() => {
            const statusText =
              leadAskStatus === 'running'
                ? t.sidebar.askLeadStatusRunning
                : leadAskStatus === 'unread'
                  ? t.sidebar.askLeadStatusUnread
                  : leadAskStatus === 'error'
                    ? t.sidebar.askLeadStatusError
                    : '';
            const label = statusText ? `${t.sidebar.askLead} · ${statusText}` : t.sidebar.askLeadTitle;
            return (
              <button
                type="button"
                className={`sidebar-action sidebar-action-lead${leadAskStatus !== 'idle' ? ` is-${leadAskStatus}` : ''}`}
                aria-pressed={leadAskOpen}
                aria-label={label}
                title={label}
                onClick={onOpenLeadAsk}
              >
                {leadAskStatus === 'running' ? (
                  <span className="status-dot running" aria-hidden="true">
                    <LogoSpinner size={12} />
                  </span>
                ) : (
                  <SparkleIcon size={15} />
                )}
                <span>{t.sidebar.askLead}</span>
                {(leadAskStatus === 'unread' || leadAskStatus === 'error') && (
                  <span className={`status-dot ${leadAskStatus} lead-ask-btn-dot`} aria-hidden="true" />
                )}
              </button>
            );
          })()}
        </div>
      </div>

      {/* The list, and at its foot while more of it is below, the scroll hint (design 8.4), as on New chat's form. */}
      <div className="conv-list-wrap">
        <nav ref={list} id="conv-list" className="conv-list" aria-label={t.sidebar.conversations} onScroll={checkMore}>
          <SidebarGroups
            appStatus={appStatus}
            onBranch={onBranch}
            route={route}
            conversations={conversations}
            pins={pins}
            onPin={onPin}
            groups={groups}
            seen={seen}
            onChanged={onChanged}
            onDelete={remove}
            onDeletedChats={(ids) => {
              for (const id of ids) onDeleted(id);
            }}
            onOrganize={conversations.length > 0 ? () => setOrganizing(true) : undefined}
          />
        </nav>
        {moreBelow && (
          <div className="conv-list-more">
            <button
              type="button"
              className="scroll-hint"
              aria-controls="conv-list"
              aria-label={t.sidebar.scrollDown}
              title={t.sidebar.scrollDown}
              onClick={() =>
                list.current?.scrollBy({
                  top: list.current.clientHeight * 0.8,
                  behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                })
              }
            >
              <ArrowDownIcon size={16} />
            </button>
          </div>
        )}
      </div>

      <div className="sidebar-bottom">
        {(() => {
          // The open agents only once installed (or found too old): most people have only some of them.
          // Connected custom ACP harnesses appear after them (omitted completely when none are configured).
          const customShown = providers.filter((x) => isCustomAcpProvider(x.provider));
          const shown = [
            ...PROVIDERS.filter((id) => !isOpenProvider(id) || providers.some((x) => x.provider === id && (x.installed || x.tooOld))).map(
              (id) => {
                const p = providers.find((x) => x.provider === id);
                return { id: id as Provider, label: PROVIDER_LABEL[id], href: settingsHref(id), p, state: providerState(p) };
              },
            ),
            ...customShown.map((p) => ({
              id: p.provider,
              label: providerLabel(p.provider, providers),
              href: settingsHref(p.provider),
              p,
              state: providerState(p),
            })),
          ];
          const { ready, total } = readyCount(shown.map((x) => x.state));
          const toggle = () => {
            writeHealthNames(!healthNames);
            setHealthNames(!healthNames);
          };
          return (
            // Dots alone on one line by default (each still names its CLI on hover and to a screen
            // reader), with how many are ready; the names beside them when asked for.
            <div className={`provider-health ${healthNames ? '' : 'compact'}`}>
              {shown.map(({ id, label, href, p, state }) => (
                <a key={id} href={href} className={`health ${state}`} title={`${label} · ${healthTitle(p, t)}`}>
                  <i aria-hidden />
                  <span className="health-name">{label}</span>
                </a>
              ))}
              {/* Settings' list of members, with those that can still be added. */}
              <a href={settingsHref('overview')} className="health-add" aria-label={t.sidebar.addMember} title={t.sidebar.addMember}>
                <PlusIcon size={10} />
              </a>
              <button
                type="button"
                className="health-toggle"
                onClick={toggle}
                aria-expanded={healthNames}
                title={healthNames ? t.sidebar.healthHideNames : t.sidebar.healthShowNames}
              >
                {!healthNames && <span>{t.sidebar.healthReady(ready, total)}</span>}
                <ChevronIcon size={13} />
              </button>
            </div>
          );
        })()}
        {phoneLink}
        {/* Voice control, Star on GitHub and Report a problem: icons only, at the row's end, so Settings keeps the row. */}
        <div className="sidebar-bottom-row">
          <a href="#/settings" className={`settings-link ${route.page === 'settings' ? 'active' : ''}`}>
            <SettingsIcon size={18} />
            <span>{t.sidebar.settings}</span>
          </a>
          {onToggleVoiceControl && (
            <button
              type="button"
              className={`icon-button voice-control-button ${voiceControlActive ? 'voice-active' : voiceControlOpen ? 'active' : ''}`}
              onClick={onToggleVoiceControl}
              aria-label={t.voiceControl.title}
              aria-pressed={voiceControlOpen}
              title={t.voiceControl.title}
            >
              <MicIcon size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-button star-button"
            onClick={() => setStarring(true)}
            aria-label={t.sidebar.star}
            title={t.sidebar.star}
          >
            <StarIcon size={18} />
          </button>
          <button
            type="button"
            className="icon-button report-button"
            onClick={onOpenReport}
            aria-label={t.sidebar.report}
            title={t.sidebar.report}
          >
            <ReportIcon size={18} />
          </button>
        </div>
      </div>
      {searching && (
        <SearchDialog route={route} conversations={conversations} groups={groups} seen={seen} onClose={closeSearch} onOpened={onHome} />
      )}
      {starring && (
        <Deferred onClose={() => setStarring(false)}>
          <StarDialog onClose={() => setStarring(false)} />
        </Deferred>
      )}
      {organizing && (
        <Deferred onClose={() => setOrganizing(false)}>
          <GroupOrganizer groups={groups} onApplied={onChanged} onClose={() => setOrganizing(false)} />
        </Deferred>
      )}
    </aside>
  );
}

function healthTitle(p: ProviderStatus | undefined, t: Messages): string {
  const h = t.sidebar.health;
  if (!p) return h.checking;
  if (p.tooOld) return h.tooOld;
  if (!p.installed) return h.notInstalled;
  if (p.paused) return h.paused;
  if (isOpenProvider(p.provider)) return p.auth.loggedIn ? h.openReady : h.openNotReady;
  // The dot is the default account's; with more accounts, how many of them agents can run as.
  const more = p.accounts.length > 1 ? h.accounts(p.accounts.filter(accountUsable).length, p.accounts.length) : '';
  if (p.usingStoredApiKey) return h.apiKey + more;
  if (p.auth.loggedIn === false) return h.notLoggedIn + more;
  if (p.auth.loggedIn) return h.loggedIn(p.auth.account) + more;
  return h.unknown + more;
}

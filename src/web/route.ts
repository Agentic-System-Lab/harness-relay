// The client's routes, kept in the URL hash: #/ (home), #/new (new chat), #/new/<group id> (a new chat in a
// project, from its board), #/schedule (new schedule), #/c/<id>,
// #/task/<group id> (a project's page; #/task/<group id>/<section> opens it at a section), #/settings, #/settings/<section>, and #/settings/apps/<item> or
// #/settings/tools/<item> for one row of Apps and tools.

import { validCustomAcpId } from '../shared/customAcp';
import {
  OPEN_PROVIDERS,
  PROVIDERS,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  isOpenProvider,
  type BuiltinProvider,
  type CustomAcpProvider,
  type Provider,
  type VirtualOfficeScope,
} from '../shared/types';
import { prefersReducedMotion, scrollInContainer } from './scroll';

/** `section`: the card of the settings page to scroll to; `item`: the row of Apps and tools in it, opened. */
export type Route =
  | { page: 'home' }
  | { page: 'new'; group?: string }
  | { page: 'schedule' }
  | { page: 'newProject' }
  | { page: 'projectsMap' }
  | { page: 'office'; scope: VirtualOfficeScope }
  | { page: 'chat'; id: string; messageId?: string; brief?: true }
  | { page: 'task'; id: string; section?: ProjectSection; adjustments?: true; share?: true; pendingSeq?: number; pendingLedgerId?: string }
  | { page: 'settings'; section?: SettingsSection; item?: SettingsItem }
  | { page: 'externalBotConsent'; requestId: string };

/**
 * A project page's sections, in the page's order (its phone shortcuts follow it). A link may open the page at
 * one of them (#/task/<id>/board); the overview is the page's top, so no section names it.
 */
export const PROJECT_SECTIONS = ['overview', 'pending', 'threads', 'board', 'messages'] as const;
export type ProjectSection = Exclude<(typeof PROJECT_SECTIONS)[number], 'overview'>;
const isProjectSection = (s: string): s is ProjectSection => s !== 'overview' && (PROJECT_SECTIONS as readonly string[]).includes(s);

/** Where to continue after visiting Settings from a creation form. */
export interface SettingsReturn {
  page: 'new' | 'schedule' | 'newProject';
  createdId?: string;
  /** What was made is a project, opened at its page (New project without skills); else a chat. */
  createdProject?: boolean;
  /** The project New chat was started in (its board's New task). */
  group?: string;
}

/**
 * Settings' six categories, in the order the page lists them on its left (a row on a phone): clicking one
 * shows its cards alone. Each category's own name leads to its top (#/settings/members).
 */
export const SETTINGS_CATEGORIES = ['members', 'teams', 'apps', 'notifications', 'appearance', 'advanced'] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

/**
 * The cards of each category, in page order; each is the element `settings-<section>`. A category's first
 * entry is its own name (the top of its column; Apps and Notifications are also their first card's). The
 * model connections come after the members: the open agents run on them, the others on their endpoints too.
 */
export const CATEGORY_SECTIONS = {
  members: ['members', 'overview', 'lead', ...PROVIDERS.filter((p) => !isOpenProvider(p)), ...OPEN_PROVIDERS, 'custom-acp', 'backends'],
  teams: ['teams', 'templates'],
  apps: ['apps', 'tools'],
  notifications: ['notifications', 'home-screen'],
  appearance: ['appearance', 'language', 'theme'],
  advanced: [
    'advanced',
    'version',
    'cwd',
    'voice',
    'tts',
    'sandboxes',
    'limits',
    'handoffs',
    'channels',
    'external-bots',
    'sessions',
    'remote-preview',
    'publish',
    'shares',
    'browsers',
    'labs',
  ],
} as const;

/** Every card of the settings page and every category's top, category by category. */
export const SETTINGS_SECTIONS = SETTINGS_CATEGORIES.flatMap((c) => CATEGORY_SECTIONS[c]);
/** `tour`: the Guided tour button in Settings' header; `agents`: older links to the agents' menu; `env`: older links to Environment variables (now on each member's card); `acp:<slug>`: a connected custom ACP member's own card. */
export type SettingsSection = (typeof CATEGORY_SECTIONS)[SettingsCategory][number] | CustomAcpProvider | 'tour' | 'agents' | 'env';
export const settingsCard = (section: SettingsSection) => (section === 'agents' || section === 'env' ? 'overview' : section);

const isSection = (name: string): name is SettingsSection =>
  name === 'tour' ||
  name === 'agents' ||
  name === 'env' ||
  (SETTINGS_SECTIONS as readonly string[]).includes(name) ||
  (isCustomAcpProvider(name) && validCustomAcpId(customAcpSlug(name)));
export const isCategory = (section: SettingsSection | undefined): section is SettingsCategory =>
  (SETTINGS_CATEGORIES as readonly string[]).includes(section ?? '');

/** The category that holds a card (Members for none: the page opens there). */
export function categoryOf(section: SettingsSection | undefined): SettingsCategory {
  if (!section || section === 'agents' || section === 'env' || isCustomAcpProvider(section)) return 'members';
  return SETTINGS_CATEGORIES.find((c) => (CATEGORY_SECTIONS[c] as readonly string[]).includes(section)) ?? 'members';
}

/**
 * The rows of Settings → Tools, each with a link of its own that opens it: Common apps' services
 * and the computer (#/settings/apps/<item>), then the tool library's parts (#/settings/tools/<item>), each
 * in page order.
 */
export const APPS_ITEMS = [
  'mail',
  'calendar',
  'teams',
  'slack',
  'drive',
  'notion',
  'heptabase',
  'obsidian',
  'github',
  'browser',
  'computer',
] as const;
export const LIBRARY_ITEMS = ['mcp', 'skills', 'memory', 'jobs', 'ui', 'cost', 'guard', 'hooks', 'checks'] as const;
export type AppsItem = (typeof APPS_ITEMS)[number];
export type LibraryItem = (typeof LIBRARY_ITEMS)[number];
export type SettingsItem = AppsItem | LibraryItem;

const isAppsItem = (item: string): item is AppsItem => (APPS_ITEMS as readonly string[]).includes(item);
const isLibraryItem = (item: string): item is LibraryItem => (LIBRARY_ITEMS as readonly string[]).includes(item);

/** The tab of Apps and tools a row is on. */
export const itemTab = (item: SettingsItem): 'apps' | 'tools' => (isAppsItem(item) ? 'apps' : 'tools');

/** The element id of a row of Apps and tools (`settings-apps-computer`, `settings-tools-mcp`). */
export const itemId = (item: SettingsItem) => `settings-${itemTab(item)}-${item}`;

/** The sign-in settings (OAuth 2.0) at the bottom of Apps, which has no address of its own: its element id. */
export const OAUTH_SETTINGS = 'oauth-client-settings';

/** The curated scenario tool kits section at the top of Apps: its element id. */
export const RECOMMENDED_TOOLS_ANCHOR = 'recommended-tools';

/** Whether a settings card is an agent's (one per built-in CLI). */
export const isAgentSection = (section: SettingsSection): section is BuiltinProvider => (PROVIDERS as readonly string[]).includes(section);

export function routeFromHash(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  if (h.startsWith('c/')) {
    const rest = h.slice(2);
    const slash = rest.indexOf('/');
    if (slash < 0) return rest ? { page: 'chat', id: rest } : { page: 'home' };
    const id = rest.slice(0, slash);
    const tail = rest.slice(slash + 1);
    if (!id) return { page: 'home' };
    if (tail === 'brief') return { page: 'chat', id, brief: true };
    try {
      return tail ? { page: 'chat', id, messageId: decodeURIComponent(tail) } : { page: 'chat', id };
    } catch {
      return { page: 'chat', id };
    }
  }
  if (h.startsWith('task/') && h.length > 'task/'.length) {
    const rest = h.slice('task/'.length);
    const slash = rest.indexOf('/');
    const tail = slash < 0 ? '' : rest.slice(slash + 1);
    try {
      const id = decodeURIComponent(slash < 0 ? rest : rest.slice(0, slash));
      if (!id) return { page: 'home' };
      // An unknown section (or none) opens the page at its top; `adjustments` opens the adjustments panel;
      // `pending/<seq>` opens the For me to handle section and highlights that specific to-user message;
      // `pending/ledger/<entryId>` opens For me to handle and highlights that pending working-state ledger entry.
      if (tail === 'adjustments') return { page: 'task', id, adjustments: true };
      if (tail === 'share') return { page: 'task', id, share: true };
      const pendingMatch = /^pending\/([1-9]\d*)$/.exec(tail);
      if (pendingMatch) {
        const seq = Number(pendingMatch[1]);
        if (Number.isSafeInteger(seq)) return { page: 'task', id, section: 'pending', pendingSeq: seq };
      }
      const pendingLedgerMatch = /^pending\/ledger\/([^/]+)$/.exec(tail);
      if (pendingLedgerMatch) {
        const entryId = decodeURIComponent(pendingLedgerMatch[1]!);
        if (entryId) return { page: 'task', id, section: 'pending', pendingLedgerId: entryId };
      }
      return isProjectSection(tail) ? { page: 'task', id, section: tail } : { page: 'task', id };
    } catch {
      return { page: 'home' };
    }
  }
  if (h === 'new') return { page: 'new' };
  if (h.startsWith('new/') && h.length > 'new/'.length) {
    try {
      return { page: 'new', group: decodeURIComponent(h.slice('new/'.length)) };
    } catch {
      return { page: 'new' };
    }
  }
  if (h === 'schedule') return { page: 'schedule' };
  if (h === 'new-project') return { page: 'newProject' };
  if (h === 'projects/map') return { page: 'projectsMap' };
  if (h === 'office' || h === 'office/') return { page: 'office', scope: { kind: 'all' } };
  if (h.startsWith('office/')) {
    const rest = h.slice('office/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const kind = rest.slice(0, slash);
      const rawId = rest.slice(slash + 1);
      try {
        const id = decodeURIComponent(rawId);
        if (kind === 'wing' && (id === 'projects' || id === 'groups' || id === 'standalone')) {
          return { page: 'office', scope: { kind: 'macro', macro: id } };
        }
        if (id && kind === 'project') return { page: 'office', scope: { kind: 'project', groupId: id } };
        if (id && kind === 'group') return { page: 'office', scope: { kind: 'group', groupId: id } };
        if (id && kind === 'chat') return { page: 'office', scope: { kind: 'conversation', convId: id } };
      } catch {
        return { page: 'office', scope: { kind: 'all' } };
      }
    }
    return { page: 'office', scope: { kind: 'all' } };
  }
  if (h === 'settings') return { page: 'settings' };
  if (h.startsWith('settings/')) {
    const [name = '', item, ...more] = h.slice('settings/'.length).split('/');
    if (!isSection(name)) return { page: 'settings' };
    const section = name;
    // A row of Apps and tools, on its own tab; any other row (or more after it) opens the card alone.
    if (item !== undefined && !more.length && ((section === 'apps' && isAppsItem(item)) || (section === 'tools' && isLibraryItem(item)))) {
      return { page: 'settings', section, item };
    }
    return { page: 'settings', section };
  }
  if (h.startsWith('external-bot-consent/') && h.length > 'external-bot-consent/'.length) {
    try {
      const requestId = decodeURIComponent(h.slice('external-bot-consent/'.length));
      if (requestId && !requestId.includes('/')) return { page: 'externalBotConsent', requestId };
    } catch {
      return { page: 'home' };
    }
  }
  return { page: 'home' };
}

export function hashFor(r: Route): string {
  if (r.page === 'chat') {
    if (r.brief) return `#/c/${r.id}/brief`;
    return r.messageId ? `#/c/${r.id}/${encodeURIComponent(r.messageId)}` : `#/c/${r.id}`;
  }
  if (r.page === 'task') {
    const base = `#/task/${encodeURIComponent(r.id)}`;
    if (r.adjustments) return `${base}/adjustments`;
    if (r.share) return `${base}/share`;
    if (r.section === 'pending' && r.pendingSeq !== undefined && Number.isInteger(r.pendingSeq) && r.pendingSeq > 0) {
      return `${base}/pending/${r.pendingSeq}`;
    }
    if (r.section === 'pending' && r.pendingLedgerId) {
      return `${base}/pending/ledger/${encodeURIComponent(r.pendingLedgerId)}`;
    }
    return r.section ? `${base}/${r.section}` : base;
  }
  if (r.page === 'settings') {
    if (r.item) return `#/settings/${itemTab(r.item)}/${r.item}`;
    return r.section ? `#/settings/${r.section}` : '#/settings';
  }
  if (r.page === 'externalBotConsent') return `#/external-bot-consent/${encodeURIComponent(r.requestId)}`;
  if (r.page === 'new') return r.group ? `#/new/${encodeURIComponent(r.group)}` : '#/new';
  if (r.page === 'schedule') return '#/schedule';
  if (r.page === 'newProject') return '#/new-project';
  if (r.page === 'projectsMap') return '#/projects/map';
  if (r.page === 'office') {
    if (r.scope.kind === 'macro') return `#/office/wing/${r.scope.macro}`;
    if (r.scope.kind === 'project') return `#/office/project/${encodeURIComponent(r.scope.groupId)}`;
    if (r.scope.kind === 'group') return `#/office/group/${encodeURIComponent(r.scope.groupId)}`;
    if (r.scope.kind === 'conversation') return `#/office/chat/${encodeURIComponent(r.scope.convId)}`;
    return '#/office';
  }
  return '#/';
}

/** The link to a card of the settings page (including each connected custom ACP member's own card). */
export const settingsHref = (section: SettingsSection | Provider) => hashFor({ page: 'settings', section: section as SettingsSection });

/** The link to a row of Apps and tools, which opens it. */
export const itemHref = (item: SettingsItem) => hashFor({ page: 'settings', section: itemTab(item), item });

/** The element id of a settings card (`acp:foo` becomes `settings-acp-foo`). */
export const sectionId = (section: SettingsSection) => `settings-${settingsCard(section).replace(/:/g, '-')}`;

/**
 * Scrolls to a settings card. Links call it too, because following a link to the hash already in
 * the address bar does not change the route.
 */
export function scrollToSection(section: SettingsSection, focusTitle = false): void {
  const card = document.getElementById(sectionId(section));
  if (focusTitle) card?.querySelector<HTMLElement>('.section-title a')?.focus({ preventScroll: true });
  scrollInContainer(card, { block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/**
 * Opens a row of Apps and tools that the page shows, if it does: unfolded, flashed for a moment and given
 * the focus (its title, else the row), for a keyboard and a screen reader to land there too. The
 * settings page does it as a link to the row arrives; a link calls it too, as for scrollToSection. The row
 * opened, or null while the page does not show it.
 */
export function openItem(item: SettingsItem): HTMLElement | null {
  return openRow(document.getElementById(itemId(item)));
}

/**
 * Opens a folded row or focuses a subsection with no link of its own by its element id (Settings' search
 * leads to the lead member's rows, Labs rows, Backends disclosures, and card subheadings so). The element
 * opened or focused, or null while the page does not show it.
 */
export function openAnchor(id: string): HTMLElement | null {
  const el = document.getElementById(id);
  if (!el || el.closest('[hidden]')) return null;
  const opened = openRow(el);
  if (opened) return opened;
  focusItself(el);
  flash(el);
  return el;
}

function openRow(row: HTMLElement | null): HTMLElement | null {
  // Not on the page yet (its tab not shown, the library still loading): the route's change does it.
  if (!row || row.closest('[hidden]')) return null;
  const details = row instanceof HTMLDetailsElement ? row : row.querySelector<HTMLDetailsElement>(':scope > details');
  if (!details) return null;
  details.open = true;
  // Its title, or the row itself where it shows none (a service not connected yet: its action is the row).
  const title = details.querySelector<HTMLElement>(':scope > summary');
  if (title && !title.hidden) title.focus({ preventScroll: true });
  else focusItself(row);
  flash(row);
  return row;
}

/**
 * A card Settings' search led to: its title given the focus (else the card itself), and the card flashed for a
 * moment as a row its link opens is.
 */
export function markCard(card: HTMLElement): void {
  if (card.matches('a[href], button, input, select, textarea')) {
    card.focus({ preventScroll: true });
    flash(card);
    return;
  }
  // Its title's link; a card without one its only control, else itself.
  const controls = card.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea');
  const target = card.querySelector<HTMLElement>('.section-title a') ?? (controls.length === 1 ? controls[0]! : undefined);
  if (target) target.focus({ preventScroll: true });
  else focusItself(card);
  flash(card);
}

function focusItself(element: HTMLElement): void {
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
}

/** Rings an element for a moment (`settings-item-flash`). */
function flash(element: HTMLElement): void {
  element.classList.remove('settings-item-flash');
  requestAnimationFrame(() => {
    element.classList.add('settings-item-flash');
    setTimeout(() => element.classList.remove('settings-item-flash'), 1600);
  });
}

/** Opens a row of Apps and tools and scrolls to it, for a link whose address may be the one shown already. */
export function revealItem(item: SettingsItem): void {
  scrollInContainer(openItem(item), { block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/** A folded anchor row queued to open once Settings renders it (e.g. from the guided tour or a shortcut link). */
let pendingAnchor: string | null = null;

/** Opens a folded anchor row now if visible, or queues it to open once Settings mounts and renders it. */
export function revealAnchor(id: string): void {
  const opened = openAnchor(id);
  if (opened) {
    pendingAnchor = null;
    scrollInContainer(opened, { block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  } else {
    pendingAnchor = id;
  }
}

export function peekPendingAnchor(): string | null {
  return pendingAnchor;
}

export function takePendingAnchor(expected?: string): string | null {
  if (expected && pendingAnchor !== expected) return null;
  const next = pendingAnchor;
  pendingAnchor = null;
  return next;
}

import type { CapabilityKind, CapabilityStatus, ToolRequestApplyAction } from './types';

/*
 * Pure policy, deep-link, and search helpers for Harness Relay's proactive tool discovery
 * (`relay_capabilities` and `relay_request_tool`).
 *
 * Security invariants (proved mechanically in bend/security.bend, LAWS.bend, PROOF.bend and
 * exhaustively cross-checked in test/bend-verify.test.ts):
 * - Members can only inspect non-secret capability availability and propose a pending card; they
 *   can never enable a tool, change Settings, or escalate permissions themselves.
 * - Unattended/scheduled runs, already-attached tools, unavailable environments, tools requiring
 *   full access (`needs-full-access`), and duplicate pending requests are strictly refused.
 * - Confirmation re-validates live server state: `needs-setup` items never auto-enable (they guide
 *   the user to Settings), `missing`/`unavailable`/`needs-full-access` refuse, `attached` settles
 *   idempotently, and `local_browser` refuses if desktop/npx/mode readiness was lost.
 */

export const RELAY_CAPABILITIES_TOOL = 'relay_capabilities';
export const RELAY_REQUEST_TOOL = 'relay_request_tool';

export interface ToolRequestAllowedInput {
  isUnattended: boolean;
  isAttached: boolean;
  isUnavailable: boolean;
  isNeedsFullAccess: boolean;
  alreadyPending: boolean;
}

/**
 * Whether a member may queue an in-chat tool request card (`relay_request_tool`).
 * Mirrors `tool_request_allowed` in `bend/security.bend`.
 */
export function toolRequestAllowed(o: ToolRequestAllowedInput): boolean {
  return !o.isUnattended && !o.isAttached && !o.isUnavailable && !o.isNeedsFullAccess && !o.alreadyPending;
}

export interface ToolRequestApplyInput {
  isUnattended: boolean;
  isConfirmedByUser: boolean;
  status: CapabilityStatus | 'missing';
  isLocalBrowser: boolean;
  isDesktopReady: boolean;
}

/**
 * Server-side re-validation when a user confirms a tool request card.
 * Mirrors `tool_request_apply_action` in `bend/security.bend`.
 */
export function toolRequestApplyAction(o: ToolRequestApplyInput): ToolRequestApplyAction {
  if (o.isUnattended || !o.isConfirmedByUser) return 'refuse';
  if (o.status === 'needs-setup') return 'open-settings';
  if (o.status === 'attached') return 'already-attached';
  if (o.status !== 'can-enable') return 'refuse';
  if (o.isLocalBrowser && !o.isDesktopReady) return 'refuse';
  return 'enable';
}

const KNOWN_APP_ROUTES = new Set([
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
]);

/** Safe in-app Settings hash route for a capability (never an external URL or untrusted path). */
export function capabilitySettingsHref(kind: CapabilityKind, target = ''): string {
  switch (kind) {
    case 'local_browser':
      return '#/settings/apps/browser';
    case 'app':
      return KNOWN_APP_ROUTES.has(target) ? `#/settings/apps/${target}` : '#/settings/apps';
    case 'mcp':
      return '#/settings/tools/mcp';
    case 'skill':
      return '#/settings/tools/skills';
    case 'recommended':
      return '#/settings/apps';
  }
}

const SAFE_SETTINGS_HREF_RE = /^#\/settings\/(?:apps(?:\/[a-z0-9-]+)?|tools(?:\/[a-z0-9-]+)?)$/;

/** Validates that a stored `settingsHref` is an internal Settings hash link before rendering in the UI. */
export function isSafeSettingsHref(href: string | undefined): href is string {
  return typeof href === 'string' && SAFE_SETTINGS_HREF_RE.test(href);
}

/** Built-in search keywords (EN + zh-TW) so natural-language queries match the right capability. */
export const CAPABILITY_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  local_browser: [
    'local',
    'chrome',
    'chromium',
    'edge',
    'brave',
    'arc',
    'vivaldi',
    'browser',
    'personal',
    'session',
    'cookie',
    'cookies',
    'login',
    'signed-in',
    'cdp',
    'devtools',
    'mcp',
    '本機',
    '瀏覽器',
    '自己的瀏覽器',
    '個人瀏覽器',
    '登入',
  ],
  'app:browser': ['browser', 'web', 'page', 'builtin', 'built-in', 'isolated', '內建瀏覽器', '瀏覽器', '網頁'],
  'app:computer': ['computer', 'cua', 'desktop', 'gui', 'vm', 'sandbox', 'screen', '電腦', '桌面', '操作電腦'],
  'app:mail': ['mail', 'email', 'gmail', 'outlook', 'imap', 'smtp', 'inbox', '郵件', '信箱', '寄信'],
  'app:calendar': ['calendar', 'event', 'schedule', 'ical', 'ics', 'caldav', 'google calendar', 'outlook', '行事曆', '日曆', '行程'],
  'app:drive': ['drive', 'google drive', 'docs', 'gdocs', 'google docs', 'document', '雲端硬碟', '文件'],
  'app:obsidian': ['obsidian', 'vault', 'note', 'notes', 'markdown', '筆記', '筆記庫'],
  'app:github': ['github', 'gh', 'repo', 'repository', 'pr', 'pull request', 'issue', 'gist'],
  'app:teams': ['teams', 'microsoft teams', 'channel', 'chat', '團隊', '訊息'],
  'app:slack': ['slack', 'channel', 'message', 'workspace', '訊息'],
  'app:notion': ['notion', 'wiki', 'database', 'page', 'workspace', '筆記'],
  'app:heptabase': ['heptabase', 'whiteboard', 'card', 'cards', 'note', '卡片', '白板', '筆記'],
};

/**
 * Case-insensitive capability matcher supporting multi-word English and CJK queries.
 * An empty/blank query matches every item.
 */
export function matchesCapabilityQuery(
  item: { id: string; name: string; summary: string; keywords?: readonly string[] },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [item.id, item.name, item.summary, ...(item.keywords ?? [])].join(' ').toLowerCase();
  if (haystack.includes(q)) return true;
  // Handle natural-language sentences (including CJK phrases without spaces) containing a known keyword.
  if (item.keywords?.some((kw) => kw.length >= 2 && q.includes(kw.toLowerCase()))) return true;
  const tokens = q.split(/[\s,，、/;:：|()（）]+/).filter((tok) => tok.length >= 2);
  if (!tokens.length) return haystack.includes(q);
  return tokens.some((tok) => haystack.includes(tok));
}

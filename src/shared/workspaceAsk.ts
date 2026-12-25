import {
  OPEN_PROVIDERS,
  PROVIDERS,
  isOpenProvider,
  type PermissionLevel,
  type WorkspaceAskActionTarget,
  type WorkspaceAskProjectSection,
  type WorkspaceAskRouteKind,
} from './types';

/*
 * Pure invariants and verified internal-route allowlists for global Ask the Lead Member
 * (`POST /api/workspace/ask`). Mirrors `workspace_ask_route_allowed`, `workspace_ask_wakes_any`,
 * `workspace_ask_uses_host_files`, and `workspace_ask_permission` in `bend/features.bend`.
 */

export const WORKSPACE_ASK_PROJECT_SECTIONS: readonly WorkspaceAskProjectSection[] = [
  'pending',
  'threads',
  'board',
  'messages',
  'adjustments',
];

export const WORKSPACE_ASK_ACTION_TARGETS: readonly WorkspaceAskActionTarget[] = ['new', 'schedule', 'new-project', 'inbox', 'tour'];

/** Settings cards accepted as `kind: 'settings'` route targets (kept in sync with `src/web/route.ts`). */
export const WORKSPACE_ASK_SETTINGS_SECTIONS = [
  'members',
  'overview',
  'lead',
  ...PROVIDERS.filter((p) => !isOpenProvider(p)),
  ...OPEN_PROVIDERS,
  'custom-acp',
  'backends',
  'teams',
  'templates',
  'apps',
  'tools',
  'notifications',
  'home-screen',
  'appearance',
  'language',
  'theme',
  'advanced',
  'version',
  'cwd',
  'voice',
  'sandboxes',
  'limits',
  'handoffs',
  'sessions',
  'publish',
  'shares',
  'browsers',
  'labs',
] as const;

export const WORKSPACE_ASK_APPS_ITEMS = [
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

export const WORKSPACE_ASK_LIBRARY_ITEMS = ['mcp', 'skills', 'memory', 'jobs', 'ui', 'cost', 'hooks', 'checks'] as const;

const SETTINGS_SECTION_SET = new Set<string>(WORKSPACE_ASK_SETTINGS_SECTIONS);
const APPS_ITEM_SET = new Set<string>(WORKSPACE_ASK_APPS_ITEMS);
const LIBRARY_ITEM_SET = new Set<string>(WORKSPACE_ASK_LIBRARY_ITEMS);
const PROJECT_SECTION_SET = new Set<string>(WORKSPACE_ASK_PROJECT_SECTIONS);
const ACTION_TARGET_SET = new Set<string>(WORKSPACE_ASK_ACTION_TARGETS);

export function isValidWorkspaceProjectSection(value: string): value is WorkspaceAskProjectSection {
  return PROJECT_SECTION_SET.has(value);
}

export function isValidWorkspaceActionTarget(value: string): value is WorkspaceAskActionTarget {
  return ACTION_TARGET_SET.has(value);
}

/**
 * Accepts only known internal Settings targets: `<section>`, `apps/<item>`, or `tools/<item>`.
 * Rejects external URLs, path traversal, hashes, queries, and unknown sections.
 */
export function isValidWorkspaceSettingsTarget(target: string): boolean {
  const clean = target.trim();
  if (!clean || clean.includes('..') || clean.includes('://') || clean.includes('#') || clean.includes('?')) return false;
  if (SETTINGS_SECTION_SET.has(clean)) return true;
  const slash = clean.indexOf('/');
  if (slash < 0) return false;
  const prefix = clean.slice(0, slash);
  const item = clean.slice(slash + 1);
  if (!item || item.includes('/')) return false;
  if (prefix === 'apps') return APPS_ITEM_SET.has(item);
  if (prefix === 'tools') return LIBRARY_ITEM_SET.has(item);
  return false;
}

/**
 * Pure server gate (`workspace_ask_route_allowed` in `bend/features.bend`):
 * determines whether a suggested route from the lead member is allowed to be surfaced to the user.
 */
export function canRouteWorkspaceAsk(
  kind: WorkspaceAskRouteKind,
  opts: {
    targetExists: boolean;
    isProject: boolean;
    hasSchedule: boolean;
    validSettings: boolean;
    validAction: boolean;
  },
): boolean {
  switch (kind) {
    case 'chat':
      return opts.targetExists;
    case 'automation':
      return opts.targetExists && opts.hasSchedule;
    case 'project':
      return opts.targetExists && opts.isProject;
    case 'settings':
      return opts.validSettings;
    case 'action':
      return opts.validAction;
  }
}

/**
 * Pure side-effect invariant (`workspace_ask_wakes_any` in `bend/features.bend`):
 * asking the lead member across the workspace or clicking a suggested navigation route NEVER wakes
 * or starts any conversation, automation, or project task.
 */
export function workspaceAskWakesAny(_kind: WorkspaceAskRouteKind, _userClickedRoute: boolean): boolean {
  return false;
}

/**
 * Pure file-isolation invariant (`workspace_ask_uses_host_files` in `bend/features.bend`):
 * workspace-wide Ask-the-Lead runs strictly on the server-assembled, secret-redacted metadata snapshot
 * with zero host working directories or file-read tools attached.
 */
export function workspaceAskUsesHostFiles(): boolean {
  return false;
}

/** Pure permission invariant (`workspace_ask_permission` in `bend/features.bend`): always read-only. */
export function workspaceAskPermission(): PermissionLevel {
  return 'read-only';
}

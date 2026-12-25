import {
  OPEN_PROVIDERS,
  PROVIDERS,
  isOpenProvider,
  type Permission,
  type WorkspaceAskActionTarget,
  type WorkspaceAskProjectSection,
  type WorkspaceAskRouteKind,
} from './types';

/*
 * Pure invariants and verified internal-route allowlists for global Ask the Lead Member
 * (`POST /api/workspace/ask`). Mirrors `workspace_ask_route_allowed`, `normalize_workspace_route_kind`,
 * `workspace_ask_route_effect`, `workspace_route_effect_wakes`, and `workspace_ask_run_policy`
 * in `bend/features.bend`.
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
  'tts',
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
 * Normalizes a scheduled conversation tagged as `'chat'` into `'automation'` so the UI badge and
 * destination classification remain accurate (`normalize_workspace_route_kind` in `bend/features.bend`).
 */
export function normalizeWorkspaceRouteKind(kind: WorkspaceAskRouteKind, hasSchedule: boolean): WorkspaceAskRouteKind {
  return kind === 'chat' && hasSchedule ? 'automation' : kind;
}

export type WorkspaceRouteEffect = 'gone' | 'navigate' | 'open-modal';

/**
 * Pure client route-resolution decision (`workspace_ask_route_effect` in `bend/features.bend`):
 * maps a validated route kind + live target availability + modal-action flag to the exact UI effect.
 */
export function workspaceAskRouteEffect(kind: WorkspaceAskRouteKind, allowed: boolean, isModalAction: boolean): WorkspaceRouteEffect {
  if (!allowed) return 'gone';
  if (kind === 'action' && isModalAction) return 'open-modal';
  return 'navigate';
}

/**
 * Pure wake-safety projection (`workspace_route_effect_wakes` in `bend/features.bend`):
 * every possible route effect is strictly read-only UI navigation/modal display and never wakes any chat/task.
 */
export function workspaceRouteEffectWakes(effect: WorkspaceRouteEffect): boolean {
  switch (effect) {
    case 'gone':
    case 'navigate':
    case 'open-modal':
      return false;
  }
}

export interface WorkspaceAskRunPolicy {
  permission: Permission;
  attachesHostFiles: boolean;
  freshState: boolean;
  dataOnly: boolean;
  toolless: boolean;
}

/**
 * Pure draft-runner isolation policy (`workspace_ask_run_policy` in `bend/features.bend`):
 * for global workspace Q&A (`isWorkspaceAsk: true`), host folders and project groups are always
 * stripped regardless of caller inputs, permission is always `read-only`, `freshState` and `dataOnly`
 * are always `true`, and `toolless` is enabled whenever the lead CLI supports toolless sub-model runs.
 */
export function workspaceAskRunPolicy(req: {
  isWorkspaceAsk: boolean;
  hasCwds: boolean;
  hasProject: boolean;
  isSubModelCli: boolean;
}): WorkspaceAskRunPolicy {
  if (req.isWorkspaceAsk) {
    return {
      permission: 'read-only',
      attachesHostFiles: false,
      freshState: true,
      dataOnly: true,
      toolless: req.isSubModelCli,
    };
  }
  return {
    permission: 'read-only',
    attachesHostFiles: req.hasCwds || req.hasProject,
    freshState: true,
    dataOnly: false,
    toolless: false,
  };
}

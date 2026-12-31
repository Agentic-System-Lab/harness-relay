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
  'plan',
  'cwd',
  'voice',
  'tts',
  'sandboxes',
  'limits',
  'handoffs',
  'channels',
  'sessions',
  'remote-preview',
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

export const WORKSPACE_ASK_LIBRARY_ITEMS = ['mcp', 'skills', 'memory', 'jobs', 'ui', 'cost', 'guard', 'hooks', 'checks'] as const;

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

export type WorkspaceAskDraftTarget = 'new' | 'new-project' | 'schedule';

/**
 * Pure gate (`coaching_handoff_draft_allowed` in `bend/coaching.bend`):
 * pre-filled creation drafts are ONLY permitted on `'action'` routes targeting a creation form
 * (`'new'`, `'new-project'`, or `'schedule'`), never on existing chats/projects/settings/modals.
 */
export function workspaceAskDraftAllowed(kind: WorkspaceAskRouteKind, target: string): target is WorkspaceAskDraftTarget {
  return kind === 'action' && (target === 'new' || target === 'new-project' || target === 'schedule');
}

/**
 * Pure gate (`coaching_handoff_project_name_allowed` in `bend/coaching.bend`):
 * `draft.projectName` is ONLY permitted on `'action'` routes targeting `'new-project'`.
 */
export function workspaceAskProjectNameAllowed(kind: WorkspaceAskRouteKind, target: string): boolean {
  return kind === 'action' && target === 'new-project';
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
  attachesUserUploads: boolean;
  freshState: boolean;
  dataOnly: boolean;
  toolless: boolean;
}

/**
 * Pure draft-runner isolation policy (`workspace_ask_run_policy` in `bend/features.bend`):
 * for global workspace Q&A (`isWorkspaceAsk: true`), host folders and project groups are always
 * stripped regardless of caller inputs, permission is always `read-only`, `freshState` and `dataOnly`
 * are always `true`, isolated user uploads are mounted read-only iff `hasAttachments` is true, and
 * `toolless` is enabled on sub-model CLIs only when there are no attached files/folders to inspect.
 */
export function workspaceAskRunPolicy(req: {
  isWorkspaceAsk: boolean;
  hasCwds: boolean;
  hasProject: boolean;
  isSubModelCli: boolean;
  hasAttachments?: boolean;
}): WorkspaceAskRunPolicy {
  const hasAttachments = Boolean(req.hasAttachments);
  if (req.isWorkspaceAsk) {
    return {
      permission: 'read-only',
      attachesHostFiles: false,
      attachesUserUploads: hasAttachments,
      freshState: true,
      dataOnly: true,
      toolless: req.isSubModelCli && !hasAttachments,
    };
  }
  return {
    permission: 'read-only',
    attachesHostFiles: req.hasCwds || req.hasProject,
    attachesUserUploads: false,
    freshState: true,
    dataOnly: false,
    toolless: false,
  };
}

/**
 * Pure content gate (`workspace_ask_has_content` in `bend/features.bend`):
 * a global Ask-the-Lead question (or edit) is non-empty when it has text OR attached files/folders.
 */
export function workspaceAskHasContent(hasText: boolean, hasAttachments: boolean): boolean {
  return hasText || hasAttachments;
}

/**
 * Pure sandbox-exemption gate (`workspace_ask_uploads_allowed` in `bend/features.bend`):
 * ONLY a global Ask-the-Lead run that actually has user uploads may read `workspaceAskAttachmentsRoot()`.
 * Every other run (chats, side follow-ups, other drafts, and attachment-free workspace asks) keeps it denied.
 */
export function workspaceAskUploadsAllowed(isWorkspaceAsk: boolean, hasAttachments: boolean): boolean {
  return isWorkspaceAsk && hasAttachments;
}

/**
 * Pure gate (`workspace_ask_can_send` in `bend/features.bend`):
 * a new background global Ask-the-Lead turn may start ONLY when no answer is currently streaming,
 * the lead member is not paused, and the server is not shutting down.
 */
export function workspaceAskCanSend(isStreaming: boolean, leadPaused: boolean, closing: boolean): boolean {
  return !isStreaming && !leadPaused && !closing;
}

/**
 * Pure commit gate (`workspace_ask_commit_allowed` in `bend/features.bend`):
 * a background global Ask-the-Lead run may commit its answer/error and emit notifications ONLY when
 * it is still the active run, the server is not shutting down, and the target agent message is still streaming.
 */
export function workspaceAskCommitAllowed(isCurrentRun: boolean, notClosing: boolean, msgStillStreaming: boolean): boolean {
  return isCurrentRun && notClosing && msgStillStreaming;
}

/** Visual indicator status for the global "Ask lead" trigger button in the sidebar and collapsed toolbar. */
export type WorkspaceAskButtonStatus = 'idle' | 'running' | 'unread' | 'error';

/**
 * Pure button status projection (`workspace_ask_button_status` in `bend/features.bend`):
 * - `'running'` while the lead member is actively answering in the background;
 * - `'error'` when the newest unread background outcome failed;
 * - `'unread'` when the lead member finished answering while the panel was closed or unfocused;
 * - `'idle'` otherwise.
 */
export function workspaceAskButtonStatus(
  running: boolean,
  latestUnreadKind?: 'workspaceAsk' | 'workspaceAskError',
): WorkspaceAskButtonStatus {
  if (running) return 'running';
  if (latestUnreadKind === 'workspaceAskError') return 'error';
  if (latestUnreadKind === 'workspaceAsk') return 'unread';
  return 'idle';
}

/** Category top-level headings in Settings (not individual feature cards, except `apps`, `notifications`, `appearance` which also own cards). */
const GUIDE_CATEGORY_ONLY_SECTIONS = new Set<string>(['members', 'teams', 'advanced']);
const PROVIDER_SET = new Set<string>(PROVIDERS);

/** Non-provider Settings cards that `HARNESS_RELAY_GUIDE` must document so Ask the Lead Member never misses a feature. */
export const WORKSPACE_ASK_GUIDE_SETTINGS_CARDS: readonly string[] = WORKSPACE_ASK_SETTINGS_SECTIONS.filter(
  (s) => !GUIDE_CATEGORY_ONLY_SECTIONS.has(s) && !PROVIDER_SET.has(s),
);

export interface WorkspaceAskGuideAudit {
  complete: boolean;
  missingCards: string[];
  missingApps: string[];
  missingLibrary: string[];
  missingActions: string[];
  missingProjectSections: string[];
  invalidRefs: string[];
}

/**
 * Pure completeness gate (`workspace_ask_guide_complete` in `bend/features.bend`):
 * the built-in Ask-the-Lead feature guide is complete iff every Settings card, Common app,
 * Tool library item, action target, and project section is documented AND every route target
 * referenced in the guide passes live allowlist validation.
 */
export function workspaceAskGuideComplete(input: {
  cardsOk: boolean;
  appsOk: boolean;
  libraryOk: boolean;
  actionsOk: boolean;
  sectionsOk: boolean;
  refsValid: boolean;
}): boolean {
  return input.cardsOk && input.appsOk && input.libraryOk && input.actionsOk && input.sectionsOk && input.refsValid;
}

/**
 * Audits `HARNESS_RELAY_GUIDE` against the live Ask-the-Lead route allowlists so newly added
 * Settings cards, Common apps, Tool library items, actions, or project sections cannot silently
 * fall out of sync, and no typo/dead route can sneak into the guide prompt.
 */
export function auditWorkspaceAskGuide(guide: string): WorkspaceAskGuideAudit {
  const seenSettings = new Set<string>();
  const seenApps = new Set<string>();
  const seenLibrary = new Set<string>();
  const seenActions = new Set<string>();
  const seenProjectSections = new Set<string>();
  const invalidRefs = new Set<string>();

  // 1. Extract every `settings: "a", "b"` or `settings: "a" or "b"` list in the guide.
  for (const m of guide.matchAll(/\bsettings:\s*("[^"]+"(?:\s*(?:,|\bor\b)\s*"[^"]+")*)/g)) {
    for (const q of m[1]!.matchAll(/"([^"]+)"/g)) {
      const target = q[1]!;
      if (isValidWorkspaceSettingsTarget(target)) {
        seenSettings.add(target);
        if (target.startsWith('apps/')) seenApps.add(target.slice('apps/'.length));
        else if (target.startsWith('tools/')) seenLibrary.add(target.slice('tools/'.length));
      } else {
        invalidRefs.add(`settings:${target}`);
      }
    }
  }

  // 2. Extract every standalone `"apps/..."` and `"tools/..."` reference in the guide.
  for (const m of guide.matchAll(/"((?:apps|tools)\/[^"]+)"/g)) {
    const target = m[1]!;
    if (isValidWorkspaceSettingsTarget(target)) {
      if (target.startsWith('apps/')) seenApps.add(target.slice('apps/'.length));
      else if (target.startsWith('tools/')) seenLibrary.add(target.slice('tools/'.length));
    } else {
      invalidRefs.add(`settings:${target}`);
    }
  }

  // 3. Extract every `action: "a"` / `action: "a", "b"` / `action: "a" or "b"` reference.
  for (const m of guide.matchAll(/\baction:\s*("[^"]+"(?:\s*(?:,|\bor\b)\s*"[^"]+")*)/g)) {
    for (const q of m[1]!.matchAll(/"([^"]+)"/g)) {
      const target = q[1]!;
      if (isValidWorkspaceActionTarget(target)) seenActions.add(target);
      else invalidRefs.add(`action:${target}`);
    }
  }

  // 4. Extract every quoted section name from `Project sections: ...` clauses.
  for (const m of guide.matchAll(/\bProject sections:\s*([^\n.]+)/g)) {
    for (const q of m[1]!.matchAll(/"([^"]+)"/g)) {
      const sec = q[1]!;
      if (isValidWorkspaceProjectSection(sec)) seenProjectSections.add(sec);
      else invalidRefs.add(`project-section:${sec}`);
    }
  }

  const missingCards = WORKSPACE_ASK_GUIDE_SETTINGS_CARDS.filter((card) => !seenSettings.has(card));
  const missingApps = WORKSPACE_ASK_APPS_ITEMS.filter((item) => !seenApps.has(item));
  const missingLibrary = WORKSPACE_ASK_LIBRARY_ITEMS.filter((item) => !seenLibrary.has(item));
  const missingActions = WORKSPACE_ASK_ACTION_TARGETS.filter((act) => !seenActions.has(act));
  const missingProjectSections = WORKSPACE_ASK_PROJECT_SECTIONS.filter((sec) => !seenProjectSections.has(sec));
  const invalidRefList = [...invalidRefs];

  const complete = workspaceAskGuideComplete({
    cardsOk: missingCards.length === 0,
    appsOk: missingApps.length === 0,
    libraryOk: missingLibrary.length === 0,
    actionsOk: missingActions.length === 0,
    sectionsOk: missingProjectSections.length === 0,
    refsValid: invalidRefList.length === 0,
  });

  return {
    complete,
    missingCards,
    missingApps,
    missingLibrary,
    missingActions,
    missingProjectSections,
    invalidRefs: invalidRefList,
  };
}

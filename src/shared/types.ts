// Types shared by the server and the web client.

export type BuiltinProvider = 'claude' | 'codex' | 'grok' | 'antigravity' | 'copilot' | 'muse' | OpenProvider;

/** A user-connected custom ACP-compatible harness (`acp:<slug>`). */
export type CustomAcpProvider = `acp:${string}`;

export type Provider = BuiltinProvider | CustomAcpProvider;

/**
 * The open-source coding agents ("open agents"): they use the model backends set up in Settings
 * (OpenAI, Anthropic, xAI API keys, or the user's own OpenAI-compatible endpoints), never a sign-in
 * of their own (see docs/open-agents.md).
 */
export type OpenProvider = 'opencode' | 'goose' | 'cline' | 'openhands' | 'pi';
export const OPEN_PROVIDERS: OpenProvider[] = ['opencode', 'goose', 'cline', 'openhands', 'pi'];

export const PROVIDERS: BuiltinProvider[] = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'muse', ...OPEN_PROVIDERS];

/** Mascot species key for member character avatars: each built-in CLI has its own, custom ACP harnesses share `'acp'`. */
export type AvatarSpecies = BuiltinProvider | 'acp';

/** Role-matched fitted costume worn by a member character (`src/shared/avatar.ts`). */
export type AvatarOutfit = 'default' | 'architect' | 'builder' | 'reviewer' | 'security' | 'designer' | 'researcher' | 'writer' | 'lead';

/** Subtle CSS idle animation paired with a member character's outfit in the profile modal. */
export type AvatarAnimation = 'bob' | 'float' | 'work' | 'inspect' | 'guard' | 'sparkle';

/** Valid slug for a user-added custom ACP harness (lowercase ASCII letters, digits, hyphens; 2–40 chars). */
export const CUSTOM_ACP_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const CUSTOM_ACP_LIMITS = {
  maxHarnesses: 20,
  maxNameLength: 60,
  maxBinLength: 512,
  maxArgs: 32,
  maxArgLength: 256,
} as const;

export function isBuiltinProvider(p: string): p is BuiltinProvider {
  return (PROVIDERS as readonly string[]).includes(p);
}

export function isCustomAcpProvider(p: string): p is CustomAcpProvider {
  return p.startsWith('acp:') && CUSTOM_ACP_ID_RE.test(p.slice(4));
}

export function customAcpSlug(p: CustomAcpProvider): string {
  return p.slice(4);
}

export function customAcpProvider(id: string): CustomAcpProvider {
  return `acp:${id}`;
}

export function isOpenProvider(p: Provider): p is OpenProvider {
  return (OPEN_PROVIDERS as readonly string[]).includes(p);
}

/**
 * The CLIs with a sign-in of their own that can also run on one of the user's own endpoints of
 * Settings → Members → Model connections (Claude Code, Codex, Grok, Copilot): a member's model `<endpoint id>/<model>`.
 * Cursor, Antigravity and Muse Code have a sign-in too, but their models run only through their own
 * services (Muse Code's needs the Meta API's own model catalog, `/muse-code/models`, which an
 * OpenAI-compatible server does not serve).
 */
export type EndpointCli = 'claude' | 'codex' | 'grok' | 'copilot';

export function isEndpointCli(p: Provider): p is EndpointCli {
  return p === 'claude' || p === 'codex' || p === 'grok' || p === 'copilot';
}

/**
 * How each of them talks to the user's own endpoint, and the efforts it may send there:
 * - `path`: the API it calls under the endpoint's base URL, which the server must also serve (vLLM,
 *   Ollama, LM Studio and llama.cpp serve all three);
 * - `efforts`: the reasoning efforts its models on an endpoint offer, the levels every such server
 *   takes; Grok takes none for a model it does not know; Copilot sends the one given as
 *   `reasoning_effort` (`--reasoning-effort`);
 * - `fallbackEffort`: what runs instead of another effort, one the member, Settings or the CLI's own
 *   config would give (Codex, whose config cannot be told to send none); without it, none is sent.
 */
export const ENDPOINT_CLI: Record<EndpointCli, { path: string; efforts: string[]; fallbackEffort?: string }> = {
  claude: { path: '/v1/messages', efforts: ['low', 'medium', 'high'] },
  codex: { path: '/v1/responses', efforts: ['none', 'low', 'medium', 'high'], fallbackEffort: 'medium' },
  grok: { path: '/v1/chat/completions', efforts: [] },
  copilot: { path: '/v1/chat/completions', efforts: ['low', 'medium', 'high'] },
};

/**
 * The effort a run of Claude Code, Codex, Grok or Copilot on an endpoint sends: the one given when its
 * endpoint models offer it, else the CLI's `fallbackEffort` when one was given, else none.
 */
export function endpointEffort(p: EndpointCli, effort: string | undefined): string | undefined {
  const e = effort?.trim();
  if (!e) return undefined;
  return ENDPOINT_CLI[p].efforts.includes(e) ? e : ENDPOINT_CLI[p].fallbackEffort;
}

/**
 * Reasoning efforts each open agent's models on a custom endpoint offer (`discoverOpenModels()`):
 * - OpenCode & Goose: none (OpenCode has no variants for endpoints; Goose's custom endpoints offer only `off`).
 * - Cline & OpenHands: up to `high` (OpenAI-compatible servers do not accept `xhigh`).
 * - Pi: `off` through `high` (`piModelsJson()` writes custom models without a `thinkingLevelMap`, so Pi's
 *   `get_available_thinking_levels` returns `['off', 'minimal', 'low', 'medium', 'high']` and rejects `xhigh`/`max`).
 */
export const OPEN_ENDPOINT_EFFORTS: Record<OpenProvider, readonly string[]> = {
  opencode: [],
  goose: [],
  cline: ['none', 'low', 'medium', 'high'],
  openhands: ['none', 'low', 'medium', 'high'],
  pi: ['off', 'minimal', 'low', 'medium', 'high'],
};

/**
 * CLIs that run on the user's own endpoints but do not apply an endpoint model's context window
 * (Cline does not compact over ACP; docs/open-agents.md, "Context windows"). Used by the UI to warn
 * when picking an endpoint model for one of them.
 */
export const ENDPOINT_CONTEXT_IGNORED: readonly Provider[] = ['cline'];

export function endpointContextIgnored(p: Provider): boolean {
  return ENDPOINT_CONTEXT_IGNORED.includes(p);
}

/** The error `code` (with a 404) for a working directory that does not exist; resend with `createCwd: true` to create it. */
export const CWD_MISSING = 'cwd-missing';

/** Git needed by a user action is missing on the Harness Relay host. */
export const GIT_MISSING = 'git-missing';

/**
 * The error `code` (with a 409) of a start the user's Stop holds back: Harness Relay's own, which waits for them; or an
 * act of theirs they pressed Stop after while it was on its way, which they do again (never sent again by itself).
 */
export const STOP_HELD = 'stop-held';

/** The error `code` (with a 409) of a start stopped because a conversation, project, or automation budget limit was reached. */
export const BUDGET_EXCEEDED = 'budget-exceeded';
export type GitRequirement = 'git' | 'gitBash';

export type AppDependency = 'github' | 'browser' | 'cua';

export interface AppDependencyView {
  available: boolean;
  /** Harness Relay's own copy is older than the version it installs now: installing updates it (Cua's Update). */
  outdated?: boolean;
  canInstall: boolean;
  command?: string;
  job?: CliInstallJobView;
}

export interface PreviewDockerView extends AppDependencyView {
  state: 'missing' | 'unavailable' | 'ready';
  detail?: string;
  help?: 'linux-access';
}

export interface GitInstallView {
  available: boolean;
  method?: 'apple' | 'winget' | 'linux';
  command?: string;
  job?: CliInstallJobView;
}

/**
 * The error `code` (with a 502) of the share routes when the GitHub CLI cannot be used: not installed
 * (`GH_MISSING`) or not signed in (`GH_SIGNED_OUT`). The UI then says what to do about it.
 */
export const GH_MISSING = 'gh-missing';
export const GH_SIGNED_OUT = 'gh-signed-out';

/** The oldest GitHub CLI that shares work with: `gh gist delete --yes` came in 2.66.0. */
export const GH_MIN_VERSION = '2.66.0';

/** The built-in proprietary / cloud AI members (each backed by a model company). */
export type CloudProvider = Exclude<BuiltinProvider, OpenProvider>;
export const CLOUD_PROVIDERS: readonly CloudProvider[] = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'muse'];

export function isCloudProvider(p: Provider): p is CloudProvider {
  return (CLOUD_PROVIDERS as readonly string[]).includes(p);
}

/** Backing company name prepended before each cloud AI member's name across the UI. */
export const PROVIDER_COMPANY: Record<CloudProvider, string> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  grok: 'xAI',
  antigravity: 'Google',
  copilot: 'GitHub',
  muse: 'Meta',
};

export const PROVIDER_LABEL: Record<BuiltinProvider, string> = {
  claude: 'Anthropic Claude Code',
  codex: 'OpenAI Codex',
  grok: 'xAI Grok',
  antigravity: 'Google Antigravity',
  copilot: 'GitHub Copilot',
  muse: 'Meta Muse Code',
  opencode: 'OpenCode',
  goose: 'Goose',
  cline: 'Cline',
  openhands: 'OpenHands',
  pi: 'Pi',
};

/** Short chat @mention handle for a default or newly added member on each built-in CLI (never includes the company prefix). */
export const PROVIDER_SHORT_NAME: Record<BuiltinProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
  copilot: 'Copilot',
  muse: 'Muse',
  opencode: 'OpenCode',
  goose: 'Goose',
  cline: 'Cline',
  openhands: 'OpenHands',
  pi: 'Pi',
};

/** Display name for any provider: built-in CLI label (cloud AI members prefixed with their company name), or the custom ACP harness's saved name (falling back to its slug). */
export function providerLabel(p: Provider, custom?: readonly { id: string; name: string }[] | readonly ProviderStatus[]): string {
  if (isBuiltinProvider(p)) return PROVIDER_LABEL[p];
  if (isCustomAcpProvider(p)) {
    const slug = customAcpSlug(p);
    if (custom) {
      for (const item of custom) {
        if ('provider' in item && item.provider === p && item.customAcp?.name) return item.customAcp.name;
        if ('id' in item && item.id === slug) return item.name;
      }
    }
    return slug;
  }
  return p;
}

/** Short @mention handle for a provider: built-in short name (without company prefix), or the first word of a custom ACP harness's label. */
export function providerShortName(p: Provider, custom?: readonly { id: string; name: string }[] | readonly ProviderStatus[]): string {
  if (isBuiltinProvider(p)) return PROVIDER_SHORT_NAME[p];
  return providerLabel(p, custom).split(' ')[0]!;
}

/**
 * Whether `providerLabel(p)` carries a cloud company prefix (`Anthropic `, `OpenAI `, etc.).
 * Mirrors `provider_has_company_prefix` in `bend/features.bend`.
 */
export function providerHasCompanyPrefix(p: Provider): boolean {
  return isCloudProvider(p) && PROVIDER_LABEL[p].startsWith(`${PROVIDER_COMPANY[p]} `);
}

/** UI languages. The server localizes its messages from the `X-Relay-Lang` request header. */
export type Lang = 'zh-TW' | 'en';
export const LANGS: Lang[] = ['zh-TW', 'en'];

/**
 * How a user message is routed through the team.
 * - roundtable: agents speak one after another, each seeing what earlier speakers said.
 * - parallel:   agents answer simultaneously each round; later rounds see earlier answers.
 * - relay:      one agent at a time; an agent hands off by @mentioning a teammate.
 */
export type Mode = 'roundtable' | 'parallel' | 'relay';

/** File-system permission granted to every agent in a conversation. */
export type Permission = 'read-only' | 'edit' | 'full';

/** The permissions from least to most: a session that last ran below this turn's permission is not resumed. */
export const PERMISSION_ORDER: readonly Permission[] = ['read-only', 'edit', 'full'];

/** Whether `a` is a higher permission than `b`. */
export function permissionAbove(a: Permission, b: Permission): boolean {
  return PERMISSION_ORDER.indexOf(a) > PERMISSION_ORDER.indexOf(b);
}

/**
 * The effective file-system permission for a member's turn: the stricter (lower) of the
 * conversation's permission and the member's own optional permission under
 * `read-only < edit < full`. A member can NEVER exceed the conversation's permission.
 * Mirrors `effective_member_permission` in `bend/permissions.bend`.
 */
export function effectiveMemberPermission(convPermission: Permission, memberPermission?: Permission): Permission {
  if (!memberPermission) return convPermission;
  const convIdx = PERMISSION_ORDER.indexOf(convPermission);
  const memIdx = PERMISSION_ORDER.indexOf(memberPermission);
  if (convIdx < 0 || memIdx < 0) return 'read-only';
  return PERMISSION_ORDER[Math.min(convIdx, memIdx)]!;
}

/**
 * Effective file-system permission for a turn once unattended status and turn-level forced read-only
 * are applied:
 * - When `forcedReadOnly` is true (e.g., silent read-only drafts/passes even on a `'full'` conversation
 *   whose per-member caps were cleared on switch to `'full'`), ALWAYS enforces `'read-only'`.
 * - An unattended/autonomous run NEVER runs with unsandboxed `'full'` access; `'full'` is capped to
 *   `'edit'` (or `'read-only'` when edit mode is refused in the conversation's folder).
 * Mirrors `unattended_turn_permission` in `bend/permissions.bend`.
 */
export function effectiveTurnPermission(
  memberPermission: Permission,
  unattended: boolean,
  editAllowed = true,
  forcedReadOnly = false,
): Permission {
  if (forcedReadOnly) return 'read-only';
  if (!unattended || memberPermission !== 'full') return memberPermission;
  return editAllowed ? 'edit' : 'read-only';
}

/**
 * Whether a run counts as autonomous for rolling-24h budget safety-net enforcement and autonomous spend
 * attribution (`messages.autonomous`): TRUE for schedules (`unattended`), approval-refusing background
 * runs (`refuseApprovals`, e.g. `autoExplore` and unattended job wakes), automatic check fixes (`autoFix`),
 * background job wakes (`watchedJobWake` or unattended), and teammate `!byUser` cross-thread project wakes
 * (`projectWake`).
 * Mirrors `is_autonomous_budget_run` in `bend/permissions.bend`.
 */
export function isAutonomousBudgetRun(run: {
  autonomous?: boolean;
  unattended?: string | boolean;
  refuseApprovals?: boolean;
  autoFix?: number | boolean;
  projectWake?: boolean;
  watchedJobWake?: boolean;
  externalBot?: boolean;
}): boolean {
  return Boolean(
    run.autonomous || run.unattended || run.refuseApprovals || run.autoFix || run.projectWake || run.watchedJobWake || run.externalBot,
  );
}

/**
 * Whether a run is enforced as unattended (clamping `'full'` to `'edit'`/`'read-only'`, disabling
 * Approve-for-me, ignoring `conv.allowRules`, sandboxing hooks/checks, gating gateway `act` and browser
 * hosts, blocking handoff cards as automation, and stamping unattended provenance on outgoing project messages):
 * - ALWAYS TRUE for schedules (`unattended`), approval-refusing background runs (`refuseApprovals`,
 *   including `autoExplore` and unattended jobs), and any unclassified autonomous run (`autonomous`
 *   without an attended-continuation marker).
 * - FALSE for interactive continuations with no `unattended` or `refuseApprovals` provenance:
 *   - interactive teammate cross-thread project wakes (`projectWake`, already privilege-gated by
 *     `wakePermissionCeiling`),
 *   - user-watched background job wakes (`watchedJobWake`, jobs started during an attended turn),
 *   - interactive team-check automatic fixes (`autoFix`, only scheduled from attended runs), and
 *   - authenticated external-bot tasks (`externalBot`, clamped to the user's configured `maxPermission`
 *     ceiling by `clampExternalBotPermission` / `externalBotSendPermissionAllowed` and live ceiling checks,
 *     so Approve-for-me and human-granted sandboxed `conv.allowRules` work without manual-ask spam).
 *   All four remain budget-bounded by `isAutonomousBudgetRun()` and their own caps.
 * Mirrors `is_unattended_run` in `bend/permissions.bend`.
 */
export function isUnattendedRun(run: {
  autonomous?: boolean;
  unattended?: string | boolean;
  refuseApprovals?: boolean;
  autoFix?: number | boolean;
  projectWake?: boolean;
  watchedJobWake?: boolean;
  externalBot?: boolean;
}): boolean {
  if (run.unattended || run.refuseApprovals) return true;
  if (run.projectWake || run.watchedJobWake || run.autoFix || run.externalBot) return false;
  return Boolean(run.autonomous);
}

/**
 * Whether a user-approved project plan/adjustment opening (`openPlannedChat()`) must run unattended:
 * - FALSE whenever started explicitly by the user (`byUser === true`, e.g. Start now).
 * - Otherwise TRUE whenever any upstream dependency settled via an unattended run (`anyDepUnattended === true`),
 *   persisted durably on `task_openings` across multi-dependency fan-in and server restarts.
 * Mirrors `project_opening_unattended` in `bend/projects.bend`.
 */
export function projectOpeningUnattended(byUser: boolean, anyDepUnattended: boolean): boolean {
  return !byUser && anyDepUnattended;
}

/**
 * Whether conversation-wide `conv.allowRules` ("always allow in this conversation") may auto-approve
 * a request during a turn.
 * - NEVER applies during unattended turns (`unattended === true`), so pre-existing
 *   interactive always-allow rules cannot silently bypass unattended refusal or human-in-the-loop ask.
 * - NEVER applies during a turn with `forcedReadOnly === true`, so conversation-wide edit/full allow
 *   rules cannot bypass a turn-level forced read-only pass (even after member caps were cleared).
 * - NEVER applies to commands running outside the sandbox (`outsideSandbox === true`), so an earlier
 *   in-sandbox rule (e.g. `python3`) can never silently auto-approve a sandbox escape.
 * - Otherwise follows `memberInheritsConvAllowRules()` (capped members never inherit conv rules).
 * Mirrors `allow_rule_applies` in `bend/permissions.bend`.
 */
export function allowRuleApplies(
  convPermission: Permission,
  memberPermission: Permission | undefined,
  unattended: boolean,
  forcedReadOnly = false,
  outsideSandbox = false,
): boolean {
  if (unattended || forcedReadOnly || outsideSandbox) return false;
  return memberInheritsConvAllowRules(convPermission, memberPermission);
}

/**
 * Whether resolving an approval request may persist a conversation-wide `conv.allowRules` entry.
 * Mirrors `may_add_allow_rule` in `bend/permissions.bend`: auto-reviewed, lead-flagged, opaque,
 * non-inheriting, and outside-sandbox requests NEVER persist conversation-wide allow rules.
 */
export function mayAddAllowRule(opts: {
  userClickedAlways: boolean;
  wasAutoReviewed: boolean;
  wasFlagged: boolean;
  isOpaque: boolean;
  outsideSandbox: boolean;
  inheritsConvRules: boolean;
}): boolean {
  return (
    opts.userClickedAlways && !opts.wasAutoReviewed && !opts.wasFlagged && !opts.isOpaque && !opts.outsideSandbox && opts.inheritsConvRules
  );
}

/**
 * Whether the user may request an on-demand plain-language explanation from the read-only lead member
 * for a pending approval card. Mirrors `may_explain_approval` in `bend/permissions.bend`.
 */
export function mayExplainApproval(opts: { isPending: boolean; unattended: boolean; hasDetails: boolean }): boolean {
  return opts.isPending && !opts.unattended && opts.hasDetails;
}

/**
 * Whether a sandbox-blocked folder may be offered and granted as an additional protected working
 * directory (`extraCwds`) instead of running a command outside the sandbox.
 * Mirrors `may_grant_blocked_folder` in `bend/permissions.bend`.
 */
export function mayGrantBlockedFolder(opts: {
  outsideSandbox: boolean;
  effectivePermission: Permission;
  unattended: boolean;
  forcedReadOnly: boolean;
  isProjectFolder: boolean;
  folderSafe: boolean;
  underLimit: boolean;
}): boolean {
  return (
    opts.outsideSandbox &&
    opts.effectivePermission === 'edit' &&
    !opts.unattended &&
    !opts.forcedReadOnly &&
    !opts.isProjectFolder &&
    opts.folderSafe &&
    opts.underLimit
  );
}

/**
 * Effective approval policy for a member's turn: `"auto"` ("Approve for me") only applies when
 * the member's effective permission is `'edit'`; otherwise it degrades via `approvalsOf()`.
 */
export function effectiveMemberApprovals(
  convPermission: Permission,
  convApprovals: Approvals | undefined,
  memberPermission?: Permission,
): Approvals | undefined {
  const eff = effectiveMemberPermission(convPermission, memberPermission);
  return approvalsOf(convApprovals, eff).approvals;
}

/**
 * Whether a member may inherit conversation-wide `conv.allowRules` (and persist new conversation-wide
 * "always allow" rules). False whenever the member is capped stricter than the conversation, so a
 * higher-tier conversation allow rule can never bypass a read-only or lower-privilege member's cap.
 * Mirrors `member_inherits_conv_allow_rules` in `bend/permissions.bend`.
 */
export function memberInheritsConvAllowRules(convPermission: Permission, memberPermission?: Permission): boolean {
  return effectiveMemberPermission(convPermission, memberPermission) === convPermission;
}

/**
 * Normalize an optional per-member permission proposed or carried into a conversation whose file
 * permission is `convPermission`: clamps through `effectiveMemberPermission()` so a member can never
 * exceed the conversation's permission, and returns `undefined` (inherit conversation permission) when
 * the clamped permission equals `convPermission`.
 * Mirrors `normalize_planned_member_permission` in `bend/permissions.bend`.
 */
export function normalizePlannedMemberPermission(convPermission: Permission, proposed?: Permission): Permission | undefined {
  if (!proposed) return undefined;
  const eff = effectiveMemberPermission(convPermission, proposed);
  return eff === convPermission ? undefined : eff;
}

/**
 * Normalize an optional per-member permission for an Auto Team design (`decidePlan`, `templateDecision`):
 * when the conversation runs with `full` access, all auto-planned members inherit `full` (no automatic
 * stricter caps that would trigger repeated approval prompts); the user may still manually cap a single
 * member afterward. Below `full`, delegates to `normalizePlannedMemberPermission()`.
 * Mirrors `normalize_auto_team_member_permission` in `bend/permissions.bend`.
 */
export function normalizeAutoTeamMemberPermission(convPermission: Permission, proposed?: Permission): Permission | undefined {
  if (convPermission === 'full') return undefined;
  return normalizePlannedMemberPermission(convPermission, proposed);
}

/**
 * Resolve a member's stored permission cap when the conversation's file permission changes from
 * `prevConvPermission` to `nextConvPermission`: transitioning into `full` clears existing member caps
 * so every member becomes `full` (the user can still manually cap a specific member afterward); all
 * other transitions leave the stored cap intact.
 * Mirrors `member_permission_on_conv_change` in `bend/permissions.bend`.
 */
export function memberPermissionOnConvChange(
  prevConvPermission: Permission,
  nextConvPermission: Permission,
  memberPermission?: Permission,
): Permission | undefined {
  if (nextConvPermission === 'full' && prevConvPermission !== 'full') return undefined;
  return memberPermission;
}

/** Apply `memberPermissionOnConvChange()` across a team's agents when the conversation's permission changes. */
export function applyConvPermissionToAgents(
  prevConvPermission: Permission,
  nextConvPermission: Permission,
  agents: AgentConfig[],
): AgentConfig[] {
  if (nextConvPermission !== 'full' || prevConvPermission === 'full') return agents;
  let changed = false;
  const next = agents.map((a) => {
    const perm = memberPermissionOnConvChange(prevConvPermission, nextConvPermission, a.permission);
    if (perm === a.permission) return a;
    changed = true;
    const { permission: _old, ...rest } = a;
    return perm ? { ...rest, permission: perm } : rest;
  });
  return changed ? next : agents;
}

/**
 * What happens when an agent wants to do something its permission does not cover: the user is asked
 * in the chat (`ask`, the default), the lead agent reviews it first and only what it judges
 * potentially unsafe is asked (`auto`, "Approve for me": with Edit only), or it is refused (`deny`).
 */
export type Approvals = 'ask' | 'auto' | 'deny';

/**
 * The file permission as the UI offers it: the three permissions, and "Approve for me" (`auto`)
 * between Edit and Full access, which is Edit with the lead agent reviewing every request beyond it
 * before the user is asked (`approvals: 'auto'`). The CLIs and their sandboxes run it as Edit.
 */
export type PermissionLevel = 'read-only' | 'edit' | 'auto' | 'full';

export const PERMISSION_LEVELS: readonly PermissionLevel[] = ['read-only', 'edit', 'auto', 'full'];

/** The level a conversation's (or template's) permission and approvals make. */
export function permissionLevel(s: { permission: Permission; approvals?: Approvals }): PermissionLevel {
  return s.permission === 'edit' && s.approvals === 'auto' ? 'auto' : s.permission;
}

/**
 * The permission and approvals a level sets, from settings `s`: "Approve for me" is Edit reviewed by
 * the lead agent; any other level keeps a choice to refuse, and asks the user again after it.
 */
export function levelSettings(level: PermissionLevel, s: { approvals?: Approvals }): { permission: Permission; approvals?: Approvals } {
  if (level === 'auto') return { permission: 'edit', approvals: 'auto' };
  return { permission: level, approvals: s.approvals === 'deny' ? 'deny' : undefined };
}

/** `approvals` as settings keep it, read or given: `auto` with Edit only, and asking as nothing. */
export function approvalsOf(v: unknown, permission: Permission): { approvals?: 'auto' | 'deny' } {
  if (v === 'deny') return { approvals: 'deny' };
  return v === 'auto' && permission === 'edit' ? { approvals: 'auto' } : {};
}

/**
 * Most members a team may have, set by hand or by the lead agent, unless `RELAY_MAX_TEAM_AGENTS` or
 * Settings → Advanced → Runtime limits says otherwise (`src/server/config.ts`; the UI gets the server's
 * from `GET /api/limits`).
 */
export const DEFAULT_MAX_TEAM_AGENTS = 8;
/**
 * Most members of a team the lead agent designs by itself, unless `RELAY_MAX_AUTO_TEAM_AGENTS` or
 * Settings → Advanced → Runtime limits says otherwise (never more than `maxTeamAgents`).
 */
export const DEFAULT_MAX_AUTO_TEAM_AGENTS = 5;

export interface AgentConfig {
  id: string;
  /** Handle used for @mentions. Letters, digits, `_` and `-` only. */
  name: string;
  provider: Provider;
  /** The agent's position / role / persona for this conversation. */
  role: string;
  /** Optional model override; empty means the CLI's default. */
  model?: string;
  /** Optional reasoning-effort override (e.g. low / medium / high / xhigh); empty means default. */
  effort?: string;
  /**
   * The account of its CLI the agent runs as (`ProviderAccountView.id`); absent = the CLI's default
   * account. An account that was removed counts as the default account.
   */
  account?: string;
  /**
   * This agent's exceptions to the tool library's defaults, by tool key (see `toolKey`): true = it
   * gets the tool although the tool is off by default, false = it does not get a tool that is on.
   */
  tools?: Record<string, boolean>;
  /** This member's own limits, for the CLIs that have one (`AGENT_LIMITS`); absent = none. */
  limits?: AgentLimits;
  /**
   * Optional per-member file-system permission cap (`read-only` | `edit` | `full`).
   * Always bounded above by the conversation's permission via `effectiveMemberPermission()`.
   * Absent means inherit the conversation's permission.
   */
  permission?: Permission;
  /**
   * For a project requirements-clarification (`taskRole: 'discovery'`) chat's default lead member:
   * `true` means this member automatically follows `settings.lead` (provider, model, effort, account)
   * when the user switches the lead member in Settings; `false` means the user explicitly customized
   * this chat's member in Team settings and pinned it.
   */
  followsLead?: boolean;
}

// --- A member's own limits: what one turn (or session) of its CLI may spend --------------------

/**
 * A member's limits, each one a CLI's own (`AGENT_LIMITS` says whose): `usd`, the US dollars a turn may
 * cost (Claude Code's `--max-budget-usd`, by its own estimate); `aiCredits`, the AI credits its session
 * may use (Copilot's `--max-ai-credits`, a soft cap: one response can pass it); `steps`, the model calls
 * a turn may make (Goose's `GOOSE_MAX_TURNS`, OpenCode's agent `steps`).
 */
export interface AgentLimits {
  usd?: number;
  aiCredits?: number;
  steps?: number;
}
export type AgentLimitKey = keyof AgentLimits;

/** One CLI's limit: which it is, its least and greatest value, and whether it is a whole number. */
export interface AgentLimitSpec {
  key: AgentLimitKey;
  min: number;
  max: number;
  integer: boolean;
  /** Not given on the user's own endpoint (Claude Code would price its model as one of its own; Copilot bills it no credits). */
  notOnEndpoint?: boolean;
}

/** The CLIs with a limit of their own, and its bounds; the others have none. */
export const AGENT_LIMITS: Partial<Record<Provider, AgentLimitSpec>> = {
  claude: { key: 'usd', min: 0.01, max: 10_000, integer: false, notOnEndpoint: true },
  // Copilot refuses a session limit under 30 AI credits.
  copilot: { key: 'aiCredits', min: 30, max: 1_000_000, integer: true, notOnEndpoint: true },
  goose: { key: 'steps', min: 1, max: 10_000, integer: true },
  opencode: { key: 'steps', min: 1, max: 10_000, integer: true },
};

/** Soft spending limit on cumulative USD cost, total tokens (input + output), and/or unmetered turns. */
export interface BudgetLimit {
  /** Maximum cumulative cost in US dollars (soft cap checked before each turn/retry/run). */
  maxCostUsd?: number;
  /** Maximum cumulative total tokens (input + output, soft cap checked before each turn/retry/run). */
  maxTokens?: number;
  /**
   * Maximum number of unmetered agent replies (reporting neither USD cost nor tokens, e.g. custom
   * endpoints / local Ollama adapters that omit usage) before stopping fail-closed.
   */
  maxUnmeteredTurns?: number;
}

/** Bounds for a soft budget limit (`validateBudget()`). */
export const BUDGET_LIMITS = {
  minCostUsd: 0.01,
  maxCostUsd: 100_000,
  minTokens: 1_000,
  maxTokens: 10_000_000_000,
  minUnmeteredTurns: 1,
  maxUnmeteredTurns: 10_000,
} as const;

export type BudgetScope = 'conversation' | 'project' | 'schedule';
export type BudgetMetric = 'costUsd' | 'tokens' | 'unmeteredTurns';

/** Cumulative recorded usage for one scope, plus USD/token metering coverage counts across agent replies. */
export interface BudgetUsage {
  costUsd: number;
  totalTokens: number;
  /** Agent replies that reported a USD cost. */
  costReportedReplies: number;
  /** Agent replies that did not report a USD cost (e.g., Cursor, Muse, or custom endpoints). */
  costUnreportedReplies: number;
  /** Agent replies that reported neither a positive USD cost nor positive input/output tokens. */
  unmeteredReplies?: number;
}

/** Which scope and limit was reached or exceeded. */
export interface BudgetCheckHit {
  scope: BudgetScope;
  metric: BudgetMetric;
  used: number;
  limit: number;
}

/** One configured scope's budget limit, current cumulative usage, and whether it is reached. */
export interface BudgetStatus {
  scope: BudgetScope;
  limit: BudgetLimit;
  usage: BudgetUsage;
  exceeded?: BudgetCheckHit;
  /** True when this status represents the rolling-24h autonomous safety net rather than an explicit user cap. */
  safetyNet?: true;
}

/** Whether `v` is a value `spec` takes. */
export function agentLimitValid(spec: AgentLimitSpec, v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= spec.min && v <= spec.max && (!spec.integer || Number.isInteger(v));
}

/** The limits of `limits` that `provider` has and takes, or undefined when none is left. */
export function agentLimitsFor(provider: Provider, limits: unknown): AgentLimits | undefined {
  const spec = AGENT_LIMITS[provider];
  if (!spec || !limits || typeof limits !== 'object') return undefined;
  const v = (limits as Record<string, unknown>)[spec.key];
  return agentLimitValid(spec, v) ? { [spec.key]: v } : undefined;
}

// --- Tool library: MCP servers, skills and memory every agent can be given ------------------

/**
 * Tool keys: `mcp:<server id>`, `skill:<skill folder>`, `memory` (the memory for everyone),
 * `memory:<provider>` (the memory for one CLI's agents) or `relay:<group>` (one of Harness Relay's own
 * tool groups). Ids and folders stay when things are renamed.
 */
export type ToolKind = 'mcp' | 'skill' | 'memory' | 'relay';

/**
 * Harness Relay's own tools, which every agent reaches through one MCP server of Harness Relay's (the
 * gateway, `src/server/gateway.ts`), in groups the user gives to the CLIs they choose.
 */
export const RELAY_TOOL_GROUPS = ['browser', 'computer', 'mail', 'calendar', 'drive', 'obsidian', 'github', 'teams', 'slack'] as const;
export type RelayToolGroup = (typeof RELAY_TOOL_GROUPS)[number];

/**
 * The gateway's groups: the tool groups the user gives to CLIs, `jobs` (background job tools, while
 * Settings → Tools → Tool library has them on and the member may edit files), `meeting` (local meeting
 * notes transcript tool), `preview` (read-only observation of this conversation's app preview), and
 * `workspace` (read-only SQLite workspace metadata index, on by default via Settings → Tools → Tool library
 * or `RELAY_WORKSPACE_INDEX=off`).
 */
export type GatewayGroup = RelayToolGroup | 'jobs' | 'meeting' | 'preview' | 'workspace' | 'memory';

/** The name agents see Harness Relay's gateway under (`mcp__relay__browser_open` in Claude Code). */
export const GATEWAY_SERVER_NAME = 'relay';

/**
 * What a call of one of Harness Relay's tools may do without the user: `read` runs; `act` (it changes
 * something somewhere, as a click on a page does) is asked about below full access; `send` (a proposal in
 * the outbox: mail, invitations and note changes) never runs in the turn but waits for the user.
 */
export type GatewayTier = 'read' | 'act' | 'send';

/** How a mail server is reached: TLS from the start, STARTTLS, or plain (only to this computer: a local bridge). */
export type MailSecurity = 'tls' | 'starttls' | 'none';

export interface MailServer {
  host: string;
  port: number;
  security: MailSecurity;
}

/** A mail account the mail tools use (IMAP to read and save drafts, SMTP to send), as the UI sees it. */
export interface MailAccountView {
  id: string;
  name: string;
  /** The address mail is sent from (`Name <a@b>` or `a@b`). */
  address: string;
  username: string;
  imap: MailServer;
  smtp: MailServer;
  /** The password, masked ('' when none is kept). */
  password: string;
  /**
   * The account that signs in with OAuth this mail account is reached through (its id, `OAuthAccountView`),
   * instead of a password: its provider's own IMAP and SMTP servers, fixed, signed in to with the
   * account's token (SASL XOAUTH2), its address as the user name.
   */
  oauth?: string;
}

/** A calendar the calendar tools use (CalDAV, Microsoft Graph, or a read-only iCal .ics subscription), as the UI sees it. */
export interface CalendarAccountView {
  id: string;
  name: string;
  /** The calendar collection's address (https), or for `ics` a masked display URL (the private URL stays in SecretStore). */
  url: string;
  /** Calendar transport: `caldav` (default, read/write or OAuth) or `ics` (read-only private iCalendar feed). */
  kind?: 'caldav' | 'ics';
  username: string;
  /** The address invitations are sent from (the calendar's owner). */
  address?: string;
  password: string;
  /**
   * The account that signs in with OAuth this calendar is reached through (its id, `OAuthAccountView`),
   * instead of a password: Microsoft's calendars over Graph, Google's over CalDAV with its token.
   */
  oauth?: string;
}

/** The providers whose accounts sign in with OAuth (`src/server/oauth/`). */
export const OAUTH_PROVIDERS = ['microsoft', 'google'] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number];

/**
 * What an account that signs in with OAuth is used for: each use asks for its own scopes (the
 * calendar tools; the mail tools and the mail trigger, over IMAP and SMTP with XOAUTH2).
 */
export const MAIL_CALENDAR_USES = ['calendar', 'mail'] as const;
export const OAUTH_USES = [...MAIL_CALENDAR_USES, 'drive', 'teams', 'documents'] as const;
export type OAuthUse = (typeof OAUTH_USES)[number];

/**
 * The OAuth app (client) Harness Relay signs in to a provider with, as the UI sees it: its id, the
 * user's own or Harness Relay's (`builtIn`), the tenant for Microsoft, whether a client secret is kept
 * (Google's "secret" for desktop apps, masked), and the redirect addresses the app must allow.
 */
export interface OAuthClientView {
  provider: OAuthProviderId;
  clientId: string;
  builtIn: boolean;
  /** The registration and grants are kept, but no services can use them until enabled again. */
  disabled?: boolean;
  /** Microsoft: `common` (work, school and personal accounts), `organizations`, `consumers`, or a tenant's id. */
  tenant?: string;
  /** The client secret, masked ('' when none is kept). */
  secret: string;
  /** The provider has a sign-in on another device, with a code to type at its address (the device code flow): Microsoft does; Google takes no Calendar or Gmail scope there. */
  device: boolean;
}

/** Saving a provider's OAuth app: an empty client id goes back to Harness Relay's own (none yet); without `secret`, the kept one stays. */
export interface OAuthClientUpdate {
  clientId: string;
  tenant?: string;
  secret?: string;
}

/** An account that signs in with OAuth, as the UI sees it: never a token. */
export interface OAuthAccountView {
  id: string;
  provider: OAuthProviderId;
  email: string;
  /** Its name, when the provider says it. */
  name?: string;
  uses: OAuthUse[];
  /** `reauth`: its sign-in no longer works (revoked, expired, its password changed): sign in again. */
  status: 'connected' | 'reauth';
  connectedAt: number;
  /** Why it needs signing in again. */
  error?: string;
}

export interface OAuthView {
  clients: OAuthClientView[];
  accounts: OAuthAccountView[];
  /** Where the sign-ins' refresh tokens are kept. */
  secretStorage: KeyStorage;
}

/**
 * A sign-in under way, as the page that started it sees it: the provider's page to open (or, on
 * another device, a code to type at an address), the redirect address that page goes back to, and
 * how it went. `done` brings the account it signed in. A tool library MCP server's own sign-in
 * (`provider` `mcp`) names the server instead, and brings no account.
 */
export interface OAuthSignInView {
  id: string;
  provider: OAuthProviderId | 'mcp';
  /** An MCP server's own sign-in: the server, by its id and name in the tool library. */
  server?: { id: string; name: string };
  status: 'waiting' | 'done' | 'failed';
  expiresAt: number;
  /** The provider's page to open: not given while `confirm` waits. */
  authorizeUrl?: string;
  /**
   * An MCP server's sign-in whose page (`host`) or token endpoint (`tokenHost`) is not on its
   * authorization server's own origin (`issuer`, its host): the user is shown where they will sign in,
   * and the page is given only once they confirm (`POST /api/oauth/signins/:id/confirm`).
   */
  confirm?: { host: string; issuer: string; tokenHost?: string };
  redirectUri?: string;
  device?: { userCode: string; verificationUri: string };
  account?: OAuthAccountView;
  error?: string;
}

/** A calendar an account that signs in with OAuth has, to add to the calendar tools. */
export interface OAuthCalendar {
  name: string;
  url: string;
  /** The calendar tools use it already: as this calendar (its id in Settings). */
  addedAs?: string;
}

/** The longest a sign-in waits for the provider's page to send the browser back, and how many may wait at once. */
export const OAUTH_LIMITS = { signInMinutes: 10, pending: 10 };

export interface ConnectorsView {
  mail: MailAccountView[];
  calendar: CalendarAccountView[];
  /** Where the passwords are kept. */
  secretStorage: KeyStorage;
}

/** Saving a mail account: without `password`, the kept one stays. */
export type MailAccountUpdate = Omit<MailAccountView, 'id' | 'password'> & { password?: string };
export type CalendarAccountUpdate = Omit<CalendarAccountView, 'id' | 'password'> & { password?: string };

export const CONNECTOR_LIMITS = { accounts: 10, name: 60 };

/** An outbox item: what a `send` call would do, kept until the user sends or discards it. */
export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'discarded' | 'failed';

/** Category of a Harness Relay capability discoverable by members via `relay_capabilities`. */
export type CapabilityKind = 'local_browser' | 'app' | 'mcp' | 'skill' | 'recommended';

/** Current availability of a Harness Relay capability for a member's turn. */
export type CapabilityStatus = 'attached' | 'can-enable' | 'needs-setup' | 'needs-full-access' | 'unavailable';

/** Server-side action when a user confirms a tool request card in the chat. */
export type ToolRequestApplyAction = 'refuse' | 'open-settings' | 'already-attached' | 'enable';

/**
 * A member's proactive tool request shown in the chat outbox: explains why the tool helps,
 * whether the user can enable it in one click (`can-enable`) or must connect/configure it in
 * Settings first (`needs-setup`), plus an optional security warning or setup hint.
 */
export interface OutboxToolRequestPreview {
  capabilityId: string;
  kind: CapabilityKind;
  name: string;
  status: 'can-enable' | 'needs-setup';
  /** In-app Settings hash route (`#/settings/apps/...` or `#/settings/tools/...`). */
  settingsHref: string;
  reason?: string;
  warning?: string;
  setupHint?: string;
}

/** What an outbox item shows the user before they send it: each field, as it will go out. */
export interface OutboxPreview {
  fields: { label: string; value: string }[];
  /** The text it sends (a mail's body, an event's description). */
  body?: string;
  /** A local Markdown change. null is a new note; an empty string is an existing empty note. */
  note?: { vault: string; path: string; before: string | null; after: string };
  /** A direct Google Docs creation or literal text edit. A new document has no ID until confirmed. */
  document?: { account: string; title: string; id?: string; tab?: string; tabId?: string; before: string | null; after: string };
  /** A member's proactive request to enable or set up a Harness Relay tool. */
  toolRequest?: OutboxToolRequestPreview;
}

export interface OutboxItem {
  id: string;
  convId: string;
  /** The reply whose turn put it there, which shows its card. */
  messageId: string;
  agentId: string;
  agentName: string;
  tool: string;
  /** In a line: what sending it does. */
  title: string;
  preview: OutboxPreview;
  status: OutboxStatus;
  /** What happened once it was sent or failed. */
  result?: string;
  createdAt: number;
  decidedAt?: number;
}

export function toolKey(kind: ToolKind, name = ''): string {
  if (kind === 'memory') return name && name !== 'all' ? `memory:${name}` : 'memory';
  return `${kind}:${name}`;
}

/** Whether an agent gets a library tool that is `defaultOn` (or not) for its CLI. */
export function agentHasTool(agent: Pick<AgentConfig, 'tools'>, key: string, defaultOn: boolean): boolean {
  return agent.tools?.[key] ?? defaultOn;
}

/** The shared memory has a part for everyone and a part for each CLI's agents (including configured custom ACP CLIs). */
export type BuiltinMemoryScope = 'all' | BuiltinProvider;
export type MemoryScope = 'all' | Provider;
export const MEMORY_SCOPES: BuiltinMemoryScope[] = ['all', ...PROVIDERS];

/** MCP server names: they become part of tool names (`mcp__<name>__…`) and config keys. */
export const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const TOOL_LIMITS = { maxMcpServers: 30, maxSkills: 100, maxMemoryChars: 20_000, maxVars: 30 };

export type McpTransport = 'stdio' | 'http';

/** A named secret (an environment variable or HTTP header) as the UI sees it. */
export interface MaskedVar {
  name: string;
  masked: string;
}

/** An MCP server Harness Relay gives its agents, in addition to the ones each CLI is set up with. */
export interface McpServerView {
  app?: keyof typeof import('./apps').APP_SERVERS;
  /** Stays when the server is renamed; agents' exceptions use it. */
  id: string;
  name: string;
  transport: McpTransport;
  /** stdio: the program and its arguments. */
  command: string;
  args: string[];
  /** http: the server's URL (Streamable HTTP). */
  url: string;
  /** stdio: environment variables; http: request headers. Their values are kept as secrets. */
  env: MaskedVar[];
  headers: MaskedVar[];
  /**
   * Agents of these CLIs get it unless they turn it off; others only when they turn it on
   * (none = no agent by default).
   */
  providers: Provider[];
  /**
   * On-demand mode: kept in the tool library with no default CLIs so it costs zero tokens on unrelated
   * chats, and the lead agent may attach it per member when a task matches.
   */
  onDemand?: boolean;
  /**
   * An HTTP server's own sign-in (MCP's authorization, OAuth), once it signed in: `signed-in` (since
   * `signedInAt`), or `reauth`, its sign-in no longer works (`error`: why): sign in again. Never a token.
   */
  oauth?: McpOAuthState;
}

/** An HTTP MCP server's own sign-in, as the UI sees it (`McpServerView.oauth`). */
export interface McpOAuthState {
  status: 'signed-in' | 'reauth';
  signedInAt: number;
  error?: string;
}

export interface McpServerUpdate {
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  /** Each name to keep; without a `value`, the value stored for that name stays. */
  env?: { name: string; value?: string }[];
  headers?: { name: string; value?: string }[];
  /** Absent: every CLI. */
  providers?: Provider[];
  /** When true (and providers is empty), the lead agent may attach this server on demand per task. */
  onDemand?: boolean;
  /** When renaming: the server's current name (its stored values carry over). */
  previousName?: string;
}

/** A skill: a folder with a SKILL.md, whose front matter names and describes it. */
export interface SkillView {
  path: string;
  name: string;
  description: string;
  /** As for MCP servers: the CLIs whose agents get it by default. */
  providers: Provider[];
  /** When true (and providers is empty), the lead agent may attach this skill on demand per task. */
  onDemand?: boolean;
  /** Optional canonical working-directory scope for project-scoped distilled skills. */
  cwd?: string;
  /** Distilled skill id when managed by Experience Distillation. */
  distilledId?: string;
  /** Why agents cannot use it right now (no SKILL.md, a name another skill has). */
  problem?: string;
}

// --- Skills the user picks in the message box (`/`) -------------------------------------------

/**
 * Where a skill in the message box's `/` menu comes from: `builtin`, Harness Relay's own (the doctor,
 * for the configured lead member only); `library`, the tool library's (`SkillView`), as the agent gets
 * it; `cli`, one its CLI loads by itself (`NativeSkill`), as Harness Relay's runs leave it.
 */
export type SkillSource = 'builtin' | 'library' | 'cli';

/** Harness Relay's own skill: it walks the user through leaving out what the agents need not load. */
export const DOCTOR_SKILL = 'harness-relay-doctor';

/** Synthetic agent id for the configured lead member when running a built-in skill outside the team. */
export const LEAD_SKILL_AGENT_ID = '__lead__';

/**
 * The `/` menu's limits: a skill's name and description, a row's description as the menu shows it, the skills
 * listed for each agent, and the skills one message may be sent with (`perMessage`: one goes to its member
 * alone, several to the team the lead member designs for it).
 */
export const SKILL_MENU_LIMITS = { name: 100, description: 300, menuDescription: 90, perAgent: 200, perMessage: 5 };

/** One skill of the menu. */
export interface SkillOption {
  name: string;
  description: string;
  source: SkillSource;
}

/**
 * The skills of one agent the message is for: the configured lead member (`lead: true`, for built-in skills
 * in a chat with a team), a member of the team (`agentId`), or, in a chat with no team yet, a CLI the lead
 * agent could choose (no `agentId`: picking one of its skills makes it the chat's member, or runs the lead
 * member directly for a built-in skill). `unknown`: its CLI could not say what it loads by itself (it did not
 * answer in time, or could not be asked), so only the other skills are listed.
 */
export interface SkillMenuGroup {
  agentId?: string;
  provider: Provider;
  /** The member's name, or the CLI's (or the lead member's label for built-in skills). */
  name: string;
  skills: SkillOption[];
  unknown?: 'late' | 'failed';
  /** True when this group represents the configured lead member (built-in skills), not a team member. */
  lead?: true;
}

/** The `/` menu of a conversation: the lead member's built-in skills and each agent's own skills. */
export interface SkillMenu {
  groups: SkillMenuGroup[];
}

/**
 * The skill the user picked for a message (`/name`): it goes to that agent alone, with no team designed,
 * and the agent's turn is told to use it. Kept on the message's text part.
 */
export interface SkillInvocation {
  name: string;
  source: SkillSource;
  agentId: string;
  /** The member's name when it was sent. */
  agentName: string;
}

/** What the message box sends with a skill: for a member, or a CLI in a chat with no team yet. */
export interface SkillRequest {
  name: string;
  source: SkillSource;
  agentId?: string;
  provider?: Provider;
}

/**
 * One of several skills a message was sent with (`MessagePart.skills`), or one an automation sends its message
 * with (`ConversationSchedule.skills`): of a CLI (`provider`), and the member that uses it (`agentId`,
 * `agentName`), which one picked for a member has from the start and one picked for a CLI gets once the team is
 * known (the lead member's design says which: `TeamPlan.skills`).
 */
export interface SkillUse {
  name: string;
  source: SkillSource;
  provider: Provider;
  agentId?: string;
  agentName?: string;
  /** No member of the team is on its CLI: nobody used it (a note in the chat said so). */
  unused?: true;
}

/** Which member of a team the lead member designed uses a skill the message was sent with (by their names). */
export interface PlanSkill {
  name: string;
  member: string;
}

/** A skill found under a folder the user picked, before it is added. */
export interface SkillCandidate {
  path: string;
  name: string;
  description: string;
  /** Already in the library. */
  added: boolean;
}

export type TeamsPostingState = { status: 'signing-in'; code?: string; url?: string } | { status: 'error'; message: string };

export type TeamsConnection =
  | { status: 'missing-powershell' | 'missing-module' | 'signed-out' | 'installing' }
  | { status: 'signing-in'; code?: string; url?: string }
  | { status: 'connected'; account: string; canPost?: true; posting?: TeamsPostingState }
  | { status: 'error'; message: string; retry?: 'install' };

export type HostedApp = 'slack' | 'gmail' | 'google-calendar' | 'google-drive' | 'outlook-mail' | 'outlook-calendar';
export type HostedProvider = 'claude' | 'codex';
/** A passive Codex check reports runtime availability. Only its explicit self-profile check can report connected. */
export type HostedAppStatus = 'connected' | 'available' | 'needs-auth' | 'not-found' | 'disabled' | 'unknown';

export type OutlookPsSendingState = { status: 'signing-in'; code?: string; url?: string } | { status: 'error'; message: string };

/** Microsoft Graph PowerShell device-code session for Outlook Mail & Calendar without an Entra app registration. */
export type OutlookPsConnection =
  | { status: 'missing-powershell' | 'missing-module' | 'signed-out' | 'installing' }
  | { status: 'signing-in'; code?: string; url?: string }
  | { status: 'connected'; account: string; canSend?: true; sending?: OutlookPsSendingState }
  | { status: 'error'; message: string; retry?: 'install' };

/** Local Google Workspace CLI (`gwscli`) availability and sign-in status. */
export type GwsConnection =
  { status: 'connected'; account: string; version?: string } | { status: 'signed-out'; version?: string } | { status: 'missing' };

export type SlackPostingConnection = { status: 'signed-out' } | { status: 'connected'; workspace: string; sender: string };

export type GithubTokenVariable = 'GH_TOKEN' | 'GITHUB_TOKEN';
export type GithubConnection =
  | { status: 'connected'; login: string; tokenSource?: GithubTokenVariable }
  | { status: 'signed-out'; tokenSource?: GithubTokenVariable }
  | { status: 'missing' };

export interface ObsidianVault {
  /** Stable for the lifetime of this connection, including across restarts. */
  id: string;
  /** Canonical absolute path on the server. */
  path: string;
}

export type LocalBrowserMode = 'auto' | 'cdp';

export interface LocalChromeStatus {
  /** Explicitly enabled by the user (off by default). */
  enabled: boolean;
  /** Connection mode: `auto` (Google Chrome 144+ --autoConnect) or `cdp` (any Chromium browser via loopback --browserUrl). */
  mode: LocalBrowserMode;
  /** Loopback HTTP CDP endpoint URL (e.g. `http://127.0.0.1:9222`) used when `mode === 'cdp'`. */
  cdpUrl?: string;
  /** Whether this computer runs in a local desktop GUI session (not headless/SSH/container). */
  desktopAvailable: boolean;
  /** Whether `npx` is available on PATH to run `chrome-devtools-mcp`. */
  npxAvailable: boolean;
  /** Whether a local Chromium/Chrome/Edge executable was detected on this computer. */
  chromeAvailable: boolean;
}

export interface ToolLibraryView {
  /** Present for compatibility when exactly one vault is connected. */
  obsidianVault?: string;
  /** Older servers only returned obsidianVault. */
  obsidianVaults?: ObsidianVault[];
  mcpServers: McpServerView[];
  skills: SkillView[];
  /** Harness Relay's own tool groups and the CLIs whose agents get each (none at first). */
  relayTools: { group: RelayToolGroup; providers: Provider[]; onDemand?: boolean }[];
  /** Catalog recommendation item IDs the user explicitly disabled (hidden from Auto Team proposals). */
  disabledRecommendations?: string[];
  /**
   * Whether this server can give agents its own tools: it needs a Node.js to run the gateway's MCP
   * server with (the desktop app's runtime is not one).
   */
  gateway: { available: boolean; reason?: 'not-started' | 'no-node' | 'no-node-path' };
  /**
   * Which browser the browser tools start: `path`, set in Settings, before `env` (`RELAY_BROWSER`),
   * before the system's Chrome, Chromium or Edge and Playwright's Chromium; `using`, the first of them
   * there is now (none: no browser was found); `localChrome`, the opt-in local browser MCP mode.
   */
  browser: { path?: string; env?: string; using?: string; localChrome?: LocalChromeStatus };
  /**
   * Notes agents get in their briefing, in every conversation: `all` for every agent, and a part for
   * each CLI's agents. Empty = none.
   */
  memory: Record<BuiltinMemoryScope, string> & Partial<Record<CustomAcpProvider, string>>;
  /** Where the MCP servers' variable and header values are kept. */
  secretStorage: KeyStorage;
}

export interface ToolLibraryUpdate {
  /** The whole list, replacing the current one. A folder of skills adds each skill in it. */
  skills?: { path: string; providers?: Provider[]; onDemand?: boolean }[];
  /** The CLIs whose agents get each of Harness Relay's tool groups named. */
  relayTools?: Partial<Record<RelayToolGroup, Provider[]>>;
  /** On-demand flag for Harness Relay's own tool groups (true = lead agent may attach per task). */
  relayToolsOnDemand?: Partial<Record<RelayToolGroup, boolean>>;
  /** The parts to change. */
  memory?: Partial<Record<MemoryScope, string>>;
  /** The browser the browser tools start: its executable, a full path to a file; empty for none (found by itself). */
  browser?: string;
  /** Opt-in advanced toggle to also connect a local Chromium browser via chrome-devtools-mcp. */
  localChrome?: boolean;
  /** Connection mode for opt-in local browser (`auto` = Chrome 144+ --autoConnect, `cdp` = loopback --browserUrl). */
  localChromeMode?: LocalBrowserMode;
  /** Loopback HTTP CDP endpoint URL (e.g. `http://127.0.0.1:9222`) when `localChromeMode === 'cdp'`. */
  localChromeCdpUrl?: string;
}

// --- Recommended scenario tool kits & dynamic recommendations -----------------------------------

export type ScenarioKitId =
  | 'engineering'
  | 'product-design'
  | 'marketing-research'
  | 'deep-research'
  | 'data-analytics'
  | 'finance-legal'
  | 'investing-research'
  | 'client-ops'
  | 'hr-recruiting'
  | 'game-dev'
  | 'hardware-design'
  | 'cybersecurity';

export type RecommendedToolKind = 'skill' | 'mcp' | 'relay' | 'cli';
export type RecommendedToolAuth = 'none' | 'oauth' | 'connection';
export type RecommendedApplyMode = 'on-demand' | 'always';
export type RecommendedToolStatus =
  'not-applied' | 'on-demand' | 'always' | 'needs-signin' | 'needs-connection' | 'installed' | 'not-installed' | 'disabled';
export type RecommendedCliSandbox = 'sandbox-ok' | 'device-or-daemon';

export interface RecommendedSkillSource {
  repo: string;
  path: string;
  commit: string;
  license: 'MIT' | 'Apache-2.0';
}

/** Bundled offline zero-dependency Node.js 24 script template paired with a skill (saved as a pinned fixed command). */
export interface RecommendedCommandTemplate {
  /** Fixed command name saved in HandoffStore (e.g. 'reconcile-csv'). */
  name: string;
  /** Safe basename inside `<folder>/.relay-scripts/` ending in `.mjs`. */
  fileName: string;
  /** Exact fixed command line run in Harness Relay's own sandbox (`node .relay-scripts/<fileName>`). */
  command: string;
  /** Allowed network hosts — always empty for bundled offline script templates. */
  hosts: string[];
  /** Required secret names — always empty for bundled offline script templates. */
  secrets: string[];
}

export interface RecommendedCommandTemplatePreview extends RecommendedCommandTemplate {
  /** Human description shown when saved as a fixed command. */
  description: string;
  /** Full read-only offline `.mjs` script source code for inspection before saving. */
  content: string;
}

export interface SaveRecommendedCommandRequest {
  itemId: string;
  folder: string;
}

export interface SaveRecommendedCommandResult {
  command: FixedCommand;
  scriptPath: string;
  created: boolean;
}

export interface RecommendedToolView {
  id: string;
  kind: RecommendedToolKind;
  /** Skill slug, MCP server slug, built-in relay group name, or official CLI slug. */
  slug: string;
  kits: ScenarioKitId[];
  auth: RecommendedToolAuth;
  /** Official vendor/maintainer name for remote HTTPS MCP servers or official CLIs. */
  officialBy?: string;
  /** Endpoint URL for remote HTTPS MCP servers. */
  url?: string;
  /** Official APP_SERVERS key for OAuth MCP servers. */
  app?: keyof typeof import('./apps').APP_SERVERS;
  /** Public read-only MCP server (no mutation tools). */
  readOnly?: true;
  /** Upstream open-source provenance when adapted from a permissively-licensed repo; omitted for first-party skills. */
  source?: RecommendedSkillSource;
  /** Optional bundled offline pinned fixed-command template paired with a skill (never materialized automatically). */
  commandTemplate?: RecommendedCommandTemplate;
  /** Built-in relay tool group name when kind === 'relay'. */
  group?: RelayToolGroup;
  /** Executable name probed via findOnPath() when kind === 'cli'. */
  binary?: string;
  /** Official HTTPS installation/docs link when kind === 'cli'. */
  docsUrl?: string;
  /** Read-only official install command hint shown to the user when kind === 'cli' (never auto-executed). */
  installHint?: string;
  /** Sandbox execution compatibility note when kind === 'cli'. */
  sandboxNote?: RecommendedCliSandbox;
  /** Whether Harness Relay supports one-click isolated install for this CLI on this system. */
  cliCanInstall?: boolean;
  /** Whether this CLI is installed in Harness Relay's private clis/ folder (eligible for one-click remove). */
  cliManaged?: boolean;
  /** Pinned official version installed by Harness Relay's one-click installer when available. */
  cliVersion?: string;
  /** Live status in this installation. */
  status: RecommendedToolStatus;
  /** Saved MCP server name when applied (used for inline sign-in / management). */
  serverName?: string;
  /** Saved skill folder path when materialized & applied. */
  skillPath?: string;
  /** Whether the underlying relay app connection (or browser binary) is ready right now. */
  connected?: boolean;
}

export interface ScenarioKitView {
  id: ScenarioKitId;
  useCases: string[];
  items: string[];
}

export interface RecommendationsView {
  kits: ScenarioKitView[];
  items: RecommendedToolView[];
  disabled: string[];
}

export interface RecommendationApplyRequest {
  itemIds: string[];
  mode: RecommendedApplyMode;
  providers?: Provider[];
}

export interface RecommendationApplyResult {
  library: ToolLibraryView;
  recommendations: RecommendationsView;
  applied: string[];
  needsSignIn: string[];
  needsConnection: string[];
}

export interface RecommendationDisableRequest {
  itemId: string;
  disabled: boolean;
}

export interface SkillPreview {
  name: string;
  content: string;
  path?: string;
  /** Matched catalog recommendation id (e.g. `skill:ledger-reconciliation`) when this skill comes from the curated catalog. */
  itemId?: string;
  /** True when a materialized recommended skill on disk differs from the bundled version. */
  customized?: boolean;
  /** True when this skill is registered in the Tool Library and its SKILL.md is a writable regular file (no symlinks). */
  editable?: boolean;
  /** True when this registered skill matches a bundled recommended skill and has been customized, so it can be reset. */
  canReset?: boolean;
  /** Upstream provenance when adapted from a permissively-licensed repo; omitted for first-party or custom local skills. */
  source?: RecommendedSkillSource;
  /** Optional bundled offline pinned fixed-command template paired with this skill (inspectable & saveable on click). */
  commandTemplate?: RecommendedCommandTemplatePreview;
}

export interface SkillContentUpdateRequest {
  path: string;
  content: string;
}

export interface SkillContentUpdateResult {
  preview: SkillPreview;
  library: ToolLibraryView;
}

/** An on-demand tool library item that the lead agent attached to specific planned members. */
export interface PlanAttachedTool {
  /** Human-readable name (e.g. `skill:contract-redline`, `mcp:context7`, `relay:browser`). */
  name: string;
  kind: RecommendedToolKind;
  members: string[];
}

/** A catalog tool not yet in the tool library that the lead agent suggests applying for this task. */
export interface PlanRecommendedTool {
  id: string;
  kind: RecommendedToolKind;
  slug: string;
  members: string[];
  reason: string;
  auth: RecommendedToolAuth;
  /** Official vendor name for remote MCP servers. */
  officialBy?: string;
  /** Endpoint URL for remote MCP servers. */
  url?: string;
  /** Set once applied from this plan card. */
  appliedAt?: number;
  /** Set when skipped or dismissed on this plan card. */
  skipped?: boolean;
}

// --- Long-term memory: notes the agents keep across conversations ----------------------------
// (src/shared/memory.ts, src/server/memory.ts; docs/architecture.md, "Long-term memory")

/**
 * How a note's author knows what it says: the user said it, an agent checked it, or an agent
 * concluded it without checking.
 */
export const MEMORY_BASES = ['user', 'checked', 'inferred'] as const;
export type MemoryBasis = (typeof MEMORY_BASES)[number];

/** Optional semantic kind of a long-term memory note (`kind="..."`, P2 M6). */
export const MEMORY_KINDS = ['fact', 'preference', 'decision', 'temporary'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/**
 * Where a note stands: `active`, agents get it; `pending`, it waits for the user to keep it (agents
 * do not get it yet); `archived`, set aside (forgotten by an agent, removed by tidying or by the user),
 * kept for the user to restore or delete. Nothing an agent does deletes a note.
 */
export const MEMORY_STATES = ['active', 'pending', 'archived'] as const;
export type MemoryState = (typeof MEMORY_STATES)[number];

/** Who wrote a note, or last changed it: the user, a conversation's agent, or the lead agent tidying. */
export type MemoryAuthor = { kind: 'user' } | { kind: 'agent'; name: string; provider: Provider } | { kind: 'lead'; provider: Provider };

/** A change an agent or the lead asked for that waits for the user; the note itself stays as it is until then. */
export type MemoryProposalOp = 'archive' | 'pin';
export interface MemoryProposal {
  op: MemoryProposalOp;
  by: MemoryAuthor;
  reason?: string;
  at: number;
}

export interface MemoryNote {
  id: string;
  text: string;
  /** The working directory it holds in (a conversation with it among its folders); absent: every conversation. */
  cwd?: string;
  /** Canonical normalized root path (realpath + git repo/worktree root) kept alongside original `cwd` (P1 M4). */
  normalizedCwd?: string;
  /** Project (task group) id when explicitly scoped to a task group (`scope="group"`, P1 M4). */
  groupId?: string;
  /** Optional semantic kind of the note (`fact | preference | decision | temporary`, P2 M6). */
  kind?: MemoryKind;
  /** Optional epoch ms when an active note expires and is archived by the system (never hard-deleted, P2 M6). */
  expiresAt?: number;
  basis: MemoryBasis;
  state: MemoryState;
  /**
   * In every briefing in its scope, the layer always loaded: `user` when the user pinned it (only the
   * user unpins it), `lead` when tidying chose it.
   */
  pinned?: 'user' | 'lead';
  author: MemoryAuthor;
  /**
   * The notes this one takes the place of: an agent's correction (`pending` until the user keeps it,
   * which sets the old one aside), or the notes tidying merged into it (set aside already).
   */
  replaces?: string[];
  /** Where it was written: the conversation and reply (absent for one the user wrote in Settings, or once that conversation was deleted). */
  conversationId?: string;
  messageId?: string;
  /** Why it was set aside, as its remover said (in the words the agent or the lead agent used). */
  reason?: string;
  createdAt: number;
  updatedAt: number;
  /** When an agent was last given it with a conversation's messages (recall). */
  usedAt?: number;
  /** When the note was set aside (retention clock); absent for non-archived notes. */
  archivedAt?: number;
  /** A pending archive or pin change proposed by an agent or lead; the note itself stays active until decided. */
  proposal?: MemoryProposal;
}

/** Optional local-only embedding settings for hybrid lexical + vector recall (P1 M1b, OFF by default). */
export interface MemoryEmbeddingSettings {
  enabled: boolean;
  provider: 'ollama' | 'openai-local';
  /** Must be a loopback URL (`127.0.0.1`, `localhost`, or `[::1]`). Non-loopback URLs are rejected fail-closed. */
  baseUrl: string;
  model: string;
}

export interface MemorySettings {
  /**
   * Agents read the notes and save new ones. The lead member's, in Settings → Members → Lead member: on by
   * default (unless `RELAY_LONG_TERM_MEMORY=off`), a choice the user saved kept.
   */
  enabled: boolean;
  /** Agents' new notes and corrections wait for the user to keep them. */
  review: boolean;
  /** The lead agent tidies the notes in the background now and then (`MEMORY_LIMITS.tidyAfterChanges`, `tidyHours`). */
  autoTidy: boolean;
  /** Days an archived note stays restorable before Harness Relay deletes it (0 = never). Default 30, 0–365. */
  archiveRetentionDays?: number;
  /** Use legacy BM25-only ranking (equivalent to `NEUTRAL_WEIGHTS`) instead of multi-signal ranking. Default false. */
  legacyRanking?: boolean;
  /** Optional local loopback embedding endpoint for hybrid lexical + vector search (OFF by default, P1 M1b). */
  embedding?: MemoryEmbeddingSettings;
}

/** The lead agent's last tidying: when it ended, how many changes it made, what it said, or why it failed. */
export interface MemoryTidyReport {
  at: number;
  changes: number;
  summary?: string;
  error?: string;
}

export interface MemoryView {
  settings: MemorySettings;
  /** Every note, the ones waiting for the user first, then the pinned ones, then the newest. */
  notes: MemoryNote[];
  /** The titles of the conversations notes came from, by id (those still there). */
  sources: Record<string, string>;
  lastTidy?: MemoryTidyReport;
  /** The lead agent is tidying the notes now. */
  tidying: boolean;
  /** Notes saved or changed since the last tidying. */
  changedSinceTidy: number;
  /** Note ids with a proposal waiting for the user, oldest first (also in `notes`). */
  proposals?: string[];
  /** Archived notes deleted by the retention policy since the last view. */
  purgedSinceView?: number;
  /** Lexical index backend currently active for recall (`fts5` or `scan` fallback). */
  index?: 'fts5' | 'scan';
  /** Recent tidy audit records from `memory_tidy_runs` (P1 M3). */
  tidyRuns?: MemoryTidyRunRecord[];
}

export interface MemoryTidyRunRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  auto: boolean;
  dryRun: boolean;
  scanned: number;
  ruleDeduped: number;
  nearDeduped: number;
  llmCalled: boolean;
  applied: number;
  summary?: string;
  error?: string;
}

export interface MemoryTidyPreview {
  scanned: number;
  ruleDeduped: number;
  nearDeduped: number;
  llmCalled: boolean;
  changes: {
    op: 'update' | 'merge' | 'remove' | 'pin' | 'unpin';
    id?: string;
    ids?: string[];
    text?: string;
    reason?: string;
    tier: 'rule' | 'near' | 'llm';
    needsReview?: boolean;
  }[];
  summary?: string;
}

export const LEDGER_CATEGORIES = ['constraint', 'decision', 'open_question', 'correction'] as const;
export type LedgerCategory = (typeof LEDGER_CATEGORIES)[number];
export type LedgerState = 'active' | 'pending' | 'archived';

export const LEDGER_LIMITS = {
  maxEntriesPerProject: 200,
  maxEntryChars: 500,
  promptTokens: 900,
  minConstraintTokens: 220,
  minOpenQuestionTokens: 220,
} as const;

export interface ProjectLedgerEntry {
  id: string;
  groupId: string;
  category: LedgerCategory;
  text: string;
  state: LedgerState;
  /** When `true` and `state === 'active'`, exposed on this project's read-only shared surface for linked projects. */
  shared?: boolean;
  author: MemoryAuthor;
  conversationId?: string;
  messageId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExpiredApprovalRecord {
  id: string;
  conversationId: string;
  messageId: string;
  partIdx: number;
  toolName: string;
  summary: string;
  createdAt: number;
  expiredAt: number;
  dismissedAt?: number;
}

export interface MemoryNoteCreate {
  text: string;
  /** Absent: everywhere. */
  cwd?: string;
  pinned?: boolean;
  kind?: MemoryKind;
  expiresAt?: number;
}

export interface MemoryNoteUpdate {
  text?: string;
  /** Null: everywhere. */
  cwd?: string | null;
  pinned?: boolean;
  /** `active` keeps a waiting note or restores a set-aside one; `archived` sets it aside. */
  state?: 'active' | 'archived';
  /** Accept or reject a pending archive/pin proposal on this note. */
  proposal?: 'accept' | 'reject';
  kind?: MemoryKind | null;
  expiresAt?: number | null;
}

/** Global/project SSE push event (P2 B9). */
export type GlobalServerEvent =
  | { type: 'board_changed'; groupId?: string; at: number }
  | { type: 'attention_changed'; groupId?: string; conversationId?: string; at: number };

/** Persisted detached background job record surviving server restarts (P2 B13). */
export interface DetachedJobRecord {
  id: string;
  conversationId: string;
  messageId: string;
  agentId: string;
  name: string;
  pid?: number;
  statusFile: string;
  outputFile: string;
  cwd: string;
  wake: boolean;
  detached: boolean;
  startedAt: number;
  status: string;
  exitCode?: number;
  endedAt?: number;
}

export const MEMORY_LIMITS = {
  /** A note's length. */
  noteChars: 1000,
  /** Non-archived (active + pending) notes kept: past it an agent's new note is not saved. */
  maxNotes: 1000,
  /** Blocks taken from one reply. */
  perReply: 8,
  /** The pinned notes in a briefing, in all. */
  pinnedChars: 4000,
  /** Notes tidying may pin. */
  pinnedNotes: 12,
  /** Notes recalled for one turn, and their length in all. */
  recallNotes: 6,
  recallChars: 3000,
  /** The lead agent tidies by itself once this many notes changed, at most once in `tidyHours`. */
  tidyAfterChanges: 5,
  tidyHours: 12,
  /** Notes one tidying reads (the newest), and how much of each source conversation. */
  tidyNotes: 300,
  tidySourceChars: 3000,
  /** Token budgets of the rendered sections (lines + tags); the char limits above still hold as well. */
  pinnedTokens: 1600,
  recallTokens: 1200,
  /** The fewest tokens a clipped note keeps; below that it is skipped. At most one clipped note per section. */
  minClipTokens: 120,
  /** Of the recalled notes, how many may come from teammates' words alone. */
  teammateSlots: 2,
  /** Teammates' words read for the query: the latest, at most this many chars. */
  teammateQueryChars: 4000,
  /** Candidate rows the lexical index returns before ranking. */
  recallCandidates: 2000,
  /** Distinct query terms put in one FTS MATCH; more → that turn's recall scans, as today. */
  ftsQueryTerms: 128,
  /** Archived notes kept this many days by default (0: kept until the user deletes them). */
  archiveRetentionDays: 30,
} as const;

/** One note a reply saved, corrected or forgot (`MessagePart` `memory`), as its card shows it. */
export interface MemoryPartNote {
  /** The note's id; absent when nothing was saved (`skipped`). */
  id?: string;
  text: string;
  op: 'saved' | 'updated' | 'forgotten';
  /** Where the note stands now (`deleted`: the user deleted it; `proposed`: waits for the user), or `skipped`: the block was not taken. */
  status: MemoryState | 'deleted' | 'skipped' | 'proposed';
  cwd?: string;
  basis?: MemoryBasis;
  /**
   * Why a block was not taken: `unknown`, no such note; `user-note`, the user's own note, which only
   * the user changes or removes (a correction of one waits for them); `full`, the memory holds
   * `MEMORY_LIMITS.maxNotes` non-archived notes; `empty`, the block had no text; `proposed`, an
   * earlier proposal on this note already waits for the user.
   */
  skipped?: 'unknown' | 'user-note' | 'full' | 'empty' | 'proposed';
}

/** One long-term memory note injected into an agent turn (`MessagePart` `memory-recalled`), as its collapsible disclosure shows it. */
export interface RecalledMemoryNote {
  id: string;
  text: string;
  /** `'pinned'` when loaded with a fresh session's briefing, `'recalled'` when matched for this turn. */
  source: 'pinned' | 'recalled';
  scope: 'global' | 'project' | 'group';
  /** Working directory for `project` scope (shown as basename in the UI). */
  cwd?: string;
  /** Project group id for `group` scope. */
  groupId?: string;
  basis?: MemoryBasis;
  kind?: MemoryKind;
}

// --- What each CLI loads by itself (its own skills, MCP servers and memory) -------------------

/**
 * The kinds of things a CLI loads by itself that Harness Relay can leave out of its runs, all of a
 * kind at once. `agents` are the CLI's own subagents (its built-in ones stay); `tools` its built-in
 * tools; `subagents` the CLI's whole subagent feature, its built-in subagents included (Codex's
 * `agents.enabled`, Grok's `GROK_SUBAGENTS`…), which Settings shows as a switch of its own, on by default.
 */
export const NATIVE_PARTS = ['skills', 'mcp', 'tools', 'instructions', 'memory', 'hooks', 'agents', 'plugins', 'subagents'] as const;
export type NativePart = (typeof NATIVE_PARTS)[number];

/**
 * What each CLI can be told to leave out for one run, without changing its own settings. Codex
 * still reads its own ~/.codex/AGENTS.md, and has no setting that leaves out only its own
 * subagents. Grok's switches reach only what it loads from Claude Code and Cursor (its own skills,
 * MCP servers and hooks are turned off in ~/.grok/config.toml), and it has none for instruction
 * files, its own subagents or plugins. Cursor has no switch for any of them over ACP (its run gets a
 * config folder of its own, but its skills, MCP servers and hooks are read from the home folder), and
 * neither has Antigravity (`agy acp` takes no flag or setting for them that a run's own settings could
 * hold). Copilot's run has a home of its own (`prepareCopilotRun`): its skills are left out with its
 * skill tool (`--excluded-tools skill`), its MCP servers by not linking `mcp-config.json` and with
 * `--disable-builtin-mcps`, memory, hooks and plugins by the run's settings; its instruction files have
 * no switch over ACP (`--no-custom-instructions` is not applied there). Muse Code's run has settings of its own, without the MCP servers and hooks left out. Only
 * Claude Code lists its
 * built-in tools.
 */
export const NATIVE_OFF_SUPPORT: Record<BuiltinProvider, readonly NativePart[]> = {
  // Claude Code: `subagents` denies its `Agent` tool (every subagent, built-in ones too).
  claude: ['skills', 'mcp', 'tools', 'instructions', 'memory', 'hooks', 'agents', 'plugins', 'subagents'],
  // Codex: `subagents` is `agents.enabled=false` with both multi-agent features off.
  codex: ['skills', 'mcp', 'instructions', 'memory', 'hooks', 'plugins', 'subagents'],
  // Grok: `subagents` is `GROK_SUBAGENTS=0`.
  grok: ['skills', 'mcp', 'memory', 'hooks', 'subagents'],
  antigravity: [],
  copilot: ['skills', 'mcp', 'memory', 'hooks', 'plugins'],
  // Muse Code: its MCP servers and hooks are its settings', and each run has settings of its own.
  muse: ['mcp', 'hooks'],
  // The open agents: each adapter lists what its CLI can really leave out (one line each, kept apart).
  // OpenCode: skills (denied with `permission.skill`, which turns off its skill tool), the project's instruction files Harness Relay passes on, its subagents (`agent.<name>.disable`), all of them (`permission.task`).
  opencode: ['skills', 'instructions', 'agents', 'subagents'],

  // Goose: `subagents` leaves out its `summon` extension (`delegate`).
  goose: ['mcp', 'instructions', 'plugins', 'subagents'],

  // Cline: its `skills` tool off (`disabledTools` in its global settings, written per run), and its `spawn_agent`.
  cline: ['skills', 'subagents'],

  // OpenHands: its home is Harness Relay's, and the project's files have no switch (docs/open-agents.md); its `task` tool.
  openhands: ['subagents'],

  // Pi: `--no-context-files` leaves out every AGENTS.md / CLAUDE.md it would load (none alone).
  pi: ['instructions'],
};

/** The parts in `parts` that `provider` can leave out, once each, in NATIVE_PARTS order. */
export function nativeOffFor(provider: Provider, parts: readonly string[]): NativePart[] {
  if (!isBuiltinProvider(provider)) return [];
  return NATIVE_PARTS.filter((p) => NATIVE_OFF_SUPPORT[provider].includes(p) && parts.includes(p));
}

/**
 * The CLIs whose subagents Harness Relay turns off below full access whatever Settings says
 * (`subagents` left out): Codex's lose the sandbox's `read` entries before 0.170.0 and its approval
 * check sees no path for them; Grok's run in the background and wake it once done, and whether that turn
 * reaches Harness Relay over ACP (which its turn now waits for) still needs a live run;
 * OpenCode's would wait on a question no one is asked; OpenHands' act without asking, and so do
 * Cline's: its `spawn_agent` (and `ux_verifier`, offered beside it from 3.0.75) gives the subagent no tool policy
 * and no approval callback, so its policy check asks about nothing (`@cline/core` and `@cline/agents` in Cline 3.0.75). Settings' switch
 * then reaches their runs at full access only.
 */
export const SUBAGENTS_FULL_ACCESS_ONLY: readonly Provider[] = ['codex', 'grok', 'opencode', 'openhands', 'cline'];

/** The parts a run of `provider` leaves out at `permission`: the account's, and its subagents where they are full access only. */
export function runNativeOff(provider: Provider, permission: Permission, off: readonly NativePart[]): NativePart[] {
  const forced = permission !== 'full' && SUBAGENTS_FULL_ACCESS_ONLY.includes(provider) ? ['subagents'] : [];
  return nativeOffFor(provider, [...off, ...forced]);
}

/**
 * What a CLI can do by itself that Harness Relay's runs leave off unless the account turns it on:
 * `workflows`, scripts of subagents within one turn (Claude Code's `Workflow` tool); `ultracode`,
 * Claude Code planning a workflow for every substantial task (its `"ultracode": true` setting, keeping
 * the member's effort), which needs `workflows`.
 */
export const NATIVE_ON_PARTS = ['workflows', 'ultracode'] as const;
export type NativeOnPart = (typeof NATIVE_ON_PARTS)[number];

/** Which of them each CLI has a switch for. A CLI without one runs as its own default (docs/architecture.md). */
export const NATIVE_ON_SUPPORT: Record<BuiltinProvider, readonly NativeOnPart[]> = {
  claude: ['workflows', 'ultracode'],
  codex: [],
  // Grok: its background workflows and deep research (`GROK_WORKFLOWS`, Grok 1.0.92's docs).
  grok: ['workflows'],
  antigravity: [],
  copilot: [],
  muse: [],
  opencode: [],
  goose: [],
  cline: [],
  openhands: [],
  pi: [],
};

/**
 * What a run of `provider` turns on at `permission`: the account's, but below full access none of the
 * workflows of a CLI whose subagents are full access only (`SUBAGENTS_FULL_ACCESS_ONLY`: Grok's run in
 * the background as its subagents do, and are lost with the turn the same way).
 */
export function runNativeOn(provider: Provider, permission: Permission, on: readonly NativeOnPart[]): NativeOnPart[] {
  const off = permission !== 'full' && SUBAGENTS_FULL_ACCESS_ONLY.includes(provider);
  return nativeOnFor(provider, off ? [] : on);
}

/** The parts in `parts` that `provider` can turn on, once each, in NATIVE_ON_PARTS order; `ultracode` only with `workflows`. */
export function nativeOnFor(provider: Provider, parts: readonly string[]): NativeOnPart[] {
  if (!isBuiltinProvider(provider)) return [];
  const on = NATIVE_ON_PARTS.filter((p) => NATIVE_ON_SUPPORT[provider].includes(p) && parts.includes(p));
  return on.includes('workflows') ? on : on.filter((p) => p !== 'ultracode');
}

/**
 * The kinds of single items Harness Relay can leave out of a CLI's runs. `mcp` is an MCP server and
 * `mcpTools` one of its tools; `tools` are built-in tools; `instructions` instruction files.
 */
export const NATIVE_ITEM_KINDS = ['skills', 'mcp', 'mcpTools', 'tools', 'instructions', 'hooks', 'agents', 'plugins'] as const;
export type NativeItemKind = (typeof NATIVE_ITEM_KINDS)[number];

/**
 * Single items left out of a CLI's runs, by kind, each by the id the CLI's answer gave it
 * (`NativeItem.id`), on top of the parts left out whole.
 */
export type NativeItemsOff = Partial<Record<NativeItemKind, string[]>>;

/**
 * Which kinds of single items each CLI can leave out for one run, without changing its own
 * settings. Claude Code: skills by name (`skillOverrides`), MCP servers and their tools and its
 * built-in tools by permission rules (an MCP server still starts: only its tools are taken away),
 * instruction files by path (`claudeMdExcludes`), subagents by name, plugins by id. Codex: skills by
 * path, MCP servers and their tools, hooks by key, plugins by id. Copilot: skills by name
 * (`disabledSkills` in the run's settings), MCP servers by name (`--disable-mcp-server`). Muse Code: MCP servers by name (its
 * run's own settings). Grok, Cursor
 * and Antigravity have no such setting for a single run.
 */
export const NATIVE_ITEM_SUPPORT: Record<BuiltinProvider, readonly NativeItemKind[]> = {
  claude: ['skills', 'mcp', 'mcpTools', 'tools', 'instructions', 'agents', 'plugins'],
  codex: ['skills', 'mcp', 'mcpTools', 'hooks', 'plugins'],
  grok: [],
  antigravity: [],
  copilot: ['skills', 'mcp'],
  // Muse Code: an MCP server of its settings by name.
  muse: ['mcp'],
  // The open agents: each adapter lists what its CLI can leave out alone (one line each, kept apart).
  // OpenCode: a skill by name (its `skill` permission), a subagent by name.
  opencode: ['skills', 'agents'],

  goose: ['plugins'],

  // Cline: built-in tools by name (`disabledTools`) and plugins by path (`disabledPlugins`), per run.
  cline: ['tools', 'plugins'],

  openhands: [], // none

  pi: [],
};

/** The part (and tab) each kind of item belongs to. */
export const NATIVE_ITEM_PART: Record<NativeItemKind, NativePart> = {
  skills: 'skills',
  mcp: 'mcp',
  mcpTools: 'mcp',
  tools: 'tools',
  instructions: 'instructions',
  hooks: 'hooks',
  agents: 'agents',
  plugins: 'plugins',
};

/** At most this many items of one kind are left out, each id at most MAX_NATIVE_ITEM_ID characters. */
export const MAX_NATIVE_ITEMS = 2000;
export const MAX_NATIVE_ITEM_ID = 4096;

/**
 * The items in `items` that `provider` can leave out: kinds it supports, in NATIVE_ITEM_KINDS order,
 * non-empty strings once each (in the order given); kinds left with none are dropped.
 */
export function nativeItemsFor(provider: Provider, items: unknown): NativeItemsOff {
  const out: NativeItemsOff = {};
  if (!isBuiltinProvider(provider) || !items || typeof items !== 'object' || Array.isArray(items)) return out;
  for (const kind of NATIVE_ITEM_KINDS) {
    const list = (items as Record<string, unknown>)[kind];
    if (!NATIVE_ITEM_SUPPORT[provider].includes(kind) || !Array.isArray(list)) continue;
    const ids = [...new Set(list.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_NATIVE_ITEM_ID))];
    if (ids.length) out[kind] = ids.slice(0, MAX_NATIVE_ITEMS);
  }
  return out;
}

/** The same single items, in any order. */
export function sameNativeItems(a: NativeItemsOff, b: NativeItemsOff): boolean {
  const kinds = new Set([...Object.keys(a), ...Object.keys(b)] as NativeItemKind[]);
  return [...kinds].every((k) => {
    const x = a[k] ?? [];
    const y = b[k] ?? [];
    return x.length === y.length && x.every((id) => y.includes(id));
  });
}

/** How many single items are left out. */
export const nativeItemCount = (items: NativeItemsOff): number => Object.values(items).reduce((n, ids) => n + (ids?.length ?? 0), 0);

/**
 * What every item a CLI reports can say about itself. `leftOut`: the CLI loads it, but not when
 * Harness Relay starts it with what is left out (found by asking it again that way).
 */
interface NativeItem {
  /** False when the CLI has it turned off by itself. */
  enabled?: boolean;
  leftOut?: boolean;
  /** The id this item is left out by (`NativeItemsOff`), when the CLI can leave out this one alone. */
  id?: string;
  /** Picked to be left out, but the CLI, asked again the way Harness Relay starts it, still loads it. */
  stillLoaded?: boolean;
}

export interface NativeSkill extends NativeItem {
  name: string;
  description: string;
  /** Where the CLI found it (user, repo, system, plugin, bundled…), when it says. */
  source?: string;
  path?: string;
}

export interface NativeMcpServer extends NativeItem {
  name: string;
  /** stdio, http… */
  transport?: string;
  /** connected, failed, needs-auth, disabled… when the CLI reports it. */
  status?: string;
  source?: string;
  /** The tools it offers, when the CLI connected to it and says. */
  tools?: NativeTool[];
}

/** A tool: one of an MCP server's (its own name, without the server's), or one built into the CLI. */
export interface NativeTool extends NativeItem {
  name: string;
}

export interface NativeMemoryFile extends NativeItem {
  path: string;
  /** Instructions (CLAUDE.md, AGENTS.md…) or notes the CLI keeps by itself. */
  kind: 'instructions' | 'memory';
}

/** A hook: when it runs and where it comes from (never its command, which may hold a token). */
export interface NativeHook extends NativeItem {
  /** SessionStart, preToolUse… as the CLI names it. */
  event: string;
  /** Which tools it applies to, when it says. */
  matcher?: string;
  /** Where it is set (user settings, a plugin…). */
  source?: string;
  /** The file it is defined in, when the CLI says. */
  file?: string;
}

/** One of the CLI's subagents. */
export interface NativeAgent extends NativeItem {
  name: string;
  description: string;
  /** built-in, user, plugin…, when known. */
  source?: string;
}

export interface NativePlugin extends NativeItem {
  /** The CLI's id for it (Claude Code and Codex: `name@marketplace`). */
  name: string;
  source?: string;
}

/** What one CLI loads by itself for a working directory, asked from the CLI (no prompt is sent). */
export interface NativeSetup {
  provider: Provider;
  cwd: string;
  skills: NativeSkill[];
  mcpServers: NativeMcpServer[];
  memory: NativeMemoryFile[];
  /** Undefined when the CLI does not list them. */
  hooks?: NativeHook[];
  agents?: NativeAgent[];
  plugins?: NativePlugin[];
  /** Claude Code's loaded hook modules, when this version can report them. */
  mods?: NativePlugin[];
  /** Its built-in tools (Claude Code). */
  builtinTools?: NativeTool[];
  /** The memory list comes from reading the files the CLI is known to read, not from the CLI. */
  memoryFromFiles: boolean;
  /**
   * The parts and single items left out of Harness Relay's runs when the CLI was asked. With any,
   * the CLI was asked a second time the way Harness Relay starts it, and `asRun` says whether it
   * answered: items it then left out are marked `leftOut`.
   */
  nativeOff: NativePart[];
  nativeItems: NativeItemsOff;
  asRun: boolean;
  /**
   * Grok: whether the folder is trusted. Untrusted, Grok leaves out the project's own instructions,
   * skills, MCP servers and hooks.
   */
  folderTrusted?: boolean;
  /**
   * Grok: the folder its trust is decided for: the project root (the repository root, links
   * resolved), else the working directory's real path. Trusting it trusts the whole project.
   */
  trustFolder?: string;
  /** Grok: `trustFolder` is above the working directory (its repository root), so trusting it trusts more. */
  trustFolderAbove?: boolean;
  /** What could not be found out, and why. */
  errors: string[];
  checkedAt: number;
}

// --- Browsing a conversation's files ----------------------------------------------------------

/** An app preview starts only when the user asks. Files paths are relative to the selected root;
 * a reply's local link is resolved on the server against the worktrees that reply used. */
export interface AppPreviewRequest {
  /** Canonical folder pinned from Files or from resolving a reply's target. */
  expectedFolder?: string;
  /** `container`: a Dockerfile or compose file, built and run with Docker, with a terminal. */
  mode: 'static' | 'build' | 'server' | 'container';
  folder: string;
  entry?: string;
  root?: string;
  messageId?: string;
}

export interface AppPreviewSession {
  id: string;
  url: string;
  origin: string;
  /**
   * A container preview: it answers before the build, and its terminal (`…/preview/:id/terminal`)
   * says how it goes; its page opens once the app serves one (a `page` event).
   */
  terminal?: boolean;
  /**
   * A static page whose folder could not be copied whole (too large, or a folder in it unreadable):
   * it has only the page and the files it names, so an address a script puts together may not load.
   */
  partial?: boolean;
}

/** The files a container preview starts from, in the order a folder is looked at: compose first, then a Dockerfile. */
export const PREVIEW_RECIPES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml', 'Dockerfile'] as const;

/** The files that let a folder be previewed directly with "Preview this folder", in the order `detectPreviewTarget` checks them. */
export const FOLDER_PREVIEW_ENTRIES = [...PREVIEW_RECIPES, 'package.json', 'index.html'] as const;

/** Whether `name` is one of the files that lets a folder be previewed directly (`FOLDER_PREVIEW_ENTRIES`). */
export function isFolderPreviewEntry(name: string): boolean {
  return (FOLDER_PREVIEW_ENTRIES as readonly string[]).includes(name);
}

/** The error code of a folder with no way to preview it: the panel offers to ask an agent for a Dockerfile. */
export const PREVIEW_NO_RECIPE = 'preview-no-recipe';

/** The error code of an app a turn added that cannot run in a preview (`POST …/preview/changed`): the chat says why and offers to ask its author to fix it. */
export const PREVIEW_NOT_READY = 'preview-not-ready';

/** The error code when a remote browser tries to start an app preview without a valid separate HTTPS preview domain. */
export const PREVIEW_REMOTE_DOMAIN = 'preview-remote-domain';

/** Where the effective remote preview domain comes from: saved in Settings → Advanced, startup env (`RELAY_PREVIEW_DOMAIN`), or unset. */
export type PreviewDomainSource = 'saved' | 'env' | 'unset';

/** Default unprivileged HTTPS port for Relay's built-in Tailscale-only preview TLS listener (outside Tailscale Serve's 443/8443/10000). */
export const PREVIEW_HTTPS_PORT_DEFAULT = 8444;

/** DNS provider supported by one-click automatic remote preview HTTPS setup. */
export type PreviewAutoProvider = 'duckdns' | 'cloudflare';

/** Public (non-secret) status of Harness Relay's automatic DuckDNS / Cloudflare preview HTTPS setup. */
export interface PreviewAutoSetupView {
  provider: PreviewAutoProvider;
  domain: string;
  /** Unprivileged HTTPS port where Relay's preview-only TLS listener binds on the Tailscale IPv4. */
  port: number;
  /** Private Tailscale IPv4 (`100.64.0.0/10`) targeted by wildcard DNS and the preview-only listener. */
  targetIp: string;
  /** Whether a provider API token is saved in SecretStore (raw tokens are never returned to the client). */
  hasToken: boolean;
  /** Masked token preview (e.g. `••••abcd`) for recognition only. */
  tokenMasked?: string;
  /** Unix epoch ms when the current wildcard TLS certificate expires. */
  certExpiresAt?: number;
  /** Whether Relay's preview-only HTTPS listener is currently listening. */
  listenerActive: boolean;
  /** Last error from automatic startup, renewal, or listener bind, if any. */
  lastError?: string;
}

/** Request payload for `POST /api/settings/preview-domain/auto`. */
export interface PreviewAutoSetupRequest {
  provider: PreviewAutoProvider;
  /** Bare DuckDNS subdomain (e.g. `my-relay`) or full domain (e.g. `my-relay.duckdns.org`, `preview.example.net`). */
  domain: string;
  /** Provider API token; optional when re-running/renewing with an already-saved token. */
  token?: string;
  /** Optional custom unprivileged HTTPS port (1024..65535; defaults to 8444). */
  port?: number;
}

export type PreviewAutoCheckStep = 'dns' | 'tls' | 'proxy';

export interface PreviewAutoCheckStepResult {
  id: PreviewAutoCheckStep;
  ok: boolean;
  detail: string;
}

/** Result of `POST /api/settings/preview-domain/check` (3-step automated verification). */
export interface PreviewAutoCheckResult {
  ok: boolean;
  domain: string;
  port: number;
  steps: PreviewAutoCheckStepResult[];
  checkedAt: number;
}

/** Settings → Advanced → Remote app previews (`GET`/`PUT /api/settings/preview-domain`). */
export interface PreviewDomainSettingsView {
  /** Effective remote preview domain used now (saved override wins over `RELAY_PREVIEW_DOMAIN`). */
  effective?: string;
  /** Optional non-443 HTTPS port used by Relay's built-in preview-only TLS listener when active. */
  httpsPort?: number;
  /** Domain saved in Settings → Advanced → Remote app previews, if any. */
  saved?: string;
  /** Startup `RELAY_PREVIEW_DOMAIN` environment variable, if set and valid. */
  env?: string;
  source: PreviewDomainSource;
  /** Active one-click DuckDNS / Cloudflare automatic TLS configuration, if configured. */
  auto?: PreviewAutoSetupView;
  /** Private Tailscale IPv4 detected on this computer (`100.64.0.0/10`), if Tailscale is connected. */
  detectedTailscaleIp?: string;
  /** Whether Tailscale is currently connected on this computer. */
  tailscaleRunning?: boolean;
}

/** Validation failure kinds for a remote preview domain entered in Settings → Advanced. */
export type PreviewDomainValidationError = 'invalid' | 'localhost' | 'same-site';

/** Why a remote browser cannot start an app preview yet (`remotePreviewFailureReason()`). */
export type PreviewRemoteReason = 'missing' | 'not-https' | 'same-site';

/**
 * Files whose change says a turn made or changed an app: what runs one (a compose file, a Dockerfile,
 * a package.json), an index page, and the usual entry of a web app or terminal program in another
 * language. A turn that touches none of them made no app, as far as Relay can tell.
 */
const APP_ENTRIES: ReadonlySet<string> = new Set([
  'package.json',
  ...PREVIEW_RECIPES,
  'app.py',
  'main.py',
  'server.py',
  'manage.py',
  'wsgi.py',
  'asgi.py',
  'streamlit_app.py',
  'main.go',
  'server.go',
  'app.rb',
  'config.ru',
  'server.js',
  'server.mjs',
  'server.ts',
  'app.js',
  'app.mjs',
  'app.ts',
]);

export function isAppEntry(name: string): boolean {
  return APP_ENTRIES.has(name) || /^index\.html?$/i.test(name);
}

/** Folders that hold a project's installed dependencies, never an app of its own: a path through one is not one. */
const DEPENDENCY_DIRS: ReadonlySet<string> = new Set(['node_modules', '.venv', 'venv', 'site-packages', 'vendor', '__pycache__']);

export function inDependencies(segments: readonly string[]): boolean {
  return segments.some((s) => DEPENDENCY_DIRS.has(s));
}

/** What a container preview's terminal stream sends (`GET …/preview/:id/terminal`, as SSE). */
export type PreviewTerminalEvent =
  /** Terminal bytes, base64. `replay`: everything so far, sent first to each new stream. */
  | { type: 'output'; data: string; replay?: boolean }
  /** Where the preview is. `command`: the main service's command line while it runs. */
  | {
      type: 'phase';
      phase: 'building' | 'starting' | 'running' | 'exited' | 'failed';
      code?: number;
      error?: string;
      command?: string;
    }
  /** The app accepts connections on its HTTP port: its page can open. */
  | { type: 'page' }
  /** The preview stopped. */
  | { type: 'closed' };

/** Fine-grained startup sub-stages reported while starting an app preview. */
export type PreviewStartStage = 'snapshot' | 'image' | 'packages' | 'install' | 'build' | 'collect' | 'start';

/** Progress payload emitted during `POST …/preview` when the client requests SSE progress. */
export interface PreviewStartProgress {
  stage: PreviewStartStage;
  step: 'prepare' | 'build' | 'start';
  done?: number;
  total?: number;
}

/** SSE event sent by `POST …/preview` when `Accept: text/event-stream` is requested. */
export type PreviewStartEvent =
  | ({ type: 'progress' } & PreviewStartProgress)
  | { type: 'ready'; session: AppPreviewSession }
  | { type: 'error'; status: number; message: string; code?: string };

// --- Publishing a previewed app (Render, Neon) --------------------------------------------------

/** Render's regions, in the order Settings lists them. Render's own default is the first. */
export const RENDER_REGIONS = ['oregon', 'ohio', 'virginia', 'frankfurt', 'singapore'] as const;
export type RenderRegion = (typeof RENDER_REGIONS)[number];

/** The error code of a publish that needs the user's settings first (a key, a workspace, an organization). */
export const PUBLISH_SETUP = 'publish-setup';
/** The error code of a publish whose files changed since the preview started: rebuild it and try it first. */
export const PUBLISH_CHANGED = 'publish-changed';
/** The error code of a Render workspace that cannot read the new repository through its GitHub app. */
export const PUBLISH_REPO_ACCESS = 'publish-repo-access';

/** An account Settings → Advanced → Publish to the cloud names: a Render workspace, a Neon organization. */
export interface PublishAccount {
  id: string;
  name: string;
}

/** Settings → Advanced → Publish to the cloud (`GET /api/publish`): never a key, only its masked end. */
export interface PublishSettingsView {
  /** Keys can be kept (the credential store, or the database encrypted). */
  storage: boolean;
  render: {
    keyMasked: string;
    /** The workspaces the key reaches, and the one apps go to. */
    owners: PublishAccount[];
    ownerId?: string;
    region: RenderRegion;
  };
  neon: {
    keyMasked: string;
    orgs: PublishAccount[];
    orgId?: string;
  };
  apps: PublishedApp[];
}

/** What a preview publishes as: the preview's mode, a Dockerfile or a compose file. */
export type PublishKind = 'static' | 'build' | 'server' | 'docker' | 'compose';

/** One step of a publish, in order. `skipped`: not needed this time (the repository exists, say). */
export interface PublishStep {
  id: 'repo' | 'push' | 'database' | 'init' | 'service' | 'build';
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  /** Render's deploy state for `build` (`build_in_progress`…), or what failed. */
  detail?: string;
}

/** An app published from a preview, as Settings and the panel show it. */
export interface PublishedApp {
  id: string;
  name: string;
  conversationId: string;
  /** Its conversation was deleted: the app stays online until it is unpublished. */
  conversationGone?: boolean;
  /** The folder it was published from (the preview's, absolute). */
  folder: string;
  kind: PublishKind;
  serviceType: 'static_site' | 'web_service';
  /** The private GitHub repository it is pushed to, `owner/name`. */
  repo: string;
  repoUrl: string;
  /** Render's service, once made. */
  serviceId?: string;
  dashboardUrl?: string;
  /** Its address on the internet, once Render gave one. */
  url?: string;
  /** The Neon projects of its databases, one per PostgreSQL service. */
  databases: { service: string; projectId: string; name: string }[];
  createdAt: number;
  /** When it last went live. */
  publishedAt?: number;
  state: 'publishing' | 'live' | 'failed';
  error?: string;
  /** The current or last publish's steps (in memory: none after a restart). */
  steps?: PublishStep[];
}

/** A variable the published app gets: from its compose file, its database, or the dialog. */
export interface PublishEnvVar {
  key: string;
  value: string;
  source: 'compose' | 'database' | 'user';
}

/** A Neon database a publish makes: for a compose file's PostgreSQL service, or the checkbox. */
export interface PublishDatabasePlan {
  /** The compose service it stands for; `DATABASE_URL` for the checkbox. */
  service: string;
  database: string;
  role: string;
  pgVersion?: number;
  /** The compose file's init scripts that run on it once, in order. */
  initScripts: string[];
  /** Init scripts that are not run (`.sh`, `.sql.gz`). */
  skippedScripts: string[];
}

/** What publishing a running preview would do (`POST …/preview/:id/publish/plan`). */
export interface PublishPlan {
  kind: PublishKind;
  serviceType: 'static_site' | 'web_service';
  /** The name the dialog starts with: the existing app's, else one from the folder. */
  name: string;
  folder: string;
  /** The app published from this folder already: publishing updates it. */
  existing?: PublishedApp;
  env: PublishEnvVar[];
  databases: PublishDatabasePlan[];
  /** A backend or Dockerfile without compose: a Neon database can be added (`DATABASE_URL`). */
  databaseOptional: boolean;
  /** Render's build and start, as Relay sets them (for the dialog). */
  commands: { build?: string; start?: string; publish?: string; dockerfile?: string };
  /** What Settings still needs for this publish (Neon only when a compose file has PostgreSQL). */
  missing: ('render' | 'render-owner' | 'neon' | 'neon-org')[];
  /** Neon is set up: the checkbox's database can be made. */
  neonReady: boolean;
  github: { login?: string; problem?: typeof GH_MISSING | typeof GH_SIGNED_OUT };
  region: RenderRegion;
}

/** `POST …/preview/:id/publish`. */
export interface PublishRequest {
  name?: string;
  /** The variables the user added or changed (never the database's, which Neon gives). */
  env?: { key: string; value: string }[];
  /** For a backend or Dockerfile without compose: add a Neon database. */
  database?: boolean;
  /** The user confirmed that anyone with its address can open it. */
  public: boolean;
}

/** A folder that can be browsed: a working directory, or an agent's worktree of one (parallel mode). */
export interface FileRoot {
  /**
   * The first working directory's is `cwd` and an agent's worktree of it the agent's id (the team's
   * own, `TEAM_WORKTREE`); for the others, `:` and the working directory's place follow (`cwd:1`,
   * `<agent id>:1`).
   */
  id: string;
  path: string;
  /** Whose worktree it is: an agent's id, or `TEAM_WORKTREE` for the team's own. */
  agentId?: string;
  /** Which working directory it is, or is a worktree of: its place in `cwdsOf()` (absent: 0). */
  cwd?: number;
}

/** Whether Grok trusts a folder (`POST /api/providers/grok/folder-trust`). */
export interface GrokFolderTrust {
  cwd: string;
  /**
   * The folder Grok decides trust for (`NativeSetup.trustFolder`): the repository root when `cwd`
   * is inside one, links resolved. This is the folder that is trusted.
   */
  folder: string;
  /** `folder` is above `cwd` (its repository root): trusting it trusts the whole repository. */
  above: boolean;
  /** Undefined when Grok could not be asked. */
  trusted?: boolean;
}

export interface FileEntry {
  name: string;
  kind: 'dir' | 'file';
  size: number;
  mtime: number;
  /** A symbolic link (to a file or folder inside the root). */
  link?: boolean;
}

export interface FileListing {
  canonicalRoot: string;
  roots: FileRoot[];
  root: string;
  /** Relative to the root, with `/`; '' is the root itself. */
  path: string;
  entries: FileEntry[];
  /** The folder has more entries than are listed. */
  truncated: boolean;
  /** The folder directly holds an eligible preview entry (`FOLDER_PREVIEW_ENTRIES`: `index.html`, `package.json`, `Dockerfile`, or compose file). */
  previewable?: boolean;
  /** The Files panel may change files in this root (edit, new file, upload): never an agent's worktree. */
  writable?: boolean;
  /** Why it may not, when it is a working directory (one that holds Harness Relay, the home folder…). */
  readOnly?: string;
}

export type FilePreviewKind = 'text' | 'image' | 'video' | 'audio' | 'binary';

export interface FilePreview {
  path: string;
  size: number;
  mtime: number;
  kind: FilePreviewKind;
  /** For text: the content (the beginning, when `truncated`). */
  text?: string;
  truncated?: boolean;
  /**
   * For text: `text` is the whole file, decoded without loss: valid UTF-8 without NUL, at most
   * `FILE_LIMITS.maxPreviewBytes` (a UTF-8 byte order mark left out). What the Files panel's Copy
   * contents copies; also through a link, where the preview has no `version`.
   */
  whole?: boolean;
  /**
   * The file's version (a hash of its bytes), when the Files panel can edit it: whole, valid UTF-8 text
   * of at most `FILE_EDIT_LIMITS.maxEditBytes`, reached through no link. A save names it (`FileSaveRequest`).
   */
  version?: string;
}

/**
 * `zipItems` / `zipBytes`: the most files and folders together, and bytes before compression, a folder
 * downloaded as a ZIP file may hold (it is streamed, and stays well under ZIP's 4 GB and 65,535 entries).
 */
export const FILE_LIMITS = { maxEntries: 2000, maxPreviewBytes: 512 * 1024, zipItems: 10_000, zipBytes: 1024 * 1024 * 1024 };

/**
 * Changing files from the Files panel. `maxEditBytes`: the largest text file it edits, in UTF-8 bytes:
 * what its preview shows whole (`maxPreviewBytes`), so that a file it saved always opens for editing
 * again; about 10,000 lines of a CSV, which a phone's text box still edits smoothly and a save sends
 * in one JSON body. `maxUploadBytes`: the largest file uploaded, as for an attachment
 * (`ATTACHMENT_LIMITS.maxBytes`): a phone's photo or a PDF, base64 in one JSON body of about 27 MB.
 * `maxUploadFiles`: the most files and empty folders one pick or drop takes; they go up one at a time.
 * `maxUploadDepth`: the deepest nested subfolder path created under the target folder.
 */
export const FILE_EDIT_LIMITS = {
  maxEditBytes: FILE_LIMITS.maxPreviewBytes,
  maxUploadBytes: 20 * 1024 * 1024,
  maxUploadFiles: 1000,
  maxUploadDepth: 32,
};

/** Saving a text file from the Files panel (`PUT /api/conversations/:id/files/text`). */
export interface FileSaveRequest {
  /** A `FileRoot.id` of a working directory (`cwd` when absent). */
  root?: string;
  /** The file, relative to the root, with `/`. */
  path: string;
  text: string;
  /** The version the text was loaded at (`FilePreview.version`); null makes a new file, refused when one is there. */
  version: string | null;
}

/** Uploading a file into a folder from the Files panel (`POST /api/conversations/:id/files/upload`). */
export interface FileUploadRequest {
  root?: string;
  /** The existing folder, relative to the root ('' = the root). */
  dir: string;
  /**
   * Relative subfolder path inside `dir` to create as needed (from a folder upload, separated with `/`,
   * e.g. `site/css`). Absent or empty writes directly into `dir`.
   */
  subdir?: string;
  name: string;
  /** Base64 contents, as attachments send them. */
  data: string;
  /** Replace a file of that name, which the user agreed to; without it, one there is a 409 `FILE_EXISTS`. */
  replace?: boolean;
}

/** Creating a folder (and any missing parents under `dir`) from the Files panel (`POST /api/conversations/:id/files/folder`). */
export interface FileFolderRequest {
  root?: string;
  /** The existing folder, relative to the root ('' = the root). */
  dir: string;
  /** Relative folder path inside `dir`, separated with `/` (e.g. `site/empty`). */
  path: string;
}

/** A folder ensured in the working directory. */
export interface FileFolderCreated {
  path: string;
  /** Whether the folder (or at least one parent inside `dir`) was created; false when it already existed. */
  created: boolean;
}

/** Deleting a file or a folder (with all it holds) from the Files panel (`DELETE /api/conversations/:id/files`). */
export interface FileDeleteRequest {
  /** A `FileRoot.id` of a working directory (`cwd` when absent). */
  root?: string;
  /** The file or folder, relative to the root, with `/`; never the root itself. */
  path: string;
}

/** What the Files panel deleted. */
export interface FileDeleted {
  path: string;
  kind: 'file' | 'dir';
}

/** A file the Files panel wrote. */
export interface FileWritten {
  path: string;
  size: number;
  mtime: number;
  /** Its version now, for the next save (text files the panel edits). */
  version: string;
}

/** The error `code` (409) for a save whose file changed since it was loaded: reload it. */
export const FILE_CHANGED = 'file-changed';
/** The error `code` (409) for a new file or an upload whose name is taken (`replace` not given). */
export const FILE_EXISTS = 'file-exists';
/** The error `code` (409) for a write while a run may be writing in that folder. */
export const FOLDER_BUSY = 'folder-busy';

/** How many files a folder's ZIP holds, and their size before compression. */
export interface ZipSize {
  files: number;
  bytes: number;
}

/**
 * What downloading a folder as a ZIP file would hold (`GET …/files/zip/check`): `all` of it, or null
 * when that is more than FILE_LIMITS allows; then, for a folder in a git repository, only what git
 * does not ignore (`unignored`; null when that is too much too, or the folder is not in a repository).
 */
export interface ZipCheck {
  all: ZipSize | null;
  unignored?: ZipSize | null;
}

/**
 * The largest shared page, in UTF-8 bytes. A shared page is a secret GitHub gist that Harness Relay's
 * viewer reads from GitHub's raw files, which serve a gist's file whole up to 10 MB (a larger one only
 * through git): a page of 9.9 MB went up with `gh gist create` and came back from them the same, also
 * one of nothing but tags. (It was 1 MB while shares were read on gistpreview.github.io, which reads
 * GitHub's API: that cuts a file's content off at 1 MB.)
 */
export const SHARE_MAX_BYTES = 10_000_000;

/** Maximum number of task conversation subpages included in a single shared project gist. */
export const SHARE_PROJECT_TASKS_MAX = 50;

/** Whether a shared page is a single conversation or a multi-page project. */
export type ShareKind = 'conversation' | 'project';

/** Which optional overview sections a project share includes on `index.html`. */
export interface ProjectShareSections {
  goal: boolean;
  map: boolean;
  board: boolean;
  messages: boolean;
  ledger: boolean;
}

/**
 * A file linked from a shared project: either a reply's file link inside one of the project's
 * included tasks (`kind: 'reply'`), or one of the project's own goal attachments (`kind: 'goal'`).
 */
export type ProjectShareFileRef =
  { kind: 'reply'; conversationId: string; messageId: string; path: string } | { kind: 'goal'; attachmentId: string; name: string };

/** One task conversation HTML subpage uploaded alongside `index.html` in a project share gist. */
export interface ProjectSharePageInput {
  /** Gist filename (`task-1.html`..`task-9999.html`). */
  file: string;
  /** The rendered zero-JS HTML document for this task conversation. */
  html: string;
}

/**
 * Where a shared conversation can be read: the page (`url`, on Harness Relay's viewer, `shareViewerUrl()`
 * in src/shared/share.ts; on gistpreview.github.io for a share made before it) and its gist (`id`, and
 * `gistUrl` on GitHub). `filesGist`: the id of the
 * second secret gist that holds the files the page links to, when files went along (kept apart from the
 * page: see shareToGist() in src/server/share.ts).
 */
export interface ShareLink {
  id: string;
  url: string;
  gistUrl: string;
  filesGist?: string;
}

/** A browser signed in to Harness Relay (Settings → Advanced → Signed-in browsers). */
export interface AuthSessionView {
  id: string;
  /** A mobile browser that is still signed in, and whether it has a page in front. */
  phone?: 'paired' | 'online';
  /** Its browser and system, from its User-Agent when it signed in ("Chrome · macOS"). */
  label: string;
  createdAt: number;
  lastUsedAt: number;
  /** The browser asking. */
  current: boolean;
}

/**
 * Why Harness Relay stopped the team and handed the chat back to the user, in a note of its own: the relay's
 * handoffs ran out (`relay`, `ConversationSettings.maxHops`), a background job ended after jobs had woken the
 * team too many times in a row (`job-wakes`, the runtime limit `jobWakesInARow`), the team checks still failed
 * after their automatic fixes (`checks`, the runtime limit `checkAutoFixes`), or a project's other tasks woke
 * this one too many times in a row (`task-wakes`, `TASK_LIMITS.wakes`), or a task of a project whose tasks the user
 * reviews (`TaskReview` `manual`) finished and waits for the user's review (`task-review`: approved, its held messages
 * go out and the tasks that depend on it may start, `Orchestrator.approveTask()`). The team goes on only when the user
 * says so (a message, Let the team continue, a project's Read now, or a check result they skip or that passes
 * for `checks`): the chat needs the user until then (`ConversationSummary.handedBack`, the alert `handback`),
 * and nothing Harness Relay sends by itself starts it meanwhile (`relayMade()` in `src/shared/handBack.ts`).
 */
export const HAND_BACK_REASONS = [
  'relay',
  'job-wakes',
  'checks',
  'task-wakes',
  'task-permission',
  'task-reply-cycle',
  'task-reply-timeout',
  'expired-approval',
  'task-review',
  'task-unshared',
  'budget',
  'health',
  'idle',
] as const;
export type HandBackReason = (typeof HAND_BACK_REASONS)[number];

/**
 * What a browser is alerted to (`src/shared/notify.ts`): the team's reply ended (`done`) or ended with
 * an error (`error`); an agent asks to do something its permission does not cover (`approval`), the
 * lead agent's team waits to be confirmed (`confirm`), an agent asked the user something (`answer`), a
 * tracked goal is held up and needs the user (`blocked`), Harness Relay stopped the team at one of its
 * limits and handed the chat back to the user (`handback`, `HandBackReason`), the lead member
 * suggested task adjustments for an ongoing project (`adjustments`), or a CLI account's sign-in
 * expired during a run (`auth`). The notification inbox keeps these kinds alone.
 */
export const ALERT_KINDS = [
  'done',
  'error',
  'approval',
  'confirm',
  'answer',
  'blocked',
  'handoff',
  'handback',
  'adjustments',
  'brief',
  'briefError',
  'workspaceAsk',
  'workspaceAskError',
  'auth',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/**
 * A notification in the inbox (the bell beside the sidebar's collapse button): an alert the team gave
 * (`src/shared/notify.ts`), kept by the server (`src/server/inbox.ts`) whether or not a browser was
 * open, for every signed-in browser alike. Targets either a conversation (`conversationId`) or a
 * project (`groupId`, for `adjustments`). The newest first; removed with its conversation or project.
 */
export interface InboxItem {
  id: string;
  /** The conversation it is about (absent for a project notification, which names `groupId` instead). */
  conversationId?: string;
  /** The project it is about (`kind: 'adjustments'`). */
  groupId?: string;
  /** The conversation's title or the project's name now. */
  title: string;
  kind: AlertKind;
  /** The agent it is about (`alertDetail`), when the conversation tells. */
  agent?: string;
  /** What the agent said (a reply, its error, a question), asks to do, or suggested as one short line. */
  text?: string;
  createdAt: number;
  /** Seen: its chat or project was opened since, or it was marked read. */
  read: boolean;
}

/** An unread project adjustment notification, for page-level alerts (`PageAlerts`). */
export interface InboxProjectAdjustment {
  /** The notification's id (unique per proposal). */
  id: string;
  /** The project's group id. */
  groupId: string;
  /** The project's name now. */
  title: string;
  /** Compact summary of the suggested changes, if any. */
  text?: string;
}

/** An unread background project brief synthesis notification (`ready` or `failed`), for `PageAlerts` and `GlobalBriefStrip`. */
export interface InboxProjectBrief {
  /** The notification's id. */
  id: string;
  /** The discovery chat whose brief synthesis finished or failed. */
  conversationId: string;
  /** The project's group id. */
  groupId: string;
  /** The project's name now (falls back to the discovery chat's title). */
  title: string;
  kind: 'brief' | 'briefError';
  /** Compact summary of the synthesized brief or failure reason. */
  text?: string;
}

/** An in-progress background project brief synthesis, for the cross-screen status strip (`GlobalBriefStrip`). */
export interface ActiveBriefSynthesis {
  version: string;
  conversationId: string;
  groupId: string;
  /** The project's name now. */
  title: string;
}

/** An unread global Ask-the-Lead background reply/error notification, for `PageAlerts` and sidebar button indicators. */
export interface InboxWorkspaceAsk {
  /** The notification's id. */
  id: string;
  kind: 'workspaceAsk' | 'workspaceAskError';
  /** The lead member label that answered (or failed). */
  agent?: string;
  /** Compact snippet of the answer or failure reason. */
  text?: string;
}

/** What the bell shows without the list (`GET /api/notifications/summary`). */
export interface InboxSummary {
  /** How many are unread. */
  unread: number;
  /** The conversations with unread notifications: opening one's chat marks them read. */
  unreadIn: string[];
  /** The projects with unread notifications: opening one's board marks them read. */
  unreadProjects?: string[];
  /** The newest notification's id: an open list loads again when it changes. */
  newest?: string;
  /** Active items in the Needs attention tab (`items.length + truncated`); absent when 0. */
  attentionCount?: number;
  /** Suggestions to explore the user has not seen yet (Labs, `src/server/suggestions.ts`); absent: none. */
  suggestions?: InboxSuggestions;
  /** Labs proactive suggestions the user has not seen yet (`src/server/proactive.ts`); absent: none. */
  proactive?: InboxProactive;
  /** Total active suggestions shown in the Suggestions tab (waiting + recent auto-explored); absent when 0. */
  suggestionsCount?: number;
  /** Unread project adjustment notifications, newest first (for `PageAlerts`); absent: none. */
  projectAdjustments?: InboxProjectAdjustment[];
  /** Unread project brief synthesis notifications (`brief` / `briefError`), newest first; absent: none. */
  projectBriefs?: InboxProjectBrief[];
  /** In-progress background project brief syntheses (`state === 'synthesizing'`), newest first; absent: none. */
  briefSynthesizing?: ActiveBriefSynthesis[];
  /** Unread global Ask-the-Lead completion/error notifications, newest first; absent: none. */
  workspaceAsks?: InboxWorkspaceAsk[];
  /** True while a global Ask-the-Lead background run is currently streaming. */
  workspaceAskRunning?: boolean;
}

/** The suggestions the inbox has for the user that they have not seen yet. */
export interface InboxSuggestions {
  /** How many: waiting for an answer, or explored without asking. */
  unread: number;
  /** The newest one's id and topic: the page tells the user of it once, and an open list loads again. */
  newest: string;
  topic: string;
}

/** Labs proactive items the inbox has for the user that they have not seen yet. */
export interface InboxProactive {
  /** How many waiting items have not been read yet. */
  unread: number;
  /** The newest waiting item's id and title: `PageAlerts` tells the user once, and an open Inbox reloads. */
  newest: string;
  title: string;
}

/**
 * Which notifications `POST /api/notifications/read` marks read: these, those of one conversation,
 * those of one project, the global Ask Lead panel, or all notifications.
 */
export type InboxReadRequest =
  { ids: string[] } | { conversationId: string } | { groupId: string } | { workspaceAsk: true } | { all: true };

// ---------- Suggestions to explore (Settings → Advanced → Labs) ----------

/**
 * A CLI whose own sessions, run outside Harness Relay, a pass may read when the user allows it
 * (`SuggestionSettings.outside`, `src/server/outsideHistory.ts`: a reader for each): the user's own prompts only.
 */
export type OutsideCli = Provider;

/** Where a suggestion came from: a chat in Harness Relay, or a session the user had with a CLI outside it. */
export type SuggestionSource =
  | { kind: 'chat'; conversationId: string; title: string }
  | { kind: 'outside'; cli: OutsideCli; /** The session's folder (its project). */ project?: string; at: number };

/**
 * Where a suggestion stands: waiting for the user's answer, explored (a chat of its own, which the user
 * asked for or, with `autoExplore`, Harness Relay started at once), or declined ("Not interested").
 */
export type SuggestionState = 'waiting' | 'explored' | 'declined';

/**
 * A topic the lead agent found the user may want to look into further, from their chats (and, unless the
 * user turned it off, their sessions outside Harness Relay). What the user answers is given to later passes, so
 * that they suggest more of what was explored and less of what was declined.
 */
export interface Suggestion {
  id: string;
  /** A few words: what to explore. */
  topic: string;
  /** Why the user may care, from what they said: one or two sentences. */
  why: string;
  /** The message that starts the exploration, as the user would ask it. */
  prompt: string;
  sources: SuggestionSource[];
  state: SuggestionState;
  /** Explored without asking (`autoExplore`). */
  auto?: boolean;
  /** The chat that explores it (absent before; the chat may have been deleted since). */
  conversationId?: string;
  /** The folder its exploration works in: the chats' it came from, when they share one. */
  cwd?: string;
  /** Why the user declined it, in their words (optional). */
  reason?: string;
  createdAt: number;
  /** When the user explored or declined it (an automatic exploration: when it started). */
  answeredAt?: number;
  /** Seen in the inbox, or answered. */
  read: boolean;
}

export interface SuggestionSettings {
  /** On by default (unless `RELAY_SUGGESTIONS=off`); off, no pass runs and nothing is read. */
  enabled: boolean;
  /**
   * Explore each new suggestion at once, in unattended mode (approvals refused, isolated worktree when a
   * folder allows edits; read-only otherwise: `Orchestrator.startExploration`), and tell the user when its
   * reply is done. Off by default.
   */
  autoExplore: boolean;
  /**
   * Also read the user's own sessions with the coding-agent CLIs outside Harness Relay
   * (`src/server/outsideHistory.ts`). On by default.
   */
  outside: boolean;
}

/** The last pass: when, how much it read, how many it suggested, or why it failed. */
export interface SuggestionPass {
  at: number;
  /** Chats and outside sessions it read. */
  chats: number;
  outside: number;
  made: number;
  /** Too little new since the pass before: the lead agent was not asked. */
  quiet?: boolean;
  error?: string;
}

/** A folder outside sessions are read from, as Settings shows it. */
export interface OutsideFolder {
  cli: OutsideCli;
  path: string;
  /** It is there now. */
  found: boolean;
}

export interface SuggestionsView {
  settings: SuggestionSettings;
  /** Every suggestion kept: the waiting ones first, then the newest. */
  suggestions: Suggestion[];
  /** The exploration chats still there, by id, with their titles now. */
  chats: Record<string, string>;
  lastPass?: SuggestionPass;
  /** The lead agent is looking through the chats now. */
  looking: boolean;
  outsideFolders: OutsideFolder[];
}

export const SUGGESTION_LIMITS = {
  /** Suggestions one pass makes, at most. */
  perPass: 3,
  /** Waiting suggestions at once: no pass runs while this many wait for the user. */
  maxWaiting: 5,
  /** A pass by itself at most once in this many hours, once enough is new. */
  everyHours: 24,
  /** The user's messages (in chats or, when allowed, outside) new since the last pass, before one runs by itself. */
  minNewMessages: 3,
  topicChars: 120,
  whyChars: 600,
  promptChars: 2000,
  reasonChars: 500,
  /** Chats one pass reads (the latest changed), how much of each, and in all. */
  chats: 20,
  chatChars: 2000,
  chatsChars: 24_000,
  /** The first pass reads chats changed in the last this many days. */
  firstDays: 14,
  /** Outside sessions one pass reads (the latest changed), how much of each, and in all. */
  outsideSessions: 20,
  outsideChars: 800,
  outsideTotalChars: 10_000,
  /** Answered suggestions a pass is told about (the newest). */
  feedback: 40,
  /** Suggestions kept: past it, the oldest answered ones go. */
  kept: 300,
} as const;

// --- Experience distillation (periodic skill dreaming) ----------------------------------------

export type ExperienceScope = 'global' | 'project';
export type DistilledSkillState = 'pending' | 'active' | 'archived' | 'declined';
export type ExperiencePatternState = 'observing' | 'promoted' | 'dismissed';
export type DistillOp = 'create' | 'refine' | 'retire';
export type DistillDecision = 'block' | 'propose' | 'auto-apply';

/** Settings for Settings → Members → Lead member → Experience distillation. */
export interface ExperienceSettings {
  /** Master switch (on unless `RELAY_EXPERIENCE_DISTILLATION=off`). */
  enabled: boolean;
  /** Run dreaming consolidation automatically in the background once cadence and new-evidence gates are met. */
  autoDream: boolean;
  /** Also read the user's own sessions with coding-agent CLIs outside Harness Relay (`outsideHistory.ts`). */
  outside: boolean;
  /** Auto-apply refinements / trigger tightening on unedited active distilled skills (with version snapshot + rollback). New skills and user-edited skills ALWAYS wait for confirmation. */
  autoApplyRefines: boolean;
}

export type ExperienceEvidenceSource =
  | { kind: 'chat'; conversationId: string; title?: string }
  | { kind: 'outside'; cli: OutsideCli; project?: string; sourceKey?: string }
  | { kind: 'memory'; noteId: string };

export interface ShadowEvalResult {
  positiveTotal: number;
  positiveMatched: number;
  negativeTotal: number;
  negativeFalseTriggers: number;
  passed: boolean;
  checkedAt: number;
}

export interface DistilledSkillTelemetry {
  attachedCount: number;
  usedCount: number;
  dismissedCount: number;
  lastAttachedAt?: number;
  lastUsedAt?: number;
  lastDismissedAt?: number;
}

export interface DistilledSkillProposal {
  op: 'refine' | 'retire';
  name?: string;
  description?: string;
  whenToUse?: string;
  doNotUseWhen?: string;
  body?: string;
  reason?: string;
  shadowEval?: ShadowEvalResult;
  at: number;
}

export interface DistilledSkill {
  id: string;
  slug: string;
  name: string;
  description: string;
  whenToUse: string;
  doNotUseWhen: string;
  body: string;
  scope: ExperienceScope;
  /** Original folder path when `scope === 'project'`. */
  cwd?: string;
  /** Canonical normalized folder path for hard-filtering when `scope === 'project'`. */
  normalizedCwd?: string;
  state: DistilledSkillState;
  /** Disk folder `<dataDir>/skills/distilled/<slug>` once materialized and registered. */
  skillPath?: string;
  /** SHA-256 of the last SKILL.md written by Harness Relay; divergence marks the skill user-edited. */
  contentHash?: string;
  /** True once the user edits SKILL.md on disk or via the UI: dreaming never auto-overwrites it. */
  userEdited: boolean;
  evidenceCount: number;
  evidenceSources: ExperienceEvidenceSource[];
  shadowEval?: ShadowEvalResult;
  telemetry: DistilledSkillTelemetry;
  /** Pending refinement (for user-edited skills or when autoApplyRefines is off) or retirement awaiting user decision. */
  proposal?: DistilledSkillProposal;
  currentVersion: number;
  declinedReason?: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export interface DistilledSkillVersion {
  id: string;
  skillId: string;
  version: number;
  name: string;
  description: string;
  whenToUse: string;
  doNotUseWhen: string;
  body: string;
  contentHash: string;
  author: 'lead' | 'user' | 'rollback';
  reason?: string;
  createdAt: number;
}

export interface ExperiencePattern {
  id: string;
  title: string;
  summary: string;
  scope: ExperienceScope;
  cwd?: string;
  normalizedCwd?: string;
  evidenceCount: number;
  evidenceSources: ExperienceEvidenceSource[];
  state: ExperiencePatternState;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
}

export interface ExperienceDreamRun {
  id: string;
  startedAt: number;
  endedAt: number;
  auto: boolean;
  dryRun: boolean;
  scannedChats: number;
  scannedOutside: number;
  scannedMemories: number;
  observed: number;
  created: number;
  autoRefined: number;
  proposedRefines: number;
  retired: number;
  shadowBlocked: number;
  summary?: string;
  error?: string;
}

export interface ExperienceEpisodeDigest {
  sourceKey: string;
  sourceKind: 'chat' | 'outside';
  sourceId: string;
  title: string;
  cwd?: string;
  normalizedCwd?: string;
  digestText: string;
  sourceUpdated: number;
  createdAt: number;
}

export interface ExperienceDryRunPreview {
  scannedChats: number;
  scannedOutside: number;
  scannedMemories: number;
  newDigests: number;
  stalePatterns: number;
  lowPrecisionSkills: { id: string; name: string; attachedCount: number; usedCount: number; dismissedCount: number }[];
  summary: string;
}

export interface ExperienceView {
  settings: ExperienceSettings;
  skills: DistilledSkill[];
  patterns: ExperiencePattern[];
  versions: Record<string, DistilledSkillVersion[]>;
  chats: Record<string, string>;
  dreamRuns: ExperienceDreamRun[];
  lastDream?: ExperienceDreamRun;
  dreaming: boolean;
  pendingCount: number;
  outsideFolders: OutsideFolder[];
}

/** Lifecycle phase of an experience distillation pass (mirrors `DistillPassPhase` in `bend/experience.bend`). */
export type DistillPassPhase = 'idle' | 'reading' | 'asking-lead';

export const EXPERIENCE_LIMITS = {
  /** Automatic dreaming cadence cooldown (hours). */
  dreamHours: 24,
  /** Minimum new finished chats or outside sessions since last dream before auto-dream fires. */
  minNewEpisodes: 3,
  /** Minimum distinct evidence episodes/sources before a pattern may become a pending skill. */
  minEvidence: 2,
  /** Maximum active distilled skills kept at once to preserve high signal-to-noise. */
  maxActiveSkills: 16,
  /** Maximum pending skill proposals awaiting confirmation at once. */
  maxPendingSkills: 5,
  /** Maximum observing patterns kept in the buffer. */
  maxPatterns: 30,
  /** Observing patterns unseen for this many days decay automatically. */
  patternDecayDays: 30,
  /** Maximum versions retained per distilled skill for rollback. */
  maxVersionsPerSkill: 15,
  /** Skill field budgets. */
  nameChars: 80,
  descriptionChars: 320,
  triggerChars: 240,
  bodyChars: 3500,
  summaryChars: 500,
  /** Episode scan budgets per dream pass. */
  maxChatsPerPass: 24,
  maxChatDigestChars: 1200,
  maxOutsideSessions: 20,
  maxOutsideChars: 800,
  maxOutsideTotalChars: 10_000,
  maxMemoriesPerPass: 60,
  firstDays: 21,
  /** Shadow replay sample sizes. */
  shadowPositiveSamples: 4,
  shadowNegativeSamples: 6,
} as const;

/** Quiet hours for push notifications: defers non-urgent pushes until the window ends. */
export interface QuietHours {
  enabled: boolean;
  /** Local hour (0–23) when quiet hours begin (inclusive). */
  startHour: number;
  /** Local hour (0–23) when quiet hours end (exclusive); may be smaller than `startHour` for overnight windows. */
  endHour: number;
  /** Optional IANA time zone (defaults to the server's local time zone). */
  timeZone?: string;
}

/**
 * Which alerts a browser wants (Settings → Notifications): replies that ended (`done` and `error`),
 * what needs the user (`approval`, `confirm`, `answer`), with a sound or without, and optional quiet hours.
 */
export interface AlertPrefs {
  done: boolean;
  needs: boolean;
  sound: boolean;
  quietHours?: QuietHours;
}

/**
 * The error code of `PUT /api/push/subscription` for a subscription its push service said is gone
 * (409): the browser drops it and subscribes anew.
 */
export const PUSH_GONE = 'push-gone';

/**
 * The same for a subscription another signed-in browser has (409): this browser, signed in anew while
 * its old session lives on, drops it and subscribes anew.
 */
export const PUSH_TAKEN = 'push-taken';

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it (`PUT /api/push/subscription`). */
export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Whether this server can send push notifications (`GET /api/push`): the public key browsers subscribe
 * with (VAPID, base64url), or why it cannot (its key could not be saved in the database, say).
 */
export interface PushStatus {
  publicKey?: string;
  error?: string;
}

/** What a push notification carries (encrypted for its browser), and what the service worker shows. */
export interface AlertPayload {
  title: string;
  body: string;
  /** One notification per conversation: a newer one replaces it. */
  tag: string;
  /** Where clicking it goes (the chat, `#/c/<id>`). */
  url: string;
  /** No sound (sound off in Settings → Notifications). */
  silent: boolean;
  kind: AlertKind | 'test';
}

/** A conversation or project put on the web, as Harness Relay keeps track of it (Settings lists them to remove). */
export interface SharedPage extends ShareLink {
  /** Whether this share is a single conversation (default) or a multi-page project. */
  kind?: ShareKind;
  conversationId: string;
  /** The project's group id when `kind === 'project'`. */
  groupId?: string;
  /** The conversation's or project's title when it was shared. */
  title: string;
  /** Shared up to and including this agent reply; the whole conversation without it. */
  upTo?: { messageId: string; agentName: string };
  createdAt: number;
  /** The conversation was deleted since (its page is still on the web). */
  conversationGone?: boolean;
  /** The project was deleted or turned back into a plain group since (its page is still on the web). */
  groupGone?: boolean;
  /** How many task conversation subpages went along with a project share. */
  tasks?: number;
  /** How many files its replies link to went along, in the files gist (none: left out). */
  files?: number;
  /**
   * The files went up but the page could not, and their gist could not be deleted either: `id` and
   * `gistUrl` are then the files gist's (`url` is empty, `gistUrl` too when GitHub gave no address).
   */
  unfinished?: boolean;
}

/**
 * A file a shared page links to: the reply whose link it is, and the path as that link has it (what
 * the reply's `…/download?path=` would serve).
 */
export interface ShareFileRef {
  messageId: string;
  path: string;
}

/**
 * Why a linked file cannot go along with a shared page: not there (or a folder), outside the chat's
 * folders (or in `.git`), or larger than SHARE_FILE_MAX_BYTES. Any kind of file can go: text, PDF,
 * slides, images, archives (they are pushed into the files gist with git).
 */
export type ShareFileProblem = 'missing' | 'outside' | 'too-large';

/** The error code of a share refused for a file that can no longer go along (it changed since it was checked). */
export const SHARE_FILE_REFUSED = 'share-file-refused';

/**
 * A file the shared messages link to, as `POST …/share/files` found it: `refs` are the links (their
 * places in the request) that point to it, `name` and `path` as the first of them has it. `size` when
 * it is there; `problem` when it cannot go along.
 */
export interface ShareFileInfo {
  name: string;
  path: string;
  size?: number;
  problem?: ShareFileProblem;
  refs: number[];
}

/**
 * The largest file a shared page can take along, in bytes: the largest file GitHub recommends for a
 * repository (a gist is one), well under the 100 MB it refuses.
 */
export const SHARE_FILE_MAX_BYTES = 50_000_000;

/** The most a shared page can take along in all, in bytes (read into memory to go up), and in files. */
export const SHARE_FILES_MAX_BYTES = 100_000_000;
export const SHARE_FILES_MAX = 20;

/** The most file links one check (`POST …/share/files`) or share looks at. */
export const SHARE_FILE_LINKS_MAX = 100;

/**
 * The room a link to a file in the gist may take on the page, in bytes: the page leaves this much for
 * each one, so it still fits in SHARE_MAX_BYTES once the links point at GitHub.
 */
export const SHARE_FILE_URL_MAX = 512;

/**
 * Technical explanation depth: how agents frame technical details, trade-offs, and requirements questions.
 * - `plain`: Plain language & user-visible outcomes first; avoid asking pure implementation details (default).
 * - `balanced`: Plain impact first with key trade-offs and sensible technical defaults.
 * - `technical`: Full engineering & architectural detail.
 */
export const TECH_DEPTHS = ['plain', 'balanced', 'technical'] as const;
export type TechDepth = (typeof TECH_DEPTHS)[number];

export interface ConversationSettings {
  mode: Mode;
  /** Number of rounds for roundtable / parallel mode. */
  rounds: number;
  /** Maximum number of agent turns per user message in relay mode. */
  maxHops: number;
  permission: Permission;
  /** Working directory shared by all agents: the first one, where they start (see `extraCwds`). */
  cwd: string;
  /**
   * The conversation's other working directories, after `cwd` (absent: none). Each is the agents' as
   * `cwd` is: given to every CLI with the same access, made a git repository, snapshotted around
   * each turn, locked while agents write, and in parallel mode given a worktree of its own.
   */
  extraCwds?: string[];
  /**
   * Auto team: before the team answers a new question, the lead agent (Settings) chooses the team for
   * it from the question and the conversation so far — keeping the current team, using a template as
   * it is, adapting one, or designing a new team. Every conversation started in the app has it.
   */
  autoTeam?: boolean;
  /** Auto team: the lead agent's team answers at once, without waiting for the user to confirm it. */
  autoConfirm?: boolean;
  /**
   * Lead review: once the team has answered, the lead agent (Settings) reads its new replies, points out
   * what the user should look at closely, and suggests the next steps (`LeadReview`). Any conversation
   * may have it, with or without auto team. On in every new chat the New chat and New schedule pages
   * make (off for one made through the API without it); only the user switches it (the New
   * chat and New schedule pages, Team settings, the team design card), for the question being answered
   * and the ones after it.
   */
  leadReview?: boolean;
  /**
   * Technical explanation depth (`plain` = plain language & outcomes first, `balanced` = plain impact + key trade-offs,
   * `technical` = full engineering detail). Absent: inherits from the project default, then global Settings (`SettingsView.techDepth`).
   */
  techDepth?: TechDepth;
  /**
   * What happens when an agent wants to do something its permission does not cover: ask the user in
   * the chat (default), have the lead agent review it and ask the user only about what it judges
   * potentially unsafe (`auto`, "Approve for me", kept with Edit only: `permissionLevel()`), or refuse
   * automatically.
   */
  approvals?: Approvals;
  /**
   * Steering: a message the user sends while members are working goes into their running turns, as the
   * mode allows and as their CLIs can take one (`STEER_PROVIDERS`), instead of waiting in the queue for
   * the next turn: in roundtable and relay mode into the turn of the member speaking now; in parallel
   * mode into every turn of the round at once, only when all of them are still running and can take it.
   * Otherwise it waits in the queue as before. Off by default; switched in Team settings, any time.
   */
  steer?: boolean;
  /**
   * Team checks: what Harness Relay itself checks the team's work against once the team has answered,
   * whichever CLI each member runs on (`CheckList`). Copied from a template with the team; once the
   * conversation has a list, a new team or template leaves it as it is.
   */
  checks?: CheckList;
}

/**
 * The rules of a conversation's team checks (`ConversationSettings.checks`), each one optional. Harness
 * Relay checks them itself, after the team's turns (and before the lead agent's review), in runs that
 * may write (edit or full access); it reports what it found and never undoes anything.
 */
export interface CheckList {
  /**
   * Files the team may not change, in each working directory, as gitignore-like patterns: `*` and `?`
   * within a name, `**` across folders, a pattern without `/` matching a name at any depth, a trailing
   * `/` a whole folder. Ignored files count too (`.env`, `*.pem`): they are compared on disk.
   */
  protectedPaths?: string[];
  /**
   * A regular expression (JavaScript) every commit's subject the team makes must match. Checked in
   * roundtable and relay mode only (parallel mode applies its results without their commits).
   */
  commitPattern?: string;
  /**
   * Commands that must succeed (a test suite, a linter, a team script), each run once the team has
   * answered, in roundtable and relay mode, after a run that changed something. Below full access they
   * run in Harness Relay's own sandbox (no network), which fails closed; with full access without one,
   * as the agents ran. Not on Windows yet.
   */
  commands?: CheckCommand[];
  /**
   * Commands Harness Relay runs around the members' own tool calls, as they happen (`CheckHook`): before
   * a call, which a failing one refuses, and after it, whose failure goes back to the agent. Each CLI's
   * adapter has its CLI call them as far as it can (`HOOK_PROVIDERS`); below full access they run in
   * Harness Relay's own sandbox, as the commands do. In runs that may write; not on Windows yet.
   */
  hooks?: CheckHook[];
  /**
   * The app the team builds must open in Harness Relay's preview: once the team has answered, every
   * folder a turn of the run added or changed an app's file in (`isAppEntry`) must run as a preview
   * does (a Dockerfile or compose file, an npm project with its lockfile and script, an index page).
   * A run that made no app has nothing to check.
   */
  previewApp?: true;
  /**
   * A result that did not pass goes back to the team by itself: the member whose turn broke it (else
   * the last one that changed files) is asked to fix it, as the card's button asks, at most
   * `CHECK_LIMITS.autoFixes` times in a row; then the card waits for the user. Not in a run a schedule
   * started that nobody watched, nor once the user stopped the team.
   */
  autoFix?: true;
  /**
   * The default from Settings (`SettingsView.checksDefault`), copied into a new chat or automation as it
   * was made and not changed since: a template the lead agent picks that has a list of its own replaces
   * it. Any change to the list drops it; a default, a template and an empty list never have it.
   */
  fromDefault?: true;
}

/** A command a check list runs (`CheckList.commands`). */
export interface CheckCommand {
  /** Stable within its list, for its results. */
  id: string;
  /** What to run: a shell command line (`sh -c`), such as `npm test` or `npm run lint && npm test`. */
  run: string;
  /** Where to run it: a folder relative to the first working directory (absent: that directory), or a full path inside one of them. */
  cwd?: string;
  /** Minutes before it is stopped (`CHECK_LIMITS.timeoutMin` when absent). */
  timeoutMin?: number;
  /**
   * In the sandbox (below full access) on macOS: let it listen on and connect to every local port, which
   * a test with a server of its own needs. It then reaches every service on this computer's own address,
   * Harness Relay's API among them. Off by default; nothing changes on Linux, where the sandbox has a
   * loopback of its own.
   */
  localPorts?: boolean;
  /**
   * In the sandbox on Linux: let it open any Unix socket, which a test with a socket of its own needs. It
   * then reaches every socket it can name (Docker's, an ssh agent's, the session bus). Off by default; on
   * macOS its own temporary folder's sockets are always allowed.
   */
  unixSockets?: boolean;
}

/** Which of a member's tool calls a hook runs around: its commands, its own file changes, or every call. */
export type HookTools = 'command' | 'edit' | 'any';

/**
 * A hook a check list runs around the members' tool calls (`CheckList.hooks`): a shell command line,
 * given the call in its environment (`RELAY_HOOK_*`, `hookEnv()`) and run as a check's command is.
 * `before`: exit 0 lets the call run; anything else (a non-zero exit, a time limit, a sandbox that
 * cannot start) refuses it, its output the reason the agent gets. `after`: the call has run; a non-zero
 * exit sends its output back to the agent, to act on.
 */
export interface CheckHook {
  /** Stable within its list. */
  id: string;
  when: 'before' | 'after';
  tools: HookTools;
  /** What to run (`sh -c`), such as `./scripts/allow-command.sh` or `npx prettier --check "$RELAY_HOOK_FILES"`. */
  run: string;
  /** Where to run it: a folder relative to the first working directory (absent: that directory). */
  cwd?: string;
  /** Seconds before it is stopped (`CHECK_LIMITS.hookTimeoutSec` when absent). */
  timeoutSec?: number;
}

/**
 * The CLIs whose adapters run the team's hooks around their tool calls (`RunOptions.hooks`): the others'
 * members work without them, and the chat says so.
 */
export const HOOK_PROVIDERS: readonly Provider[] = ['claude', 'codex', 'copilot', 'muse', 'pi'];

/**
 * The CLIs whose adapters can send a message into a running turn (steering, `ConversationSettings.steer`,
 * `RunOptions.onSteer`): Claude Code (a user message on its stream-json input, `priority: "next"`), Codex
 * (`turn/steer`), Grok (`x.ai/interject`), Antigravity (another `session/prompt`), Goose
 * (`_goose/unstable/session/steer`) and Pi (its `steer` command). Cursor cannot (a new prompt cancels the
 * running one); OpenCode, Cline, OpenHands, Copilot and Muse Code count as cannot until a run shows otherwise.
 */
export const STEER_PROVIDERS: readonly Provider[] = ['claude', 'codex', 'grok', 'antigravity', 'goose', 'pi'];

/**
 * How many protected path patterns a list may have, the longest pattern and commit pattern, how many
 * commands, the longest command line and folder, and a command's time limit in minutes (default, most);
 * how many hooks, and a hook's time limit in seconds (default, most).
 */
/** How many automatic fixes team checks may try in a row by default, unless `RELAY_CHECK_AUTO_FIXES` or Settings says otherwise. */
export const DEFAULT_CHECK_AUTO_FIXES = 3;

export const CHECK_LIMITS = {
  protectedPaths: 50,
  pattern: 300,
  commitPattern: 500,
  commands: 10,
  command: 1000,
  folder: 500,
  timeoutMin: 10,
  maxTimeoutMin: 60,
  hooks: 10,
  hookTimeoutSec: 60,
  maxHookTimeoutSec: 600,
  autoFixes: DEFAULT_CHECK_AUTO_FIXES,
};

/** The commit pattern the Conventional Commits button fills in. */
export const CONVENTIONAL_COMMIT_PATTERN = '^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\\([\\w./-]+\\))?!?: \\S';

/**
 * Where a check stands: `running`; `passed`; `failed`, the team broke the rule; `error`, it could not be
 * checked (a git error, a working directory that is gone: never a pass); `na`, there was nothing to
 * check (no commit was made, the mode does not keep commits).
 */
export type CheckStatus = 'running' | 'passed' | 'failed' | 'error' | 'na';

/** The rules a team check result reports on. */
export type CheckRuleKind = 'paths' | 'commits' | 'command' | 'preview';

/** Something a check found: a protected file changed, or a commit whose subject does not match. */
export interface CheckFinding {
  /** paths: the file, relative to its working directory (`/`-separated). */
  path?: string;
  /** paths: added, changed or removed. */
  change?: 'added' | 'changed' | 'removed';
  /** The working directory it is in (its folder name), when the conversation has more than one. */
  folder?: string;
  /** commits: the commit (abbreviated) and its subject. */
  commit?: string;
  subject?: string;
  /** The member whose turn it happened in, as named then; absent: it cannot be told (parallel mode, between turns). */
  by?: string;
  /** paths: in the member's own worktree (parallel mode), not in the working directory yet: applying its result brings it. */
  worktree?: boolean;
  /** preview: why the app in `path` (its folder) cannot run in a preview. */
  problem?: string;
}

/** One rule's result. */
export interface CheckOutcome {
  rule: CheckRuleKind;
  status: CheckStatus;
  /** Why it could not be checked (`error`) or why there was nothing to check (`na`), in the user's language. */
  reason?: string;
  /** What it found (at most `CHECK_RESULT_LIMITS.findings`; `more` counts the rest). */
  findings?: CheckFinding[];
  more?: number;
  /** command: which one (`CheckCommand.id`), and its command line as it was run. */
  commandId?: string;
  command?: string;
  /** command: how it ended (`exitCode` null: it was stopped), and how long it took. */
  exitCode?: number | null;
  durationMs?: number;
  /** command: the end of what it printed, stdout and stderr together (at most `CHECK_RESULT_LIMITS.output` characters). */
  output?: string;
  /** command: it ran without Harness Relay's sandbox (full access). */
  unsandboxed?: boolean;
  /**
   * command: not run, because the run changed files the checks read (a test configuration, a script
   * the command names): which. The user runs it anyway with Check again; in a run nobody watched it fails.
   */
  configChanged?: string[];
  /** command: files in the working directory it changed itself (not ignored by git): new snapshots, formatted files. */
  wroteFiles?: string[];
  /**
   * command: it could not run for a reason that says nothing of the team's work: stopped (Stop, the
   * server shutting down, the chat deleted), interrupted (the server stopped while it ran), or this
   * system runs no command (native Windows). Never a pass, but it holds nothing, agents are not told to
   * fix it, and a schedule's run does not fail for it.
   */
  notRun?: 'stopped' | 'interrupted' | 'platform';
}

/**
 * The team checks' result a system message carries (`ChatMessage.checks`), shown as a card after the
 * team's replies. `when`: after the team's turns (`run`), when the team stopped to ask the user
 * something (`pause`, what was done until then), the user checked again (`recheck`), or before a
 * parallel-mode result was applied (`apply`).
 */
export interface ChecksResult {
  status: CheckStatus;
  when: 'run' | 'pause' | 'recheck' | 'apply' | 'share';
  /**
   * `apply`: checked before a member's parallel-mode result was applied, on the working directories as
   * they were with that result in them: whose, and whether it was then applied (not when it did not pass,
   * until the user applies it anyway).
   */
  applyOf?: {
    agentId: string;
    name: string;
    /** The member's worktree heads it checked: Apply anyway applies only that result. */ heads?: string;
  };
  applied?: boolean;
  outcomes: CheckOutcome[];
  /** The replies whose work it checked (message ids), oldest first. */
  replyIds?: string[];
  /** A result copied from another conversation when branching, shown in history only. */
  historical?: true;
  /** When it was checked, and how long that took. */
  checkedAt: number;
  durationMs?: number;
  /**
   * The working directories changed after it was checked (Harness Relay saw them changed: a later
   * turn, an applied result): it says nothing about them as they are now.
   */
  stale?: boolean;
  /** The user went on without it passing: queued messages go, and agents are not told of it any more. Still not a pass. */
  skippedAt?: number;
  /** The user asked a member to fix it (the member's name then). */
  fixBy?: string;
  /**
   * The app preview rule (`CheckList.previewApp`): the replies whose apps it checked, oldest first. This
   * run's, after those of a result whose preview failed and still held the queue.
   */
  appReplies?: string[];
  /** How many automatic fixes (`CheckList.autoFix`) came before it in a row: at `CHECK_LIMITS.autoFixes`, it waits for the user. */
  autoFixes?: number;
  /** Its fix (`fixBy`) was sent by Relay itself, not asked by the user. */
  fixAuto?: true;
}

/** Most findings one rule's result keeps, the most of a command's output it keeps, and the most of it agents are shown. */
export const CHECK_RESULT_LIMITS = { findings: 20, output: 8000, promptOutput: 3000 };

/**
 * The working directories the working directory box offers (`GET /api/cwds`): the default one (Settings)
 * first, then the conversations' own, the most recently used first; only folders that still exist.
 */
export interface WorkingDirectories {
  /** The home folder, so a typed `~` matches it. */
  home: string;
  dirs: { path: string; /** The default working directory (Settings). */ default?: true }[];
  /**
   * This browser can open this computer's own folder dialog (`POST /api/cwds/pick`): it runs on the
   * computer the server runs on, which has one.
   */
  pick?: true;
}

/** The folders chosen in the folder dialog; none when it was cancelled. */
export interface PickedFolders {
  paths: string[];
}

/**
 * Optional CLI agent config applied ONLY to the lead member's own runs, independent of the
 * chosen account's settings on the member's card (skills, MCP servers and their tools,
 * built-in tools, hooks, subagents, plugins, instruction and memory files, workflows/ultracode).
 * When absent on `LeadAgentSettings`, the lead member inherits the chosen account's settings.
 */
export interface LeadNativeConfig {
  nativeOff: NativePart[];
  nativeItems: NativeItemsOff;
  nativeOn: NativeOnPart[];
}

/**
 * Sanitises a lead-only native config for `provider`: keeps only supported parts, item kinds and
 * features, returning undefined when `input` is not a plain object.
 */
export function leadNativeFor(provider: Provider, input: unknown): LeadNativeConfig | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const raw = input as Partial<Record<keyof LeadNativeConfig, unknown>>;
  const off = Array.isArray(raw.nativeOff) ? raw.nativeOff.filter((x): x is string => typeof x === 'string') : [];
  const on = Array.isArray(raw.nativeOn) ? raw.nativeOn.filter((x): x is string => typeof x === 'string') : [];
  return {
    nativeOff: nativeOffFor(provider, off),
    nativeItems: nativeItemsFor(provider, raw.nativeItems),
    nativeOn: nativeOnFor(provider, on),
  };
}

/** Whether two optional lead-only native configs hold the same choices, in any order. */
export function sameLeadNative(a: LeadNativeConfig | undefined, b: LeadNativeConfig | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.nativeOff.length === b.nativeOff.length &&
    a.nativeOff.every((p) => b.nativeOff.includes(p)) &&
    sameNativeItems(a.nativeItems, b.nativeItems) &&
    a.nativeOn.length === b.nativeOn.length &&
    a.nativeOn.every((p) => b.nativeOn.includes(p))
  );
}

/**
 * The lead member's own runs, by what they do (`SettingsStore.leadRunNative()`): designing or changing a team,
 * lead review, Approve for me, naming and sorting chats, tidying long-term memory, drafting a template, checks or an
 * automation, a draft that reads only data (proposing changes to a project's board), planning a project from its
 * folder, finding suggestions to explore, and a built-in skill's turn (the doctor).
 */
export const LEAD_RUN_KINDS = [
  'design',
  'review',
  'approve',
  'name',
  'tidy',
  'draft',
  'data-draft',
  'project-draft',
  'suggest',
  'distill',
  'doctor',
] as const;
export type LeadRunKind = (typeof LEAD_RUN_KINDS)[number];

/**
 * The lead runs that read what lies beyond the chat it answers in: the user's own sessions with the CLIs and their
 * chats (`suggest`, `distill`), a project board's chats (`data-draft`) and a project folder's files (`project-draft`). They leave
 * out everything the CLI loads by itself and turn nothing on, whatever the config says (Bend:
 * `lead_run_forced_all_off`). The other lead runs read agents' replies, requests and notes too (review, Approve for me,
 * tidying memory) with the config loaded, as before it existed.
 */
export const leadRunForcedAllOff = (kind: LeadRunKind): boolean =>
  kind === 'data-draft' || kind === 'project-draft' || kind === 'suggest' || kind === 'distill';

/**
 * The lead runs that may turn on what the config turns on (workflows, ultracode): only a built-in skill's turn (the
 * doctor), in a chat, which can ask the user first. Its background runs, read-only and with no approval card to ask
 * with, never do (Bend: `lead_run_may_turn_on`).
 */
export const leadRunMayTurnOn = (kind: LeadRunKind): boolean => kind === 'doctor';

/**
 * Resolves the effective native config for one lead member run:
 * - When `forcedOffAll` is true (security-isolated runs such as suggestions or untrusted
 *   project-folder drafts), every supported part is forced off and no native feature is turned on.
 * - Otherwise, uses `leadNative` when customized, else inherits `accountNative`.
 * - Always enforces `permission` rules (`runNativeOff` / `runNativeOn`), so below full access
 *   (including all background lead runs, which are read-only) full-access-only subagents and
 *   workflows are forced off even if enabled in `leadNative`.
 * Modeled and proved in `bend/features.bend` (`resolve_lead_native`).
 */
export function resolveLeadNative(
  provider: Provider,
  permission: Permission,
  accountNative: LeadNativeConfig,
  leadNative: LeadNativeConfig | undefined,
  forcedOffAll = false,
): LeadNativeConfig {
  if (forcedOffAll)
    return { nativeOff: isBuiltinProvider(provider) ? [...NATIVE_OFF_SUPPORT[provider]] : [], nativeItems: {}, nativeOn: [] };
  const base = leadNative ?? accountNative;
  return {
    nativeOff: runNativeOff(provider, permission, base.nativeOff),
    nativeItems: nativeItemsFor(provider, base.nativeItems),
    nativeOn: runNativeOn(provider, permission, base.nativeOn),
  };
}

/**
 * The lead member as a team plan or a lead review records it on its message: its CLI, model, effort and account,
 * never its agent config (`LeadAgentSettings.native`), which can be long and is read from Settings when it runs.
 */
export function leadRecord(lead: LeadAgentSettings): LeadAgentSettings {
  const record = { ...lead };
  delete record.native;
  return record;
}

/** The agent that designs the team for auto-team conversations. */
export interface LeadAgentSettings {
  provider: Provider;
  model?: string;
  effort?: string;
  /** The account of its CLI it runs as; absent = the default account (see `AgentConfig.account`). */
  account?: string;
  /**
   * Lead-only overrides for what its CLI loads by itself (`LeadNativeConfig`).
   * Absent: inherit the chosen account's settings. Applies ONLY to lead member runs.
   */
  native?: LeadNativeConfig;
}

/** What the lead agent decided for a question in an auto-team conversation (shown as a card in the chat). */
export interface TeamPlan {
  /** Per-call usage. Older plans kept only the combined figures on the message. */
  usage?: PlanUsage[];
  status: 'planning' | 'ready' | 'failed';
  lead: LeadAgentSettings;
  /** Optional per-decision-kind lead model overrides (P1 B3; unset kinds inherit `lead`, zero hardcoded defaults). */
  leadByKind?: Partial<Record<LeadRunKind, LeadAgentSettings>>;
  /** The configured lead could not run for this design. */
  leadUnavailable?: boolean;
  /**
   * kept: the current team, as it is; template: an existing template, as it is; adapted: a template
   * the lead changed for the question; custom: a team the lead designed from scratch; fallback:
   * planning failed (the current team is kept when there is one, otherwise the general template).
   */
  source?: 'kept' | 'template' | 'adapted' | 'custom' | 'fallback';
  /** The template used (template, fallback). */
  presetId?: string;
  /** The template the team was adapted from (adapted). */
  basedOn?: { id: string; name: string };
  name?: string;
  description?: string;
  /** A fallback's original diagnostic and any exhausted window reported by the lead's account.
   * Older cards kept the whole explanation, including the CLI error, in `reason`. Model checks
   * that only changed member assignments have no lead diagnostic. */
  fallback?: { diagnostic?: string; limit?: Pick<UsageLimit, 'span' | 'resetsAt'> };
  /** The lead's explanation, or a note about changes to member assignments. */
  reason?: string;
  settings?: Pick<ConversationSettings, 'mode' | 'rounds' | 'maxHops'>;
  agents?: AgentConfig[];
  /** For a message sent with several skills: which member uses each, as the lead member said (`SkillUse`). */
  skills?: PlanSkill[];
  /** On-demand library tools the lead agent attached to specific members for this task. */
  attachedTools?: PlanAttachedTool[];
  /** Unapplied catalog tools the lead agent suggests for this task (applied automatically on autoConfirm, or selectable before confirming). */
  recommendedTools?: PlanRecommendedTool[];
  /** Set once the user saved a custom team as a template. */
  savedPresetId?: string;
  /**
   * The design waits for the user: nobody answers until they confirm it, set the team by hand or
   * decline it (keeping the current team); then the team answers the question. Until then the
   * conversation keeps its current team. (Plans from before this step have none of these fields.)
   */
  awaitingConfirmation?: boolean;
  /** Full-access checks can run after the user confirms this proposed team. */
  checkOnConfirm?: boolean;
  /** The user confirmed it: the team became this one. */
  confirmedAt?: number;
  /** The user declined it: the current team stayed, and answered the question. */
  declinedAt?: number;
  /** Confirmed without asking: the conversation uses the lead agent's team at once (`autoConfirm`). */
  autoConfirmed?: boolean;
  /**
   * The user set the team by hand (the team drawer) after the lead agent designed it, or while it waited
   * for confirmation: `agents` and `settings` are the team as the user set it then, so the card shows
   * the team the conversation has (`planFollowsTeam`).
   */
  adjustedAt?: number;
  /**
   * Designed for the conversation's schedule (its message, which nobody posted): once confirmed, the
   * team answers nothing now; it gets the message when the schedule sends it.
   */
  forSchedule?: boolean;
}

/**
 * What a highlight of the lead agent's review is about: a risk (a bug, data loss, a security or
 * destructive change), a decision the user has to make, members who disagree, a claim or assumption
 * to check before relying on it, or anything else worth a closer look.
 */
export type ReviewKind = 'risk' | 'decision' | 'conflict' | 'verify' | 'note';
export const REVIEW_KINDS: ReviewKind[] = ['risk', 'decision', 'conflict', 'verify', 'note'];

/** A place in the team's replies the lead agent wants the user to look at closely. */
export interface ReviewHighlight {
  kind: ReviewKind;
  /** Why it matters, for the user. */
  note: string;
  /** The reply it is about (its message id); absent: the replies as a whole. */
  messageId?: string;
  /** Who wrote that reply, as the reply names them (members can be renamed later). */
  agentName?: string;
  /** Words of that reply it is about, as the reply has them (marked in the reply when they are found). */
  quote?: string;
}

/** A next step the lead agent suggests: one for the user to do, or one to ask the team for. */
export interface ReviewStep {
  text: string;
  by: 'user' | 'team';
  /** For the team: the message to send it (absent: `text`). */
  message?: string;
}

/**
 * The lead agent's review of the team's replies since its last review (`ConversationSettings.leadReview`),
 * shown as a card after them. `failed`: it could not review them (`error` says why), once its retries
 * were used up; stopped, the message is `aborted`. `skipped`: the decision model's pre-filter judged the
 * replies simple, and the lead agent did not review them. A `ready` or `skipped` review counts as read:
 * the next one reads from there on. A `failed` or `skipped` one that ends the chat can be asked for
 * again (`Orchestrator.reviewAgain()`).
 */
export interface LeadReview {
  status: 'reviewing' | 'ready' | 'failed' | 'skipped';
  lead: LeadAgentSettings;
  /** Where the team got to, in a sentence or two. */
  summary?: string;
  highlights?: ReviewHighlight[];
  nextSteps?: ReviewStep[];
  /** The replies it read (message ids), oldest first. */
  replyIds?: string[];
  /** The first message it read (the id): a review that fails or is stopped leaves the next one to read from there. */
  fromId?: string;
  error?: string;
}

/** Most highlights and next steps one review keeps, and the longest of each part, in characters. */
export const REVIEW_LIMITS = {
  highlights: 8,
  nextSteps: 6,
  summary: 800,
  note: 500,
  quote: 300,
  step: 300,
  message: 2000,
};

/** The lead agent's team design that is waiting for the user's confirmation, if any. */
export function pendingPlan(messages: ChatMessage[]): ChatMessage | undefined {
  return messages.find((m) => m.plan?.status === 'ready' && m.plan.awaitingConfirmation);
}

/**
 * The lead agent's team design the conversation's team comes from: the latest one that was used
 * (confirmed, or from before confirmation was asked). Designs declined since it, and one still
 * waiting, are passed over: the conversation kept the team it had.
 */
export function currentPlan(messages: ChatMessage[]): ChatMessage | undefined {
  return messages.findLast((m) => m.plan?.status === 'ready' && !m.plan.awaitingConfirmation && !m.plan.declinedAt);
}

/** Only a team the lead designed or adapted is new, and can be saved as a template. */
export function planSavable(plan: Pick<TeamPlan, 'source'>): boolean {
  return plan.source === 'custom' || plan.source === 'adapted';
}

/** Longest request to the lead agent to change a team (the team drawer's "Ask the lead agent"). */
export const REVISE_REQUEST_MAX = 4000;

/**
 * What the team drawer sends to change its team (`POST /api/conversations/:id/revise-team`): the
 * request, the members, how they take turns, and the drawer's permission and working directory (saved
 * or not), which the lead agent only reads.
 */
export interface ReviseTeamRequest {
  request: string;
  agents: AgentConfig[];
  settings: Pick<ConversationSettings, 'mode' | 'rounds' | 'maxHops' | 'permission' | 'cwd' | 'extraCwds'>;
}

/** The most working directories a conversation may have (`cwd` and `extraCwds` together). */
export const MAX_CWDS = 8;

/** Error code when removing an extra project folder would discard unshared worktree changes without explicit confirmation. */
export const PROJECT_EXTRA_ROOT_UNSHARED = 'project-extra-root-unshared';

/** A conversation's working directories: `cwd`, then `extraCwds`. */
export function cwdsOf(s: { cwd: string; extraCwds?: readonly string[] }): string[] {
  return [s.cwd, ...(s.extraCwds ?? [])];
}

/** A project's folders: `root`, then `extraRoots` (empty when the project has no folder). */
export function projectRootsOf(p: { root?: string; extraRoots?: readonly string[] } | undefined): string[] {
  return p?.root ? [p.root, ...(p.extraRoots ?? [])] : [];
}

/** `cwd` and `extraCwds` for a list of working directories (the first is `cwd`). */
export function cwdSettings(dirs: readonly string[]): { cwd: string; extraCwds?: string[] } {
  const [cwd = '', ...extra] = dirs;
  return extra.length ? { cwd, extraCwds: extra } : { cwd };
}

/**
 * The team being edited in the team drawer, as the lead agent changed it at the user's request. It
 * is not used until the user saves it.
 */
export interface TeamRevision {
  agents: AgentConfig[];
  settings: Pick<ConversationSettings, 'mode' | 'rounds' | 'maxHops'>;
  /** What the lead changed and why, for the user. */
  reason: string;
  /** How long the lead agent took, and what it cost. */
  meta?: MessageMeta;
}

/*
 * The lead agent's drafts for the editors that are not a conversation's team (`src/server/leadDrafts.ts`):
 * the user says what they want in the editor, the lead agent answers with the whole thing as it would
 * be, and the editor shows it until the user saves it (or undoes it). Nothing is saved by asking. Each
 * request is at most `REVISE_REQUEST_MAX` characters, as the team drawer's is.
 */

/** What the template editor sends to have the lead agent draft its template (`POST /api/presets/draft`). */
export interface TemplateDraftRequest {
  request: string;
  name: string;
  description: string;
  agents: AgentConfig[];
  settings: Pick<ConversationSettings, 'mode' | 'rounds' | 'maxHops'>;
}

/** The template as the lead agent drafted it: its team, and its name and description. */
export interface TemplateRevision extends TeamRevision {
  name: string;
  description: string;
}

/**
 * What the team checks editor sends to have the lead agent draft its rules (`POST /api/checks/draft`):
 * the list as the editor holds it, and where the team works, when the editor knows: a conversation's
 * (`convId`, with the team drawer's working directories when they are not saved yet) or a new chat's
 * (`cwd`, `extraCwds`). None for a template or Settings' default, which no project has yet.
 */
export interface ChecksDraftRequest {
  request: string;
  /** Whose list it is: a conversation's or a new chat's (`team`), a template's, or Settings' default. */
  variant: 'team' | 'template' | 'defaults';
  checks?: CheckList;
  convId?: string;
  cwd?: string;
  extraCwds?: string[];
}

/** The team checks as the lead agent drafted them. */
export interface ChecksRevision {
  checks: CheckList;
  reason: string;
  /** The folder the lead agent read the project in; absent when it had none to read. */
  readIn?: string;
  meta?: MessageMeta;
}

/**
 * What the schedule form sends to have the lead agent draft the schedule (`POST /api/schedules/draft`):
 * the form as it stands (anything in it may be missing or unfinished), and the browser's time zone, which
 * the form's times are in. `convId`: the conversation whose schedule it is (the schedule drawer's).
 */
export interface ScheduleDraftRequest {
  request: string;
  schedule?: Partial<ScheduleUpdate>;
  timeZone: string;
  convId?: string;
}

/** The schedule as the lead agent drafted it, checked as a saved one is (`validateSchedule()`). */
export interface ScheduleRevision {
  schedule: ScheduleUpdate;
  reason: string;
  meta?: MessageMeta;
}

/**
 * A schedule an agent proposed in a reply (its `<schedule>` block, `src/shared/scheduleProposal.ts`):
 * nothing is scheduled until the user creates it from the reply's card, as it is or once changed in the
 * schedule's form. Its times are wall-clock ones, in the user's time zone when it is created (a `once`
 * time as `YYYY-MM-DDTHH:MM`); a mail or calendar trigger's account may be missing (`''`), for the user
 * to pick in the form.
 */
export interface ScheduleProposal {
  text: string;
  repeat: ScheduleProposalRepeat;
  goal?: string;
  newChat?: boolean;
  missed?: ConversationSchedule['missed'];
  /**
   * The name of a fixed command of the working directory that Harness Relay runs first, each time
   * (`ConversationSchedule.command`, which holds its id once the user creates the schedule).
   */
  command?: string;
  /** With `command`: only it runs, never the team (`ConversationSchedule.commandOnly`). */
  commandOnly?: boolean;
}

export type ScheduleProposalRepeat = Exclude<ScheduleRepeat, { kind: 'once' }> | { kind: 'once'; at: string };

/** What the user did with a proposed schedule: created it (from the card or the form), or dismissed it. */
export type ScheduleProposalStatus = 'created' | 'dismissed';

/**
 * What the sidebar's groups dialog sends to have the lead agent suggest how to organize the
 * conversations (`POST /api/groups/suggest`): what the user wants, if they say (by topic, by client…).
 */
export interface GroupSuggestionRequest {
  request?: string;
}

/**
 * The lead agent's suggestions for the sidebar's groups, each for the user to take or leave: groups to
 * make (by a key the moves name them by), groups to rename, and conversations to move (the top of each
 * family of branches, which moves with its branches). `to`: a group's id, a new group's key, or null for
 * the default group ("Other").
 */
export interface GroupSuggestion {
  create: { key: string; name: string }[];
  rename: { id: string; from: string; name: string }[];
  move: { convId: string; title: string; from: string | null; to: string | null }[];
  reason: string;
  meta?: MessageMeta;
}

/** The suggestions the user took (`POST /api/groups/reorganize`), applied together. */
export interface GroupReorganize {
  create: { key: string; name: string }[];
  rename: { id: string; name: string }[];
  move: { convId: string; to: string | null }[];
}

export interface TeamPreset {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  agents: AgentConfig[];
  settings: Omit<ConversationSettings, 'cwd' | 'extraCwds'>;
}

export type Author = { kind: 'user' } | { kind: 'agent'; agentId: string } | { kind: 'system' };

export type ToolStatus = 'running' | 'done' | 'error';

/** What a tool call does, as ACP names it (its `ToolKind`, `switch_mode` as `other`). */
export const TOOL_CALL_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'] as const;
export type ToolCallKind = (typeof TOOL_CALL_KINDS)[number];

/** What an agent asks to be allowed to do. */
export type ApprovalKind = 'command' | 'edit' | 'fetch' | 'other';

/**
 * Where an approval request stands. `expired`: the turn ended before anyone answered. `withdrawn`: the
 * agent's CLI stopped waiting for the answer while the turn went on (it decided by itself, through its
 * own hook or rule, say, or the call it asked about ended): nothing the user answers reaches it.
 */
export type ApprovalStatus = 'pending' | 'allowed' | 'denied' | 'expired' | 'withdrawn';

/**
 * "Approve for me" (`approvals: 'auto'`): the lead agent's review of a request, before the user is
 * asked. `reviewing`: under way, and the user may answer meanwhile; `approved`: judged safe, and
 * allowed; `flagged`: judged potentially unsafe, so the user is asked (or, in a run nobody may be
 * watching, it is refused); `failed`: the lead agent could not review it, so the user is asked;
 * `skipped`: never reviewed (pushing and publishing, more access for the turn), so the user is asked.
 */
export interface ApprovalReview {
  status: 'reviewing' | 'approved' | 'flagged' | 'failed' | 'skipped';
  /** The lead agent's reason, in the user's language; or Harness Relay's, when it failed or was skipped. */
  reason?: string;
  /** Plain-language summary of what the requested action does, for non-technical users. */
  summary?: string;
  /** Concrete impact or risk in plain words (what could go wrong / whether it can be undone). */
  risk?: string;
  /** Practical recommendation for the user (e.g. allow once vs stay in the protected folder). */
  suggestion?: string;
}

/**
 * On-demand plain-language explanation of a pending approval request, written by the read-only lead
 * member without ever approving or executing the request.
 */
export interface ApprovalExplain {
  status: 'explaining' | 'done' | 'failed';
  /** Plain-language summary of what the command/action does. */
  summary?: string;
  /** Why it asks to leave the protected folder boundary, when applicable. */
  whyOutside?: string;
  /** Concrete impact and whether it can be undone. */
  risk?: string;
  /** Practical recommendation for the user. */
  suggestion?: string;
  /** Error message when status is `failed`. */
  error?: string;
}

/*
 * Taking over the chat's browser (`browser_hand_over`, `src/server/browser/handover.ts`): an agent hands
 * the page to the user when it needs them (a sign-in, a two-factor code, a CAPTCHA, a consent screen),
 * and the call waits until the user hands it back.
 */

/**
 * How the user is shown the page: in a window of the browser itself on the computer Harness Relay runs
 * on, or in the chat, as Chromium's screencast, with the user's clicks and keys sent back. `computer`: not
 * the browser but the chat's Cua computer (`computer_hand_over`), which the user takes control of in its
 * panel (`ComputerView`).
 */
export type HandoverMode = 'window' | 'screencast' | 'computer';

/**
 * Where a hand-over stands: waiting for the user to start it (or decline), in the user's hands, or over:
 * handed back (`done`), declined before it started, cancelled once started, or over by itself (`expired`:
 * the time ran out, the turn ended, or the window could not open, `HandoverPart.ended` says which).
 */
export type HandoverStatus = 'pending' | 'active' | 'done' | 'declined' | 'cancelled' | 'expired';

/**
 * How a hand-over ended by itself: its time ran out, the turn ended, the browser could not be shown, or
 * the agent's CLI stopped waiting for the call (its own time limit).
 */
export type HandoverEnded = 'timeout' | 'turn' | 'failed' | 'gone';

/**
 * Where a hand-over's window opens, when it can: beside the desktop app (`desktop`), or on the computer
 * the server runs on (`server`: a Mac signed in at its screen, Linux with a display, Windows).
 */
export type HandoverWindowAt = 'desktop' | 'server';

/**
 * A hand-over's limits: the minutes the user has to start it, then to hand it back; the longest note to
 * the agent, text typed at once, and events in one request of the screencast's.
 */
export const HANDOVER_LIMITS = {
  startMinutes: 15,
  useMinutes: 30,
  noteMax: 2000,
  textMax: 2000,
  eventsMax: 100,
  wheelMax: 10_000,
} as const;

/**
 * What the screencast panel is told (`GET /api/conversations/:id/handovers/:handoverId/screen`): a frame
 * of the page (a JPEG, its size in the page's own pixels), where the page is now, a new window the page
 * opened (closed: the browser keeps to one tab) or a page it was refused, and that the hand-over is over.
 */
export type HandoverScreenEvent =
  | { type: 'frame'; data: string; width: number; height: number }
  | { type: 'location'; url: string; back: boolean; forward: boolean }
  | { type: 'notice'; kind: 'popup' | 'refused'; url?: string }
  | { type: 'ended' };

/** Modifier keys as Chromium's input takes them: Alt 1, Ctrl 2, Meta (⌘) 4, Shift 8. */
export type HandoverModifiers = number;

/**
 * What the user does in the screencast panel (`POST /api/conversations/:id/handovers/:handoverId/input`),
 * in order. `x` and `y` are fractions (0 to 1) of the frame shown, which the server turns into the
 * page's own pixels. A key with `text` types it (a key of a hardware keyboard); `text` alone inserts it
 * as typed (an on-screen keyboard, an input method's composed text, a paste). `command`: an editing
 * command a shortcut stands for. `viewport`: the panel's size, which the page is laid out to (as a desktop
 * browser's window of that size: no phone emulation, whose zoomed-out pages take input elsewhere than
 * where the frame shows them).
 */
export type HandoverInput =
  | {
      type: 'mouse';
      action: 'down' | 'up' | 'move';
      x: number;
      y: number;
      button?: 'left' | 'middle' | 'right' | 'none';
      clicks?: number;
      modifiers?: HandoverModifiers;
    }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; modifiers?: HandoverModifiers }
  | {
      type: 'key';
      key: string;
      code?: string;
      keyCode?: number;
      text?: string;
      modifiers?: HandoverModifiers;
      command?: 'selectAll' | 'undo' | 'redo';
    }
  | { type: 'text'; text: string }
  | { type: 'navigate'; url: string }
  | { type: 'history'; to: 'back' | 'forward' | 'reload' }
  | { type: 'viewport'; width: number; height: number; scale?: number };

/** The user's answer to a hand-over: start it (one of its modes), hand it back, or decline or cancel it. */
export type HandoverAnswer =
  { action: 'start'; mode: HandoverMode } | { action: 'done'; note?: string } | { action: 'cancel'; note?: string };

// --- The chat's computer: a Cua desktop the agents and the user share -------------------------
// (src/server/computer/; docs/architecture.md, "The computer")

/**
 * Where a chat's computer stands: none yet (`off`), being made or started (`starting`), on (`ready`), being
 * stopped (`stopping`), or it could not start (`failed`, with why).
 */
export type ComputerStatus = 'off' | 'starting' | 'ready' | 'stopping' | 'failed';

/** Who acts on the computer: the agents (the user watches), or the user, who took control (the agents wait). */
export type ComputerControl = 'agents' | 'user';

/**
 * One thing done on the computer, as its panel lists it: when, who (an agent, by its name; the user; or
 * Harness Relay itself, making or waking it) and what, in a line.
 */
export interface ComputerAction {
  at: number;
  who: 'agent' | 'user' | 'relay';
  /** The agent's name. */
  by?: string;
  what: string;
}

/** A chat's computer, as its panel shows it (`GET /api/conversations/:id/computer`). */
export interface ComputerView {
  status: ComputerStatus;
  /** Why it could not start or stopped (`failed`), in a line. */
  error?: string;
  /** When it began starting (`starting`): the first start downloads for minutes. */
  startedAt?: number;
  control: ComputerControl;
  /** The newest things done on it, oldest first (at most `COMPUTER_LIMITS.recent`). */
  recent: ComputerAction[];
  /** An agent asked the user to take over (`computer_hand_over`), in a chat (`convId`): waiting for them, or theirs now. */
  handover?: { id: string; convId: string; agentName: string; reason: string; status: 'pending' | 'active' };
  /** The working directory whose chats share it: one computer per folder. */
  folder?: string;
  /**
   * The computer beside Harness Relay (`RELAY_COMPUTER`), every chat's: its address (`host:port`). Harness Relay
   * only connects to it (Compose starts and stops it), and Cua's viewer does not open for it.
   */
  direct?: string;
  /** Cua is installed here, so the computer can be started. */
  available: boolean;
  /**
   * Its first start waits for the desktop image Settings is downloading (`starting`): how much of it is
   * downloaded (bytes), of how much when that is known.
   */
  image?: { done: number; total?: number };
  /** The desktop image is already here (`starting`): it starts in seconds, with nothing to download. */
  imageReady?: true;
}

/** What the computer's panel is told (`GET /api/conversations/:id/computer/screen`): a frame of its screen, or its state. */
export type ComputerScreenEvent =
  { type: 'frame'; data: string; mimeType: string; width: number; height: number } | { type: 'state'; view: ComputerView };

/**
 * What the user does in the computer's panel while they have control (`POST …/computer/input`), in order.
 * `x` and `y` are fractions (0 to 1) of the frame shown, which the server turns into the screen's pixels; a
 * key is Cua's name for it, with modifiers joined by `+` (`ctrl+c`, `enter`); text is typed as it is.
 */
export type ComputerInput =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'middle' | 'right'; double?: boolean }
  | { type: 'drag'; x: number; y: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { type: 'key'; keys: string }
  | { type: 'text'; text: string };

/**
 * The computer's limits: things its panel lists, input events in one request, text typed at once, lines of
 * one scroll, the minutes a computer stays on unused before it is stopped (its disk kept), and a command's
 * output kept for the agent.
 */
export const COMPUTER_LIMITS = {
  recent: 20,
  eventsMax: 50,
  textMax: 2000,
  scrollMax: 25,
  idleMinutes: 30,
  outputMax: 20_000,
} as const;

/** Container engine status for Cua on Linux and WSL2 (where Cua has no built-in VM and uses Docker or Podman). */
export interface ComputerEngineView {
  /** Whether a container engine is ready, missing, stopped, or cannot be accessed by this user. */
  state: 'ready' | 'missing' | 'stopped' | 'permission';
  /** Where the server runs: Windows desktop app's HarnessRelay WSL2 distro, another WSL2 distro, or native Linux. */
  environment: 'desktop-wsl' | 'wsl' | 'linux';
  /** WSL distribution name when known (`HarnessRelay` for the Windows desktop app, or `WSL_DISTRO_NAME`). */
  distro?: string;
  /** Whether Settings can install/start Docker directly with one click (desktop WSL2 or root/sudo/pkexec on Linux). */
  canInstall?: boolean;
  /** Manual terminal command for installing or starting Docker when automatic setup is unavailable or fails. */
  command?: string;
  /** Live state of a Docker setup run from Settings (in `HarnessRelay` WSL2 or via Linux package manager). */
  phase?: 'idle' | 'installing' | 'restarting' | 'failed';
  /** Failure detail when `phase === 'failed'` or engine probe reported an error. */
  error?: string;
  /** Detail from the Docker engine probe (e.g. socket permission or daemon unreachable). */
  detail?: string;
}

/** Settings → Common apps → Computer: Cua as found here, whether its computers can run, and the chats' computers. */
export interface ComputerSettingsView {
  /**
   * The `cua` the computer tools start: its version, and whether Harness Relay installed it; `outdated`: its
   * own, older than the version Settings installs now (`installs`), which Settings offers to update.
   */
  cua?: { version: string; own: boolean; path: string; outdated?: boolean };
  /** A `cua` too old for the computer tools: the user's own, or Harness Relay's (`own`: Settings updates it). */
  tooOld?: { version?: string; path: string; own?: boolean };
  /** The version Settings installs. */
  installs: string;
  /**
   * The version of the copy Settings' last update replaced, kept beside Harness Relay's own (`clis/cua.previous`)
   * for Settings to roll back to (`POST /api/computer/rollback`), when it can.
   */
  previous?: string;
  /** Settings' update of Harness Relay's own `cua` runs, or its rollback: no computer starts until it is done. */
  updating?: boolean;
  /** Settings' Roll back to the copy kept: while it runs and once it ended. */
  rollback?: CliInstallJobView;
  /**
   * Cua's Linux desktop image, which computers are made from (with `cua`): when it was downloaded here
   * (Settings, or a computer's first start), so that the first start takes seconds (Cua may still clear it
   * from its cache to make room), and Settings' download of it (`POST /api/computer/image`, also started once
   * Settings installed Cua), while it runs and once it ended.
   */
  image?: { downloadedAt?: number; job?: CliInstallJobView };
  /**
   * Container engine status on Linux and WSL2 (where Cua uses Docker or Podman rather than its own VM).
   * Absent on macOS, native Windows, and when using `RELAY_COMPUTER`.
   */
  engine?: ComputerEngineView;
  /**
   * Whether a Linux computer can run here, in `cua runtime doctor`'s words; for the computer beside Harness Relay
   * (`direct`), whether it answers; undefined until checked.
   */
  runtime?: { ready: boolean; detail: string };
  /**
   * The computer beside Harness Relay (`RELAY_COMPUTER`), every chat's, in place of a computer per working
   * directory (`computers` is then empty, and there is no desktop image to download): its address and state.
   */
  direct?: { address: string; status: ComputerStatus };
  /** Removing Cua (Settings' Remove Cua): its steps, while it runs and once it ended. */
  removal?: CliInstallJobView;
  /**
   * This server's computers, on or suspended: one per working directory, with the chats there (none for one
   * whose chats were all deleted, or one of an older Harness Relay, kept until deleted here).
   */
  computers: { name: string; folder?: string; chats: string[]; status: ComputerStatus }[];
}

/** One step of an agent's plan / to-do list. */
export interface PlanEntry {
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/**
 * One step a reply asks the user to take outside Harness Relay (its `<steps>` block, `src/shared/steps.ts`):
 * the agent's words (Markdown), and whether the user ticked it.
 */
export interface StepItem {
  text: string;
  done?: boolean;
}

/**
 * The user's answer to a steps card, once sent (`POST …/steps/answer`): when, the step they are stuck at
 * (its index), and their note. The steps they did are the items ticked then; the card no longer changes.
 */
export interface StepsAnswer {
  at: number;
  stuckAt?: number;
  note?: string;
}

/**
 * A steps block: at most `steps` steps, `blockChars` characters in all (past either, the block stays
 * text); the user's note at most `noteChars`.
 */
export const STEPS_LIMITS = { steps: 30, blockChars: 8000, noteChars: 2000 };

export type MessagePart =
  | {
      type: 'text';
      text: string;
      /** The source reply and the recipient's name at the time this user follow-up was sent. */
      followUp?: { replyId: string; name: string; lead?: true };
      /** The skill the user picked for this message (`/name`), and the agent it went to. */
      skill?: SkillInvocation;
      /**
       * The skills the user picked for this message when they picked several: it went to the team (in a chat
       * with auto team, the one the lead member designed for it), each skill to the member that uses it.
       */
      skills?: SkillUse[];
      /** A note of Harness Relay's (a system message) that hands the chat back to the user at one of its limits: which. */
      handBack?: HandBackReason;
      /**
       * A project task's review note (`task-review`): how many project blocks its replies did not send or apply since the
       * user last approved its work, nor wrote again (`outstandingBlocks()`), which approving goes on without; shown
       * wherever the user approves it.
       */
      undone?: number;
      /**
       * A project task's review note (`task-review`): whether the task still had unshared worktree changes when it
       * entered review, which approving without sharing leaves out of the project folder.
       */
      unshared?: boolean;
      /** A project task's review note the user approved: the replies before it were reviewed (`outstandingBlocks()`). */
      approved?: true;
    }
  /** The agent's reasoning, as far as its CLI shares it. Never forwarded to other agents. */
  | { type: 'thinking'; text: string }
  /** The agent's current plan / to-do list (updated in place). */
  | { type: 'plan'; entries: PlanEntry[] }
  /**
   * `error`: why the call failed or was refused, when the CLI said so.
   * `output`: the end of what the call returned (command output, fetched text…).
   * `kind`: what the call does, when its CLI says (or its adapter can tell from the tool); only
   * AgentsView's record of a member's session uses it (`memberTranscript`).
   */
  | {
      type: 'tool';
      id: string;
      name: string;
      detail?: string;
      kind?: ToolCallKind;
      status: ToolStatus;
      error?: string;
      output?: string;
      /**
       * The call it was made under, when a subagent (or another call that runs calls, like `run_code`)
       * made it: the id of the tool part that started that subagent. The chat shows it inside that one.
       */
      parentId?: string;
      /** On a call that starts a subagent: the subagent's name and model, when the CLI says. */
      agent?: string;
      model?: string;
    }
  /** The agent asked to do something its permission does not cover; the user decides. */
  | {
      type: 'approval';
      id: string;
      kind: ApprovalKind;
      /** The tool's name (shown for kind "other"). */
      tool?: string;
      /** The command, file or URL. */
      detail?: string;
      /** Why, when the agent said. */
      reason?: string;
      /** What "always allow in this conversation" would cover, e.g. "npm install". */
      ruleLabel?: string;
      /** That rule is this exact command line only (it sets what decides what runs, `PATH=…`, say). */
      ruleExact?: boolean;
      /** Allowing it runs the command outside the CLI's sandbox. */
      outsideSandbox?: boolean;
      /**
       * A safe directory outside the conversation's working directories that the sandbox blocked
       * (`blocked_path`), which the user may add to the conversation's protected folders instead of
       * running outside the sandbox.
       */
      blockedFolder?: string;
      /** Folder added to the conversation's protected working directories when declining outside-sandbox execution. */
      grantedFolder?: string;
      /** Read-only is a boundary here: Harness Relay's sandbox keeps the agent from writing even when allowed. */
      readOnlySandbox?: boolean;
      status: ApprovalStatus;
      /** Allowed for the rest of the conversation (or by such an earlier answer). */
      always?: boolean;
      /** Answered automatically by an earlier "always allow". */
      auto?: boolean;
      /** "Approve for me": the lead agent's review of it (`ApprovalReview`). */
      review?: ApprovalReview;
      /** On-demand plain-language explanation requested by the user (`ApprovalExplain`). */
      explain?: ApprovalExplain;
      /** True when the server cannot run on-demand plain-language explanation for this card (opaque or unattended). */
      noExplain?: boolean;
      /** The user's message to the agent when declining. */
      note?: string;
    }
  /**
   * A file the user attached to their message (stored under data/attachments), or a folder of files
   * (`files` set, its `mimeType` `FOLDER_MIME_TYPE` and its `size` all its files' together).
   */
  | { type: 'attachment'; id: string; name: string; mimeType: string; size: number; files?: number }
  /** What the reply said about the goal its schedule tracks (its `<progress>` block, taken out of its text). */
  | { type: 'progress'; status: ProgressStatus; text: string }
  /** Something the agent asked to send (a `send` call of Harness Relay's tools): it waits in the outbox for the user. */
  | {
      type: 'outbox';
      id: string;
      tool: string;
      title: string;
      preview: OutboxPreview;
      status: OutboxStatus;
      result?: string;
      /**
       * How it ended, for the agent that asked (in English): given in its next turn's prompt, once (as
       * `outbox:<id>` in its `seen`); a fixed command's run with its output, secrets masked.
       */
      forAgent?: string;
      /**
       * A fixed command's run (`FIXED_COMMAND_TOOL`): the command (its id), and, while its code changed
       * since the user saved or approved it, the files that did: Send waits until the user approved them,
       * which the card offers.
       */
      command?: { id: string; changed?: string[] };
    }
  /** What the reply saved to long-term memory (its `<remember>` and `<forget>` blocks, taken out of its text). */
  | { type: 'memory'; notes: MemoryPartNote[] }
  /** Long-term memory notes injected into this turn's prompt (collapsible disclosure in the reply; dropped on shared pages). */
  | { type: 'memory-recalled'; notes: RecalledMemoryNote[] }
  /**
   * What the reply did in its task group (its `<task-message>`, `<task-card>`, `<task-purpose>` and `<task-share>` blocks,
   * taken out of its text): the group (its id and name then) and each block's outcome. `lang`: the language of the turn
   * that wrote it, in which a chat its messages wake after a restart runs (`Orchestrator.wakePending()`). `againFrom`: where
   * the lines of the blocks the run asking the reply again wrote begin, written after the reply's own (`outstandingBlocks()`).
   */
  | { type: 'task'; groupId: string; name: string; actions: TaskPartAction[]; lang?: Lang; againFrom?: number }
  /** A schedule the agent proposed (its `<schedule>` block, taken out of its text), for the user to create or dismiss. */
  | { type: 'schedule'; proposal: ScheduleProposal; status?: ScheduleProposalStatus }
  /**
   * Steps the reply asks the user to take outside Harness Relay (its `<steps>` block, taken out of its
   * text): the reply asks, and the team waits as for `ASK_TOKEN`. Each step is ticked as the user goes;
   * `answer`: what they sent, after which the card no longer changes.
   */
  | { type: 'steps'; items: StepItem[]; answer?: StepsAnswer }
  /**
   * The agent handed the chat's browser to the user (`browser_hand_over`): why, in its words; the page;
   * how it can be shown (`modes`, the window's only where this computer can show one, and where it opens);
   * where it stands, and the user's note when they wrote one.
   */
  | {
      type: 'handover';
      id: string;
      reason: string;
      /** The page open when it was asked (its address without the query, as the card shows it). */
      url?: string;
      modes: HandoverMode[];
      windowAt?: HandoverWindowAt;
      status: HandoverStatus;
      /** How the user took it over, once they did. */
      mode?: HandoverMode;
      /** When it ends by itself unless the user starts it or hands it back first (milliseconds since the epoch). */
      deadline?: number;
      /** The user's words to the agent, as they handed it back, declined or cancelled. */
      note?: string;
      /** Why it ended by itself (`expired`). */
      ended?: HandoverEnded;
    }
  /**
   * A background job the turn started (`job_start`, Settings → Tools → Tool library): its command, run apart
   * from the turn by Harness Relay (`src/server/jobs.ts`), and where it stands. Updated as it runs and
   * once it ended; Stop on its card ends it. `woke`: what became of the team once it ended.
   */
  | {
      type: 'job';
      id: string;
      /** A short name the agent gave it. */
      name: string;
      command: string;
      /** Where it runs: the turn's working directory (read-only for it below full access). */
      cwd: string;
      /** The folder it writes its results in (`RELAY_JOB_OUT`), and the file its output is kept in. */
      outDir: string;
      logFile: string;
      /** Below full access: in Harness Relay's own sandbox, with no network. */
      sandboxed: boolean;
      status: JobStatus;
      startedAt: number;
      endedAt?: number;
      timeoutMin: number;
      exitCode?: number;
      /** Why it ended as it did, when that is not its exit code alone (in the user's language). */
      reason?: string;
      /** The end of its output, kept up to date while it runs (`JOB_LIMITS.tailChars`). */
      tail?: string;
      /** What its `metrics.json` held, once it ended (scalar values only). */
      metrics?: Record<string, JobMetric>;
      /** Whether the agent asked to be woken when it ends. */
      wake: boolean;
      woke?: JobWake;
      /**
       * Refused at the wakes in a row while the team worked (`woke: 'limit'`): the chat is handed back once that run
       * ends, unless the user stopped it or spoke since (`pendingJobHandBack()`); kept here, not in memory, so that a
       * run carried on after a restart ends it too. Taken off once decided, and off a branch's copy.
       */
      handBackPending?: true;
      /** The language of the turn that started it: what Harness Relay writes on its card later (after a restart too) is in it. */
      lang?: Lang;
    }
  /**
   * What Harness Relay noted about the turn, not the agent's words (never forwarded as them): a tool
   * library MCP server left out of it, its sign-in needing renewal, cards left out of the reply.
   * `forAgent`: what the agent is told about it on its next turn, in English (`TurnInfo.notes`).
   */
  | { type: 'notice'; text: string; forAgent?: string }
  /**
   * The secrets the reply asked the user for (its `<secret>` blocks, taken out of its text): their
   * names and why, never a value. `folder`: the working directory they are kept for.
   */
  | {
      type: 'secrets';
      id: string;
      folder: string;
      asks: SecretAsk[];
      /** Harness Relay asks, not the agent: secrets a fixed command the reply proposed names, which the reply left out. */
      byRelay?: boolean;
    }
  /**
   * A fixed command the reply proposed (its `<command>` block, taken out of its text): the user saves
   * it for the working directory, or not. `run`: its last run from this card.
   */
  | {
      type: 'command';
      id: string;
      folder: string;
      proposal: CommandProposal;
      status: 'proposed' | 'saved' | 'dismissed';
      commandId?: string;
      run?: FixedCommandRun;
      /** A saved command of the same name existed when it was proposed: saving replaces it. */
      replaces?: boolean;
      /** What the agent suggests typing in Try it's input box (its block's `input`), which the box starts with. */
      input?: string;
      /**
       * The run the user sent to the team as their answer (its `at`, Send the result to the team): the chat
       * has it, so it is not told again (`commandRunNotes()`).
       */
      sharedAt?: number;
      /** Dismissed by Harness Relay, not the user: a later reply proposed a command of the same name, which is the one to save. */
      superseded?: boolean;
      /**
       * It cannot be saved from this card: an automation's run proposed it, which nobody watched; or it
       * was proposed on native Windows, where Harness Relay's own sandbox that runs it does not run.
       */
      blocked?: 'automation' | 'windows';
    }
  /**
   * A fixed command did not run because its code changed since the user saved or approved it (a run
   * its schedule started; the note in the chat holds it): its name, the files that changed, and a way
   * to look at them and approve them. `approved`: the user did, here or on another card of it.
   */
  | { type: 'command-changed'; commandId: string; name: string; changed: string[]; approved?: boolean }
  /**
   * A command the reply asks the user to run themselves (its `<interactive>` block, taken out of its
   * text): a sign-in, a CLI's login with a device code. Only the user starts it, from this card; it runs
   * with their rights, outside the agents' sandboxes, and its output reaches the team only when they send it.
   */
  | {
      type: 'interactive';
      id: string;
      /** The conversation's working directory: where it runs when the user chooses so. */
      folder: string;
      /** The command line, as the agent wrote it. */
      run: string;
      /** Why, in the agent's words. */
      reason?: string;
      /** The agent says it needs the working directory (`workdir="yes"`): the card offers it first. */
      workdir?: boolean;
      /**
       * The configuration files in the working directory a program may load there (`.npmrc`, `.env`…),
       * which agents can write: the card lists them, and starting there is refused when others appeared since.
       */
      configFiles: string[];
      /** What those files held when the card listed them (`workdirDigest()`): Start there is refused once it changed. */
      configDigest?: string;
      /** It cannot be started from this card: proposed in an automation's run, or on native Windows. */
      blocked?: 'automation' | 'windows';
      status: 'proposed' | 'started' | 'dismissed';
      /** Its latest run from this card. */
      session?: InteractiveSession;
    }
  /**
   * Declarative native UI block (`relay-ui`, `src/shared/ui.ts`): rendered by Harness Relay's own React
   * components (zero agent JS). When `asks` is true, the reply pauses the team like `ASK_TOKEN`/`<steps>`
   * until the user submits `answer` or replies with text.
   */
  | {
      type: 'ui';
      id: string;
      spec: UiSpec;
      asks: boolean;
      dropped?: number;
      answer?: UiAnswer;
    }
  /**
   * Sandboxed interactive HTML canvas (`relay-html` fenced block or embedded `.html` file): rendered in
   * an opaque-origin `<iframe sandbox="allow-scripts" srcdoc>` with an immutable zero-network CSP.
   */
  | {
      type: 'html-widget';
      id: string;
      /** Stable identifier shared across iterations of the same canvas (`id="…"`), for version history. */
      artifactId?: string;
      title?: string;
      html?: string;
      file?: string;
      summary?: string;
    }
  /**
   * Recommendation to switch to another member when this reply hit the model's own content/safety
   * policy (`src/shared/policyHandoff.ts`). Never auto-switches: the user clicks a candidate or dismisses.
   */
  | MemberHandoffPart;

/** How a model policy refusal was detected for a member's reply. */
export type PolicyRefusalSource = 'api' | 'declared' | 'heuristic';

/** Lifecycle of a policy-refusal member handoff card. */
export type MemberHandoffStatus = 'pending' | 'switched' | 'dismissed';

/** Server-side action decided by `policyHandoffApplyAction()` when a user answers a handoff card. */
export type PolicyHandoffApplyAction = 'refuse' | 'dismiss' | 'switch-member' | 'add-and-switch';

/** One candidate member or locally ready CLI offered on a policy-refusal handoff card. */
export interface MemberHandoffOption {
  /** Stable identifier (`member:<agentId>` or `provider:<provider>`). */
  id: string;
  /** Existing conversation member (`member`), or a locally ready CLI that can be added (`provider`). */
  kind: 'member' | 'provider';
  /** Conversation member id when `kind === 'member'`. */
  agentId?: string;
  /** Display name (`Name` for an existing member, or provider label for a ready CLI). */
  name: string;
  /** Provider of this candidate. */
  provider: Provider;
  /** Optional model id snapshot when known. */
  model?: string;
  /** Concise role summary for an existing member. */
  role?: string;
}

/** In-message card recommending the user switch to another member after a model policy refusal. */
export interface MemberHandoffPart {
  type: 'member-handoff';
  source: PolicyRefusalSource;
  /** Concise explanation of what the model's policy blocked (user's language when available). */
  reason?: string;
  /** Ranked candidates: existing conversation members first, then locally ready other CLIs. */
  options: MemberHandoffOption[];
  status: MemberHandoffStatus;
  /** Selected candidate once the user clicked a switch button. */
  chosen?: {
    id: string;
    kind: 'member' | 'provider';
    agentId: string;
    name: string;
    provider: Provider;
    added?: true;
  };
}

/** Bounds for policy-refusal member handoff cards (`src/shared/policyHandoff.ts`). */
export const POLICY_HANDOFF_LIMITS = { maxOptions: 4, reasonChars: 280 };

/** How an interactive command's run from its card goes (`src/server/interactive.ts`), as the card shows it. */
export interface InteractiveSession {
  /**
   * `running`, then how it ended: `exited` (by itself, `exitCode`), `cancelled` (the user stopped it),
   * `timedOut` (its time limit), `failed` (it could not start: `reason`), `stopped` (the server stopped).
   */
  state: 'running' | 'exited' | 'cancelled' | 'timedOut' | 'failed' | 'stopped';
  startedAt: number;
  /** When its time limit stops it, if it still runs. */
  endsAt: number;
  endedAt?: number;
  exitCode?: number | null;
  /** It ran in the working directory, not in an empty folder of its own. */
  inWorkdir: boolean;
  /**
   * What it printed and what the user typed into it (not what they typed hidden), its end only, with
   * the folder's secret values and everything typed hidden replaced by dots.
   */
  output: string;
  /** The links and codes in its output (a device sign-in's). */
  urls: string[];
  codes: string[];
  /** Its password helper (`sudo -A`, ssh, git) asks for a line: the card asks the user, hidden. */
  asking?: { id: string; prompt: string };
  /** Whether it had the password helper; why not otherwise (no Node.js to run it with, or no way to reach it). */
  helper: 'on' | 'no-node' | 'off';
  reason?: string;
  /** The user sent its output to the team. */
  sent?: boolean;
}

/** Limits of interactive commands (`<interactive>` blocks). */
export const INTERACTIVE_LIMITS = {
  /** Characters of the command line, and of the agent's reason. */
  commandLine: 2000,
  reason: 500,
  /** Interactive commands a reply may propose. */
  perReply: 2,
  /** Minutes one may run, waiting for the user included (a device code lasts about as long). */
  timeoutMin: 15,
  /** Characters of its output a card keeps (its end). */
  output: 16_000,
  /** Bytes of one line the user types into it. */
  input: 4096,
  /** Characters of a password helper's prompt shown. */
  prompt: 300,
  /** Interactive commands running at once on this server. */
  running: 4,
} as const;

/**
 * A secret an agent asked the user for (a `<secret>` block, `src/shared/handoffs.ts`). The value is
 * kept in the credential store for the working directory and given only to the fixed commands that
 * name it: never to an agent, the chat or the database.
 */
export interface SecretAsk {
  name: string;
  /** What the agent calls it, for the card. */
  label?: string;
  /** Why it needs it, in the agent's words. */
  reason?: string;
  /** `saved`: the user gave it; `declined`: they said no. */
  status: 'waiting' | 'saved' | 'declined';
  /** The folder had a value for this name already when it was asked: saving replaces it. */
  had?: boolean;
  /**
   * The page where the user gets it (a token generator), which the agent named (`url` on the block): the
   * card links to it, for the user to open in their own browser and paste the value on the card.
   */
  url?: string;
}

/** What a `<command>` block proposes: a command line for the working directory, the hosts it reaches and the secrets it gets. */
export interface CommandProposal {
  name: string;
  run: string;
  hosts: string[];
  secrets: string[];
  /** Where it runs: a folder relative to the working directory (its top when absent). */
  cwd?: string;
  /**
   * Its runs publish, post or send something (`publishes="yes"`): Try it on its card asks the user to
   * confirm first, as such a try would really do it.
   */
  publishes?: boolean;
}

/**
 * One file of the code a fixed command would run, or of what changed in it since it was saved, as the
 * server shows it (`codeView()`, `pinDiff()` in `src/server/fixedCommands.ts`): its entry (a path in the
 * folder, `named:` and a path for a script the command line names outside it, `git config <key>`, `git
 * hook <name>`); `diff`, git's diff of it (a new, changed or removed file); `now`, its text as it is now;
 * `names`, a file of secrets by its names alone; `git`, a git setting or hook as it is now. Its text,
 * secrets masked; `cut` when it was too long to show all of it. Kept apart so that a file's own lines
 * that read like a diff's or a header's never start another one where the card lists them.
 */
export interface CodeViewFile {
  entry: string;
  kind: 'diff' | 'now' | 'names' | 'git';
  text: string;
  cut?: boolean;
}

/** How one run of a fixed command went, as its card shows it. Its output has every secret it holds masked. */
export interface FixedCommandRun {
  at: number;
  source: 'try' | 'schedule' | 'outbox';
  /**
   * `passed`: exit code 0; `news`: `FIXED_COMMAND_NEWS`, something new for the team; `failed`: any
   * other code; `error`: it could not run (`reason`); `changed`: not run, its pinned code changed since
   * it was saved (`changed`); `running`: under way.
   */
  status: 'running' | 'passed' | 'news' | 'failed' | 'error' | 'changed';
  exitCode?: number | null;
  durationMs?: number;
  /** What it printed (its end), secrets masked: while it runs, what it printed so far, a second behind at most. */
  output?: string;
  reason?: string;
  /** `changed`: the pinned files that changed, added or went since it was saved, relative to its folder. */
  changed?: string[];
  /** `running`: when its time limit stops it (`HANDOFF_LIMITS.timeoutMin`), milliseconds since the epoch. */
  endsAt?: number;
  /**
   * `error`: it was stopped (Stop on its card, its conversation deleted, the server stopping or stopped
   * during it), not a failure of its own.
   */
  stopped?: boolean;
  /**
   * The hosts the sandbox refused it, not among its own (at most 20, secrets masked), whatever its exit
   * code: a client that retries a refused connection, or gives up on it, may still end with 0.
   */
  refusedHosts?: string[];
}

/**
 * A fixed command the user saved for a working directory (docs/architecture.md, "Fixed commands"):
 * run by Harness Relay itself in its own sandbox, reaching only its hosts, with its secrets in a file,
 * pinned to the code in its folder.
 */
export interface FixedCommand extends CommandProposal {
  id: string;
  /** The working directory it belongs to (its real path). */
  folder: string;
  createdAt: number;
  /** When its code was last pinned (saved, or changes approved). */
  pinnedAt: number;
  lastRun?: FixedCommandRun;
}

/** The exit code a fixed command uses to say it found something new for the team (in a schedule, its output goes to them). */
export const FIXED_COMMAND_NEWS = 10;

/** Limits of secrets and fixed commands. */
export const HANDOFF_LIMITS = {
  /** Secrets a reply may ask for, and a working directory may keep. */
  secretsPerReply: 5,
  secretsPerFolder: 30,
  /** Characters of a secret's name, its label, an agent's reason, and bytes of its value. */
  secretName: 64,
  label: 80,
  reason: 500,
  secretValue: 16 * 1024,
  /** Characters of the address a `<secret>` block names (the card's link to it). */
  secretUrl: 2000,
  /** Fixed commands a working directory may keep, and a reply may propose. */
  commandsPerFolder: 20,
  commandsPerReply: 3,
  commandName: 40,
  commandLine: 2000,
  /** Hosts and secrets one command may name. */
  hosts: 10,
  commandSecrets: 10,
  /** What one run may take on its standard input (an outbox run), in bytes. */
  input: 16 * 1024,
  /** Characters of the input a `<command>` block suggests for Try it (its `input`). */
  sampleInput: 500,
  /** Minutes a run may take. */
  timeoutMin: 10,
  /** Characters of a run's output kept. */
  output: 8000,
  /** Milliseconds between two updates of a running run's card (its output so far, the hosts refused it). */
  progressMs: 1000,
  /** Pinned files a command's folder may have. */
  pinnedFiles: 5000,
} as const;

/** A secret's name: an environment variable's (upper case, digits and `_`, not starting with a digit). */
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** A fixed command's name: lower case letters, digits, `-` and `_`. */
export const COMMAND_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** A working directory's secrets and fixed commands, for Settings: names only, never a value. */
export interface FolderHandoffs {
  folder: string;
  secrets: { name: string; setAt: number }[];
  commands: FixedCommand[];
}

/** A hand-over's card in a reply (`browser_hand_over`). */
export type HandoverPart = Extract<MessagePart, { type: 'handover' }>;
export type JobPart = Extract<MessagePart, { type: 'job' }>;

/**
 * Limits for what one message attaches (an automation's message too): `maxFiles` files and folders,
 * each file at most `maxBytes` (also in a folder), a folder at most `maxFolderFiles` files, and all of
 * it together at most `maxTotalBytes`: what ten of the largest files were before folders came, sent
 * as base64 in one JSON body.
 */
export const ATTACHMENT_LIMITS = {
  maxFiles: 10,
  maxBytes: 20 * 1024 * 1024,
  maxFolderFiles: 1000,
  maxTotalBytes: 200 * 1024 * 1024,
};

/** The `mimeType` of an attached folder. */
export const FOLDER_MIME_TYPE = 'inode/directory';

/** Whether an attachment is a folder of files. */
export function isFolderAttachment(a: { mimeType: string }): boolean {
  return a.mimeType === FOLDER_MIME_TYPE;
}

/** An attachment's name as a list of them shows it: a folder's ends with `/`. */
export function attachmentLabel(a: { name: string; mimeType: string }): string {
  return isFolderAttachment(a) ? `${a.name}/` : a.name;
}

/** Image types shown inline in the chat and passed to the agents as images. */
export function isInlineImage(mimeType: string): boolean {
  return /^image\/(png|jpeg|gif|webp)$/.test(mimeType);
}

/** "Always allow in this conversation": requests of this kind with this key are allowed without asking. */
export interface AllowRule {
  kind: ApprovalKind;
  key: string;
}

/** The user's answer to an approval request. */
export interface ApprovalAnswer {
  allow: boolean;
  /** Allow requests like this for the rest of the conversation. */
  always?: boolean;
  /**
   * Decline running outside the sandbox and instead add the request's safe `blockedFolder` to the
   * conversation's protected working directories (`extraCwds`) for sandboxed access on the next turn.
   */
  grantFolder?: boolean;
  /** Message to the agent when declining. */
  note?: string;
}

export type MessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

export type ReportedUsage = Pick<MessageMeta, 'costUsd' | 'inputTokens' | 'outputTokens'>;
export type PlanUsage = ReportedUsage & ({ kind: 'planning' | 'combined' } | { kind: 'modelCheck'; provider: Provider; model?: string });

export const DECISION_USAGE_GATES = ['firstQuestion', 'keepTeam', 'approval', 'leadReview', 'passGate'] as const;
export type DecisionUsageGate = (typeof DECISION_USAGE_GATES)[number];

export const DECISION_OUTCOMES = [
  'lead_alone',
  'design_new',
  'keep',
  'redesign',
  'approve',
  'escalate',
  'skip',
  'review',
  'stop',
  'continue',
] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

/** One System 1 decision model evaluation recorded for a question's execution stages. */
export interface DecisionUsage extends ReportedUsage {
  kind: 'decision';
  gate: DecisionUsageGate;
  /** Calibrated probability (0–1) reported by the decision model; omitted when no usable answer was returned. */
  probability?: number;
  /** Minimum confidence threshold (0.50–0.99) configured when the gate ran. */
  threshold: number;
  /** Whether the decision met the threshold (and did not abstain). */
  passed: boolean;
  /** Whether the model explicitly abstained. */
  abstain?: boolean;
  /** The chosen verdict when `passed` is true. */
  outcome?: DecisionOutcome;
  /** Round number when `gate === 'passGate'` (e.g. 2 before starting round 2). */
  round?: number;
}

/**
 * Per-turn loopback tool-output compaction proxy metrics recorded on a finished turn (`MessageMeta.compaction`).
 * Computed as the non-negative delta across proxied LLM calls in the turn (retries and repair attempts included).
 */
export interface CompactionUsage {
  /** Active compaction level used on the proxy route(s) during this turn. */
  level?: Exclude<CostProxyLevel, 'off'>;
  /** Completed proxied non-passthrough HTTP responses observed in this turn (any status code). */
  llmCalls: number;
  /** Newly compacted tool-output blocks in this turn. */
  compactedBlocks: number;
  /** Cross-tool pointer hits on newly compacted blocks in this turn. */
  pointerHits: number;
  /** Unique characters removed from newly compacted tool-output blocks in this turn. */
  savedChars: number;
  /** Total tool-output characters avoided across successful (2xx) proxied LLM calls in this turn (including cached patches reused on later calls). */
  requestSavedChars: number;
  /** Consecutive calls whose prior message prefix stayed byte-identical. */
  prefixStableTurns: number;
  /** Consecutive calls where the prior message prefix drifted. */
  prefixDriftTurns: number;
}

export interface MessageMeta {
  round?: number;
  durationMs?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  compaction?: CompactionUsage;
}

export interface FileChange {
  path: string;
  /** A = added, M = modified, D = deleted. */
  status: 'A' | 'M' | 'D';
  /** Line counts; null for binary files. */
  added: number | null;
  deleted: number | null;
}

/**
 * Files an agent changed during one turn in one repository, as two git commits (diff base..head). A
 * turn has one for each repository of the conversation's working directories it changed.
 */
export interface MessageChanges {
  /** Repository root the commits live in. */
  root: string;
  base: string;
  head: string;
  files: FileChange[];
  /** The changes live in the agent's own worktree and are not in the working directory yet. */
  isolated: boolean;
  branch?: string;
}

/**
 * The key of a conversation's own worktrees in `Conversation.worktrees` (no agent id has an `@`): the
 * team's, which every member works in, taking turns, when its run started while another conversation
 * was writing in its working directories. It stays there until its result is applied (or the chat is
 * rewound past it); its replies' changes are on its branch, and applied as an agent's are.
 */
export const TEAM_WORKTREE = '@team';

/**
 * A per-agent git worktree used in parallel mode so agents don't overwrite each other: one for each
 * repository of the conversation's working directories (or the team's own, `TEAM_WORKTREE`).
 */
export interface AgentWorktree {
  /** Repository root of the working directory (or directories) it is a worktree of. */
  root: string;
  path: string;
  branch: string;
  /** Snapshot of the working directory the worktree started from. */
  base: string;
  /** The working directory changed (e.g. a result was applied); recreate before the next parallel turn. */
  needsReset: boolean;
}

/** Why a system-triggered run's last reply was kept quiet (no push/inbox; reply & audit kept). */
export type SilentReason = 'quiet-pass' | 'repeat-failure';

export interface ChatMessage {
  id: string;
  author: Author;
  createdAt: number;
  parts: MessagePart[];
  status: MessageStatus;
  /** The agent replied with [PASS]. */
  passed?: boolean;
  /** How a system-triggered run's final reply was kept quiet (no done/error alert; reply text & audit intact). */
  silent?: SilentReason;
  error?: string;
  meta?: MessageMeta;
  /** Snapshot of the agent at the time of the message (agents can be edited later). */
  agentName?: string;
  provider?: Provider;
  /**
   * Files the agent changed in this turn (only for conversations with edit / full permission): one
   * entry per repository it changed, in the order of the working directories.
   */
  changes?: MessageChanges[];
  /** A system message carrying the lead agent's team design (auto-team conversations). */
  plan?: TeamPlan;
  /** A system message carrying the lead agent's review of the team's replies (`ConversationSettings.leadReview`). */
  review?: LeadReview;
  /** A system message carrying the team checks' result (`ConversationSettings.checks`). */
  checks?: ChecksResult;
  /** A user message sent while the team was replying: it waited in the queue for a later turn. */
  queued?: boolean;
  /** True when this user message originated from a connected external bot (Remote MCP), preserving bot provenance across queuing/steering. */
  externalBot?: boolean;
  /** The initiating message for this stage of a team's answer. */
  usageQuestionId?: string;
  /** System 1 decision model evaluations attached to this message's execution stage. */
  decisions?: DecisionUsage[];
  /**
   * A user message that went into running turns (steering, `ConversationSettings.steer`): the ids of the
   * members whose turn took it, who count it as seen. It is `queued` too (it joined a discussion under way).
   */
  steered?: string[];
  /** An agent reply that asks the user something (it ended with `ASK_TOKEN`, or with steps for them to take): the team waited for the answer. */
  asked?: boolean;
  /** A lead-member reply that paused Auto Team design to clarify requirements (`choice: "clarify"`). */
  designClarify?: true;
  /**
   * An agent reply `aborted` because Harness Relay stopped while it was written (a shutdown, a restart, a crash),
   * not by the user's Stop: the team carries on by itself once it starts again (`DurableCheckpoint.resume`).
   */
  interrupted?: boolean;
  /**
   * An agent reply that failed on its plan's usage limit, once retries and other models could not help: its member
   * takes the turn again by itself at this time, just after the limit resets, while the rest of the team went on. Its
   * `usage_reset` timer's alone, read from it (never saved with the message, never copied into a branch): gone once the
   * member takes the turn, the user calls it off, or it is moot (the member spoke since, or left the team).
   */
  limitRetryAt?: number;
  /** A user message the conversation's schedule sent (see `ConversationSchedule`), not one the user typed. */
  scheduled?: boolean;
  /** The automation (`ConversationSchedule.id`) whose run produced this agent reply, for cumulative schedule budgets. */
  scheduleId?: string;
  /** Whether this agent reply was produced by an autonomous/unattended run (used for rolling 24h autonomous budget attribution). */
  autonomous?: true;
  /**
   * A lead-written opening sent by Relay for an exploration or project task. Approval review keeps
   * its contents separate from instructions the user personally gave (`buildApprovalPrompt()`).
   */
  suggested?: boolean;
  /** Exploration and proactive delegate chats require an isolated worktree even outside a project. */
  openingSource?: 'exploration' | 'project' | 'proactive';
  /** A user message Relay sent by itself to fix the team checks (`CheckList.autoFix`): which attempt, of how many. */
  autoFix?: { attempt: number; of: number };
  /**
   * A user message Relay sent by itself because a project message came for this chat by name while its team
   * was not at work (docs/architecture.md, "Projects"): which in a row (`attempt`, of `TASK_LIMITS.wakes`),
   * or, for one the user sent this chat from the board, `byUser`, which the limit never holds back.
   */
  taskWake?: { attempt: number; of: number } | { byUser: true };
  /**
   * A scheduled message a program sent through the schedule's webhook: the JSON body it posted (at most
   * `TRACKING_LIMITS.eventBytes`), which the agents get as data in an `<event>` block, never as instructions.
   */
  event?: string;
  /**
   * Where `event` came from when it was not the schedule's webhook: an automation that starts when
   * something happens found it (`ScheduleTrigger`), such as new mail. Absent: the webhook.
   */
  eventSource?: EventSource;
  /**
   * A background job's end (`eventSource: 'job'`): the job (`id`), whether the run that started it asked
   * nothing (`unattended`: neither does the run its end starts), and the conversation whose automation that
   * run was a run of (`automation`: the run its end starts is that automation's too, `Run.unattended`). Kept
   * while it waits in the queue, and until the run it starts has begun.
   */
  job?: { id: string; unattended?: true; automation?: string };
  /**
   * The run of a schedule that tracks a goal this message belongs to (`TrackedRun`): a scheduled message
   * that waited in the queue carries it to the run that sends it; a reply written in such a run keeps it,
   * so a Retry or Continue after it goes on with the goal.
   */
  tracked?: TrackedRun;
  /** Structured values submitted from an agent's interactive `ui` card (`POST .../ui-answer`). */
  uiReply?: UiReplyRef;
  /** Posted from a handoff/command card (secret, fixed command, interactive command): excluded from "Approve for me" user words. */
  cardAnswer?: true;
}

/**
 * A run a schedule that tracks a goal started: the schedule's conversation (`sourceId`, the same one or
 * the one whose schedule opened this chat), the time it came due, which try that is (0 = the first), and
 * whether a run that fails is tried again (not for a webhook's call, whose body would be lost, nor for a
 * run the user carries on: they are there).
 */
export interface TrackedRun {
  sourceId: string;
  due: number;
  attempt: number;
  retries: boolean;
}

/**
 * When a schedule sends its message. `daily` and `weekly` times are wall-clock times ("HH:MM") in the
 * schedule's time zone; `days` are weekdays, 0 = Sunday. `interval` repeats every so many hours from
 * when the schedule was saved; `once` is a moment (epoch ms); `manual` has no times of its own.
 */
export type ScheduleRepeat =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'interval'; hours: number }
  /** No set times: sent only when the user clicks Run once now, or a program calls the schedule's webhook. */
  | { kind: 'manual' }
  /**
   * When something happens: Harness Relay checks each trigger's source itself, apart from the others,
   * and sends the message when one finds something new (1 to `WATCH_LIMITS.triggers`, no two with the
   * same `triggerKey()`: any of them starts it).
   */
  | { kind: 'event'; triggers: ScheduleTrigger[] };

/** In the order the schedule form offers them: no set times first, something happening last. */
export const SCHEDULE_KINDS: ScheduleRepeat['kind'][] = ['manual', 'once', 'daily', 'weekly', 'interval', 'event'];

/**
 * What an automation that starts when something happens watches (`ScheduleRepeat` `event`), checked by
 * Harness Relay itself: no address, no token, and the server still listens on 127.0.0.1 only.
 * - `mail`: a new mail in a folder of an account from Settings (by its id), whose sender and subject
 *   contain the words given (any case), when given.
 * - `calendar`: an event of a calendar from Settings (by its id) about to begin, `minutes` before it
 *   does, whose title contains the words given, when given; all-day events are left out.
 * - `github`: in a repository (`owner/name`), through the user's own `gh`: a pull request opened
 *   (`pr`), or a CI run that failed, timed out or could not start (`ci`, on `branch` when given).
 * - `file`: a file in the conversation's working directory, whose path there matches `pattern` (`*`
 *   within a folder, `**` across folders, `?` one character), appearing or changing; not while a run
 *   writes in that folder (what the team writes is its own).
 */
export type ScheduleTrigger =
  | { source: 'mail'; account: string; folder: string; from?: string; subject?: string }
  | { source: 'calendar'; account: string; minutes: number; title?: string }
  | { source: 'github'; repo: string; on: 'pr' | 'ci'; branch?: string }
  | { source: 'file'; pattern: string };

/** The sources an automation can wait for, in the order the form offers them. */
export const TRIGGER_SOURCES: ScheduleTrigger['source'][] = ['mail', 'calendar', 'github', 'file'];

/** Where a scheduled message's `<event>` block came from: the schedule's webhook, or what a trigger found. */
/** `command`: what a schedule's fixed command found (its output), sent to the team. */
export type EventSource = 'webhook' | 'command' | 'job' | ScheduleTrigger['source'];

/**
 * What an automation that starts when something happens keeps of one trigger's source between checks,
 * with the schedule (so a restart never fires twice): for which trigger (`key`, `triggerKey()`; another
 * trigger starts afresh), what it has seen of the source, when it was checked and is checked next, and
 * the last check's error. Each trigger of an automation has its own (`ConversationSchedule.watches`),
 * checked on its own schedule. The first check only records what is there.
 */
export interface ScheduleWatch {
  key: string;
  nextCheckAt: number;
  checkedAt?: number;
  /**
   * When what it keeps of its source (`lastUid`) was last recorded as seen: a check that found nothing
   * new, or whose message went. Held or failing checks leave it, so mail they could not send is still
   * new mail later, however long it waited.
   */
  seenAt?: number;
  /** `mail`: the folder's UIDVALIDITY, and the highest UID seen. */
  uidValidity?: number;
  lastUid?: number;
  /** `github` pull requests: the highest number seen. */
  lastId?: number;
  /**
   * `calendar`: the events already seen about to begin (`<uid>@<start>`), those not long past.
   * `github` CI runs: the failed runs seen (`<run id>:<attempt>`), those still among the newest first.
   */
  seen?: string[];
  /** `calendar`: when its last check that worked was (its window starts there, an hour back at most). */
  lookedAt?: number;
  /** `file`: each matching file's path in the working directory, with its size and when it changed (`<mtime>:<size>`). */
  files?: Record<string, string>;
  /** `file`: the working directory those files were found in (another one starts afresh). */
  filesIn?: string;
  /**
   * `file`: a run was writing in the working directory at a check (or a check held or failed while one
   * did): what changed there is the team's own, so the next check with the folder free only records too.
   */
  teamWrote?: boolean;
  /**
   * `file`: the files a check found and held for the team (it could not take them), as they were
   * then: while they stay so, a check that only records (the team writes) keeps them unseen, so that
   * they are still listed once the folder is free. No clock is compared: what the team moves, renames
   * or extracts keeps an old time, and is its own all the same.
   */
  heldFiles?: Record<string, string>;
  /**
   * `file`: how often its folder had been locked for writing at the last check (`Orchestrator.folderWrites()`):
   * changed since, a run wrote there between the checks, and the next check only records.
   */
  writes?: string;
  /** The last check failed: why, and how many checks failed in a row (they come slower). */
  error?: string;
  failures?: number;
  /** Something new was found but the team could not take it: why. Sent at a later check, with what came since. */
  held?: string;
  /** At its last check, the mail server was telling Harness Relay when mail arrives (IMAP IDLE): checked at once then. */
  listening?: boolean;
}

/** What a check keeps of an automation's source (`ScheduleWatch`), apart from when and how it went. */
export type WatchState = Pick<ScheduleWatch, 'uidValidity' | 'lastUid' | 'lastId' | 'seen' | 'lookedAt' | 'files' | 'filesIn'>;

/**
 * The checks of an automation that starts when something happens: every `checkMinutes`, slower after
 * errors (`backoffMinutes`, one more step for each in a row), at most `items` new items listed in the
 * run's message (the newest; how many more came is said), `excerptChars` of each mail's text, a
 * condition or other text field of at most `field` characters, an event's `minutes` before it begins
 * from 1 to `maxMinutes`, at most `files` files matching a file trigger's pattern, and a file listed
 * once it has not changed for `settleSeconds` (it may still be being written).
 */
export const WATCH_LIMITS = {
  /** The most things one automation waits for (`ScheduleRepeat` `event`'s `triggers`). */
  triggers: 5,
  checkMinutes: 2,
  /** While the mail server tells Harness Relay when mail arrives (IMAP IDLE), checks come this often all the same. */
  idleCheckMinutes: 15,
  backoffMinutes: [5, 15, 30, 60],
  items: 10,
  excerptChars: 500,
  field: 200,
  maxMinutes: 1440,
  files: 2000,
  settleSeconds: 30,
};

/**
 * How the last time a schedule came due went: its message started a run (`sent`), waited in the queue
 * while the team replied (`queued`), was not sent because Harness Relay was not running then
 * (`missed`), was held back because the team could not take it (`skipped`: it waited for the user's
 * answer, had no confirmed team, or the previous scheduled message was still waiting), or could not
 * start (`failed`). `lastError` says why for the last two.
 */
/** `ran`: its fixed command ran and found nothing for the team (exit code 0), so no message went. */
/**
 * How a schedule's time went: its message sent, or queued for the team; missed, skipped, failed; its fixed
 * command ran and found nothing (`ran`); or, running only its command, found something it noted in the chat (`noted`).
 */
export type ScheduleResult = 'sent' | 'queued' | 'missed' | 'skipped' | 'failed' | 'ran' | 'noted';

/** Longest scheduled message, and the longest interval in hours; `maxGoal`: the longest goal a schedule tracks. */
export const SCHEDULE_LIMITS = {
  maxText: 4000,
  maxHours: 168,
  maxGoal: 2000,
  /** Consecutive failed runs before the automation health gate automatically pauses the schedule. */
  maxConsecutiveFailures: 5,
  /** Consecutive unattended runs without human interaction (together with `idleHibernateDays`) before idle hibernation pauses the schedule. */
  idleHibernateRuns: 14,
  /** Minimum elapsed days since the user last interacted with the chat before idle hibernation triggers. */
  idleHibernateDays: 7,
};

/** Where a tracked goal stands: still being worked on, reached, or held up by something only the user can settle. */
export type ProgressStatus = 'working' | 'done' | 'blocked';

export const PROGRESS_STATUSES: readonly ProgressStatus[] = ['working', 'done', 'blocked'];

/** What a reply said about a tracked goal (its `<progress>` block). */
export interface ProgressNote {
  at: number;
  status: ProgressStatus;
  text: string;
  /** The agent that wrote it. */
  agent?: string;
  /** The conversation it was written in, when that is not the schedule's own (`newChat`). */
  chatId?: string;
}

/**
 * The limits of tracking a goal: `notes` kept with the schedule (the oldest go first), `shown` given to
 * the agents in their briefing, `noteChars` of one note, `retryMinutes` between the tries of a time
 * whose run failed (one more try for each), and `eventBytes` of a webhook call's body in the message.
 */
export const TRACKING_LIMITS = {
  notes: 30,
  shown: 12,
  noteChars: 1000,
  retryMinutes: [5, 30, 120],
  eventBytes: 20_000,
  hookIntervalMs: 10_000,
};

/**
 * How a schedule that tracks a goal (`ConversationSchedule.goal`) is getting on: what the agents said
 * about it, the newest last. The run it started that has not ended yet is the run whose checkpoint holds
 * the goal's run (`DurableCheckpoint.tracking`), which a restart of the server tries again.
 */
export interface ScheduleTracking {
  status: ProgressStatus;
  notes: ProgressNote[];
  /** A time whose run failed, tried again at `at` (the schedule's `nextRunAt`): the time it came due, and which retry that is (1 = the first). */
  retry?: { due: number; attempt: number; at: number };
}

/** A schedule's webhook, as the UI sees it: never its token, which is shown once, nor the token's hash. */
export interface ScheduleHook {
  createdAt: number;
  /** When a program last called it. */
  lastAt?: number;
}

/** A webhook just made: its token (shown this once; only its hash is kept), the address to call, and the server's system (for the example). */
export interface NewScheduleHook {
  token: string;
  url: string;
  hook: ScheduleHook;
  platform: string;
}

/**
 * A conversation's schedule: a message the team is sent at set times, as if the user had sent it (it
 * is marked `scheduled`): in this conversation, or (`newChat`) in a new one each time. One per
 * conversation.
 */
export interface ConversationSchedule {
  /**
   * The automation's own id, made when it is first saved and kept through every change (`schedules.made_id`, schema 74):
   * one deleted and made again in the chat is another, which never takes what was found or called for the first
   * (`EventFrom.automation`, `eventRefusal()`). Never sent to the browser.
   */
  id?: string;
  text: string;
  /** Files sent with every run. Only their metadata goes to the browser. */
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
  repeat: ScheduleRepeat;
  /** IANA time zone the times are in (the browser's when it was saved). */
  timeZone: string;
  /** Language of the notes it writes in the chat (the UI's when it was saved). */
  lang: Lang;
  enabled: boolean;
  /**
   * In runs the schedule starts, what happens when an agent wants to do something its permission
   * does not cover: refused automatically (default), or asked in the chat like in any run.
   */
  approvals: 'deny' | 'ask';
  /** A time missed while Harness Relay was not running (or the computer slept): skipped, or run once as soon as it can. */
  missed: 'skip' | 'run';
  /**
   * Each time, open a new conversation with the same team, settings, "always allow" answers and sidebar
   * group, and send the message there, instead of in this one: every run starts with a clean context.
   */
  newChat: boolean;
  /** When its times (`repeat`, `timeZone`) were last set: where an interval's cadence starts. */
  updatedAt: number;
  /** When it sends next; absent while it is off, or when it will not send again. */
  nextRunAt?: number;
  /** The time it last came due. */
  lastRunAt?: number;
  lastResult?: ScheduleResult;
  /** Why it was skipped or failed last time. */
  lastError?: string;
  /** The conversation the last time opened (`newChat`), when it was sent. */
  lastChatId?: string;
  /**
   * What done means, in the user's words: the schedule then tracks this goal. Its runs are told where it
   * stands, the agents report on it (`<progress>`), a run that fails is tried again, and once an agent
   * says it is done the schedule switches off.
   */
  goal?: string;
  /** How the goal is getting on (only with a `goal`). */
  tracking?: ScheduleTracking;
  /** The schedule's webhook, when it has one: a program on this computer can send its message now. */
  hook?: ScheduleHook;
  /**
   * An automation that starts when something happens: what it keeps of each trigger's source between
   * checks, one for each trigger by its key (in the triggers' order; a trigger not checked yet has none).
   */
  watches?: ScheduleWatch[];
  /**
   * A fixed command of the conversation's working directory (its id) that Harness Relay runs first,
   * each time: the message goes to the team only when it found something new (`FIXED_COMMAND_NEWS`) or
   * failed, with its output; when it exits 0 nothing goes (`ran`), and no model runs.
   */
  command?: string;
  /**
   * With `command`: only it runs, never the team. What it found (`FIXED_COMMAND_NEWS`) or how it failed
   * goes into the chat as a note with its output, and nothing goes to the team: no model runs, nor does
   * the team's state (a question waiting for the user, a run under way) hold it. No goal is tracked.
   */
  commandOnly?: boolean;
  /**
   * The skills it sends its message with (`/name` in it, picked in the form): one goes to its member alone each
   * time, several to the team, each to the member that uses it. Never with `commandOnly`.
   */
  skills?: SkillUse[];
  /** Optional cumulative soft spending limit across all runs triggered by this automation. */
  budget?: BudgetLimit;
  /** Consecutive failed runs since the last successful run or user reset (health gate). */
  consecutiveFailures?: number;
  /** Consecutive unattended runs since the user last spoke in this chat or updated the schedule (idle hibernation). */
  idleRuns?: number;
}

/** A moment's wall-clock date and time in a time zone (`zonedParts()`). */
export interface ZonedParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
  weekday: number;
}

/** What the browser sends to save a schedule (`PUT /api/conversations/:id/schedule`). */
export type ScheduleUpdate = Pick<
  ConversationSchedule,
  'text' | 'repeat' | 'timeZone' | 'enabled' | 'approvals' | 'missed' | 'newChat' | 'goal' | 'command' | 'commandOnly' | 'budget'
> & {
  /** The skills picked in the form's `/` menu: for the chat's members, or a new automation's CLIs. */
  skills?: SkillRequest[];
};

/**
 * Where the team stopped because an agent asked the user something. Once the user replies, the
 * agents that asked answer first and the run goes on from here (`Orchestrator.execute`).
 */
export interface RunPause {
  /** The user directed this exchange to a single member. */
  followUp?: boolean;
  /** The user picked a skill for one member (`/name`): its answer's run is that member's alone, with no handoff. */
  direct?: boolean;
  mode: Mode;
  /** The agents that asked, by id. */
  askers: string[];
  /**
   * Who was still to speak after them: the rest of the round (roundtable), or the relay queue with the
   * teammates the asking reply handed to (they speak once the one that asked has answered).
   */
  rest: { agentId: string; handedBy?: string }[];
  /** The run's participants by id: later rounds go on with them. */
  participants: string[];
  round: number;
  rounds: number;
  /** The run that asked was one a schedule that tracks a goal started: the answer's run goes on with the goal. */
  tracked?: TrackedRun;
  /**
   * True when the lead member paused during Auto Team design (`choice: "clarify"`) to ask the user
   * clarifying questions before assembling the team. Replying re-runs Auto Team with the answers.
   */
  clarifyDesign?: true;
  /** Skills picked on the message that triggered a lead-design clarification, carried forward on reply/skip. */
  clarifySkills?: SkillUse[];
}

/**
 * Where the team's turns stood while a run was under way (`Orchestrator.teamTurns()`), kept in the run's checkpoint
 * (`DurableCheckpoint.resume`) so that a run Harness Relay stopping cut off (a shutdown, a restart, a crash) carries
 * on once it starts again: the members speaking then speak again first, then those still to speak. Written before
 * each turn, and cleared once the turns end, the run stops, or a member asks the user (`RunPause` takes over). A
 * member's turn put off until a usage limit resets is not kept here: its `usage_reset` timer takes it again, in a run
 * of its own. A run that tracks a goal is tried again by its schedule instead (`DurableCheckpoint.tracking`).
 */
export interface RunResume {
  mode: Mode;
  /** The members whose turns were under way, by id: they speak again first. */
  active: string[];
  /** Who was still to speak after them: the rest of the round, or the relay queue with who handed each the floor. */
  rest: { agentId: string; handedBy?: string }[];
  /** Relay: who handed the floor to each of `active` (the user, when absent). */
  handedBy?: Record<string, string>;
  /** The run's participants by id: later rounds go on with them. */
  participants: string[];
  round: number;
  rounds: number;
  /** Relay: the handoffs left, the active members' own included. */
  hopsLeft?: number;
  /**
   * The members whose question the user's message answers, not yet told so (`Schedule.answering`): told on their next
   * turn, the one a restart carries on included.
   */
  answering?: string[];
  /**
   * The run answers one of several members that wait for the user (a steps card), the chat waiting for the others
   * meanwhile (`Schedule.waiting`, the conversation's `RunPause`): a restart carries it on past that pause
   * (`waitsAtRestart()`), and the team waits for the others again once it is over.
   */
  answersOne?: true;
  /** The run's flags that change what its turns are told or may do (`Run`). */
  followUp?: boolean;
  direct?: boolean;
  refuseApprovals?: boolean;
  unattended?: string;
  autonomous?: boolean;
  projectWake?: boolean;
  watchedJobWake?: boolean;
  externalBot?: boolean;
  forcedReadOnly?: boolean;
  scheduledQueueOnly?: boolean;
  fixChecks?: string;
  autoFix?: number;
  /**
   * The message the run answers (`Run.usageQuestionId`): the run a restart carries on answers it still, never the
   * chat's newest message guessed in its place (a record written before it was kept falls back to that guess).
   */
  question?: string;
  /** The language the run was asked in: its notes after a restart, and its own, are in it. */
  lang?: Lang;
  at: number;
}

/**
 * The kind of a failed turn's error (`src/server/turnRecovery.ts`): the connection, the service being overloaded
 * or down (5xx), a rate limit, the plan's usage limit, a model that is not available, a sign-in, or anything else.
 */
export type RunErrorKind = 'connection' | 'overloaded' | 'rate-limit' | 'usage-limit' | 'model' | 'auth' | 'other';

/**
 * Where a run stands in its life (`durable_runs.status`, `src/shared/durable.ts`): taking turns (`running`), waiting
 * for the user's answer (`waiting_user`, the conversation's `RunPause` says what for), or over: `completed`, `failed`
 * (every reply failed, or the run threw) or `aborted` (the user's Stop, or what a restart could not carry on). The last
 * three never change.
 */
export type DurableRunStatus = 'running' | 'waiting_user' | 'completed' | 'failed' | 'aborted';

/** What a run is doing (`durable_runs.phase`): designing the team, the team's turns, the team checks, a fix, the lead's review. */
export type DurableRunPhase = 'planning' | 'turns' | 'checks' | 'auto_fix' | 'lead_review' | 'done';

/**
 * What started a run (`durable_runs.origin`): the user (a message, Continue, Retry, an answer), an automation's set
 * time (`schedule`), its Run once now (`manual_schedule`), its event trigger (`event`), its webhook (`webhook`), a
 * background job's end (`job`), a team checks fix (`auto_fix`), a project task's wake (`project_wake`), or a member's
 * turn taken again once its plan's usage limit reset (`usage_reset`).
 */
export type DurableRunOrigin =
  'user' | 'schedule' | 'manual_schedule' | 'event' | 'webhook' | 'job' | 'auto_fix' | 'project_wake' | 'usage_reset';

/**
 * What a run keeps so that Harness Relay stopping, or a wait, cuts nothing off (`durable_runs.checkpoint`), the one
 * record of it: where the team's turns stand (`resume`), the goal's run it is for a tracking schedule while the
 * schedule still counts on it (`tracking`, once the schedule's `inFlight`; `retries` false once it no longer does, or
 * for a schedule's message that joined another run, whose goal is still reported on at its end), the signal that
 * started it, and the step its end was about to take (`answerNext`, `autoFixNext`).
 */
export interface DurableCheckpoint {
  resume?: RunResume;
  tracking?: TrackedRun;
  signalId?: string;
  /** The team the lead agent designed answers once the run ends (`startConfirmed()`), keeping its unattended/autonomous/read-only/bot flags. */
  answerNext?: {
    refuseApprovals: boolean;
    unattended?: string;
    autonomous?: boolean;
    projectWake?: boolean;
    watchedJobWake?: boolean;
    externalBot?: boolean;
    forcedReadOnly?: boolean;
    userRequested?: boolean;
  };
  /** Whether a real user request initiated this run (persisted across restart carry-on for RFC-003 `quietOutcome()`). */
  userRequested?: boolean;
  /** Unattended provenance recorded at run end so dependency-released project openings inherit it across restarts. */
  unattendedEnd?: { unattended: string; refuseApprovals?: boolean };
  /** The team checks' fix the run's end starts (`startAutoFix()`). */
  autoFixNext?: { messageId: string; agentId: string; attempt: number; externalBot?: boolean };
  /**
   * The run is over, and hands what comes next (`answerNext`, `autoFixNext`, its queue) to the run its end starts: its
   * record stays `running` until that run's record exists, which ends it with this (`replacedRunStatus()`), or until
   * nothing starts after all; Harness Relay stopping in between leaves the step for the next start.
   */
  outcome?: 'completed' | 'failed' | 'aborted';
  /**
   * A turn of it began (written with its first `resume`): a run a restart ends before any did leaves the signal that
   * started it to be tried again, never settled (`signalAtRestart()`).
   */
  began?: true;
  /**
   * What a run that designs (phase `planning`) designs: the team for a message, an automation's team, the team for an
   * automation's several skills, or the check of a team the user confirmed. A restart that cuts it off resumes it while
   * restarts remain (`resume_planning`), or says what to press (`cutOffAtRestart()`).
   */
  design?: DurableDesign;
  /** Plan card message id created during `planning` (or confirmed plan card for `team_check`), reused on restart resume. */
  planMessageId?: string;
  /** Provenance carried across a restarted `planning` run so auto-confirm & budgets preserve unattended/autonomous flags. */
  planContext?: {
    refuseApprovals?: boolean;
    unattended?: string;
    autonomous?: boolean;
    externalBot?: boolean;
    projectWake?: boolean;
    watchedJobWake?: boolean;
    forcedReadOnly?: boolean;
    usageQuestionId?: string;
    skillsDesign?: boolean;
  };
  /** Checks card message id created during `checks` (post-turn or standalone recheck), resumed on restart. */
  checksMessageId?: string;
  /** True when a `checks` durable run was started by a standalone user recheck (`recheckChecks()`). */
  checksRecheck?: boolean;
  /** Preserves explicit user confirmation of modified check-config files across restart of a confirmed recheck. */
  checksConfirm?: boolean;
  /** Message index where the run's agent replies began, for resuming post-turn checks/auto-fix/review. */
  checksRunFrom?: number;
  /** Prior auto-fix attempt count carried into post-turn checks so auto-fix limits hold across restarts. */
  checksAutoFix?: number;
  /** Context carried into post-turn checks for unattended/autonomous/read-only enforcement and follow-up review. */
  checksContext?: {
    refuseApprovals?: boolean;
    unattended?: string;
    autonomous?: boolean;
    externalBot?: boolean;
    projectWake?: boolean;
    watchedJobWake?: boolean;
    forcedReadOnly?: boolean;
    usageQuestionId?: string;
  };
  /** Review card message id created during `lead_review` (or targeted by `reviewAgain()`), reused on restart resume. */
  reviewMessageId?: string;
  /** True when a `lead_review` durable run was started by manual `reviewAgain()`. */
  reviewOnly?: boolean;
  /** Question usage id carried into a resumed `lead_review` run. */
  reviewUsageQuestionId?: string;
  /** Context carried into post-turn lead review for unattended/autonomous/read-only provenance across restarts. */
  reviewContext?: {
    refuseApprovals?: boolean;
    unattended?: string;
    autonomous?: boolean;
    externalBot?: boolean;
    projectWake?: boolean;
    watchedJobWake?: boolean;
    forcedReadOnly?: boolean;
    usageQuestionId?: string;
  };
  /**
   * The user stopped this run (their Stop, the chat's or a message's "Stop and ask this instead": `Orchestrator.stopHold()`,
   * written with the hold): a restart that finds it still `running` carries nothing of it on (`recoveryStep()`'s
   * `stopped`), whatever the user did since.
   */
  stopped?: true;
  lang?: Lang;
  at: number;
}

/** What a run in phase `planning` designs (`DurableCheckpoint.design`). */
export type DurableDesign = 'message' | 'automation' | 'skills' | 'team_check';

/** Why Harness Relay started a turn (not the user): plain enum tokens, universal across every CLI and ACP. */
export const WAKE_REASONS = [
  'task-message',
  'reply-reminder',
  'busy-end',
  'restart',
  'approved',
  'schedule',
  'manual-schedule',
  'event',
  'webhook',
  'job-ended',
  'auto-fix',
  'usage-reset',
  'resume',
] as const;
export type WakeReason = (typeof WAKE_REASONS)[number];

/** One run (`durable_runs`). */
export interface DurableRunRecord {
  id: string;
  conversationId: string;
  status: DurableRunStatus;
  phase: DurableRunPhase;
  origin: DurableRunOrigin;
  /** Structured wake reasons for system-triggered runs (`durable_runs.wake_reasons`); absent for user runs. */
  wakeReasons?: WakeReason[];
  checkpoint: DurableCheckpoint;
  /** How many times in a row it carried on after Harness Relay stopped: at most `ServerLimits.restartResumes`. */
  resumes: number;
  /** Harness Relay stopped on its own (after `killAll()`), so no CLI of the run is left: the members resume their sessions. */
  clean: boolean;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
}

/**
 * What a durable timer wakes (`durable_timers`): a member's turn that failed on its plan's usage limit, taken again once
 * the limit resets (`ChatMessage.limitRetryAt`), a model or account a
 * turn gave up on that later turns pass over until then, a reminder that an automation waits for the user, a signal
 * whose run failed tried again, a job's end that waits in a held conversation's queue looked at again, a coalesced or
 * rate-deferred cross-thread wake (`task_wake`), and `expect-reply` reminder/timeout clocks (`reply_reminder`, `reply_timeout`).
 */
export type DurableTimerKind =
  | 'usage_reset'
  | 'model_cooldown'
  | 'pause_reminder'
  | 'signal_retry'
  | 'queue_retry'
  | 'task_wake'
  | 'reply_reminder'
  | 'reply_timeout'
  | 'schedule_retry';

/**
 * A timer's life: `pending` until it is due; `claimed` once the scheduler took it to act on, until what it starts holds
 * its work (the run's record, `createRun()`, which takes over its conversation's claims) or its handler is done with it;
 * then `fired`. A claim nothing took when Harness Relay stopped is `pending` again at the next start
 * (`releasedTimerStatus()`): never lost between the two. `cancelled` never fires.
 */
export type DurableTimerStatus = 'pending' | 'claimed' | 'fired' | 'cancelled';

/** One durable timer (`durable_timers`). */
export interface DurableTimerRecord {
  id: string;
  kind: DurableTimerKind;
  conversationId?: string;
  runId?: string;
  dedupeKey?: string;
  wakeAt: number;
  status: DurableTimerStatus;
  /** Monotonic claim/reschedule generation for ABA-safe claim firing (`durable_timers.generation`). */
  generation?: number;
  payload: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

/**
 * Something from outside a run that starts one, recorded before it is acted on (`durable_signals`): what an event
 * trigger found, a webhook's call, a background job's end.
 */
export type DurableSignalKind = 'event_trigger' | 'webhook' | 'job_ended';

/** `pending`: not acted on yet, or waiting for its retry; `delivered`: its run is under way; then `completed` or `dead_letter`. */
export type DurableSignalStatus = 'pending' | 'delivered' | 'completed' | 'dead_letter';

/** One signal (`durable_signals`). */
export interface DurableSignalRecord {
  id: string;
  conversationId: string;
  kind: DurableSignalKind;
  idempotencyKey?: string;
  payload: Record<string, unknown>;
  status: DurableSignalStatus;
  attempts: number;
  maxAttempts: number;
  /** The run it was delivered to last. */
  runId?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * A signal as `GET /api/conversations/:id/durable` shows it: without what it carries (an event's or a call's text,
 * which the store keeps only until it is settled, to send it again).
 */
export type DurableSignalView = Omit<DurableSignalRecord, 'payload'>;

/** What the run log keeps (`run_events`): a run's life, its turns, its timers and signals. */
export type RunEventKind =
  | 'run_started'
  | 'phase_changed'
  | 'run_paused'
  | 'run_resumed'
  | 'run_completed'
  | 'run_failed'
  | 'run_aborted'
  | 'turn_started'
  | 'turn_finished'
  | 'turn_retried'
  | 'turn_switched_model'
  | 'turn_failed'
  | 'turn_heartbeat_timeout'
  | 'turn_put_off'
  | 'turn_made_up'
  | 'history_compacted'
  | 'timer_scheduled'
  | 'timer_fired'
  | 'timer_cancelled'
  | 'signal_received'
  | 'signal_delivered'
  | 'signal_completed'
  | 'signal_failed'
  | 'budget_exceeded'
  | 'auth_expired'
  | 'alert_silenced';

/** One entry of the run log (`run_events`): never a secret, never a message's text. */
export interface RunEventRecord {
  seq: number;
  runId?: string;
  conversationId: string;
  kind: RunEventKind;
  detail?: Record<string, unknown>;
  createdAt: number;
}

/** `GET /api/conversations/:id/durable`: the conversation's runs, timers, signals and run log, newest runs first. */
export interface DurableConversationView {
  conversationId: string;
  activeRun?: DurableRunRecord;
  recentRuns: DurableRunRecord[];
  timers: DurableTimerRecord[];
  signals: DurableSignalView[];
  events: RunEventRecord[];
}

export interface AgentSessionState {
  /** CLI-native session / thread id used to resume the agent's own context. */
  sessionId?: string;
  provider?: Provider;
  /** The account the session was made with (empty = the default account): another account starts a new one. */
  account?: string;
  /**
   * For Claude Code, Codex and Grok: the backend the session was made on, one of the user's endpoints
   * (its id), or the CLI's own service (absent): a turn on another one starts a fresh session.
   */
  backend?: string;
  /**
   * The permission of this member's latest run in the conversation (Harness Relay's own record).
   */
  permission?: Permission;
  /**
   * Per CLI the member ran on (each open agent keeps a state folder of its own for it): the permission
   * of that CLI's latest run, the open agent's home that run was in (`home`), and `mustEmpty` while its
   * state folder still has to be emptied before it runs again (set when the permission went up or the
   * home moved, cleared once the folder is empty). A turn with a higher permission than its CLI's
   * latest, or in another home, starts a fresh session.
   */
  byCli?: Partial<Record<Provider, { permission: Permission; home?: string; mustEmpty?: boolean }>>;
  /**
   * What this agent's session has heard: the ids of the chat messages it was shown, and keys of the rest
   * (`memory:<id>`, `notice:<id>`, `outbox:<id>`, `command-run:<commandId>:<at>`, `handoffs:<digest>`).
   */
  seen: string[];
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  agents: AgentConfig[];
  settings: ConversationSettings;
  messages: ChatMessage[];
  agentState: Record<string, AgentSessionState>;
  /**
   * Parallel-mode worktrees by agent id: one per repository of the working directories. Under
   * `TEAM_WORKTREE`, the conversation's own, which all its members share (see there).
   */
  worktrees: Record<string, AgentWorktree[]>;
  /** "Always allow" answers given in this conversation. */
  allowRules?: AllowRule[];
  /**
   * The user's messages waiting to be delivered, oldest first: sent while the team replies, they are
   * posted before the next turn of an agent they are for (see `Orchestrator.send`).
   */
  queue?: ChatMessage[];
  /** An agent asked the user something and the team waits for the answer. */
  pause?: RunPause;
  /**
   * A project task whose opening message waits for dependencies (`task_openings`), surfaced to `ChatView` so the user
   * sees the planned prompt, can start or discard it explicitly, and is warned before overwriting it with a custom send.
   */
  heldOpening?: {
    message: string;
    waitsFor: string[];
    error?: string;
  };
  /**
   * The user pressed Stop, and has not gone on since. The chat waits for them, as it does for an answer to an agent's
   * question: Harness Relay starts nothing here by itself (`userHolds()`), neither the messages that wait, an
   * automation's time, event or webhook call, a job's end, a turn put off until a usage limit reset, a retry, nor a
   * project's wake, until the user acts (`stopGate()`): a run of theirs that starts (`start()`), or a message of theirs
   * that waits in the queue (`enqueue()`). Saved in `conversations.held_by_stop` (0: not held), schema 74.
   */
  heldByStop?: true;
  /** A message the team is sent at set times. */
  schedule?: ConversationSchedule;
  /** Optional cumulative soft spending limit for this conversation. */
  budget?: BudgetLimit;
  /** Role of this conversation inside a project (`'discovery'` for a requirements clarification chat). */
  taskRole?: TaskThreadRole;
  /** Background requirements-brief synthesis state for a discovery chat, when active, ready, or failed. */
  briefSynthesis?: ProjectBriefSynthesis;
  /** Live cumulative budget usage across any configured Conversation / Project / Schedule limits (read-only view for client). */
  budgetStatuses?: BudgetStatus[];
  /** It was branched from another conversation (see `ConversationBranch`). */
  branch?: ConversationBranch;
  /**
   * Private side follow-up threads anchored to specific agent replies (whole-reply or selected text).
   * Stored outside `messages` so they never enter the main conversation or become visible to other members.
   */
  sideFollowUps?: SideFollowUpThread[];
  /** Present when this conversation was started by a connected external bot (Remote MCP). */
  botSource?: ExternalBotSource;
}

export type SideFollowUpKind = 'message' | 'selection';

export interface SideFollowUpMessage {
  id: string;
  threadId: string;
  role: 'user' | 'agent';
  text: string;
  /** Files or folders attached to a user side follow-up message (metadata only; kept isolated from main chat). */
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
  createdAt: number;
  status: 'streaming' | 'done' | 'error' | 'aborted';
  error?: string;
  /** Recovery notices recorded while retrying, switching models/accounts, or resuming after a restart. */
  notices?: string[];
  meta?: MessageMeta;
}

export interface SideFollowUpThread {
  id: string;
  conversationId: string;
  /** The main-conversation agent reply this side follow-up is anchored to. */
  messageId: string;
  /** Target member id (or `LEAD_SKILL_AGENT_ID`). */
  agentId: string;
  agentName: string;
  provider: Provider;
  kind: SideFollowUpKind;
  /** Selected passage from the reply when `kind === 'selection'`. */
  quote?: string;
  /** 0-based match index of `quote` in the reply's searchable text to disambiguate repeated phrases. */
  quoteOccurrence?: number;
  createdAt: number;
  updatedAt: number;
  messages: SideFollowUpMessage[];
}

/**
 * Where a branched conversation comes from: "Branch conversation" under an agent's reply copies the
 * conversation up to and including that reply into a new one, which goes on from there on its own.
 * It is a branch of the conversation that reply was written in: from a reply that a branch had copied
 * (up to its branch point), it is a branch of the conversation the reply was copied from, or of one
 * further up (`earlier`), as if it had been branched there.
 */
export interface ConversationBranch extends BranchPart {
  /** A new topic keeps its source for context but starts a separate sidebar family. */
  independent?: true;
  /** For copied isolated changes, their git branch and the conversation whose worktree holds it. */
  worktreeSources?: Record<string, string>;
  /**
   * The copied messages before the part `fromId` wrote, when they were written further up: each part
   * with the conversation it was written in and its last message here (`afterId`), nearest first.
   * Branching from one of them makes a branch of the conversation that wrote it.
   */
  earlier?: BranchPart[];
}

export type ConversationBranchKind = 'child' | 'topic';

/** The exact reply shown before copying history. Its id is also required when creating the copy. */
export interface BranchPoint {
  id: string;
  createdAt: number;
  excerpt: string;
}

/** Copied messages of a branch, up to `afterId`, and the conversation they were written in. */
export interface BranchPart {
  /** The conversation they were written in (it may have been deleted since). */
  fromId: string;
  /** That conversation's title when they were copied (shown once it has been deleted). */
  fromTitle: string;
  /** The last of them, by its id here: the messages after it come from further down, or were written here. */
  afterId: string;
  /**
   * Once the conversation they were written in is deleted: where that one had been branched from, and
   * so on while those are deleted too, nearest first, each with its title when it was deleted (or
   * when it was branched from). The last one may still exist. It keeps a family together in the
   * sidebar when a conversation in the middle of it is deleted.
   */
  via?: { id: string; title: string }[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  agents: Pick<AgentConfig, 'name' | 'provider'>[];
  running: boolean;
  /** The conversation already has messages queued for delivery. */
  hasQueuedMessages?: boolean;
  /** An agent is waiting for the user to approve something. */
  waiting?: boolean;
  /** The lead agent's team design waits for the user to confirm it (auto team). */
  confirmTeam?: boolean;
  /** An agent asked the user something and the team waits for the answer. */
  asking?: boolean;
  /**
   * The latest agent reply says its tracked goal is held up (`<progress status="blocked">`): it needs the
   * user until a later reply (to the user's answer, or the automation's next run) says otherwise.
   */
  blocked?: boolean;
  /**
   * An agent reply since the latest user message hit a model policy limit and offers a pending
   * `member-handoff` card recommending another member (`src/shared/policyHandoff.ts`): needs the user
   * until they switch, dismiss, or send a new message.
   */
  policyHandoff?: boolean;
  /**
   * Harness Relay stopped the team at one of its limits and handed the chat back to the user (a note of its
   * own, `HandBackReason`), and no message or reply came since (`handBackNote()` in `src/shared/handBack.ts`):
   * it needs the user to let the team continue or say what next.
   */
  handedBack?: boolean;
  /** Why Harness Relay handed the chat back (`handBackReason()`), when `handedBack` is set. */
  handBackReason?: HandBackReason;
  /** A project task waiting for the user's review: the project blocks it did not pass on, which approving goes on without (its note's `undone`). */
  reviewUndone?: number;
  /** A project task waiting for the user's review: whether it still has unshared worktree changes (its note's `unshared`). */
  reviewUnshared?: boolean;
  /** How the latest agent reply ended (absent before the first one). */
  lastStatus?: MessageStatus;
  /**
   * Whether any member's latest reply in the current round (since the latest user message) ended with an
   * error and has no pending automatic `usage_reset` retry timer, requiring the user to retry or intervene.
   * Explicitly `false` when `lastStatus === 'error'` is suppressed (auto-retrying or completed discovery).
   */
  failedReply?: boolean;
  /**
   * The latest agent reply's id: another one since the last look means the team replied, also in a
   * run shorter than the time between two looks (the alerts, `src/shared/notify.ts`).
   */
  lastReplyId?: string;
  /** How the latest agent reply was kept quiet, if it was (RFC-003). */
  lastSilent?: SilentReason;
  /**
   * The sidebar group it is in; absent = the default group, "Other". A family of branched
   * conversations is in one group: its oldest conversation's (see `src/shared/family.ts`).
   */
  groupId?: string;
  /**
   * When the user pinned it (absent: not pinned). The sidebar lists pinned items above Projects,
   * ordered by `pinPosition` (or newest pinned first when absent); each stays in its own section too.
   */
  pinnedAt?: number;
  /** Explicit position among pinned items in the sidebar (lower comes first; absent when unpinned or legacy). */
  pinPosition?: number;
  /**
   * Explicit custom position among top-level conversation families inside its sidebar section (group, project, or Chats).
   * Lower comes first; absent means ordered by latest activity (`updatedAt` descending) above manually ordered items.
   */
  sortOrder?: number;
  /** It has a local/cloud meeting notes session attached (shows a meeting icon in the sidebar). */
  hasMeeting?: boolean;
  /** The lead agent is sorting it into one of the user's groups (by its first message). */
  sorting?: boolean;
  /** It is a thread of a task group (`ConversationGroup.task`): what it is for in the task, when that was said. */
  taskPurpose?: string;
  /** Role of this thread inside its project (`'discovery'` for a requirements clarification chat). */
  taskRole?: TaskThreadRole;
  /**
   * It was branched from another conversation: that one's id, its title when it was branched (shown
   * once it has been deleted), and where that one came from once deleted (`ConversationBranch.via`).
   * The sidebar shows it under that conversation unless it starts an independent topic.
   */
  branchFrom?: { id: string; title: string; independent?: true; via?: ConversationBranch['via'] };
  /**
   * It has a schedule: whether it is on, when it sends next, how the last time went, the time zone its
   * times are shown in (a daily or weekly schedule's own; absent: the browser's), and whether it has
   * no set times.
   */
  schedule?: Pick<ConversationSchedule, 'enabled' | 'nextRunAt' | 'lastResult'> & {
    timeZone?: string;
    /** No set times: only Run once now and the webhook send it (`ScheduleRepeat` `manual`). */
    manual?: boolean;
    /** It starts when something happens: what it waits for (`ScheduleRepeat` `event`), any of them. */
    triggers?: ScheduleTrigger[];
    /** The last check of something it waits for failed. */
    watchError?: boolean;
  };
  /** Present when this conversation was started by a connected external bot (Remote MCP). */
  botSource?: ExternalBotSource;
}

/**
 * A group of conversations in the sidebar, made by the user. Conversations in no group are in the
 * default group, "Other", which always exists and is not stored.
 */
export interface ConversationGroup {
  id: string;
  name: string;
  /**
   * When the user pinned this project or group (absent: not pinned). Pinned projects and groups appear
   * under Pinned at the top of the sidebar alongside pinned chats, while staying in Projects or Groups.
   */
  pinnedAt?: number;
  /** Explicit position among pinned items in the sidebar (lower comes first; absent when unpinned). */
  pinPosition?: number;
  /**
   * The user made it a task group (docs/architecture.md, "Task groups"): its conversations are the
   * task's threads, whose agents see the task's goal, its other threads and its board, and send each
   * other messages. Absent: a plain group.
   */
  task?: TaskGroupInfo;
  /**
   * A plain group that was a task group: the goal it had, kept for when it is made one again (the
   * dialog offers it, as a task group needs a goal). Absent on a task group (see `task.goal`).
   */
  keptGoal?: string;
  /** The folder it had as a project, offered again when it is made one (a project's folder is set once). */
  keptRoot?: string;
  /** The extra folders it had as a project, offered again when it is made one. */
  keptExtraRoots?: string[];
  /** The default file permission level it had as a project, offered again when it is made one. */
  keptPermission?: PermissionLevel;
  /** Whether its tasks defaulted to lead review as a project, offered again when it is made one. */
  keptLeadReview?: boolean;
  /** The default technical explanation depth it had as a project, offered again when it is made one. */
  keptTechDepth?: TechDepth;
  /** The cumulative soft spending limit it had as a project, offered again when it is made one. */
  keptBudget?: BudgetLimit;
  /** External bot client that created this project (`conversation_groups.bot_source`), if any. */
  botSource?: ExternalBotSource;
}

/** What kind of item a reference in the sidebar's Pinned section points to. */
export type PinnedItemKind = 'conversation' | 'group';

/** Identifies a single item (chat, plain group, or project) in the Pinned section. */
export interface PinnedItemRef {
  kind: PinnedItemKind;
  id: string;
}

/** What kind of sidebar drag is in progress. */
export type SidebarDragKind = 'pinned-conv' | 'pinned-group' | 'project' | 'group' | 'conversation';

/** Which section of the sidebar a drag is hovering or dropping over. */
export type SidebarDropZone = 'pinned' | 'projects' | 'groups' | 'chats';

/** Whether dropping places the dragged item above or below the target row. */
export type SidebarDropEdge = 'before' | 'after';

/** Resolved action for a sidebar drag-and-drop gesture (proved in `bend/features.bend`). */
export type SidebarDropOutcome =
  'ignore' | 'reorder-pinned' | 'reorder-projects' | 'reorder-groups' | 'reorder-conversations' | 'move-group' | 'confirm-project-move';

/** Effect of a pin/unpin toggle on stored pin metadata (proved in `bend/features.bend`). */
export type SidebarPinEffect = 'noop' | 'prepend-top' | 'clear';

/** Step direction for keyboard/touch menu reordering (`Move up` / `Move down`). */
export type SidebarStepDirection = 'up' | 'down';

/** The longest group name, and the most groups there can be. */
export const GROUP_LIMITS = { maxName: 40, maxGroups: 50 };

// --- Task groups ------------------------------------------------------------------------------

/** A task group's own settings (`ConversationGroup.task`). */
export interface TaskGroupInfo {
  /** What the task is for, in the user's words ('' when they wrote none). */
  goal: string;
  /** When the user made it a task group. */
  since: number;
  /** Its execution tasks (excluding discovery chats), done and in all, when it has any (the sidebar's "1/4"). */
  progress?: { done: number; total: number };
  /**
   * The project's folder (its root: docs/architecture.md, "Project folders"): each of its chats works in it, its team in
   * its own worktree of it. Absent for a project made before folders, until the user sets one.
   */
  root?: string;
  /**
   * Additional folders shared by every chat in the project (absent: none). Each is an independent git repository's top
   * folder; chats get their own team worktree of each and share changes back atomically. May be added or removed later
   * in Project settings.
   */
  extraRoots?: string[];
  /**
   * Default file permission level for new tasks started in this project (`read-only`, `edit`, `auto`, `full`).
   * Absent on older projects: defaults to `auto` (Approve for me).
   */
  permission?: PermissionLevel;
  /**
   * Default lead-review setting for new tasks started in this project (`ConversationSettings.leadReview`).
   * Absent when off (the default).
   */
  leadReview?: boolean;
  /**
   * Default technical explanation depth for discovery, planning, reviews, and tasks in this project
   * (`ConversationSettings.techDepth`). Absent: inherits the global setting (`SettingsView.techDepth`).
   */
  techDepth?: TechDepth;
  /** How its tasks go on once one finishes (`TaskReview`): `manual`, else absent (`auto`, as a project made before the choice). */
  review?: 'manual';
  /** How it was set to start (`ProjectStart`), as New project or Project settings last chose it; absent: not said. */
  start?: ProjectStart;
  /** Live state of the project's pending initial task plan (`planning`, `proposed`, `starting`, `failed`), when one exists. */
  planState?: ProjectPlan['state'];
  /** Optional cumulative soft spending limit across all threads in this project. */
  budget?: BudgetLimit;
}

/** Special role of a thread inside a project (`'discovery'` for a requirements clarification chat). */
export type TaskThreadRole = 'discovery';

/** Why an idle project task is stalling downstream held tasks or another task awaiting its reply (`TaskThread.stalled`). */
export type TaskStallReason = 'error' | 'stopped' | 'not-started' | 'awaiting-reply';

/** One thread of a task group (a conversation in it), as its agents and the board know it. */
export interface TaskThread {
  id: string;
  /** Its title as it is now. */
  title: string;
  /** What it is for in the task, and who said so (an agent's never replaces the user's). */
  purpose?: string;
  purposeBy?: 'user' | 'agent';
  /** Special role inside the project (`'discovery'` for a requirements clarification chat). */
  role?: TaskThreadRole;
  /** Active background brief synthesis state for a discovery chat (`'synthesizing' | 'ready' | 'failed'`), when present. */
  briefSynthesisState?: ProjectBriefSynthesis['state'];
  /** It works in the project's folder (docs/architecture.md, "Project folders"): its team's worktree of it can be shared. */
  folder?: boolean;
  /**
   * Its team's worktree holds changes it has not shared (`true`), or none (`false`); absent: not known yet (a chat
   * from before it was kept). The board offers Share with the project only while it is not `false`.
   */
  unshared?: boolean;
  /**
   * The project's tasks this one depends on (their ids, the project's order), set by the user or by the lead
   * member's plan for the project's chats; cleared with the task, or either one, leaving the project.
   */
  dependsOn?: string[];
  /**
   * A chat of the lead member's (its plan's, or one a review added) or a user-deferred task whose first message waits
   * for the tasks it depends on to finish (and, in a project whose tasks the user reviews, to be approved): it has not
   * started yet.
   */
  held?: true;
  /** While `held`: the tasks it depends on that are not finished yet (`Orchestrator.taskBoard()`), the project's order. */
  waitsFor?: string[];
  /** While `held`: why the last automatic or manual attempt to deliver its opening message failed (`task_openings.last_error`). */
  openingError?: string;
  /** When idle and blocking downstream `held` tasks or unanswered `expect-reply` senders without an existing user decision: why it is stalled. */
  stalled?: TaskStallReason;
  /** While `stalled`: how many downstream `held` tasks or waiting senders are waiting on this task. */
  blockingCount?: number;
  /** Project thread ids currently awaiting a reply to an `expect-reply` message sent to this thread. */
  replyExpectedBy?: string[];
  /**
   * Authoritative completion state for execution tasks (`Orchestrator.taskFinished(conv)`): settled and not handed
   * back (e.g. approved when manual review is enabled). Absent on discovery chats.
   */
  finished?: boolean;
}

/** Mutually-exclusive display buckets for execution tasks in project progress. */
export const TASK_PROGRESS_BUCKETS = ['done', 'active', 'attention', 'pending'] as const;
export type TaskProgressBucket = (typeof TASK_PROGRESS_BUCKETS)[number];

/** High-level execution phase of a project's progress display. */
export type ProjectProgressPhase = 'active' | 'planning' | 'plan-review' | 'clarifying' | 'no-tasks';

/** Normalized per-thread input to `computeProjectProgress()` in `src/shared/projectProgress.ts`. */
export interface ProjectProgressThreadInput {
  id: string;
  isDiscovery: boolean;
  held: boolean;
  openingError: boolean;
  stalled: boolean;
  /** Server-verified `TaskThread.finished`, when available from `GET /api/groups/:id/task`. */
  finished?: boolean;
  running: boolean;
  hasQueuedMessages: boolean;
  hasDecision: boolean;
  lastStatus?: MessageStatus;
}

/** Hierarchical project progress computed from execution tasks and board cards (`src/shared/projectProgress.ts`). */
export interface ProjectProgressSummary {
  phase: ProjectProgressPhase;
  /** Integer 0..100 when execution tasks exist (`phase === 'active'`), otherwise undefined (never a false 100%). */
  percent?: number;
  tasks: {
    done: number;
    active: number;
    attention: number;
    pending: number;
    total: number;
  };
  cards: {
    counts: Record<TaskCardStatus, number>;
    total: number;
    unassigned: number;
    unassignedIncomplete: number;
  };
  /** Visual segment proportions (0..100, summing to 100 when `phase === 'active'`). */
  segments: Record<TaskProgressBucket, number>;
  /** Unfinished execution tasks that have not created any assigned cards yet. */
  tasksWithoutCards: number;
  /** True when a project plan (`planning`/`proposed`/`starting`) or adjustment apply is pending. */
  planPending: boolean;
}

/** A task board card's column, in the board's order. */
export const TASK_CARD_STATUSES = ['todo', 'doing', 'blocked', 'done'] as const;
export type TaskCardStatus = (typeof TASK_CARD_STATUSES)[number];

/** Who wrote a card or a task message: the user, or an agent of one of the task's threads. */
export type TaskAuthor = { kind: 'user' } | { kind: 'agent'; name: string; threadId: string };

/**
 * Trust tier of a task card's completion/verification evidence (`TaskCard.evidence`).
 * - `self-reported`: claimed by an agent via `<task-card>` (agents can never forge `verified` or `approved`).
 * - `verified`: backed by objective system verification (passing team checks or an authoritative `shareWork()` ref).
 * - `approved`: explicitly confirmed by the human user (`approveTask()` or board verification).
 */
export const TASK_EVIDENCE_KINDS = ['self-reported', 'verified', 'approved'] as const;
export type TaskEvidenceKind = (typeof TASK_EVIDENCE_KINDS)[number];

/** Who wrote or upgraded a task card's evidence. */
export type TaskCardEvidenceActor = 'agent' | 'system-check' | 'system-share' | 'user';

/**
 * Objective trust & verification evidence attached to a `done` task card (`TaskCard.evidence`).
 */
export interface TaskCardEvidence {
  kind: TaskEvidenceKind;
  summary?: string;
  ref?: string;
  checkPassed?: boolean;
  verifiedAt?: number;
  verifiedBy?: string;
}

/**
 * The only trust tier an actor may stamp on a task card's evidence.
 * Mirrors `card_evidence_kind_for` in `bend/projects.bend`.
 */
export function taskCardEvidenceKindFor(actor: TaskCardEvidenceActor): TaskEvidenceKind {
  if (actor === 'user') return 'approved';
  if (actor === 'system-check' || actor === 'system-share') return 'verified';
  return 'self-reported';
}

/**
 * Whether `actor` is permitted to write card evidence of `kind`: agents can ONLY produce
 * `'self-reported'` (never `'verified'` or `'approved'`); system checks/shares produce `'verified'`;
 * only explicit user actions produce `'approved'`.
 * Mirrors `may_set_card_evidence` in `bend/projects.bend`.
 */
export function canSetCardEvidence(actor: TaskCardEvidenceActor, kind: TaskEvidenceKind): boolean {
  return kind === taskCardEvidenceKindFor(actor);
}

/**
 * Optional structured handoff metadata on a cross-thread `<task-message>` or an authoritative
 * `shareWork()` delivery message. Plain `<task-message>` blocks omit it for full compatibility.
 */
export interface TaskMessageHandoff {
  /** Responsible thread or member for the handoff/deliverable. */
  owner?: string;
  /** Acceptance criteria for the handed-off work. */
  criteria?: string;
  /** Execution scope or boundaries. */
  scope?: string;
  /** Open questions or risks the receiving thread should weigh. */
  risks?: string;
  /** Deliverable artifact or commit/snapshot version ref. */
  artifact?: string;
  /** True only when Harness Relay itself verified and attached `artifact` (e.g. `shareWork()`); never settable by an agent. */
  artifactVerified?: true;
  /** Authoritative count of changed files when attached by `shareWork()`. */
  changedFiles?: number;
  /** Server-extracted latest human user words from the sender conversation (P1 B4; never model-authored). */
  userWords?: string;
}

/** One card of a task board. */
export interface TaskCard {
  id: string;
  title: string;
  notes?: string;
  /** Who wrote its notes (with them): an agent's never replace the user's, which only the user changes. */
  notesBy?: 'user' | 'agent';
  status: TaskCardStatus;
  /** The thread (a conversation of the task group) working on it; absent: nobody yet. */
  threadId?: string;
  /** The thread and message that created or last updated this card, when an agent wrote it. */
  source?: { threadId: string; messageId: string };
  /** Completion trust & verification evidence (set when `status === 'done'`). */
  evidence?: TaskCardEvidence;
  author: TaskAuthor;
  createdAt: number;
  updatedAt: number;
}

/**
 * A message to the user, one thread or every thread of a project. A message to the user waits on the board. A thread message waits
 * for each receiving thread's next turn; one sent to a thread by name starts that turn when its team is
 * not at work (`Orchestrator.wakeThread()`).
 */
export interface TaskMessage {
  id: string;
  /** Its place among the task's messages (the order they were sent in). */
  seq: number;
  /** The thread an agent sent it from (its title then, and the agent's name); absent: the user sent it. */
  from?: { threadId: string; title: string; name: string };
  /** The sender thread's file permission snapshotted when the message was sent (for cross-thread wake authority ceiling). */
  fromPermission?: Permission;
  /** The unattended automation source conversation ID snapshotted when sent from an unattended run. */
  fromUnattended?: string;
  /** Whether the sender run refused approval requests (`Run.refuseApprovals`). */
  fromRefuseApprovals?: boolean;
  /** For the user, who can mark it handled from the project board. */
  toUser?: true;
  handledAt?: number;
  /** Addressed to the lead member (Ask the Project, read-only): never delivered to tasks and never wakes tasks. */
  toLead?: true;
  /** Linked read-only Ask-the-Project thread id (`project_ask_threads.id`) when `toLead` is true. */
  askId?: string;
  /** Lightweight status summary of the linked Ask-the-Project thread, hydrated when reading project messages. */
  ask?: ProjectAskSummary;
  /** The specific thread it is for (its title then); without either address it goes to every thread. */
  to?: { threadId: string; title: string };
  text: string;
  /** Optional structured handoff metadata (owner, criteria, scope, risks, artifact/version). */
  handoff?: TaskMessageHandoff;
  /** True when the sender explicitly requested a reply (`expect-reply="yes"` on a named-thread `<task-message>`). */
  expectReply?: true;
  /** True when `expect-reply="yes"` would have closed a wait-for cycle, so the wake hands back to the user (`task-reply-cycle`). */
  replyCycle?: true;
  /** When this message is a server-generated reminder for an open `expect-reply`, the `seq` of the original message. */
  reminderOf?: number;
  /** Timestamp set once when the `expect-reply` absolute deadline passed (`reply_timed_out_at`). */
  replyTimedOutAt?: number;
  /** Timestamp set once when the sender was handed back for `task-reply-timeout` (`reply_timeout_handed_at`). */
  replyTimeoutHandedAt?: number;
  createdAt: number;
  /**
   * Sent by a task of a project whose tasks the user reviews (`TaskReview` `manual`): it goes out to the other tasks once
   * the user approves its sender's work (`Orchestrator.approveTask()`); until then no task reads it nor is woken by it.
   */
  held?: true;
}

/**
 * The messages one thread of a project sent another by name (`TaskBoard.links`), counted over every message the
 * project keeps (`TASK_LIMITS.messagesKept`), not only those the board shows: what its map of tasks draws.
 */
export interface TaskLink {
  /** The thread that sent them, and the one they went to (both in the project now). */
  from: string;
  to: string;
  count: number;
  /** When the first and the latest of them were sent. */
  first: number;
  last: number;
}

/**
 * An automation saved on one of a project's tasks (`TaskBoard.automations`): its summary text, cadence, and status
 * so the project overview can display it and jump directly to its task.
 */
export interface TaskAutomation {
  /** The task (conversation) this automation belongs to. */
  threadId: string;
  /** That task's title as it is now. */
  threadTitle: string;
  /** The message/prompt the automation sends each run (its summary). */
  text: string;
  /** Optional tracked goal of this automation. */
  goal?: string;
  /** Cadence or event trigger (`ScheduleRepeat`). */
  repeat: ScheduleRepeat;
  /** IANA time zone its times are in. */
  timeZone: string;
  /** Whether the automation is on (`true`) or paused (`false`). */
  enabled: boolean;
  /** When it sends next, if scheduled and enabled. */
  nextRunAt?: number;
  /** When it last came due, if any. */
  lastRunAt?: number;
  /** How the last run went, if any. */
  lastResult?: ScheduleResult;
  /** True when an enabled event automation has a failing watch check. */
  watchError?: boolean;
}

/**
 * A proposed automation (`<schedule>` block) in one of a project's tasks waiting for the user to create or dismiss
 * it (`TaskBoard.scheduleProposals`), oldest first.
 */
export interface TaskScheduleProposal {
  /** The task (conversation) where the proposal was made. */
  threadId: string;
  /** That task's title as it is now. */
  threadTitle: string;
  /** The message carrying the proposal card (for jumping directly to it). */
  messageId: string;
  /** The agent that proposed it (absent if not an agent message). */
  agentName?: string;
  /** When the proposal reply was written. */
  createdAt: number;
  /** The proposed schedule details (text/summary, repeat cadence, optional goal/command). */
  proposal: ScheduleProposal;
}

/** A task group's board (`GET /api/groups/:id/task`); its threads are the group's conversations. */
export interface TaskBoard {
  /** The files and folders the user attached to the project's goal. */
  goalAttachments?: Extract<MessagePart, { type: 'attachment' }>[];
  groupId: string;
  name: string;
  goal: string;
  since: number;
  /** Most recent project or thread activity, including removing a card or thread. */
  updatedAt: number;
  /** Its threads, the oldest first, with what each one is for. */
  threads: TaskThread[];
  cards: TaskCard[];
  /** The newest messages (at most `TASK_LIMITS.messagesShown`), oldest first. */
  messages: TaskMessage[];
  /** Recent and active Ask-the-Project Q&A threads (newest `updatedAt` first), independent of the 100-message preview cap. */
  asks?: ProjectAskBoardItem[];
  /** How many messages each thread sent another by name, over all the messages kept, the earliest first. */
  links: TaskLink[];
  /** All messages awaiting the user's action, oldest first, including those outside the preview. */
  pendingForUser: TaskMessage[];
  /** How many messages wait for each thread (by its id): sent to it, or to every thread, since its agents last took theirs. */
  waiting: Record<string, number>;
  /** Automations saved on the project's tasks, in the tasks' order. */
  automations: TaskAutomation[];
  /** Proposed automations in the project's tasks waiting for the user to create or dismiss, oldest first. */
  scheduleProposals: TaskScheduleProposal[];
  /** The lead member's plan for its chats, while it is being made, waits for the user, or failed. */
  plan?: ProjectPlan;
  adjustmentPlan?: ProjectAdjustmentPlan;
  /** True while requirements clarification awaits the user's answer to the lead member before planning tasks. */
  clarificationPending?: boolean;
  /** The project's folder (`TaskGroupInfo.root`). */
  root?: string;
  /** Additional folders shared by every chat in the project (`TaskGroupInfo.extraRoots`). */
  extraRoots?: string[];
  /** The project's default file permission level for new tasks (`TaskGroupInfo.permission`). */
  permission?: PermissionLevel;
  /** Whether new tasks started in this project default to lead review (`TaskGroupInfo.leadReview`). */
  leadReview?: boolean;
  /** Default technical explanation depth for this project (`TaskGroupInfo.techDepth`). */
  techDepth?: TechDepth;
  /** How its tasks go on once one finishes (`TaskGroupInfo.review`, `auto` when absent). */
  review?: TaskReview;
  /** How it was set to start (`TaskGroupInfo.start`), when said. */
  start?: ProjectStart;
  /** Optional cumulative soft spending limit across all threads in this project (`TaskGroupInfo.budget`). */
  budget?: BudgetLimit;
  /** Cumulative recorded usage across all threads in this project. */
  budgetUsage?: BudgetUsage;
  /** Projects explicitly linked to this project, with their read-only shared surface (goal, progress, shared active ledger). */
  linkedProjects?: LinkedProjectSummary[];
  /** Cross-project Lead-to-Lead relay messages involving this project (newest last, capped at `CROSS_PROJECT_LIMITS.relaysShown`). */
  relays?: CrossProjectRelay[];
}

/**
 * How a new project starts (New project): the lead member plans its chats and the user reviews them first
 * (`review`), the user clarifies requirements with the lead member first (`clarify`), the lead member plans
 * them and they start at once (`auto`), or the user starts them (`manual`).
 * In each, the user can start a chat in it or step into one at any time.
 */
export const PROJECT_STARTS = ['clarify', 'review', 'auto', 'manual'] as const;
export type ProjectStart = (typeof PROJECT_STARTS)[number];

/**
 * How a project's tasks go on once one finishes (New project, Project settings): `auto`, the default, lets finished
 * tasks' messages go out at once, starts dependent tasks once upstream work is done, and automatically applies
 * eligible automatic project adjustment suggestions (goal, brief, and user-written task purposes still wait for user
 * confirmation). `manual` notifies the user and hands each finished task back for review (`HandBackReason`
 * `task-review`), holding its messages and dependent tasks until approved, and keeps all adjustment suggestions for
 * user review. A project made before the choice is `auto`.
 */
export const TASK_REVIEWS = ['auto', 'manual'] as const;
export type TaskReview = (typeof TASK_REVIEWS)[number];

/** Synthetic `TaskMessage.from.threadId` recorded when an automatic project adjustment sends a lead-originated nudge. */
export const ADJUSTMENT_LEAD_SENDER = '@lead';

/** A chat the lead member plans for a project: its title, what it handles, and its first message. */
export interface PlannedThread {
  title: string;
  purpose: string;
  message: string;
  /**
   * The titles of the chats it depends on: other chats of the same plan (or, for a task the lead member adds to
   * a project under way, the project's tasks too), none that would make chats depend on each other in a loop.
   */
  dependsOn?: string[];
}

/**
 * The lead member's plan for a project's chats, kept with the project until its chats start or the user
 * sets it aside: being made, proposed (waiting for the user's review), or failed (why, in `error`).
 */
export interface ProjectPlan {
  /** Identifies this proposal even when two plans are made in the same millisecond. */
  version?: string;
  /** Its selected chats already exist. Starting again delivers only their outstanding opening messages. */
  retryStart?: true;
  /** `starting`: its chats are being started (the user's Start, or at once with `auto`). */
  state: 'planning' | 'proposed' | 'starting' | 'failed';
  /** `auto`: its chats start as soon as it is made, without the user's review. */
  mode: 'review' | 'auto';
  /** How the lead member would go about the goal, in a few sentences. */
  direction?: string;
  /** Key assumptions the lead member made where the goal left details unspecified. */
  assumptions?: string[];
  /** Technical defaults chosen by the team so non-technical users can skip implementation choices. */
  techDefaults?: string[];
  /** Important open questions that could materially change the task breakdown if answered differently. */
  openQuestions?: string[];
  threads?: PlannedThread[];
  error?: string;
  at: number;
}

/** One independently selectable change to an ongoing project. IDs are assigned by Relay. */
export type ProjectAdjustment = { id: string; reason: string } & (
  | ({ kind: 'add' } & PlannedThread)
  | { kind: 'purpose'; threadId: string; title: string; previous: string; purpose: string }
  | { kind: 'reopen'; cardId: string; title: string }
  | { kind: 'message'; threadId: string; title: string; message: string }
  | { kind: 'goal'; title: string; previous: string; goal: string }
  | { kind: 'brief'; title: string; previous: string; brief: string }
  | {
      kind: 'relay';
      title: string;
      targetGroupId: string;
      targetGroupName: string;
      intent: CrossProjectIntent;
      message: string;
    }
);

// --- Cross-project links and Lead-to-Lead relays ---------------------------------------------

/** Relationship types between two explicitly linked projects (`project_links.relation`). */
export const PROJECT_LINK_RELATIONS = ['depends-on', 'peer', 'reference'] as const;
export type ProjectLinkRelation = (typeof PROJECT_LINK_RELATIONS)[number];

/** Intent of a cross-project Lead-to-Lead relay message (`project_relays.intent`). */
export const CROSS_PROJECT_INTENTS = ['question', 'notice', 'request'] as const;
export type CrossProjectIntent = (typeof CROSS_PROJECT_INTENTS)[number];

/** Who initiated a cross-project relay message (`project_relays.origin`). */
export const CROSS_PROJECT_ORIGINS = ['user', 'lead', 'task', 'system'] as const;
export type CrossProjectOrigin = (typeof CROSS_PROJECT_ORIGINS)[number];

/** Lifecycle state of a cross-project relay (`project_relays.status`). */
export const CROSS_PROJECT_STATUSES = [
  'pending_send',
  'answering',
  'answered',
  'proposed',
  'delivered',
  'handed_back',
  'dismissed',
  'failed',
] as const;
export type CrossProjectStatus = (typeof CROSS_PROJECT_STATUSES)[number];

/** Why automatic cross-project relay processing paused and handed back to the user. */
export const CROSS_PROJECT_HAND_BACK_REASONS = ['hop-cap', 'cycle', 'permission-ceiling', 'cooldown', 'lead-paused'] as const;
export type CrossProjectHandBackReason = (typeof CROSS_PROJECT_HAND_BACK_REASONS)[number];

/** Hard bounds for cross-project links, shared surfaces, and Lead-to-Lead relays. */
export const CROSS_PROJECT_LIMITS = {
  maxLinksPerProject: 20,
  noteChars: 300,
  messageChars: 2000,
  replyChars: 4000,
  maxHops: 3,
  relaysKept: 200,
  relaysShown: 40,
  surfaceTokens: 1200,
  surfaceSharedLedgerPerProject: 8,
  cooldownMs: 5 * 60_000,
  relaysPerReply: 3,
} as const;

/** An explicit user-created link between two projects (`project_links`). */
export interface ProjectLink {
  id: string;
  fromGroupId: string;
  toGroupId: string;
  relation: ProjectLinkRelation;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

/** Read-only summary of one linked project injected onto a project's board and prompt surface. */
export interface LinkedProjectSummary {
  link: ProjectLink;
  projectId: string;
  name: string;
  goal: string;
  /** From the viewing project's perspective: `outgoing` (`from === self`), `incoming` (`to === self`), or `peer`. */
  direction: 'outgoing' | 'incoming' | 'peer';
  progress?: { done: number; total: number };
  permission?: PermissionLevel;
  review?: TaskReview;
  /** Only `state === 'active' && shared === true` ledger entries from the linked project. */
  sharedLedger: ProjectLedgerEntry[];
  /** Number of pending/handed-back/failed cross-project relays involving this pair. */
  pendingRelayCount: number;
}

/** One persisted cross-project Lead-to-Lead relay message (`project_relays`). */
export interface CrossProjectRelay {
  id: string;
  threadId: string;
  fromGroupId: string;
  fromGroupName: string;
  toGroupId: string;
  toGroupName: string;
  intent: CrossProjectIntent;
  origin: CrossProjectOrigin;
  sourceThreadId?: string;
  sourceThreadTitle?: string;
  sourceAgentName?: string;
  fromPermission: Permission;
  hop: number;
  chain: string[];
  text: string;
  status: CrossProjectStatus;
  replyText?: string;
  adjustmentVersion?: string;
  handBackReason?: CrossProjectHandBackReason;
  error?: string;
  hidden?: number;
  /** Consecutive restart auto-resumes already used for this relay (`backgroundResumeStep()`). */
  resumes?: number;
  /** Language of the request that initiated or retried this relay, restored across restarts. */
  lang?: Lang;
  createdAt: number;
  updatedAt: number;
  answeredAt?: number;
}

/** One project node on the global Cross-Project Map (`GET /api/projects/map`). */
export interface ProjectsMapNode {
  id: string;
  name: string;
  goal: string;
  since: number;
  updatedAt: number;
  progress?: { done: number; total: number };
  permission?: PermissionLevel;
  review?: TaskReview;
  taskCount: number;
  sharedLedgerCount: number;
  pendingAdjustments: number;
  pendingRelaysIn: number;
  pendingRelaysOut: number;
}

/** Global cross-project dependency & relay overview (`GET /api/projects/map`). */
export interface ProjectsMapPayload {
  projects: ProjectsMapNode[];
  links: ProjectLink[];
  relays: CrossProjectRelay[];
}

export interface ProjectAdjustmentPlan {
  version: string;
  state: 'planning' | 'proposed' | 'applying' | 'failed';
  at: number;
  /** User-entered adjustment instruction on a manual review, kept so reload or retry never loses it. */
  request?: string;
  items?: ProjectAdjustment[];
  error?: string;
  /** Once accepted, only the outstanding openings for this exact selection may be retried. */
  retryIds?: string[];
  /** True when triggered as the initial planning & adjustment pass right after converting a group into a project. */
  initial?: true;
}

/** A plan's sizes: the most chats it proposes, and how long each part may be. */
export const PROJECT_PLAN_LIMITS = {
  threads: 6,
  title: 80,
  message: 4000,
  direction: 1200,
  assumptions: 5,
  techDefaults: 5,
  questions: 5,
  noteChars: 300,
} as const;

/** Filename of the lossless requirements brief attached to a project's goal attachments. */
export const PROJECT_BRIEF_FILENAME = 'project-brief.md';

/** Bounds for synthesizing a project clarification chat into a refined goal and lossless brief. */
export const PROJECT_BRIEF_LIMITS = {
  briefChars: 24_000,
  summaryChars: 600,
  transcriptChars: 40_000,
  promptBriefChars: 16_000,
} as const;

/** Read-only draft synthesized by the lead member from a clarification chat for user review before saving. */
export interface ProjectBriefDraft {
  goal: string;
  brief: string;
  summary: string;
  meta?: MessageMeta;
}

/** Special recipient sentinel in the project message composer for read-only Q&A with the lead member. */
export const PROJECT_ASK_TARGET = '__lead__' as const;

/** Recipient categories in the project message composer (mirrored in `bend/projects.bend`). */
export type ProjectMessageTargetKind = 'ask-lead' | 'all-tasks' | 'named-task';

/** Bounds for read-only Ask-the-Project Q&A (`POST /api/groups/:id/task/ask`). */
export const PROJECT_ASK_LIMITS = {
  questionChars: 4000,
  answerChars: 8000,
  reasonChars: 300,
  followUpChars: 4000,
  adjustmentRequestChars: 2000,
  maxSuggestedTasks: 3,
  maxSuggestedRelays: 3,
  maxHistory: 6,
  historyAnswerChars: 2000,
} as const;

/** A prior Q&A turn kept in client session state for follow-up questions on the project page. */
export interface ProjectAskHistoryEntry {
  question: string;
  answer: string;
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
}

/** An existing execution task the lead member recommends for follow-up action or deeper detail. */
export interface ProjectAskSuggestedTask {
  threadId: string;
  title: string;
  reason: string;
  followUp: string;
}

/**
 * Optional read-only suggestion to launch a full Project Adjustment review (`POST /api/groups/:id/task/adjustments`)
 * when the user asks to add/re-scope tasks, reopen cards, or revise the project goal/brief. Never runs automatically.
 */
export interface ProjectAskSuggestedAdjustment {
  reason: string;
  request: string;
}

/**
 * Optional read-only suggestion to dispatch a cross-project relay (`POST /api/groups/:id/task/relays`)
 * to an explicitly linked project's Lead member. Never sends automatically; requires the user's explicit click.
 */
export interface ProjectAskSuggestedRelay {
  targetGroupId: string;
  targetGroupName: string;
  intent: CrossProjectIntent;
  reason: string;
  message: string;
}

/** Read-only answer from the lead member for a question about the whole project. */
export interface ProjectAskReply {
  question: string;
  answer: string;
  suggestedTasks: ProjectAskSuggestedTask[];
  suggestedAdjustment?: ProjectAskSuggestedAdjustment;
  suggestedRelays?: ProjectAskSuggestedRelay[];
  meta?: MessageMeta;
}

/** Delivery state of an Ask-the-Project message inside a persisted side Q&A thread. */
export type ProjectAskMessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

/** Lightweight status summary of an Ask-the-Project thread attached to its `TaskMessage` row. */
export interface ProjectAskSummary {
  threadId: string;
  status: ProjectAskMessageStatus;
  /** Number of user questions asked in this Q&A thread (including follow-ups inside the side panel). */
  turns: number;
  leadProvider: Provider;
  leadName: string;
  /** Last activity timestamp of this Q&A thread (from `project_ask_threads.updated_at`), used for ordering and cross-reload unread tracking. */
  updatedAt?: number;
  /** Attachments uploaded with the initial user question, shown on the Project Messages row without exposing them to execution tasks. */
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
}

/** Header button status indicator for project-page Ask-the-Lead (`projectAskButtonStatus`). */
export type ProjectAskButtonStatus = 'idle' | 'streaming' | 'unread-done' | 'unread-error';

/** Target opened when clicking the project header "Ask lead" button (`projectAskHeaderOpenTarget`). */
export type ProjectAskOpenTarget = 'streaming' | 'latest' | 'new';

/** Context-aware starter chip scenario on the project page (`projectAskScenario`). */
export type ProjectAskScenario = 'clarifying' | 'planning' | 'trouble' | 'complete' | 'active';

/** Read-only entry points that can invoke Ask the Project (`projectAskEntryWakesTask`). */
export type ProjectAskEntryKind = 'header' | 'quick-bar' | 'starter-chip' | 'diagnose' | 'prioritize' | 'composer-ask';

/** Server-hydrated summary of one Ask-the-Project thread on `TaskBoard.asks` (ordered newest `updatedAt` first). */
export interface ProjectAskBoardItem {
  threadId: string;
  messageId: string;
  question: string;
  status: ProjectAskMessageStatus;
  turns: number;
  updatedAt: number;
}

/** Lightweight entry for the project Ask-the-Lead side panel history switcher. */
export interface ProjectAskListItem extends ProjectAskBoardItem {
  unread: boolean;
}

/** One message (user question or read-only lead answer) inside a persisted `ProjectAskThread`. */
export interface ProjectAskMessage {
  id: string;
  seq: number;
  role: 'user' | 'agent';
  text: string;
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
  status: ProjectAskMessageStatus;
  error?: string;
  /** Recovery notices recorded while retrying, switching models/accounts, or resuming after a restart. */
  notices?: string[];
  suggestedTasks?: ProjectAskSuggestedTask[];
  suggestedAdjustment?: ProjectAskSuggestedAdjustment;
  suggestedRelays?: ProjectAskSuggestedRelay[];
  createdAt: number;
  meta?: MessageMeta;
}

/** Persisted read-only Ask-the-Project Q&A thread opened from a Project Messages row in the right-hand side panel. */
export interface ProjectAskThread {
  id: string;
  groupId: string;
  /** The initial `task_messages.id` row (`You → Lead member`) that opened this Q&A thread. */
  messageId: string;
  leadProvider: Provider;
  leadName: string;
  createdAt: number;
  updatedAt: number;
  messages: ProjectAskMessage[];
}

/** Time sort direction for Project Messages (`newest` by default). */
export type ProjectMessageSort = 'newest' | 'oldest';

/** Response from `POST /api/groups/:id/task/ask` when starting a background Ask-the-Project turn. */
export interface ProjectAskStartResponse {
  thread: ProjectAskThread;
  /** Created `task_messages` row when starting a new Q&A thread from Project Messages; omitted on side-panel follow-ups. */
  message?: TaskMessage;
}

/** Live Server-Sent Events emitted by `GET /api/groups/:id/task/asks/:askId/events`. */
export type ProjectAskStreamEvent = { type: 'thread'; thread: ProjectAskThread } | { type: 'delta'; messageId: string; text: string };

/** Bounds for global Ask-the-Lead workspace Q&A & routing (`POST /api/workspace/ask`). */
export const WORKSPACE_ASK_LIMITS = {
  questionChars: 4000,
  answerChars: 8000,
  labelChars: 120,
  reasonChars: 240,
  maxRoutes: 5,
  maxHistory: 6,
  historyAnswerChars: 2000,
  maxConversations: 60,
  maxAutomations: 30,
  maxProjects: 30,
  maxProjectThreads: 12,
  maxSearchHits: 15,
  maxInboxItems: 20,
  maxExcerptChars: 360,
  draftPromptChars: 4000,
  draftCwdChars: 512,
} as const;

/** Kind of verified in-app destination returned by Ask the Lead Member (`POST /api/workspace/ask`). */
export type WorkspaceAskRouteKind = 'chat' | 'automation' | 'project' | 'settings' | 'action';

/** Valid project page sections a workspace Q&A route may jump directly to. */
export type WorkspaceAskProjectSection = 'pending' | 'threads' | 'board' | 'messages' | 'adjustments';

/** Valid built-in action targets a workspace Q&A route may open. */
export type WorkspaceAskActionTarget = 'new' | 'schedule' | 'new-project' | 'inbox' | 'tour';

/** A prior Q&A turn kept in client session state for follow-up questions in Ask the Lead Member. */
export interface WorkspaceAskHistoryEntry {
  question: string;
  answer: string;
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
}

/** A server-verified in-app destination the lead member recommends for more detail or next steps. */
/**
 * Optional pre-filled creation draft attached to an `'action'` route (`'new'`, `'new-project'`, or `'schedule'`)
 * so clicking the route jumps straight to the destination form with the co-crafted prompt, folder(s),
 * Lead review setting, and any files attached during the Ask-Lead coaching session.
 */
export interface WorkspaceAskRouteDraft {
  /** Ready-to-send prompt (New chat / New automation) or project goal (New project). */
  prompt?: string;
  /** Short project title (allowed only when `target === 'new-project'`). */
  projectName?: string;
  /** Optional working folder path(s) to pre-fill on the destination form (never auto-sent). */
  cwds?: string[];
  /** Whether to pre-enable Lead review on the destination form. */
  leadReview?: boolean;
}

export interface WorkspaceAskRoute {
  kind: WorkspaceAskRouteKind;
  /** Conversation ID (chat/automation), project group ID (project), settings target (`lead`, `apps/mail`, `tools/jobs`, …), or action target. */
  target: string;
  /** Optional section on a project page when `kind === 'project'`. */
  section?: WorkspaceAskProjectSection;
  /** Human-readable destination title (server-enforced from live conversation/project title where applicable). */
  label: string;
  /** Short explanation of why this destination answers or advances the user's question. */
  reason: string;
  /** Optional pre-filled draft for `'action'` creation routes (`'new'`, `'new-project'`, `'schedule'`). */
  draft?: WorkspaceAskRouteDraft;
}

/** Read-only answer from the lead member across the entire Harness Relay workspace. */
export interface WorkspaceAskReply {
  question: string;
  answer: string;
  routes: WorkspaceAskRoute[];
  provider?: Provider;
  meta?: MessageMeta;
}

/** Status of a single persisted message inside global Ask-the-Lead background Q&A. */
export type WorkspaceAskMessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

/** One persisted turn (user question or lead member reply) in global Ask-the-Lead. */
export interface WorkspaceAskMessage {
  id: string;
  seq: number;
  role: 'user' | 'agent';
  text: string;
  attachments?: Extract<MessagePart, { type: 'attachment' }>[];
  status: WorkspaceAskMessageStatus;
  error?: string;
  /** Recovery notices recorded while retrying, switching models/accounts, or resuming after a restart. */
  notices?: string[];
  routes?: WorkspaceAskRoute[];
  createdAt: number;
  meta?: MessageMeta;
}

/** Target opened when opening the global Ask-the-Lead side panel (`workspaceAskOpenTarget`). */
export type WorkspaceAskOpenTarget = 'streaming' | 'latest' | 'new';

/** Selection outcome after deleting the currently viewed global Ask-the-Lead thread (`workspaceAskAfterDelete`). */
export type WorkspaceAskAfterDelete = 'next' | 'new';

/** Lightweight summary of one persisted global Ask-the-Lead thread (newest `updatedAt` first). */
export interface WorkspaceAskListItem {
  id: string;
  question: string;
  status: WorkspaceAskMessageStatus;
  turns: number;
  createdAt: number;
  updatedAt: number;
}

/** Persisted global Ask-the-Lead Q&A thread (runs in the background; survives panel close and page reload). */
export interface WorkspaceAskThread {
  /** Persisted thread ID (`workspace_ask_threads.id`); omitted only on an empty unsaved placeholder thread. */
  id?: string;
  leadProvider: Provider;
  leadName: string;
  createdAt?: number;
  updatedAt: number;
  messages: WorkspaceAskMessage[];
}

/** Live Server-Sent Events emitted by `GET /api/workspace/ask/events` and `GET /api/workspace/asks/:askId/events`. */
export type WorkspaceAskStreamEvent =
  | { type: 'thread'; thread: WorkspaceAskThread }
  | { type: 'delta'; threadId?: string; messageId: string; text: string }
  | { type: 'threads'; threads: WorkspaceAskListItem[] };
/** Lifecycle state of a background project brief synthesis run. */
export type ProjectBriefSynthesisState = 'synthesizing' | 'ready' | 'failed';

/**
 * Persisted background synthesis state for a project's requirements-clarification (discovery) chat.
 * Strictly read-only with respect to project state: never mutates the project goal or `project-brief.md`
 * until the user explicitly confirms save in `ProjectBriefDialog`.
 */
export interface ProjectBriefSynthesis {
  /** Unique version per synthesis run (prevents stale callbacks or held pushes from overwriting newer runs). */
  version: string;
  groupId: string;
  conversationId: string;
  state: ProjectBriefSynthesisState;
  /** Synthesized goal and lossless brief when `state === 'ready'`. */
  draft?: ProjectBriefDraft;
  /** Failure reason when `state === 'failed'`. */
  error?: string;
  /** Newest completed message ID in the discovery chat when synthesis began. */
  sourceMessageId?: string;
  /** Timestamp (ms) of the latest state transition. */
  at: number;
}

/** Why a project message whose block was applied was not sent (`TaskPartAction` of kind `message`, `applyTaskOps()`). */
export type TaskMessageRefusal = 'unknown-thread' | 'self' | 'empty' | 'too-long';
/** A reply's task block, by what it writes: `<task-message>`, `<task-card>`, `<task-purpose>`, `<task-share>`. */
export type TaskBlockKind = 'message' | 'card' | 'purpose' | 'share';
/**
 * Why a reply's task block was not applied, for where or how it was written (`TaskPartAction` of kind `unapplied`):
 * `malformed`, not taken as a block (an opening task tag not certainly code that is not a block on lines of its own: in a
 * list, a quote or a sentence, not closed, text after its closing tag on that line, a code fence or another task tag in it,
 * after a fence that never closes);
 * `too-many`, past the `TASK_LIMITS.blocksPerReply` of its run; `unfinished`, its run failed or was stopped; `failed`,
 * Harness Relay could not apply it (an error writing it, which the other blocks of the reply did not share).
 */
export type TaskBlockMiss = 'malformed' | 'too-many' | 'unfinished' | 'failed';
/**
 * What was wrong with a block not taken (`malformed`), when its tag says it: `no-id`, a `<task-card/>` closing itself with
 * no id (only a card's change does, naming the card); `open`, its opening tag not closed on its line (its attributes, its
 * address too, then unread); `unclosed`, after a code fence that never closes (all after it is its code); `code`, a block
 * written as one where it may be code as the chat reads it (a fence in a list item, a code span or math running on from
 * the line before), so not applied: an example is never.
 */
export type TaskStrayWhy = 'no-id' | 'open' | 'unclosed' | 'code';
/** Why a card block applied was not done (`TaskPartAction` of kind `card`). */
export type TaskCardSkip = 'unknown-card' | 'unknown-thread' | 'empty' | 'full' | 'too-long';
/** Why a purpose block applied was not done (`TaskPartAction` of kind `purpose`). */
export type TaskPurposeSkip = 'user' | 'empty' | 'too-long';

/** What one task block of a reply did (`MessagePart` `task`). */
export type TaskPartAction =
  | {
      kind: 'message';
      toUser?: true;
      /** The thread it went to (its title); without either address, every other thread. */
      to?: string;
      /** What it says (secrets blanked); for one not sent, what the agent wrote, whole, which its reply's text no longer has. */
      text: string;
      /** Optional structured handoff metadata sent with the message. */
      handoff?: TaskMessageHandoff;
      /** `skipped`: not sent (`reason`), its writer asked to send it again in the same reply (`asksAgain()`) or told at its next turn. */
      status: 'sent' | 'skipped';
      /**
       * `unknown-thread`: no thread of the task by that name; `self`: this thread; `empty`: no text; `too-long`: longer than
       * `TASK_LIMITS.messageChars` (`chars`), refused whole rather than cut.
       */
      reason?: TaskMessageRefusal;
      /**
       * A message not sent and longer than `TASK_LIMITS.messageChars` (`too-long`, or refused first for another reason): how
       * long it was, in characters as that limit counts them (UTF-16 units).
       */
      chars?: number;
      /** How many secrets were blanked in it before the other threads saw it (`taskGroups.ts`). */
      hidden?: number;
      /** Sent, but held until the user approves this task's work (`TaskMessage.held`). */
      held?: true;
      /** Sender requested a reply (`expect-reply="yes"`). */
      expectReply?: true;
      /** `expect-reply="yes"` would have closed a wait-for cycle; message delivered without opening a cyclic wait and recipient handed back. */
      replyCycle?: true;
    }
  | {
      kind: 'card';
      /** The card's id (absent when skipped). */
      id?: string;
      title: string;
      op: 'created' | 'updated';
      status: TaskCardStatus;
      /** The thread it is on now (its title); absent: nobody. Not done for `unknown-thread`: the name its block gave. */
      thread?: string;
      /** The notes the block gave it (whole, for notes `too-long`). */
      notes?: string;
      /** Its notes left as they were: the user wrote them, and only the user changes them. */
      notesKept?: boolean;
      /**
       * Not done: `unknown-card`, no card of this board by that id; `unknown-thread`; `empty`, no title; `full`, the board
       * holds `TASK_LIMITS.cards`; `too-long`, its title or notes (`field`) longer than they hold (`chars`), never cut.
       */
      skipped?: TaskCardSkip;
      /** Of a card `too-long`: which of its title or notes, and how long it was. */
      field?: 'title' | 'notes';
      chars?: number;
      /** How many secrets were blanked in its title and notes. */
      hidden?: number;
    }
  | {
      kind: 'purpose';
      text: string;
      /**
       * `user`: the user wrote this thread's purpose, which only they change (its agents' briefing says so); `empty`;
       * `too-long`: longer than `TASK_LIMITS.purposeChars` (`chars`), never cut.
       */
      skipped?: TaskPurposeSkip;
      /** Of a purpose `too-long`: how long it was. */
      chars?: number;
      /** How many secrets were blanked in it. */
      hidden?: number;
    }
  | {
      /**
       * A block of the reply not applied, for where or how it was written (`reason`), whatever it said: its writer is asked
       * to write it again in the same reply, or told at its next turn (`asksAgain()`, `stillUndone()`).
       */
      kind: 'unapplied';
      block: TaskBlockKind;
      reason: TaskBlockMiss;
      /** For one not taken (`malformed`), what its tag shows was wrong, when it does. */
      why?: TaskStrayWhy;
      /** A message's address as written; for the user, `toUser`. */
      to?: string;
      toUser?: true;
      /** A card's id as written (none: a new card, or not read), secrets blanked. */
      id?: string;
      /** What it said, secrets blanked (a message's text, a card's title, a purpose, a share's summary); empty for a block not taken. */
      text: string;
      /** How many secrets were blanked in it. */
      hidden?: number;
    }
  | {
      /**
       * What the chat's team changed in its worktree of the project's folder, shared with it (docs/architecture.md,
       * "Project folders"): `<task-share>`, or the user's.
       */
      kind: 'share';
      /** What changed and why, as the agent (or nobody, for the user's) wrote it. */
      text: string;
      /** `shared`: its changes are in the project's folder; `refused`: not, and why (`reason`); `skipped`: nothing to do. */
      status: 'shared' | 'refused' | 'skipped';
      /** The files it changed (a project's path, with `/`). */
      files?: string[];
      /**
       * `secret`: a file or line looks like it holds one; `checks`: team checks failed or could not run on the candidate
       * merged copy before writing to the project's folder; `check-config`: the candidate changed files that check
       * commands read, so running commands waits for the user's confirmation; `conflict`: the project changed the same
       * lines; `busy`: another conversation (one outside the project) was writing in the project's folder; `too-long`:
       * its summary longer than a project message holds (`chars`), which goes to the other tasks as one, so nothing was
       * shared rather than it cut; `failed`: Harness Relay could not share it (`detail`: why, the project being deleted
       * for one); `nothing`; `no-folder`.
       */
      reason?: 'secret' | 'checks' | 'check-config' | 'conflict' | 'busy' | 'too-long' | 'failed' | 'nothing' | 'no-folder';
      /** For `too-long`, how long its summary was (UTF-16 units). */
      chars?: number;
      /**
       * What was found, a line each (`secret`), failing check summary (`checks`), changed check-config files
       * (`check-config`), git's reason (`conflict`), the conversation writing there (`busy`), or what kept it from
       * being shared (`failed`).
       */
      detail?: string;
      /** The system message id of the `when: 'share'` team-checks card produced for this share attempt, when checked. */
      checkMessageId?: string;
      /** Structured pre-share team check outcomes bound to the exact candidate version (`<rootTree>:<worktreeTip>`). */
      checks?: { status: CheckStatus; version: string; outcomes: CheckOutcome[] };
    };

/** User-only override flags for `POST /api/conversations/:id/task-share` (`Orchestrator.shareWork()`). */
export interface ShareWorkOptions {
  /** User-only: bypass secret scan refusal. Never honored for agent `<task-share>`. */
  force?: boolean;
  /** User-only: bypass failed pre-share team checks bound to the exact checked candidate version. Never honored for agent `<task-share>`. */
  skipChecks?: boolean;
  /** User-only: confirm running check commands after check/test config files changed in the exact checked candidate version. Never honored for agent `<task-share>`. */
  confirmChecks?: boolean;
}

/**
 * A block of a reply Harness Relay did not send or apply (`isUndone()` in `src/shared/task.ts`): a block not applied, a
 * message refused, a card or purpose not done (but a purpose the user wrote, which stands), a share refused or with no
 * project folder to go to (but one with nothing to share). Its writer is asked to write it again in the same reply, or
 * told at its next turn: no block goes undone unsaid.
 */
export type TaskUndone =
  | Extract<TaskPartAction, { kind: 'unapplied' }>
  | (Extract<TaskPartAction, { kind: 'message' }> & { status: 'skipped' })
  | (Extract<TaskPartAction, { kind: 'card' }> & { skipped: TaskCardSkip })
  | (Extract<TaskPartAction, { kind: 'purpose' }> & { skipped: Exclude<TaskPurposeSkip, 'user'> })
  | (Extract<TaskPartAction, { kind: 'share' }> & ({ status: 'refused' } | { status: 'skipped'; reason: 'no-folder' }));

/** Task groups' sizes. */
export const TASK_LIMITS = {
  goalChars: 2000,
  purposeChars: 300,
  cardTitleChars: 200,
  cardNotesChars: 2000,
  /** The most cards a board holds. */
  cards: 200,
  /**
   * The longest project message an agent or the user writes (UTF-16 units): one written longer is not sent, never sent
   * cut (`applyTaskOps()`). A share's summary is held to it too (`shareWork()`); the message saying what was shared
   * adds the files to it, so may be longer.
   */
  messageChars: 4000,
  /** The most ordinary and handled messages kept. Pending messages for the user are retained separately. */
  messagesKept: 500,
  /** The newest messages the board shows. */
  messagesShown: 100,
  /** The newest messages an agent is given in one turn (those waiting for its thread). */
  messagesPerTurn: 20,
  /**
   * The most task blocks applied from one run of a member, its shares aside (they make one share): its reply, and the run
   * that asks it again for what was not done (whose answer may hold as many). Those past it are taken out of its text
   * too, and each is said not applied (`unapplied`, `too-many`).
   */
  blocksPerReply: 10,
  /**
   * The most turns in a row a chat starts by itself for the project messages other chats sent it by name
   * (`ChatMessage.taskWake`), with no message of the user's between them; then it waits for the user.
   */
  wakes: 3,
  /** The longest value of each optional structured handoff attribute on `<task-message>` (UTF-16 units). */
  handoffFieldChars: 500,
  /** The most tasks one task depends on (`TaskThread.dependsOn`). */
  dependsOn: 10,
} as const;

/** A conversation that matches a search (`GET /api/search`). */
export interface SearchResult {
  id: string;
  title: string;
  updatedAt: number;
  groupId?: string;
  /** The text around the first match in its messages; absent when only the title matched. */
  snippet?: string;
  /** How many of its messages match. */
  matches: number;
  /** It was branched from another conversation: that one's title (as it was then, once deleted). */
  branchFrom?: string;
}

/** Events pushed to the browser over SSE for one conversation. */
export type ServerEvent =
  /**
   * `commandRunning`: a fixed command's run whose cards this conversation follows holds its folder (the
   * chat's Stop stops it). `folderHeld`: a fixed or interactive command holds its folder and no run goes,
   * so nothing can be sent there until it ends (the composer says so, and sends nothing).
   */
  | {
      type: 'snapshot';
      conversation: Conversation;
      running: boolean;
      activeAgentIds: string[];
      commandRunning?: boolean;
      folderHeld?: boolean;
      /** One of its working directories is being prepared for change tracking (its first snapshot, `warmTracking()`). */
      preparing?: boolean;
    }
  | { type: 'message'; message: ChatMessage }
  | { type: 'delta'; messageId: string; partIndex: number; text: string }
  | { type: 'status'; running: boolean; activeAgentIds: string[]; commandRunning?: boolean; folderHeld?: boolean; preparing?: boolean }
  | { type: 'queue'; queue: ChatMessage[] }
  | {
      type: 'conversation';
      title: string;
      agents: AgentConfig[];
      settings: ConversationSettings;
      worktrees: Record<string, AgentWorktree[]>;
      pause?: RunPause;
      schedule?: ConversationSchedule;
      budget?: BudgetLimit;
      budgetStatuses?: BudgetStatus[];
      heldOpening?: Conversation['heldOpening'];
      briefSynthesis?: Conversation['briefSynthesis'];
    }
  | { type: 'meeting'; meeting: MeetingView | null }
  | { type: 'meeting-segment'; meetingId: string; segment: MeetingSegment }
  | { type: 'side_follow_up_thread'; thread: SideFollowUpThread }
  | { type: 'side_follow_up_message'; threadId: string; message: SideFollowUpMessage }
  | { type: 'side_follow_up_delta'; threadId: string; messageId: string; text: string };

// ---------------------------------------------------------------------------
// Provider settings, health and login

export interface ProviderAuth {
  /** null = could not determine. */
  loggedIn: boolean | null;
  method?: string;
  account?: string;
  detail?: string;
  /** True when a sign-in expiry was observed during a live turn and has not yet been cleared by re-auth or a succeeding turn. */
  expired?: boolean;
}

export interface ProviderStatus {
  provider: Provider;
  /** Found, and new enough to be started: a CLI that is too old (`tooOld`) is not, as one that is missing. */
  installed: boolean;
  bin: string;
  version?: string;
  /**
   * Found, but older than Harness Relay supports (`MIN_VERSIONS` in src/shared/cliVersions.ts): the
   * oldest version it needs. Nothing else is asked of it, and no agent runs on it until it is updated.
   */
  tooOld?: string;
  /** The default account's sign-in (also `accounts[0]`). */
  auth: ProviderAuth;
  /** An API key is stored in Harness Relay for the default account and injected into this CLI's environment. */
  usingStoredApiKey: boolean;
  /** Every account of this CLI, the default account first: each one signs in on its own. */
  accounts: AccountStatus[];
  /**
   * When the server began this check (ms since the epoch, later for each check even if the clock is
   * set back); an answer from its cache keeps the time of the check it came from. The chat shows, for
   * each CLI, the status checked last (`newerStatuses()`).
   */
  checkedAt?: number;
  /** Present when `provider` is a user-connected custom ACP harness (`acp:<slug>`). */
  customAcp?: CustomAcpHarnessView;
  /** Whether the user paused this member in Settings → Members (credentials kept, cannot speak or join new teams). */
  paused?: boolean;
}

/** One account of a CLI and its sign-in. */
export interface AccountStatus {
  /** Empty for the default account. */
  id: string;
  /** The name the user gave it; empty = none (the UI then calls the default account "Default"). */
  label: string;
  auth: ProviderAuth;
  usingStoredApiKey: boolean;
}

/** Whether agents can run as this account: signed in (or it could not be told), or with an API key. */
export function accountUsable(a: Pick<AccountStatus, 'auth' | 'usingStoredApiKey'>): boolean {
  return a.auth.loggedIn !== false || a.usingStoredApiKey;
}

// --- Installing a CLI from Settings (src/server/cliInstall.ts) ---------------------------------

/**
 * How Harness Relay installs a CLI, always into a folder of its own in the data folder: with npm
 * (`npm install -g --prefix`), with its maker's installer script (run with that folder as its home), or
 * with uv (`uv tool install`, its tools and Python in that folder).
 */
export type CliInstallMethod = 'npm' | 'script' | 'uv';

/**
 * Why Harness Relay cannot install a CLI here: a program its install needs is not found (npm, which
 * comes with Node.js, where Node.js's own build cannot go into the folder instead (an open agent's
 * install, or no build of it for this computer); curl, and bash or on Windows Git for Windows' bash
 * (`gitBash`) or Windows PowerShell, for a maker's script, uv's own installer included; curl and tar
 * for Node.js's build), or Harness Relay runs no installer of it on this system (`system`: neither
 * macOS, Linux nor Windows).
 */
export type CliInstallBlock = 'npm' | 'curl' | 'tar' | 'bash' | 'bzip2' | 'gitBash' | 'powershell' | 'system';

/** An install under way or done: what its installer printed (the end of it), and how it ended. */
export interface CliInstallJobView {
  state: LoginState;
  startedAt: number;
  finishedAt?: number;
  /** How much of a download is done, in bytes, of how much in all (when known). */
  progress?: { done: number; total?: number };
  /** The installer's output, its last lines (colours and progress bars taken out). */
  log: string;
  error?: string;
  /** An update of the copy Harness Relay installed (`POST /api/clis/:provider/update`): when it fails or is cancelled, that copy stays. */
  update?: boolean;
}

/** How Harness Relay can install one CLI on this computer, and what it installed of it. */
export interface CliInstallView {
  provider: Provider;
  method: CliInstallMethod;
  /** What the install runs, as one would type it (`npm install -g @openai/codex`); it goes into `dir`. */
  command: string;
  /** Why it cannot be installed here; absent when it can. */
  blocked?: CliInstallBlock;
  /** npm is not on the PATH: the version of Node.js whose build its install puts into `dir` first, for its npm. */
  node?: string;
  /** The folder of its own it is installed in (removing it deletes this folder). */
  dir: string;
  /**
   * The version an install puts in: the one Harness Relay was checked with (`CHECKED_VERSIONS`), for the
   * CLIs whose makers publish their versions apart; absent where the maker's installer gives its newest
   * (Grok, Cursor, Antigravity, Muse Code). Settings offers to update Harness Relay's own copy to it.
   */
  installs?: string;
  /**
   * Installed by Harness Relay: its program, its version, when, and whether the CLI's executable path
   * is that program (an install sets it so; the user may set another one since).
   */
  installed?: {
    bin: string;
    version?: string;
    at: number;
    inUse: boolean;
    /**
     * The copy an update replaced, kept beside it to roll back to (`<dir>.previous`): its version as its
     * install recorded it, and when it was installed; only an earlier version than this one. `POST /api/clis/:provider/rollback`
     * puts it back and deletes the newer copy.
     */
    previous?: { version?: string; at: number };
  };
  /** The latest install since the server started, while it runs and after it ended. */
  job?: CliInstallJobView;
}

/**
 * What the agents' OS sandboxes need that this computer lacks (Settings → Advanced → Sandboxes, and the dialog New
 * chat opens while something is missing; `src/server/sandboxSetup.ts`):
 * - `packages`: the Linux packages the sandboxes run (bubblewrap, socat, ripgrep; slirp4netns,
 *   iproute2, iptables and util-linux for Copilot's), installed with the system's package manager;
 * - `apparmor`: on Ubuntu 23.10 or later, which keeps programs from making user namespaces, the
 *   AppArmor profile that lets `/usr/bin/bwrap` make them;
 * - `node`: in the desktop app, a Node.js for Harness Relay's own sandbox (the open agents'), which
 *   finds none on the PATH: Node.js's own build in Harness Relay's data folder.
 */
export type SandboxNeedKind = 'packages' | 'apparmor' | 'node';

/**
 * Why Harness Relay cannot install a need here: no way to get administrator rights (`admin`: not root,
 * no sudo without a password, no desktop session for pkexec's prompt), no package manager it knows
 * (`packageManager`: apt, dnf, pacman, zypper), or what Node.js's build takes (curl, tar, a build for
 * this computer: `node`; on Linux the libatomic it runs with: `libatomic`).
 */
export type SandboxSetupBlock = 'admin' | 'packageManager' | 'curl' | 'tar' | 'node' | 'libatomic';

/** Who a need is for: a CLI's sandbox, or Harness Relay's own (`open`, the open agents'). */
export type SandboxUser = Provider | 'open';

export interface SandboxNeedView {
  kind: SandboxNeedKind;
  /** `packages`: the packages; `apparmor`: the profile's file, then the files of the profiles that confine bubblewrap, which the install turns off; `node`: Node.js's version. */
  items: string[];
  /** Whose sandboxes need it. */
  for: SandboxUser[];
  /** What installing it runs, as one would type it in a terminal (to do it by hand). */
  command: string;
  /** Why Harness Relay cannot install it here; absent when it can. */
  blocked?: SandboxSetupBlock;
}

/** What keeps the Windows desktop app's server from running in WSL2, for the app and UI to say. */
export type WslProblem =
  /** No WSL of the Store's kind (`wsl --version` does not answer). */
  | 'not-installed'
  /** Older than `WSL_MIN_VERSION`. */
  | 'old'
  /** WSL2's virtual machine cannot start: virtualization is off, or this is a virtual machine without nested virtualization. */
  | 'virtualization'
  /** The Virtual Machine Platform feature is not turned on. */
  | 'not-enabled'
  /** The app's distribution runs as WSL1 (the user's default version), which has no user namespaces for the sandboxes. */
  | 'wsl1'
  /** Anything else: the output says what. */
  | 'failed';

/** Guided action the Windows desktop app can run to enable or switch to WSL2. */
export type WslSetupAction = 'install' | 'update' | 'upgrade-version' | 'switch';

/** Live progress of a WSL2 setup, switch or data copy run by the Windows desktop app. */
export type WslSetupPhase = 'idle' | 'elevating' | 'preparing' | 'migrating' | 'reboot-required' | 'failed';

/** Live progress of installing and starting Docker Engine inside the Windows desktop app's `HarnessRelay` WSL2 distro. */
export type WslDockerPhase = 'idle' | 'installing' | 'restarting' | 'failed';

/**
 * Windows desktop app's WSL2 status, as the chat shows it (Settings → Advanced → Sandboxes and New
 * chat's dialog). Present only when the Windows desktop app runs the server.
 */
export interface DesktopWslStatus {
  /** Where the desktop app currently runs the server. */
  runtime: 'wsl' | 'native';
  /** What kept WSL2 from starting or being ready, when `runtime === 'native'`. */
  problem?: WslProblem;
  /** Guided action the app can run right now (absent for `virtualization` or when already in WSL2). */
  action?: WslSetupAction;
  /** Whether running `action` asks Windows for administrator approval (UAC). */
  needsAdmin?: boolean;
  /** Whether running `action` requires restarting Windows before Harness Relay automatically finishes switching to WSL2. */
  needsReboot?: boolean;
  /** Terminal command to run by hand if the user prefers or if automatic setup failed. */
  command?: string;
  /** Live state of a WSL2 setup/switch started from the app or tray menu. */
  phase: WslSetupPhase;
  /** Last failure detail when `phase === 'failed'`. */
  error?: string;
  /** Whether native Windows has existing Harness Relay data (`relay.db`) eligible to copy on first switch. */
  hasNativeData: boolean;
  /** Whether the `HarnessRelay` WSL2 distribution already has a `relay.db` (if true, never overwritten). */
  hasWslData: boolean;
  /** Number of active native Windows git worktrees (warned before copying, since worktrees are not copied). */
  nativeWorktrees: number;
  /** Whether Harness Relay is already queued to switch into WSL2 automatically on next start (e.g., after reboot). */
  autoApplyPending?: boolean;
  /** Whether copying native Windows data is queued along with the pending switch. */
  migratePending?: boolean;
  /** Live state of installing/starting Docker Engine inside the `HarnessRelay` WSL2 distro (when `runtime === 'wsl'`). */
  dockerPhase?: WslDockerPhase;
  /** Last failure detail when `dockerPhase === 'failed'`. */
  dockerError?: string;
}

export interface SandboxSetupView {
  /** The server's system (`process.platform`): on Windows nothing is ever missing, as nothing Harness Relay installs helps there. */
  platform: string;
  /** What is missing; empty when the sandboxes have everything they need here (always on Windows). */
  needs: SandboxNeedView[];
  /** How an install gets administrator rights for `packages` and `apparmor`: as root, sudo without a password, or pkexec (the desktop's password prompt). */
  admin?: 'root' | 'sudo' | 'pkexec';
  /** The latest install since the server started, while it runs and after it ended. */
  job?: CliInstallJobView;
  /** While it runs: whether it can be stopped (not once the system's package manager runs as administrator). */
  cancellable?: boolean;
  /** Windows desktop app's WSL2 status and guided setup (present only when run by the Windows desktop app). */
  wsl?: DesktopWslStatus;
}

/** How long one of a plan's limits runs before it starts over, when it is one of the usual spans. */
export type UsageSpan = 'fiveHour' | 'day' | 'week' | 'month';

/** What one of a plan's limits counts, when the UI names it: Copilot's premium requests, chat messages and code completions. */
export type UsageKind = 'premiumRequests' | 'chat' | 'completions';

/** One limit of an account's plan, as its CLI reports it: how much of it is used, and when it starts over. */
export interface UsageLimit {
  span?: UsageSpan;
  /** Its length in minutes, when the CLI says and it is none of the usual spans. */
  minutes?: number;
  /** What it counts, when that is one of the kinds the UI names (Copilot's premium requests, chat, completions). */
  kind?: UsageKind;
  /** What it is for, when not the whole plan: a model ("Fable"), or the CLI's own name for the limit. */
  scope?: string;
  /** A model ID associated with the quota, when the CLI reports one separately from the display scope. */
  model?: string;
  /** How much of it is used, 0–100. */
  usedPercent: number;
  /** When it starts over (ms since the epoch). */
  resetsAt?: number;
  /** A limit of a number of requests (Copilot's premium requests): how many are used, of how many. */
  used?: number;
  total?: number;
  /**
   * Once it is used up, the account's `payer` pays for what goes past it, so it does not stop the CLI:
   * set only for the limits that payer covers as the CLI reports it (Codex's credits pay past the plan's
   * own limit, not a model's), and only while the account has one (`AccountUsage.payer`).
   */
  paidPast?: true;
}

/**
 * What a CLI keeps running on, billed by use, once its plan's included usage is used up: purchased
 * credits (Codex's, Grok's prepaid credits), Claude Code's usage credits (extra usage), Copilot's
 * additional paid usage, Grok's pay-as-you-go.
 */
export type UsagePayer = 'credits' | 'usageCredits' | 'additionalUsage' | 'payAsYouGo';

/**
 * Why an account has no plan limits to show: it runs on an API key the provider bills by use (no
 * limits, and no balance the key can read), it is signed out, its plan has no allowance, its plan has
 * no limits at all, its CLI has no usage yet in this window, its CLI reports no plan limits for how
 * the account signs in (Claude Code on a token from `claude setup-token`, Bedrock or Vertex), or its
 * CLI does not report usage (not at all, or not outside its own terminal UI).
 */
export type UsageNone = 'apiKey' | 'signedOut' | 'noAllowance' | 'unlimited' | 'noData' | 'unavailable' | 'notReported';

/**
 * Why Harness Relay could not tell an account's usage, in its own words (the UI words it in its
 * language): the CLI took too long, gave no answer it could read, or was not found.
 */
export type UsageProblem = 'timedOut' | 'noAnswer' | 'cliMissing' | 'cliTooOld';

/** How much of an account's plan is used, as its CLI reports it (`GET /api/providers/:provider/usage`). */
export interface AccountUsage {
  provider: Provider;
  /** Empty for the default account. */
  account: string;
  /** The plan, as the CLI names it ("max", "prolite", "SuperGrok"). */
  plan?: string;
  limits: UsageLimit[];
  /** The CLI explicitly says ordinary usage on this plan is blocked (its included usage; `payer` may still pay past it). */
  planUsageBlocked?: boolean;
  /** Credits beside the plan's limits (Codex's, Antigravity's), when the account has some: for display. */
  credits?: { balance?: number; unlimited?: boolean };
  /**
   * What pays once the plan's included usage is used up, when the CLI keeps running then: past the limits
   * marked `paidPast` and past `planUsageBlocked`. Set only while it can pay now (credits left or
   * unlimited, extra usage turned on and below its spend limits, additional usage allowed); unset, a
   * limit used up stops the CLI until it resets.
   */
  payer?: UsagePayer;
  /** No limits to show, and why. */
  none?: UsageNone;
  /** The CLI could not be asked, or refused: in its own words. */
  error?: string;
  /** The CLI could not be asked, or did not answer, in Harness Relay's words (`UsageProblem`). */
  problem?: UsageProblem;
  /** When the CLI was asked (ms since the epoch). */
  checkedAt: number;
}

/**
 * Whether an account signs in with its API key only: Cursor's, Antigravity's and Muse Code's accounts
 * besides the default one. Cursor keeps one sign-in per computer user (on macOS, in the keychain)
 * whatever its config folder; Antigravity keeps its Google sign-in in the system keyring too, and Muse
 * Code its Meta sign-in in the login keychain on macOS, under names their folders do not change, so
 * another account's sign-in could replace the default one's.
 */
export function keyOnlyAccount(p: Provider, account: string | undefined): boolean {
  return (p === 'antigravity' || p === 'muse') && Boolean(account);
}

/**
 * Accounts per CLI, the default one included, unless `RELAY_MAX_ACCOUNTS` says otherwise
 * (`src/server/config.ts`; the UI gets the server's from `GET /api/limits`). Each account other than
 * the default has a folder of its own for the CLI (its sign-in, settings and sessions) and may have an
 * API key of its own.
 */
export const DEFAULT_MAX_ACCOUNTS = 10;
/** Each agent turn's safety timeout in minutes (1 day), unless `RELAY_TURN_TIMEOUT_MIN` says otherwise. */
export const DEFAULT_TURN_TIMEOUT_MIN = 24 * 60;

/** `GET /api/limits`: the runtime limits the UI keeps to or shows (Settings overrides startup environment, else defaults). */
export interface ServerLimits {
  /** Accounts per CLI, the default one included (`RELAY_MAX_ACCOUNTS`). */
  maxAccounts: number;
  /** Most members a team may have (`RELAY_MAX_TEAM_AGENTS`). */
  maxTeamAgents: number;
  /** Most members of a team the lead agent designs by itself (`RELAY_MAX_AUTO_TEAM_AGENTS`). */
  maxAutoTeamAgents: number;
  /** Each agent turn's safety timeout, in minutes (`RELAY_TURN_TIMEOUT_MIN`; a turn waiting for the user's answer included). */
  turnTimeoutMinutes: number;
  /** How many automatic fixes team checks may try in a row (`RELAY_CHECK_AUTO_FIXES`). */
  checkAutoFixes: number;
  /** Background jobs running at once in one chat (`RELAY_JOBS_PER_CHAT`), and on this server (`RELAY_JOBS_RUNNING`). */
  jobsPerChat: number;
  jobsRunning: number;
  /** The longest time limit a member may give a background job, in hours (`RELAY_JOB_MAX_HOURS`). */
  jobMaxHours: number;
  /**
   * Background jobs' wakes in a row without a message of the user's in between (`RELAY_JOB_WAKES_IN_A_ROW`): past
   * it, a job's end only updates its card.
   */
  jobWakesInARow: number;
  /**
   * Automatic retries of a member's turn on the same model after its connection failed, the service was
   * overloaded or a rate limit held it (`RELAY_TURN_RETRIES`; 0: none).
   */
  turnRetries: number;
  /**
   * How many times a member's turn may move to another model of its CLI, or the same model on another account,
   * when its model keeps failing or is not available (`RELAY_MODEL_SWITCHES`; 0: never).
   */
  modelSwitches: number;
  /** How many times in a row a run Harness Relay stopping cut off carries on by itself once it starts again (`RELAY_RESTART_RESUMES`; 0: never). */
  restartResumes: number;
  /**
   * How long a turn may go without any event from its CLI, while no tool call of its is under way and it waits for
   * nobody, before it is stopped and tried again (`RELAY_TURN_HEARTBEAT_MIN`, minutes; 0: never).
   */
  turnHeartbeatMinutes: number;
  /**
   * The most history, in characters, a fresh session is sent as it is: beyond it, the older messages go as one
   * summary (`<carry_over_snapshot>`, `src/server/continueAsNew.ts`) and the newest as they are (`RELAY_FRESH_HISTORY_MAX_CHARS`; 0: all).
   */
  freshHistoryMaxChars: number;
  /**
   * How many times an automation's event or webhook call whose run failed by itself is sent again (`signal_retry`),
   * kept with each one as it arrives (`RELAY_EVENT_RETRIES`; 0: never).
   */
  eventRetries: number;
  /** The wait before an event is sent again the first time; each later time waits five times as long (`RELAY_EVENT_RETRY_MIN`, minutes). */
  eventRetryMinutes: number;
  /** How long an automation's run waits for the user's answer before they are reminded, once (`RELAY_PAUSE_REMINDER_HOURS`; 0: never). */
  pauseReminderHours: number;
  /**
   * Default cumulative USD safety cap for autonomous/unattended runs when no explicit conversation, project, or
   * schedule soft budget is configured (`RELAY_AUTONOMOUS_BUDGET_USD`; min 1, never unbounded).
   */
  autonomousBudgetUsd: number;
  /**
   * Default cumulative token safety cap (input + output) for autonomous/unattended runs when no explicit
   * conversation, project, or schedule soft budget is configured (`RELAY_AUTONOMOUS_BUDGET_TOKENS`; min 1,000, never unbounded).
   */
  autonomousBudgetTokens: number;
  /** Maximum tasks the lead member may propose in one initial project plan (`RELAY_PROJECT_PLAN_MAX_THREADS`). */
  projectPlanMaxThreads: number;
  /** Maximum changes the lead member may propose in one project adjustment review (`RELAY_PROJECT_ADJUSTMENT_LIMIT`). */
  projectAdjustmentLimit: number;
  /** Consecutive automatic cross-task wakes before a project task waits for the user (`RELAY_PROJECT_TASK_WAKES`). */
  projectTaskWakes: number;
  /** Maximum upstream tasks a single project task may depend on (`RELAY_PROJECT_MAX_DEPENDS_ON`). */
  projectMaxDependsOn: number;
  /** Maximum cards a project board may hold (`RELAY_PROJECT_MAX_CARDS`). */
  projectMaxCards: number;
  /** Hours after an open `expect-reply` message until its receiver is reminded once (`RELAY_EXPECT_REPLY_REMINDER_HOURS`; 0: off). */
  expectReplyReminderHours: number;
  /** Hours after an open `expect-reply` message until the sender is handed back (`RELAY_EXPECT_REPLY_TIMEOUT_HOURS`; 0: off). */
  expectReplyTimeoutHours: number;
  /** Seconds a thread's system wake waits to coalesce multiple messages (`RELAY_TASK_WAKE_BATCH_SECONDS`; 0: immediate). */
  taskWakeBatchSeconds: number;
  /** Rolling window (minutes) for a thread's system wake rate limit (`RELAY_TASK_WAKE_WINDOW_MINUTES`). */
  taskWakeWindowMinutes: number;
  /** Max system wakes a thread may start per rolling window before deferring (`RELAY_TASK_WAKES_PER_WINDOW`). */
  taskWakesPerWindow: number;
  /** Global max concurrent active runs across all conversations (`RELAY_MAX_CONCURRENT_RUNS`; 0 = unlimited, P2 B12). */
  globalMaxConcurrentRuns: number;
}

export type ServerLimitKey = keyof ServerLimits;

/** The limits when neither Settings nor the environment sets one; the UI shows these until the server's arrive. */
export const DEFAULT_LIMITS: ServerLimits = {
  maxAccounts: DEFAULT_MAX_ACCOUNTS,
  maxTeamAgents: DEFAULT_MAX_TEAM_AGENTS,
  maxAutoTeamAgents: DEFAULT_MAX_AUTO_TEAM_AGENTS,
  turnTimeoutMinutes: DEFAULT_TURN_TIMEOUT_MIN,
  checkAutoFixes: DEFAULT_CHECK_AUTO_FIXES,
  jobsPerChat: 2,
  jobsRunning: 4,
  jobMaxHours: 24,
  jobWakesInARow: 10,
  turnRetries: 2,
  modelSwitches: 2,
  restartResumes: 10,
  turnHeartbeatMinutes: 15,
  freshHistoryMaxChars: 200_000,
  eventRetries: 2,
  eventRetryMinutes: 2,
  pauseReminderHours: 4,
  autonomousBudgetUsd: 20,
  autonomousBudgetTokens: 20_000_000,
  projectPlanMaxThreads: PROJECT_PLAN_LIMITS.threads,
  projectAdjustmentLimit: 8,
  projectTaskWakes: TASK_LIMITS.wakes,
  projectMaxDependsOn: TASK_LIMITS.dependsOn,
  projectMaxCards: TASK_LIMITS.cards,
  expectReplyReminderHours: 4,
  expectReplyTimeoutHours: 24,
  taskWakeBatchSeconds: 3,
  taskWakeWindowMinutes: 10,
  taskWakesPerWindow: 3,
  globalMaxConcurrentRuns: 0,
};

/** One runtime limit's metadata: its key, startup environment variable, whole-number bounds and default value. */
export interface ServerLimitSpec {
  key: ServerLimitKey;
  env: string;
  min: number;
  max: number;
  defaultValue: number;
}

/** Runtime limits in the order Settings → Advanced → Runtime limits displays them. */
export const SERVER_LIMIT_KEYS: readonly ServerLimitKey[] = [
  'maxTeamAgents',
  'maxAutoTeamAgents',
  'turnTimeoutMinutes',
  'checkAutoFixes',
  'maxAccounts',
  'projectPlanMaxThreads',
  'projectAdjustmentLimit',
  'projectTaskWakes',
  'projectMaxDependsOn',
  'projectMaxCards',
  'jobsPerChat',
  'jobsRunning',
  'jobMaxHours',
  'jobWakesInARow',
  'turnRetries',
  'modelSwitches',
  'restartResumes',
  'turnHeartbeatMinutes',
  'freshHistoryMaxChars',
  'eventRetries',
  'eventRetryMinutes',
  'pauseReminderHours',
  'autonomousBudgetUsd',
  'autonomousBudgetTokens',
  'expectReplyReminderHours',
  'expectReplyTimeoutHours',
  'taskWakeBatchSeconds',
  'taskWakeWindowMinutes',
  'taskWakesPerWindow',
  'globalMaxConcurrentRuns',
];

/** Bounds and environment variable name of each runtime limit (shared by server validation and Settings UI). */
export const SERVER_LIMIT_SPECS: Record<ServerLimitKey, ServerLimitSpec> = {
  maxTeamAgents: {
    key: 'maxTeamAgents',
    env: 'RELAY_MAX_TEAM_AGENTS',
    min: 1,
    max: 32,
    defaultValue: DEFAULT_LIMITS.maxTeamAgents,
  },
  maxAutoTeamAgents: {
    key: 'maxAutoTeamAgents',
    env: 'RELAY_MAX_AUTO_TEAM_AGENTS',
    min: 1,
    max: 32,
    defaultValue: DEFAULT_LIMITS.maxAutoTeamAgents,
  },
  turnTimeoutMinutes: {
    key: 'turnTimeoutMinutes',
    env: 'RELAY_TURN_TIMEOUT_MIN',
    min: 1,
    max: 7 * 24 * 60,
    defaultValue: DEFAULT_LIMITS.turnTimeoutMinutes,
  },
  checkAutoFixes: {
    key: 'checkAutoFixes',
    env: 'RELAY_CHECK_AUTO_FIXES',
    min: 1,
    max: 20,
    defaultValue: DEFAULT_LIMITS.checkAutoFixes,
  },
  maxAccounts: {
    key: 'maxAccounts',
    env: 'RELAY_MAX_ACCOUNTS',
    min: 1,
    max: 100,
    defaultValue: DEFAULT_LIMITS.maxAccounts,
  },
  projectPlanMaxThreads: {
    key: 'projectPlanMaxThreads',
    env: 'RELAY_PROJECT_PLAN_MAX_THREADS',
    min: 1,
    max: 20,
    defaultValue: DEFAULT_LIMITS.projectPlanMaxThreads,
  },
  projectAdjustmentLimit: {
    key: 'projectAdjustmentLimit',
    env: 'RELAY_PROJECT_ADJUSTMENT_LIMIT',
    min: 1,
    max: 20,
    defaultValue: DEFAULT_LIMITS.projectAdjustmentLimit,
  },
  projectTaskWakes: {
    key: 'projectTaskWakes',
    env: 'RELAY_PROJECT_TASK_WAKES',
    min: 1,
    max: 20,
    defaultValue: DEFAULT_LIMITS.projectTaskWakes,
  },
  projectMaxDependsOn: {
    key: 'projectMaxDependsOn',
    env: 'RELAY_PROJECT_MAX_DEPENDS_ON',
    min: 1,
    max: 30,
    defaultValue: DEFAULT_LIMITS.projectMaxDependsOn,
  },
  projectMaxCards: {
    key: 'projectMaxCards',
    env: 'RELAY_PROJECT_MAX_CARDS',
    min: 10,
    max: 1000,
    defaultValue: DEFAULT_LIMITS.projectMaxCards,
  },
  jobsPerChat: {
    key: 'jobsPerChat',
    env: 'RELAY_JOBS_PER_CHAT',
    min: 1,
    max: 16,
    defaultValue: DEFAULT_LIMITS.jobsPerChat,
  },
  jobsRunning: {
    key: 'jobsRunning',
    env: 'RELAY_JOBS_RUNNING',
    min: 1,
    max: 64,
    defaultValue: DEFAULT_LIMITS.jobsRunning,
  },
  jobMaxHours: {
    key: 'jobMaxHours',
    env: 'RELAY_JOB_MAX_HOURS',
    min: 1,
    max: 7 * 24,
    defaultValue: DEFAULT_LIMITS.jobMaxHours,
  },
  jobWakesInARow: {
    key: 'jobWakesInARow',
    env: 'RELAY_JOB_WAKES_IN_A_ROW',
    min: 1,
    max: 100,
    defaultValue: DEFAULT_LIMITS.jobWakesInARow,
  },
  turnRetries: {
    key: 'turnRetries',
    env: 'RELAY_TURN_RETRIES',
    min: 0,
    max: 5,
    defaultValue: DEFAULT_LIMITS.turnRetries,
  },
  modelSwitches: {
    key: 'modelSwitches',
    env: 'RELAY_MODEL_SWITCHES',
    min: 0,
    max: 5,
    defaultValue: DEFAULT_LIMITS.modelSwitches,
  },
  restartResumes: {
    key: 'restartResumes',
    env: 'RELAY_RESTART_RESUMES',
    min: 0,
    max: 20,
    defaultValue: DEFAULT_LIMITS.restartResumes,
  },
  turnHeartbeatMinutes: {
    key: 'turnHeartbeatMinutes',
    env: 'RELAY_TURN_HEARTBEAT_MIN',
    min: 0,
    max: 24 * 60,
    defaultValue: DEFAULT_LIMITS.turnHeartbeatMinutes,
  },
  freshHistoryMaxChars: {
    key: 'freshHistoryMaxChars',
    env: 'RELAY_FRESH_HISTORY_MAX_CHARS',
    min: 0,
    max: 2_000_000,
    defaultValue: DEFAULT_LIMITS.freshHistoryMaxChars,
  },
  eventRetries: {
    key: 'eventRetries',
    env: 'RELAY_EVENT_RETRIES',
    min: 0,
    max: 5,
    defaultValue: DEFAULT_LIMITS.eventRetries,
  },
  eventRetryMinutes: {
    key: 'eventRetryMinutes',
    env: 'RELAY_EVENT_RETRY_MIN',
    min: 1,
    max: 24 * 60,
    defaultValue: DEFAULT_LIMITS.eventRetryMinutes,
  },
  pauseReminderHours: {
    key: 'pauseReminderHours',
    env: 'RELAY_PAUSE_REMINDER_HOURS',
    min: 0,
    max: 7 * 24,
    defaultValue: DEFAULT_LIMITS.pauseReminderHours,
  },
  autonomousBudgetUsd: {
    key: 'autonomousBudgetUsd',
    env: 'RELAY_AUTONOMOUS_BUDGET_USD',
    min: 1,
    max: BUDGET_LIMITS.maxCostUsd,
    defaultValue: DEFAULT_LIMITS.autonomousBudgetUsd,
  },
  autonomousBudgetTokens: {
    key: 'autonomousBudgetTokens',
    env: 'RELAY_AUTONOMOUS_BUDGET_TOKENS',
    min: BUDGET_LIMITS.minTokens,
    max: BUDGET_LIMITS.maxTokens,
    defaultValue: DEFAULT_LIMITS.autonomousBudgetTokens,
  },
  expectReplyReminderHours: {
    key: 'expectReplyReminderHours',
    env: 'RELAY_EXPECT_REPLY_REMINDER_HOURS',
    min: 0,
    max: 168,
    defaultValue: DEFAULT_LIMITS.expectReplyReminderHours,
  },
  expectReplyTimeoutHours: {
    key: 'expectReplyTimeoutHours',
    env: 'RELAY_EXPECT_REPLY_TIMEOUT_HOURS',
    min: 0,
    max: 720,
    defaultValue: DEFAULT_LIMITS.expectReplyTimeoutHours,
  },
  taskWakeBatchSeconds: {
    key: 'taskWakeBatchSeconds',
    env: 'RELAY_TASK_WAKE_BATCH_SECONDS',
    min: 0,
    max: 60,
    defaultValue: DEFAULT_LIMITS.taskWakeBatchSeconds,
  },
  taskWakeWindowMinutes: {
    key: 'taskWakeWindowMinutes',
    env: 'RELAY_TASK_WAKE_WINDOW_MINUTES',
    min: 1,
    max: 120,
    defaultValue: DEFAULT_LIMITS.taskWakeWindowMinutes,
  },
  taskWakesPerWindow: {
    key: 'taskWakesPerWindow',
    env: 'RELAY_TASK_WAKES_PER_WINDOW',
    min: 1,
    max: 20,
    defaultValue: DEFAULT_LIMITS.taskWakesPerWindow,
  },
  globalMaxConcurrentRuns: {
    key: 'globalMaxConcurrentRuns',
    env: 'RELAY_MAX_CONCURRENT_RUNS',
    min: 0,
    max: 64,
    defaultValue: DEFAULT_LIMITS.globalMaxConcurrentRuns,
  },
};

/** Where a runtime limit's effective value comes from: saved in Settings, startup environment, or built-in default. */
export type LimitSource = 'saved' | 'env' | 'default';

/** `GET /api/settings/limits` and `PUT /api/settings/limits`: effective limits, saved overrides, env values and sources. */
export interface LimitsSettingsView {
  effective: ServerLimits;
  saved: Partial<ServerLimits>;
  env: Partial<ServerLimits>;
  sources: Record<ServerLimitKey, LimitSource>;
}

/** Patch sent to `PUT /api/settings/limits`: a whole number saves an override, `null` clears it back to env/default. */
export type LimitsSettingsPatch = Partial<Record<ServerLimitKey, number | null>>;
/** Longest name of an account. */
export const MAX_ACCOUNT_LABEL = 40;
/** Account ids: made by the server (8 hex digits); `default` names the default account in URLs. */
export const ACCOUNT_ID_RE = /^[a-z0-9]{1,32}$/;
export const DEFAULT_ACCOUNT = 'default';

/**
 * What the server says about itself (`GET /api/about`), for a problem report: no paths, no names.
 * `version`: the release (or dev build) the desktop app was built as, else `source (<commit>)`.
 */
export interface AboutInfo {
  version: string;
  /** Started by the desktop app, not `npm start`. */
  desktop: boolean;
  /** "darwin 25.6.0 (arm64)". */
  os: string;
  /** "v24.1.0". */
  node: string;
}

/** A problem report's screenshots: at most this many, each this large (`POST /api/report/screenshots`). */
export const REPORT_SCREENSHOT_LIMITS = { maxFiles: 5, maxBytes: 10 * 1024 * 1024 };

/**
 * The kinds of image a report's screenshot may be: the usual ones for screenshots and photos (the server
 * goes by its bytes, not by what it says it is). Not GIF, nor a JPEG saved as .jfif.
 */
export const REPORT_SCREENSHOT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** The file name endings a report's screenshot may have, for the file picker (a pasted image has none). */
export const REPORT_SCREENSHOT_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];

/** A problem report's screenshots, uploaded: their secret gist, and its page on GitHub (which shows them). */
export interface ReportScreenshots {
  id: string;
  url: string;
}

/**
 * Where Harness Relay keeps API keys: the operating system's credential store (macOS Keychain,
 * Windows Credential Manager, Linux Secret Service) or, when there is none, its database, encrypted
 * with a key in a file of its own (`encrypted`). `database`: as they are, only where one could not be
 * moved out of it.
 */
export type KeyStorage = 'keychain' | 'credential-manager' | 'secret-service' | 'encrypted' | 'database';

export interface ProviderSettingsView {
  provider: Provider;
  /** Custom executable path; empty = use PATH. */
  bin: string;
  /** Masked API key, e.g. "sk-…a1b2", or empty when none is stored. */
  apiKeyMasked: string;
  /** Where this provider's key is (or would be) stored; absent for Codex, which keeps its own. */
  apiKeyStorage?: KeyStorage;
  /**
   * Every account of this CLI, the default account first (its key is `apiKeyMasked` above too). Each
   * has its own defaults and its own choice of what Harness Relay's runs leave out.
   */
  accounts: ProviderAccountView[];
  /**
   * The user lets this CLI's commands use a terminal (a pseudo-terminal) inside the relay sandbox, where
   * on macOS they can then print into and read from the user's other terminal windows (typing into them
   * stays blocked). Without it, a CLI that needs one does not run below full access there. Only for
   * `SANDBOX_TERMINAL_SUPPORT`; false for the others.
   */
  sandboxTerminal: boolean;
  /** Which variables of the server's environment this CLI's runs sign in with or are not given; absent for an open agent. */
  environment?: ProviderEnvView;
  /** Whether this member is paused in Settings → Members (cannot participate in discussions or join new teams). */
  paused?: boolean;
}

/**
 * Settings → a CLI's card → Environment variables: names only, never a value. The server copies the
 * environment it was started with into each CLI it starts, but another model provider's keys
 * (`MODEL_KEY_VARS` in `src/server/agentEnv.ts`) only to the CLI they belong to, or to a CLI the user
 * passes them on to.
 */
export interface ProviderEnvView {
  /**
   * The variable of the server's environment the CLI's default account signs in with, ahead of the
   * sign-in kept in its home: the first one set in the order the CLI reads them (Claude Code's cloud
   * providers, then `ANTHROPIC_AUTH_TOKEN`…); absent when there is none, or when an API key saved in
   * Settings comes first.
   */
  signIn?: string;
  /** Other model providers' keys set in the server's environment that this CLI's runs are not given. */
  withheld: string[];
  /** The names the user passes on to this CLI's runs all the same (whether or not they are set now). */
  pass: string[];
}

/**
 * How Harness Relay runs a CLI as one of its accounts. Each account has a home of its own, with its
 * own settings, skills, MCP servers, hooks and memory, so each one has its own of these too.
 */
export interface AccountRunSettings {
  /** Model used when an agent of this account does not specify one; empty = the CLI's own default. */
  defaultModel: string;
  /** Reasoning effort used when an agent of this account does not specify one; empty = the CLI's own. */
  defaultEffort: string;
  /** Default per-member turn/session limit (`AGENT_LIMITS`) when an agent of this account specifies none; absent = none. */
  defaultLimits?: AgentLimits;
  /** What the CLI loads by itself in this account's home that Harness Relay's runs leave out, all of a kind (see NATIVE_OFF_SUPPORT). */
  nativeOff: NativePart[];
  /** Single items Harness Relay's runs leave out (see NATIVE_ITEM_SUPPORT). */
  nativeItems: NativeItemsOff;
  /** What Harness Relay's runs turn on that they otherwise leave off (see NATIVE_ON_SUPPORT). */
  nativeOn: NativeOnPart[];
}

/** One account of a CLI as Settings shows it. */
export interface ProviderAccountView extends AccountRunSettings {
  /** Empty for the default account. */
  id: string;
  /** The name the user gave it; empty = none. */
  label: string;
  /** Masked API key of this account, or empty when none is stored. */
  apiKeyMasked: string;
  /** Where its key is (or would be) stored; absent for Codex, which keeps its own. */
  apiKeyStorage?: KeyStorage;
  /** The folder the CLI keeps this account's sign-in, settings and sessions in; absent = the CLI's usual home. */
  home?: string;
}

/** `PUT /api/settings/providers/:provider/accounts/:account`: only the fields given change. */
export interface ProviderAccountUpdate {
  label?: string;
  /** string = set / replace, null = remove (Codex: signs the account in with it, and keeps nothing). */
  apiKey?: string | null;
  defaultModel?: string;
  defaultEffort?: string;
  /** Default per-member limit (`AGENT_LIMITS`) for this account; `null` clears it. */
  defaultLimits?: AgentLimits | null;
  /** The whole list, replacing the current one; parts the CLI cannot leave out are dropped. */
  nativeOff?: NativePart[];
  /** All the single items, replacing the current ones; kinds the CLI cannot leave out are dropped. */
  nativeItems?: NativeItemsOff;
  /** The whole list, replacing the current one; parts the CLI cannot turn on are dropped. */
  nativeOn?: NativeOnPart[];
}

/**
 * The CLIs whose runs need a terminal in the relay sandbox (OpenHands: it runs every command in one),
 * which the user must allow (`ProviderSettingsView.sandboxTerminal`) for them to run below full access
 * on macOS. On Linux the sandbox has terminals of its own (a private `/dev/pts`), so no switch is needed.
 */
export const SANDBOX_TERMINAL_SUPPORT: readonly Provider[] = ['openhands'];

export interface ModelOption {
  id: string;
  label?: string;
  /** An alias that always points at the newest model of its family (the UI says so). */
  latest?: boolean;
  /** Effort levels this model supports; undefined = use the provider-wide list. */
  efforts?: string[];
  defaultEffort?: string;
  /**
   * The id of the user's own endpoint this model is on, for Claude Code, Codex and Grok (a model of
   * Settings → Members → Model connections): it runs only an effort of `efforts`, and another one it would inherit
   * becomes `defaultEffort`, or none (`endpointEffort`).
   */
  endpoint?: string;
}

/**
 * Models and reasoning-effort levels a provider offers, as discovered from its CLI in one account's
 * home (`GET /api/models` lists every account of every CLI, each CLI's default account first).
 */
export interface ProviderModels {
  provider: Provider;
  /** The account asked (its home holds the CLI's own config); absent or empty = the default account. */
  account?: string;
  models: ModelOption[];
  efforts: string[];
  /** The CLI's own defaults (from its config or catalog in the account's home). */
  cliDefaultModel?: string;
  cliDefaultEffort?: string;
  /** What actually runs when an agent leaves the field on "default": the account's Relay setting first, then the CLI default. */
  defaultModel?: string;
  defaultEffort?: string;
  /** Default per-member limit configured in Settings → Members for this account, when its CLI has one (`AGENT_LIMITS`). */
  defaultLimits?: AgentLimits;
  source: 'cli' | 'builtin';
  error?: string;
}

/**
 * The models of a CLI as one of its accounts runs it: that account's entry, else (an account removed
 * since, or not listed yet) the default account's, else the CLI's first.
 */
export function catalogFor(catalog: readonly ProviderModels[], provider: Provider, account?: string): ProviderModels | undefined {
  const mine = catalog.filter((c) => c.provider === provider);
  return mine.find((c) => (c.account ?? '') === (account ?? '')) ?? mine.find((c) => !c.account) ?? mine[0];
}

/** Effort levels valid for a model (falls back to the provider-wide list, or custom-endpoint efforts for unlisted open-agent endpoints). */
export function effortsFor(
  pm: Pick<ProviderModels, 'models' | 'efforts'> & Partial<Pick<ProviderModels, 'provider'>>,
  model?: string,
): string[] {
  const found = pm.models.find((m) => m.id === model);
  if (found) return found.efforts ?? pm.efforts;
  if (model && pm.provider && isOpenProvider(pm.provider)) {
    const parsed = parseBackendModel(model);
    if (parsed && !isApiBackend(parsed.backend)) return [...OPEN_ENDPOINT_EFFORTS[pm.provider]];
    // Pi defines unlisted API models in models.json without a thinkingLevelMap, so Pi only accepts off..high.
    if (pm.provider === 'pi' && parsed && pm.models.length > 0) return [...OPEN_ENDPOINT_EFFORTS.pi];
  }
  return pm.efforts;
}

/**
 * Whether `pm` knows the set of efforts `model` takes, and what that set is.
 * A model listed in `pm.models` has a known set (its own `efforts` if present, even when `[]`, else
 * `pm.efforts`). An unlisted custom-endpoint model on an open agent uses `OPEN_ENDPOINT_EFFORTS[provider]`;
 * an unlisted API model on Pi (when Pi's catalog is loaded) uses `OPEN_ENDPOINT_EFFORTS.pi`; any other
 * unlisted model uses `pm.efforts` when non-empty.
 */
export function knownModelEfforts(
  pm: Pick<ProviderModels, 'provider' | 'models' | 'efforts' | 'defaultModel'> | undefined,
  model?: string,
  provider?: Provider,
): { known: boolean; efforts: readonly string[]; option?: ModelOption } {
  const effective = model?.trim() || pm?.defaultModel;
  const p = pm?.provider ?? provider;
  if (pm) {
    const option = effective ? pm.models.find((x) => x.id === effective) : undefined;
    if (option) return { known: true, efforts: option.efforts ?? pm.efforts, option };
  }
  if (effective && p && isOpenProvider(p)) {
    const parsed = parseBackendModel(effective);
    if (parsed && !isApiBackend(parsed.backend)) return { known: true, efforts: OPEN_ENDPOINT_EFFORTS[p] };
    // Pi defines unlisted API models in models.json without a thinkingLevelMap, so Pi only accepts off..high.
    if (p === 'pi' && parsed && pm && pm.models.length > 0) return { known: true, efforts: OPEN_ENDPOINT_EFFORTS.pi };
  }
  if (pm && pm.efforts.length > 0) return { known: true, efforts: pm.efforts };
  return { known: false, efforts: [] };
}

/**
 * Whether `effort` is allowed for `model` under `pm`: true when no effort is given or no effort set is
 * known for the model; otherwise true iff `effort` is in that set (so `efforts: []` rejects every effort).
 */
export function isEffortAllowed(
  pm: Pick<ProviderModels, 'provider' | 'models' | 'efforts' | 'defaultModel'> | undefined,
  model: string | undefined,
  effort: string | undefined,
  provider?: Provider,
): boolean {
  const e = effort?.trim();
  if (!e) return true;
  const { known, efforts } = knownModelEfforts(pm, model, provider);
  return !known || efforts.includes(e);
}

/**
 * The effort a turn actually sends for `model`: `memberEffort` if set, else `defaultEffort`, checked
 * against the known efforts for `model`. An effort the model does not take is replaced with its fallback
 * (`endpointEffort()` on an endpoint CLI, or the model's `defaultEffort` when allowed), else dropped
 * (`undefined`) so the CLI runs at its own default instead of failing with a rejected effort.
 */
export function resolveRunEffort(
  pm: Pick<ProviderModels, 'provider' | 'models' | 'efforts' | 'defaultModel'> | undefined,
  model: string | undefined,
  memberEffort: string | undefined,
  defaultEffort?: string,
  provider?: Provider,
): string | undefined {
  const chosen = memberEffort?.trim() || defaultEffort?.trim() || undefined;
  if (!chosen) return undefined;
  const p = pm?.provider ?? provider;
  const { known, efforts, option } = knownModelEfforts(pm, model, p);
  if (!known || efforts.includes(chosen)) return chosen;
  if (option?.endpoint && p && isEndpointCli(p)) return endpointEffort(p, chosen);
  if (option?.defaultEffort && efforts.includes(option.defaultEffort)) return option.defaultEffort;
  return undefined;
}

/** The effort that runs when an agent leaves effort on default, for the model it will use. */
export function inheritedEffort(pm: ProviderModels, model?: string): string | undefined {
  const m = pm.models.find((x) => x.id === (model || pm.defaultModel));
  if (pm.defaultEffort) return resolveRunEffort(pm, model, undefined, pm.defaultEffort);
  // On an endpoint, leaving effort on default sends none unless a defaultEffort was configured.
  if (m?.endpoint) return undefined;
  return m?.defaultEffort;
}

export interface SettingsView {
  providers: ProviderSettingsView[];
  defaultCwd: string;
  /** The default's other working directories, after `defaultCwd` (empty: none). */
  defaultExtraCwds: string[];
  /**
   * Edit mode is refused in the default working directories (one holds the home folder, Harness Relay or
   * what decides how the agents run: `relayFolderRefusal()`), so New chat and New automation start
   * read-only there instead of with Approve for me.
   */
  defaultEditRefused?: true;
  /** Designs the team in auto-team conversations. */
  lead: LeadAgentSettings;
  /** Optional per-decision-kind lead model overrides (P1 B3; unset kinds inherit `lead`, zero hardcoded defaults). */
  leadByKind?: Partial<Record<LeadRunKind, LeadAgentSettings>>;
  /**
   * The folder the CLIs keep their own sign-in, settings and sessions in when Harness Relay runs
   * them (a subfolder per CLI: `claude`, `codex`, `grok`); empty = each CLI's usual home.
   */
  agentHome: string;
  /** AgentsView (a local viewer of agent sessions) that each conversation is sent to as one thread; empty = off. */
  agentsViewUrl: string;
  /**
   * Where "Open AgentsView" goes, when not to `agentsViewUrl`: an address other devices can open,
   * such as the one `tailscale serve` gives it. Conversations are still sent to `agentsViewUrl`.
   */
  agentsViewLink: string;
  /** Why the last update of AgentsView failed; absent after a success. */
  agentsViewError?: string;
  /** The lead agent names each new conversation after its first message, in a few words (on unless turned off). */
  chatTitles: boolean;
  /**
   * Chats open in focus reading (重點閱讀): each finished reply folded to its answer's opening, the round's digest
   * after it (on unless turned off; `src/web/focus.ts`).
   */
  focusReading: boolean;
  /**
   * Default technical explanation depth across chats and projects (`plain` | `balanced` | `technical`).
   * May be overridden per project or per conversation (`src/shared/communication.ts`).
   */
  techDepth: TechDepth;
  /**
   * AI collaboration coaching mode (`src/shared/coaching.ts`): 4-stage behavioral milestones,
   * real-work workflow playbooks, Lead Brief Coach clarifications, just-in-time workflow nudges,
   * and plain-language safety reassurance. On by default (`RELAY_COACHING_MODE=off` disables).
   */
  coachingMode: boolean;
  /** Whether deterministic quiet-run & repeat-failure silence is enabled (`RELAY_QUIET_RUNS`, default on). */
  quietRuns: boolean;
  /**
   * Show illustrated cartoon character avatars dressed to match each member's current role, with a clickable
   * profile dialog on avatars and role names (on unless turned off in Settings → Members → Available members;
   * `src/shared/avatar.ts`, `src/web/avatars.ts`).
   */
  memberAvatars: boolean;
  /**
   * The team checks a new chat or automation starts with (Settings → Tool library), there to change or
   * remove; absent: none. Chats and automations made before keep their own.
   */
  checksDefault?: CheckList;
  /** User-connected custom ACP-compatible harnesses. */
  customAcp?: CustomAcpHarnessView[];
}

// --- Custom ACP harnesses (src/server/customAcpProbe.ts, src/server/customAcpStore.ts) ---------

/** How a custom ACP harness authenticates and picks models: its own setup, or Harness Relay's Model connections. */
export type CustomAcpAuthMode = 'own' | 'backend';

/** Severity of an automated compatibility / design check on a custom ACP harness. */
export type CustomAcpCheckSeverity = 'blocker' | 'warning';

export type CustomAcpCheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

export type CustomAcpCheckCategory = 'protocol' | 'lifecycle' | 'session' | 'safety' | 'design';

export type CustomAcpBlockerId = 'binary-found' | 'jsonrpc-stdio' | 'acp-initialize' | 'acp-session-new' | 'acp-no-host-fs-terminal';

export type CustomAcpWarningId =
  | 'safety-sandbox'
  | 'safety-permission-modes'
  | 'safety-own-credentials'
  | 'safety-host-callback-attempted'
  | 'design-no-session-resume'
  | 'design-no-model-selection'
  | 'design-no-mcp-http'
  | 'design-no-image-input'
  | 'design-unclean-exit';

export type CustomAcpCheckId = CustomAcpBlockerId | CustomAcpWarningId;

/** Overall outcome of automated ACP compatibility + design/safety checks. */
export type CustomAcpVerdict = 'pass' | 'warnings' | 'blocked';

/** Admission gate decision mirrored by `bend/custom_acp.bend`. */
export type CustomAcpAdmissionOutcome = 'admitted' | 'blocked_incompatible' | 'blocked_unverified' | 'blocked_unacknowledged_warnings';

export interface CustomAcpCheck {
  id: CustomAcpCheckId;
  category: CustomAcpCheckCategory;
  severity: CustomAcpCheckSeverity;
  status: CustomAcpCheckStatus;
  title: string;
  /** Concrete reason for failure or design/safety warning (empty on pass). */
  reason?: string;
  /** Actionable modification suggestion for the harness author / user. */
  suggestion?: string;
  /** Raw diagnostic snippet (e.g. exit code, stderr tail, RPC error) when helpful for debugging or reporting. */
  detail?: string;
}

export interface CustomAcpCapabilitiesSummary {
  protocolVersion?: number;
  agentName?: string;
  agentVersion?: string;
  sessionResume: boolean;
  loadSession: boolean;
  mcpHttp: boolean;
  imagePrompt: boolean;
  sandboxOk: boolean;
  modes: { id: string; name?: string }[];
  models: ModelOption[];
  efforts: string[];
  modelVia: 'set_model' | 'config_option' | 'none';
  modelConfigId?: string;
  effortConfigId?: string;
  defaultModel?: string;
  defaultEffort?: string;
}

export interface CustomAcpProbeReport {
  verdict: CustomAcpVerdict;
  checkedAt: number;
  /** Observed checks in deterministic order (blockers first, then safety/design warnings). */
  checks: CustomAcpCheck[];
  capabilities: CustomAcpCapabilitiesSummary;
  /** Non-secret diagnostic summary for one-click email reports. */
  diagnostics?: {
    platform: string;
    exitCode?: number | null;
    stdoutPollution?: boolean;
    stderrTail?: string;
  };
}

export interface CustomAcpProbeRequest {
  name?: string;
  bin: string;
  args?: string[];
  authMode?: CustomAcpAuthMode;
}

export interface CustomAcpProbeResponse {
  /** Short-lived server-issued token bound to `(bin, args, authMode)` so save never trusts client verdicts. */
  probeId: string;
  report: CustomAcpProbeReport;
}

export interface CustomAcpCreateRequest {
  id?: string;
  name: string;
  bin: string;
  args: string[];
  authMode: CustomAcpAuthMode;
  defaultModel?: string;
  defaultEffort?: string;
  probeId?: string;
  acknowledgeWarnings?: boolean;
}

export interface CustomAcpUpdateRequest {
  name?: string;
  bin?: string;
  args?: string[];
  authMode?: CustomAcpAuthMode;
  defaultModel?: string;
  defaultEffort?: string;
  probeId?: string;
  acknowledgeWarnings?: boolean;
  /** Pause or resume this custom ACP member without removing its configuration. */
  paused?: boolean;
}

export interface CustomAcpHarnessView {
  id: string;
  provider: CustomAcpProvider;
  name: string;
  bin: string;
  args: string[];
  authMode: CustomAcpAuthMode;
  defaultModel?: string;
  defaultEffort?: string;
  probe: CustomAcpProbeReport;
  warningsAcknowledged: boolean;
  /** Whether this custom ACP member is paused in Settings → Members. */
  paused?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** `PUT /api/settings`: only the fields given change. */
export interface SettingsUpdate {
  defaultCwd?: string;
  /** The default's other working directories; given with `defaultCwd` (absent then: none). */
  defaultExtraCwds?: string[];
  /** Create `defaultCwd` and `defaultExtraCwds` when they do not exist. */
  createCwd?: boolean;
  /**
   * The lead member. Its `native` (its own agent config): `null` clears it, absent keeps the one saved while the
   * lead stays on the same CLI (a config is one CLI's), so a client that does not know of it never erases it.
   */
  lead?: Omit<LeadAgentSettings, 'native'> & { native?: LeadNativeConfig | null };
  /** Optional per-decision-kind lead overrides (`null` clears a kind back to inheriting `lead`, P1 B3). */
  leadByKind?: Partial<Record<LeadRunKind, (Omit<LeadAgentSettings, 'native'> & { native?: LeadNativeConfig | null }) | null>>;
  /** Whether the lead agent names new conversations (`SettingsView.chatTitles`). */
  chatTitles?: boolean;
  /** Whether chats open in focus reading (`SettingsView.focusReading`). */
  focusReading?: boolean;
  /** Default technical explanation depth (`SettingsView.techDepth`). */
  techDepth?: TechDepth;
  /** Whether AI collaboration coaching mode is enabled (`SettingsView.coachingMode`). */
  coachingMode?: boolean;
  /** Whether deterministic quiet-run & repeat-failure silence is enabled (`SettingsView.quietRuns`). */
  quietRuns?: boolean;
  /** Whether member character avatars and clickable role profile modals are enabled (`SettingsView.memberAvatars`). */
  memberAvatars?: boolean;
  /** Empty = the CLIs use their usual homes again. */
  agentHome?: string;
  /** Empty = off. */
  agentsViewUrl?: string;
  /** Empty = the link opens `agentsViewUrl`. */
  agentsViewLink?: string;
  /** The team checks new chats and automations start with; `null` or a list without rules: none. */
  checksDefault?: CheckList | null;
}

/** Suggested folder for the CLIs' own homes. */
export const SUGGESTED_AGENT_HOME = '~/.relay-agents';
/** AgentsView's default address (`agentsview serve`). */
export const AGENTSVIEW_DEFAULT_URL = 'http://127.0.0.1:8080';

/**
 * `PUT /api/settings/providers/:provider`: what a CLI has once for all its accounts. Each account's
 * defaults and what its runs leave out go to its own route (`ProviderAccountUpdate`).
 */
export interface ProviderSettingsUpdate {
  bin?: string;
  /** The default account's key: string = set / replace, null = remove. */
  apiKey?: string | null;
  /** Ignored for a CLI not in `SANDBOX_TERMINAL_SUPPORT`. */
  sandboxTerminal?: boolean;
  /**
   * The whole list of variables passed on to this CLI's runs although they are another provider's keys
   * (`ProviderEnvView.pass`), replacing the current one; refused for an open agent.
   */
  passEnv?: string[];
  /** Pause or resume this member in Settings → Members without signing out or removing it. */
  paused?: boolean;
}

// --- Model backends: what the open agents run their models on --------------------------------

/**
 * The model APIs the open agents reach with an API key kept in Settings (Settings → Members → Model connections).
 * The Claude subscription and Grok's sign-in cannot be used by these CLIs.
 */
export const API_BACKENDS = ['openai', 'anthropic', 'xai'] as const;
export type ApiBackend = (typeof API_BACKENDS)[number];
export const API_BACKEND_LABEL: Record<ApiBackend, string> = { openai: 'OpenAI', anthropic: 'Anthropic', xai: 'xAI' };

export function isApiBackend(id: string): id is ApiBackend {
  return (API_BACKENDS as readonly string[]).includes(id);
}

/**
 * A custom endpoint's id: a lowercase slug that starts its models' ids (`homelab/<model>`), which
 * stays when the endpoint is renamed. Never one of API_BACKENDS.
 */
export const ENDPOINT_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

/** Most endpoints, models per endpoint, and characters of a model id, a name and a base URL. */
export const BACKEND_LIMITS = { maxEndpoints: 20, maxModels: 100, maxModelId: 200, maxName: 60, maxUrl: 500 };

/** One of API_BACKENDS as the UI sees it (its key masked). */
export interface ApiBackendView {
  id: ApiBackend;
  /** Masked API key; empty = not set up. */
  keyMasked: string;
  /** Where its key is (or would be) kept. */
  keyStorage: KeyStorage;
  /** A key may be stored, but the credential store could not be read at startup (locked, say). */
  keyUnreadable?: boolean;
}

/** The user's own OpenAI-compatible server (vLLM, Ollama, LM Studio, llama.cpp…). */
export interface ModelEndpointView {
  id: string;
  name: string;
  /** Its OpenAI-compatible base URL, such as `http://10.0.0.5:8000/v1`. */
  baseUrl: string;
  /** The model IDs the user selected from its catalog or entered in Settings. */
  models: string[];
  /** Masked API key; empty = none (many local servers take none). */
  keyMasked: string;
  keyStorage: KeyStorage;
  keyUnreadable?: boolean;
  /** Its models' context windows and output limits, by model id: only the models that have one. */
  limits?: Record<string, ModelLimits>;
}

export interface ModelBackendsView {
  apis: ApiBackendView[];
  endpoints: ModelEndpointView[];
  /**
   * The ids of endpoints deleted (and not added again): a Claude Code, Codex or Grok model `<id>/…`
   * fails instead of going to the CLI's own service, until the id is forgotten
   * (`DELETE /api/backends/deleted-endpoints/:id`).
   */
  deletedEndpoints: string[];
}

export const ENDPOINT_METADATA_UNAVAILABLE = 'endpoint-metadata-unavailable';

/** `PUT /api/backends/endpoints/:id`: the endpoint as it should be. */
export interface ModelEndpointUpdate {
  /** Verify model metadata before saving this endpoint. The Settings form requests this on every save. */
  verifyModels?: boolean;
  /** The user accepted a save when neither metadata route was available. Verification still runs. */
  allowMissingMetadata?: boolean;
  name: string;
  baseUrl: string;
  models: string[];
  /** string = set / replace, null = remove, absent = keep. */
  apiKey?: string | null;
  /**
   * The context windows and output limits the user set, by model id (models it lists only); the
   * server's own figures are kept apart (`ModelLimits.reported`). Absent: those set before are kept.
   */
  limits?: Record<string, TokenLimits>;
}

/**
 * An endpoint model's token limits: its context window (the most tokens one request may hold, its
 * answer's included) and the most tokens one answer may have (`docs/open-agents.md`, "Context windows").
 */
export interface TokenLimits {
  context?: number;
  output?: number;
}

/**
 * One endpoint model's limits as kept (`model_backends.model_limits`, JSON by model id): what the user
 * set in Settings (`context`, `output`), which wins, and what the server reported the last time the
 * endpoint was saved with a check of its models (`reported`: vLLM's `max_model_len`, llama.cpp's
 * `meta.n_ctx`).
 */
export interface ModelLimits extends TokenLimits {
  reported?: TokenLimits;
}

/** An open agent's model id, `<backend>/<model>`, taken apart. */
export interface BackendModel {
  /** One of API_BACKENDS, or an endpoint's id. */
  backend: string;
  /** The model's own name (it may hold `/` too: `homelab/Qwen/Qwen3-30B-A3B`). */
  model: string;
}

/**
 * Reads an open agent's model id: `openai/gpt-5.4-nano`, `anthropic/claude-haiku-5-5`, `xai/grok-4.3`,
 * `homelab/muse-glimmer-30b-nvfp4`. The backend is everything before the first `/`. Undefined when it
 * is not one (no `/`, nothing on either side, or a backend that is not a valid id).
 */
export function parseBackendModel(id: string): BackendModel | undefined {
  const text = id.trim();
  const at = text.indexOf('/');
  if (at <= 0 || at === text.length - 1) return undefined;
  const backend = text.slice(0, at);
  if (!isApiBackend(backend) && !ENDPOINT_ID_RE.test(backend)) return undefined;
  return { backend, model: text.slice(at + 1) };
}

// --- Local Ollama: one-click install/uninstall and quick-connect models ----------------------

/** The managed endpoint ID used in ModelBackendStore for local Ollama quick-connect models. */
export const OLLAMA_ENDPOINT_ID = 'ollama';

/** Memory fit assessment for connecting a local Ollama model on this machine. */
export type OllamaMemoryFit = 'fits' | 'tight' | 'insufficient' | 'unknown';

/** Curated local Ollama models offered for quick one-click connect, spanning memory tiers. */
export interface OllamaPresetModel {
  /** Ollama model tag (e.g. `qwen3:8b`). */
  id: string;
  /** Short display name. */
  name: string;
  /** Parameter count label (e.g. `8B`). */
  params: string;
  /** Approximate download / disk size in bytes. */
  diskBytes: number;
  /** Estimated minimum runtime memory (RAM/VRAM) required in bytes (weights + KV cache + overhead). */
  minMemoryBytes: number;
  /** Default context window in tokens when known. */
  contextWindow: number;
  /** Category for quick scanning (`light`, `balanced`, `coding`, `heavy`). */
  tier: 'light' | 'balanced' | 'coding' | 'heavy';
  /** True when the model accepts multimodal image inputs (suitable for Labs Proactive local VLM). */
  vision?: boolean;
}

const GIB = 1024 * 1024 * 1024;

export const OLLAMA_PRESET_MODELS: readonly OllamaPresetModel[] = [
  {
    id: 'qwen3:4b',
    name: 'Qwen 3 4B',
    params: '4B',
    diskBytes: Math.round(2.6 * GIB),
    minMemoryBytes: Math.round(4.0 * GIB),
    contextWindow: 32768,
    tier: 'light',
  },
  {
    id: 'qwen2.5vl:3b',
    name: 'Qwen 2.5 VL 3B (Vision)',
    params: '3B',
    diskBytes: Math.round(3.2 * GIB),
    minMemoryBytes: Math.round(4.6 * GIB),
    contextWindow: 32768,
    tier: 'light',
    vision: true,
  },
  {
    id: 'gemma4:e4b',
    name: 'Gemma 4 E4B',
    params: '4B',
    diskBytes: Math.round(5.0 * GIB),
    minMemoryBytes: Math.round(6.8 * GIB),
    contextWindow: 32768,
    tier: 'balanced',
    vision: true,
  },
  {
    id: 'qwen2.5vl:7b',
    name: 'Qwen 2.5 VL 7B (Vision)',
    params: '7B',
    diskBytes: Math.round(6.0 * GIB),
    minMemoryBytes: Math.round(8.2 * GIB),
    contextWindow: 32768,
    tier: 'balanced',
    vision: true,
  },
  {
    id: 'qwen2.5-coder:7b',
    name: 'Qwen 2.5 Coder 7B',
    params: '7B',
    diskBytes: Math.round(4.7 * GIB),
    minMemoryBytes: Math.round(6.5 * GIB),
    contextWindow: 32768,
    tier: 'coding',
  },
  {
    id: 'qwen3:8b',
    name: 'Qwen 3 8B',
    params: '8B',
    diskBytes: Math.round(5.2 * GIB),
    minMemoryBytes: Math.round(7.2 * GIB),
    contextWindow: 32768,
    tier: 'balanced',
  },
  {
    id: 'llama3.1:8b',
    name: 'Llama 3.1 8B',
    params: '8B',
    diskBytes: Math.round(4.9 * GIB),
    minMemoryBytes: Math.round(6.8 * GIB),
    contextWindow: 32768,
    tier: 'balanced',
  },
  {
    id: 'qwen2.5-coder:14b',
    name: 'Qwen 2.5 Coder 14B',
    params: '14B',
    diskBytes: Math.round(9.0 * GIB),
    minMemoryBytes: Math.round(12.0 * GIB),
    contextWindow: 32768,
    tier: 'coding',
  },
  {
    id: 'qwen3:14b',
    name: 'Qwen 3 14B',
    params: '14B',
    diskBytes: Math.round(9.3 * GIB),
    minMemoryBytes: Math.round(12.5 * GIB),
    contextWindow: 32768,
    tier: 'heavy',
  },
  {
    id: 'gemma4:26b',
    name: 'Gemma 4 26B',
    params: '26B',
    diskBytes: Math.round(17.0 * GIB),
    minMemoryBytes: Math.round(22.0 * GIB),
    contextWindow: 32768,
    tier: 'heavy',
    vision: true,
  },
  {
    id: 'qwen3:32b',
    name: 'Qwen 3 32B',
    params: '32B',
    diskBytes: Math.round(20.0 * GIB),
    minMemoryBytes: Math.round(26.0 * GIB),
    contextWindow: 32768,
    tier: 'heavy',
  },
];

/** Detected host memory and GPU VRAM budget for local Ollama models. */
export interface OllamaMemoryInfo {
  totalRamBytes: number;
  availableRamBytes: number;
  gpuVramTotalBytes?: number;
  gpuVramFreeBytes?: number;
  /** True on Apple Silicon unified-memory machines. */
  unifiedMemory: boolean;
  /** Memory currently held by evictable idle Ollama models (from `/api/ps`). */
  evictableOllamaBytes: number;
  /** Effective memory ceiling in bytes available for loading one local Ollama model. */
  effectiveBudgetBytes: number;
  /** Short hardware description, e.g. `Apple Silicon · 36 GB` or `NVIDIA GPU · 16 GB VRAM`. */
  label: string;
}

/** A model already downloaded in the local Ollama daemon (`/api/tags`). */
export interface OllamaLocalModel {
  name: string;
  sizeBytes: number;
  parameterSize?: string;
  quantization?: string;
  requiredMemoryBytes: number;
  fit: OllamaMemoryFit;
  connected: boolean;
}

/** A preset model enriched with local download, connection, and memory-fit state. */
export interface OllamaPresetView extends OllamaPresetModel {
  fit: OllamaMemoryFit;
  downloaded: boolean;
  connected: boolean;
}

/** A local Ollama model currently connected to Harness Relay's model backends. */
export interface OllamaConnectedModel {
  name: string;
  /** Warm-up latency in ms recorded during this server session, if warmed now. */
  warmupMs?: number;
  sizeBytes?: number;
  contextWindow?: number;
}

export type OllamaRuntimeSource = 'none' | 'managed' | 'system';

export type OllamaOpKind = 'idle' | 'installing' | 'preparing' | 'uninstalling';

export type OllamaPrepStage = 'checking-memory' | 'pulling' | 'verifying' | 'warming-up';

/** Current single-flight operation state of the local Ollama manager. */
export interface OllamaOpStatus {
  op: OllamaOpKind;
  stage?: OllamaPrepStage;
  /** Model being prepared when `op === 'preparing'`, or last prepared model on completion/error. */
  model?: string;
  /** Progress percentage 0..100 while installing or preparing. */
  progress?: number;
  /** Human-readable status line (localized per request or runtime detail). */
  message?: string;
  /** Set when the last install/prepare/uninstall failed. */
  error?: string;
  /** Warm-up latency in ms of the last successfully connected model. */
  warmupMs?: number;
}

/** Full status payload returned by `GET /api/backends/ollama` and mutating Ollama endpoints. */
export interface OllamaStatusView {
  runtime: {
    source: OllamaRuntimeSource;
    version?: string;
    running: boolean;
    url?: string;
    /** Whether Harness Relay's own private copy of Ollama is installed on disk (and can be removed here). */
    managedInstalled: boolean;
    /** Whether this OS/architecture supports one-click managed Ollama installation. */
    canInstall: boolean;
    /** Endpoint ID used in ModelBackendStore (`ollama`, or `ollama-local` if `ollama` points remotely). */
    endpointId: string;
  };
  memory: OllamaMemoryInfo;
  connectedModels: OllamaConnectedModel[];
  localModels: OllamaLocalModel[];
  presets: OllamaPresetView[];
  operation: OllamaOpStatus;
}

/**
 * The CLIs RLM mode's sub-model can be asked through (Settings → Advanced → Labs), as one of their accounts, with
 * their plan rather than a model connection's key: those whose runs Harness Relay can give no tool at all
 * (`RunOptions.toolless`), seen in the requests they send their model (Claude Code 2.1.330, Copilot
 * 1.0.112, Muse Code 1.4.23). Codex keeps `apply_patch` whatever its settings, Grok signed in may run the
 * agent that would remove its tools as its default one, and Antigravity and Cursor have no switch for
 * their tools (docs/architecture.md, "Code that calls the tools").
 */
export const SUB_MODEL_CLIS = ['claude', 'copilot', 'muse'] as const satisfies readonly Provider[];
export type SubModelCli = (typeof SUB_MODEL_CLIS)[number];
export const isSubModelCli = (p: string): p is SubModelCli => (SUB_MODEL_CLIS as readonly string[]).includes(p);

/** RLM's sub-model through a CLI: `cli:<provider>[:<account>][/<model>]`. */
export interface CliSubModel {
  provider: SubModelCli;
  /** One of its accounts besides the default one; empty: the default account. */
  account: string;
  /** The model, as the CLI names it; absent: the account's default model, else the CLI's own. */
  model?: string;
}

const CLI_SUB_MODEL_RE = /^cli:([a-z]+)(?::([a-z0-9]{1,32}))?(?:\/(.+))?$/;

/**
 * Reads RLM's sub-model through a CLI: `cli:claude/haiku`, `cli:copilot:work`, `cli:muse/muse-spark-1.3`.
 * Undefined when it is not one (a model connection's `<backend>/<model>` among them: an endpoint's id
 * has no `:`), or its CLI is not one of `SUB_MODEL_CLIS`.
 */
export function parseCliSubModel(id: string): CliSubModel | undefined {
  const m = CLI_SUB_MODEL_RE.exec(id.trim());
  if (!m || !isSubModelCli(m[1]!)) return undefined;
  const model = m[3]?.trim();
  return { provider: m[1], account: m[2] ?? '', ...(model ? { model } : {}) };
}

/** RLM's sub-model through a CLI as Settings keeps it (`parseCliSubModel()` reads it back). */
export function cliSubModelId(m: CliSubModel): string {
  return `cli:${m.provider}${m.account ? `:${m.account}` : ''}${m.model?.trim() ? `/${m.model.trim()}` : ''}`;
}

/**
 * Settings → Advanced → Labs: an experimental way for agents to use Harness Relay's own tools, one at a time
 * (`runCode.ts`). `code`: `run_code`, code that calls the tools; `rlm`: the same with a `state` kept for
 * the turn and `llm_query()` to a sub-model (`rlmModel`: `<backend>/<model>` on a model connection, or
 * `cli:<provider>[:<account>][/<model>]` through a CLI, `parseCliSubModel()`).
 */
export const LAB_MODES = ['off', 'code', 'rlm'] as const;
export type LabMode = (typeof LAB_MODES)[number];

/**
 * Settings → Advanced → Labs → Decision model: an optional non-autoregressive System 1 decision
 * model (Laya / TypeSafe SystemOne `POST /v1/systemone`) that handles high-confidence routing and
 * triage decisions in ~30–40ms and silently escalates to the lead agent whenever uncertain.
 */
export const DECISION_BACKENDS = ['off', 'systemone'] as const;
export type DecisionBackend = (typeof DECISION_BACKENDS)[number];

export const DECISION_GATES = [
  'firstQuestion',
  'keepTeam',
  'approval',
  'grouping',
  'leadReview',
  'passGate',
  'proactiveTriage',
  'proactiveIntervene',
] as const;
export type DecisionGate = (typeof DECISION_GATES)[number];

export const DEFAULT_DECISION_CONFIDENCE = 0.85;

/**
 * Curated open-source System 1 decision models (Apache 2.0) served locally via `ollaya`
 * (`POST /v1/systemone`, zero Python required). Users can pick one from Labs and click
 * "One-click setup & connect", or choose `custom` for any self-hosted/remote SystemOne server.
 */
export const DECISION_MODEL_PRESETS = [
  {
    id: 'laya-multilingual',
    name: 'Laya Multilingual (mmBERT-base, 322M)',
    repo: 'laya:multilingual',
    hfUrl: 'https://huggingface.co/convaiinnovations/laya-multilingual',
    params: '322M · CPU / GPU',
    languages: '100+ languages (incl. zh-TW / EN)',
    recommended: true,
  },
  {
    id: 'laya-auto',
    name: 'Laya Auto Router (EN + Multilingual)',
    repo: 'laya',
    hfUrl: 'https://huggingface.co/convaiinnovations/laya',
    params: '322M–421M · CPU / GPU',
    languages: 'Auto script router (EN + 100+ languages)',
    recommended: false,
  },
  {
    id: 'laya-en',
    name: 'Laya English (ModernBERT-large, 421M)',
    repo: 'laya:en',
    hfUrl: 'https://huggingface.co/convaiinnovations/laya',
    params: '421M · CPU / GPU',
    languages: 'English',
    recommended: false,
  },
  {
    id: 'winnow-e4b',
    name: 'Winnow E4B (4B, highest accuracy · GPU)',
    repo: 'winnow:e4b',
    hfUrl: 'https://ollaya.dev/search',
    params: '4B · GPU recommended (Metal / Vulkan / CUDA)',
    languages: 'Multilingual · highest accuracy',
    recommended: false,
  },
  {
    id: 'von',
    name: 'Von (ModernBERT, 395M · ultra-fast)',
    repo: 'von',
    hfUrl: 'https://ollaya.dev/search',
    params: '395M · CPU / GPU',
    languages: 'English · sub-15ms',
    recommended: false,
  },
] as const;

export type DecisionPresetId = (typeof DECISION_MODEL_PRESETS)[number]['id'];

export interface DecisionHardwareInfo {
  hasGpu: boolean;
  gpuLabel: string;
  recommendedPresetId: DecisionPresetId;
}

export interface InstalledDecisionModel {
  name: string;
  size: string;
}

export interface DecisionSetupStatus {
  status: 'idle' | 'installing' | 'starting' | 'ready' | 'error';
  presetId?: DecisionPresetId;
  url?: string;
  model?: string;
  /** Overall installation & startup progress percentage (0–100). */
  progress?: number;
  message?: string;
  error?: string;
  hardware?: DecisionHardwareInfo;
  /** Whether Harness Relay's managed `ollaya` runtime binary is installed on disk. */
  runtimeInstalled?: boolean;
  /** Models currently downloaded in Harness Relay's managed `ollaya` store. */
  installedModels?: InstalledDecisionModel[];
}

export interface DecisionModelSettings {
  backend: DecisionBackend;
  /** Selected open-source preset id, or `'custom'` for a manually configured endpoint. */
  presetId?: DecisionPresetId | 'custom';
  /** Base URL of the Laya / SystemOne server (e.g. `http://127.0.0.1:8178`). */
  url?: string;
  /** Optional model name / Hugging Face repo sent in the `/v1/systemone` payload. */
  systemoneModel?: string;
  /** Optional Bearer token (write-only on update: omit to keep on same origin, `""` to clear). */
  apiKey?: string;
  /** Confidence threshold in [0.5, 0.99] (default 0.85); below this or on abstain, escalate. */
  minConfidence?: number;
  /** Which decision gates are enabled (unspecified gates default to true when backend is not `off`). */
  gates?: Partial<Record<DecisionGate, boolean>>;
}

export interface DecisionModelView extends Omit<DecisionModelSettings, 'apiKey'> {
  /** Masked API key when one is saved for `systemone`, never the key itself. */
  apiKeyMasked?: string;
}

// --- Labs → Proactive assistant (`src/server/proactive.ts`, `desktop/src/proactiveCapture.ts`) ---

export const PROACTIVE_MODES = ['off', 'ambient'] as const;
export type ProactiveMode = (typeof PROACTIVE_MODES)[number];

export const PROACTIVE_DELIVERIES = ['inbox', 'nudge', 'toast'] as const;
export type ProactiveDelivery = (typeof PROACTIVE_DELIVERIES)[number];

export const PROACTIVE_DIMENSIONS = ['execution', 'judgment', 'learning', 'attention', 'motivation'] as const;
export type ProactiveDimension = (typeof PROACTIVE_DIMENSIONS)[number];

export const PROACTIVE_INTENTS = ['research', 'code_debug', 'code_edit', 'draft_doc', 'browser_task', 'data_analysis'] as const;
export type ProactiveIntent = (typeof PROACTIVE_INTENTS)[number];

export type ProactiveItemKind = 'content' | 'delegate';
export type ProactiveItemState = 'waiting' | 'copied' | 'delegated' | 'dismissed' | 'expired';
export type ProactiveTriggerKind = 'hotkey' | 'ambient_delegation' | 'ambient_struggle' | 'ambient_mistake';
export type ProactiveFeedbackType =
  | 'copy'
  | 'delegate'
  | 'dismiss'
  | 'quick_dismiss'
  | 'thumbs_down'
  | 'hovered_only'
  | 'expired_ignored'
  | 'explored_continued'
  | 'explored_abandoned'
  | 'self_asked_similar';

export type ProactivePauseReason = 'user' | 'idle' | 'display_sleep' | 'meeting' | 'permission_denied' | 'no_desktop' | 'wayland';

export interface ProactiveSettings {
  mode: ProactiveMode;
  /** Observer VLM: `<backend>/<model>` on a Model Connection (never `cli:*`). */
  observerModel?: string;
  /** Optional text-only Judge / Suggestion model (`<backend>/<model>` or `cli:...`); defaults to `observerModel`. */
  judgeModel?: string;
  /** Delivery tier: `inbox` (silent Inbox only, default), `nudge` (+ OS notification), `toast` (+ floating Electron card). */
  delivery: ProactiveDelivery;
  /** Ambient observation cadence in seconds (default 45, range 15–300). */
  intervalSec: number;
  /** System idle timeout in seconds before pausing capture (default 300, range 60–1800). */
  idleTimeoutSec: number;
  /** Minimum cooldown between active pushes in seconds (default 180, range 60–1800). */
  cooldownSec: number;
  /** Global shortcut for explicit visual ask (default `CommandOrControl+Shift+Space`). */
  hotkey: string;
  /** Extra case-insensitive app/window title substrings to exclude from capture. */
  excludedApps: string[];
  /** Explicit user opt-in required before sending screenshots to a non-loopback model endpoint. */
  allowCloudVision: boolean;
  /** Use Labs SystemOne decision model as Tier 1 pre-filter when configured (default true). */
  useDecisionModel: boolean;
  /** Double ambient capture interval when running on battery power (default true). */
  batterySaver: boolean;
}

export type ProactiveCaptureHost = 'desktop' | 'native' | 'none';

export interface ProactiveRuntimeStatus {
  state: 'off' | 'active' | 'paused' | 'idle' | 'sleeping' | 'meeting_paused' | 'unavailable';
  pauseReason?: ProactivePauseReason;
  /** Where screen capture runs: Electron desktop host, standalone OS-native capture, or unavailable. */
  captureHost?: ProactiveCaptureHost;
  lastObservedAt?: number;
  lastSuggestedAt?: number;
  framesSkippedDiff: number;
  framesObserved: number;
  vlmCallsToday: number;
  isLocalModel: boolean;
  calibrationBuckets: number;
  unavailable?: string;
}

export interface ProactiveRoutePreview {
  strategy: 'single' | 'auto-team';
  provider?: Provider;
  account?: string;
  model?: string;
  cwd?: string;
  permission: 'read-only' | 'worktree-ask';
  matchedTools?: string[];
  reason: string;
}

export interface ProactiveItem {
  id: string;
  createdAt: number;
  expiresAt: number;
  trigger: ProactiveTriggerKind;
  kind: ProactiveItemKind;
  title: string;
  dimensions: ProactiveDimension[];
  evidence: string;
  appCategory: string;
  body?: string;
  prompt?: string;
  route?: ProactiveRoutePreview;
  deliveryLevel: 1 | 2 | 3;
  state: ProactiveItemState;
  conversationId?: string;
  readAt?: number;
  answeredAt?: number;
}

/** Compact toast payload kept strictly under 3 KB for atomic WSL2 PIPE_BUF writes. */
export interface ProactiveToastPayload {
  id: string;
  kind: ProactiveItemKind;
  title: string;
  evidence: string;
  preview?: string;
  /** Full copyable text when it fits within `PROACTIVE_LIMITS.toastMaxBytes`; omitted if too large. */
  copyText?: string;
  routeSummary?: string;
  delivery: ProactiveDelivery;
}

export interface ProactiveCalibrationBucket {
  bucketKey: string;
  sampleCount: number;
  emaScore: number;
  contextWeight: number;
  updatedAt: number;
}

export interface LabSettings {
  mode: LabMode;
  /** With `rlm`: the sub-model, as `<backend>/<model>` or `cli:<provider>[:<account>][/<model>]`. */
  rlmModel?: string;
  /** Optional Labs decision model settings. */
  decision?: DecisionModelSettings;
  /** Optional Labs proactive assistant settings (off by default). */
  proactive?: ProactiveSettings;
}

// --- Background jobs ------------------------------------------------------------------------

/** Where a background job stands: running, or how it ended. */
export const JOB_STATUSES = ['running', 'succeeded', 'failed', 'timed-out', 'stopped', 'error'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * What became of the team once a job ended: woken (`woke`); its message waiting in the queue for the
 * team to be free (`queued`); not woken, as the agent asked (`off`), after `ServerLimits.jobWakesInARow`
 * wakes without the user (`limit`), or because the chat could not take it (`none`: stopping, deleted).
 */
export type JobWake = 'woke' | 'queued' | 'off' | 'limit' | 'none';

/** One value of a job's `metrics.json`: a number, a short text or a yes/no. */
export type JobMetric = number | string | boolean;

/**
 * Background jobs' limits the environment does not set (those it sets are `ServerLimits`' `jobsPerChat`,
 * `jobsRunning`, `jobMaxHours` and `jobWakesInARow`).
 */
export const JOB_LIMITS = {
  /** A job's time limit, in minutes, when the agent names none (never above `jobMaxHours`, an hour at least). */
  timeoutMin: 60,
  nameChars: 80,
  commandChars: 4000,
  /** How much of a job's output its log file keeps (the rest is dropped, and the log says so). */
  logBytes: 10 * 1024 * 1024,
  /** The end of its output on its card, and in the message that wakes the team. */
  tailChars: 4000,
  eventTailChars: 6000,
  /** The most `job_output` gives at once. */
  readChars: 20_000,
  /** Its `metrics.json`: the most bytes read, keys kept, and characters of a text value. */
  metricsBytes: 16 * 1024,
  metricsKeys: 50,
  metricChars: 200,
  /** How often a running job's card is brought up to date. */
  cardEveryMs: 3000,
};
/** `GET /api/labs`: the mode on now, and where it comes from. */
export interface LabsView extends Omit<LabSettings, 'decision'> {
  decision?: DecisionModelView;
  /** Live status of Labs Proactive assistant (independent of CodeAct/RLM `unavailable`). */
  proactiveStatus?: ProactiveRuntimeStatus;
  /** Saved in Settings; the environment's (`RELAY_RUN_CODE`, `RELAY_RLM`) until changed there; or neither (off). */
  source: 'saved' | 'env' | 'default';
  /** Why the modes cannot run on this computer (no sandbox for the code), in the request's language; undefined when they can. */
  unavailable?: string;
}

/**
 * Settings → Tools → Tool library → Background jobs (`GET`/`PUT /api/jobs/settings`): whether members of a
 * chat that may edit files can start a long command that goes on after their turn, and are woken when it ends.
 */
export interface JobsSettingsView {
  on: boolean;
  /** Saved in Settings; off by the environment (`RELAY_BACKGROUND_JOBS=off`) until changed there; or on by default. */
  source: 'saved' | 'env' | 'default';
  /** Why background jobs cannot run on this computer (native Windows), in the request's language; undefined when they can. */
  unavailable?: string;
}

/**
 * Settings → Tools → Tool library → Interactive replies (`GET`/`PUT /api/generative-ui/settings`):
 * whether agents may return interactive native UI cards (`relay-ui`) and sandboxed canvases (`relay-html`).
 * On by default unless turned off there or by `RELAY_GENERATIVE_UI=off`.
 */
export interface GenerativeUiSettingsView {
  on: boolean;
  source: 'saved' | 'env' | 'default';
}

/** Tool-output compaction level for the loopback LLM cost-optimization proxy. */
export type CostProxyLevel = 'off' | 'light' | 'medium' | 'heavy';

/** Default minimum indexable file count before `workspace_index` is attached to a turn. */
export const DEFAULT_WORKSPACE_INDEX_MIN_FILES = 10;
/** Default maximum single file size in KB indexed by `workspace_index` (2048 KB = 2 MB). */
export const DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB = 2048;
/** Default maximum number of files tracked in a single `workspace_index` database. */
export const DEFAULT_WORKSPACE_INDEX_MAX_FILES = 10_000;
/** Default row cap for a `workspace_index` SQL query when the agent omits `max_rows`. */
export const DEFAULT_WORKSPACE_INDEX_MAX_ROWS = 100;
/** Default serialized character cap for a single `workspace_index` SQL query response. */
export const DEFAULT_WORKSPACE_INDEX_MAX_CHARS = 16_000;
/** Default maximum HTTP request payload size (MB) accepted by the loopback LLM compaction proxy. */
export const DEFAULT_COST_PROXY_MAX_BODY_MB = 32;

/**
 * Settings → Tools → Tool library → Token cost optimization (`GET`/`PUT /api/cost-optimization/settings`):
 * - `costProxy`: loopback HTTP proxy applying zero-cache-invalidation tool-output compaction (cross-tool pointers,
 *   test log trimming, grep grouping, JSON compaction) across custom endpoints, open agents' API backends, and
 *   supported first-party CLIs (Claude Code, Codex OpenAI API-key, Grok). On by default (`'medium'`), unless turned
 *   off there or by `RELAY_COST_PROXY=off`.
 * - `workspaceIndex`: read-only SQLite `workspace_index` MCP gateway tool attached when the workspace has at least
 *   `workspaceIndexMinFiles` indexable files (default 10), indexing files up to `workspaceIndexMaxFileKb` KB
 *   (default 2048) and up to `workspaceIndexMaxFiles` files (default 10,000). On by default unless turned off there
 *   or by `RELAY_WORKSPACE_INDEX=off`.
 */
export interface CostOptimizationSettingsView {
  costProxy: CostProxyLevel;
  costProxySource: 'saved' | 'env' | 'default';
  workspaceIndex: boolean;
  workspaceIndexSource: 'saved' | 'env' | 'default';
  workspaceIndexMinFiles: number;
  workspaceIndexMaxFileKb: number;
  workspaceIndexMaxFiles: number;
}

export interface CostOptimizationUpdate {
  costProxy?: CostProxyLevel;
  workspaceIndex?: boolean;
  workspaceIndexMinFiles?: number;
  workspaceIndexMaxFileKb?: number;
  workspaceIndexMaxFiles?: number;
}

/** `<backend>/<model>`. */
export const backendModelId = (backend: string, model: string): string => `${backend}/${model}`;

export type LoginState = 'running' | 'success' | 'failed' | 'cancelled';

/** A CLI's own sign-in as it runs (`CliLogin`): what it printed, and the links and codes in it. */
export interface CliLoginView {
  id: string;
  state: LoginState;
  startedAt: number;
  output: string;
  urls: string[];
  codes: string[];
  /** The CLI is waiting for something to be pasted on stdin (e.g. Claude's auth code). */
  wantsInput: boolean;
  exitCode?: number | null;
}

/** An account's sign-in in Settings. */
export interface LoginSessionView extends CliLoginView {
  provider: Provider;
  /** The account signing in; empty = the default account. */
  account: string;
  method: string;
}

export interface LoginMethod {
  id: string;
  label: string;
  description: string;
}

// --- Voice input (local whisper.cpp or cloud OpenAI-compatible transcription API) ---

/** Whether speech is transcribed locally with whisper.cpp or sent to a cloud model connection. */
export const VOICE_MODES = ['local', 'cloud'] as const;
export type VoiceEngineMode = (typeof VOICE_MODES)[number];

/** Which OpenAI-compatible HTTP endpoint cloud speech transcription calls. */
export const VOICE_CLOUD_APIS = ['auto', 'transcriptions', 'chat-audio'] as const;
export type VoiceCloudApi = (typeof VOICE_CLOUD_APIS)[number];

/** OpenAI cloud transcription models shown as quick picks when using the OpenAI connection. */
export const VOICE_OPENAI_MODELS = ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'] as const;

/** Speech-recognition models currently offered to users (multilingual and English ggml models of whisper.cpp). */
export const VOICE_MODELS = ['small', 'large-v3-turbo-q5_0', 'distil-large-v3.5'] as const;
export type ActiveVoiceModelId = (typeof VOICE_MODELS)[number];

/**
 * Previously offered models kept for users who already downloaded them: they stay usable and
 * removable while present on disk, and stay hidden once removed.
 */
export const LEGACY_VOICE_MODELS = ['base', 'large-v3-turbo', 'large-v3-q5_0'] as const;
export type LegacyVoiceModelId = (typeof LEGACY_VOICE_MODELS)[number];

/** Every known voice model ID (active and legacy). */
export const ALL_VOICE_MODELS = [...VOICE_MODELS, ...LEGACY_VOICE_MODELS] as const;
export type VoiceModelId = (typeof ALL_VOICE_MODELS)[number];

export function isLegacyVoiceModel(id: VoiceModelId): id is LegacyVoiceModelId {
  return (LEGACY_VOICE_MODELS as readonly string[]).includes(id);
}

/** `follow`: the UI language (zh-TW → Chinese written in Traditional characters, en → English). */
export const VOICE_LANGUAGES = ['auto', 'follow', 'zh', 'en'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

/** The longest recording that is transcribed, in seconds. */
export const VOICE_MAX_SECONDS = 120;

export interface VoiceCloudBackend {
  /** `'openai'` or a custom OpenAI-compatible endpoint id from Settings → Members → Model connections. */
  id: string;
  label: string;
  kind: 'openai' | 'endpoint';
  /** True when ready to call (OpenAI key is set, or endpoint exists). */
  configured: boolean;
  /** Base URL of a custom OpenAI-compatible endpoint. */
  baseUrl?: string;
  /** Suggested transcription model ids for quick selection. */
  models: string[];
}

export interface VoiceCloudStatus {
  /** Selected model connection id (`'openai'` or a custom endpoint id). */
  backend: string;
  /** Selected transcription model id (e.g. `'gpt-4o-mini-transcribe'`, `'whisper-large-v3-turbo'`, `'gemini-2.5-flash'`). */
  model: string;
  /** Selected API format (`'auto'`, `'transcriptions'`, or `'chat-audio'`). */
  api: VoiceCloudApi;
  /** Effective API format used for requests after resolving `'auto'`. */
  resolvedApi: Exclude<VoiceCloudApi, 'auto'>;
  /** Available connections from Settings → Members → Model connections (`openai` + custom endpoints). */
  backends: VoiceCloudBackend[];
  /** True when the selected connection is configured and a model name is set. */
  ready: boolean;
  /** Display label of the active cloud destination (e.g. `'OpenAI'`, `'Groq'`, `'Gemini'`). */
  label?: string;
  /** Why cloud transcription cannot run yet (e.g. missing API key, deleted endpoint, missing model). */
  problem?: string;
}

export interface VoiceModelInfo {
  id: VoiceModelId;
  /** Download size in bytes. */
  size: number;
  downloaded: boolean;
  /** The model suggested for this computer. */
  recommended: boolean;
  /** Hugging Face model page URL for reference. */
  url: string;
  /** Only transcribes English (language setting is overridden to English). */
  englishOnly?: boolean;
  /** Previously offered model shown only because it is already downloaded on disk. */
  legacy?: boolean;
}

/**
 * Where the whisper.cpp engine came from: the path set in Settings, downloaded by Harness Relay,
 * installed with Homebrew, or found on PATH.
 */
export type VoiceEngineSource = 'custom' | 'relay' | 'homebrew' | 'path';

export interface VoiceEngineInfo {
  installed: boolean;
  /** `whisper-server` that runs the model. */
  path?: string;
  source?: VoiceEngineSource;
  version?: string;
  /** How Harness Relay installs the engine on this platform; `none` when it cannot. */
  installer: 'homebrew' | 'download' | 'none';
  /** Why the engine cannot be installed automatically (when `installer` is `none`). */
  installerNote?: string;
  /** Why the engine set in Settings cannot be used (its path does not exist). */
  problem?: string;
  /** Bytes downloaded to install the engine (when `installer` is `'download'`). */
  downloadSize?: number;
  /** Metal (GPU) on Apple silicon; CPU for CPU-only prebuilt engines. */
  accel: 'metal' | 'cpu' | 'unknown';
}

export type VoiceJobStep = 'engine' | 'model' | 'check';

/** A background install: the engine (when missing), then the model, then a check that it runs. */
export interface VoiceJobView {
  id: string;
  model: VoiceModelId;
  state: LoginState;
  steps: VoiceJobStep[];
  step: VoiceJobStep;
  /** Bytes of the current download so far, its size, and the recent speed. */
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  startedAt: number;
  finishedAt?: number;
  /** Output of the installer (Homebrew, tar). */
  log: string;
  error?: string;
}

export type DiarizationJobStep = 'engine' | 'segmentation' | 'embedding' | 'check';

export interface DiarizationJobView {
  id: string;
  state: LoginState;
  steps: DiarizationJobStep[];
  step: DiarizationJobStep;
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  startedAt: number;
  finishedAt?: number;
  log: string;
  error?: string;
}

export interface DiarizationStatus {
  /** Installed and enabled for meeting `them` audio. */
  ready: boolean;
  /** User toggle in Voice settings. */
  enabled: boolean;
  /** Engine + segmentation model + embedding model are all present on disk. */
  installed: boolean;
  /** Whether a prebuilt sherpa-onnx archive exists for this platform/arch. */
  supported: boolean;
  /** Total download size in bytes when not yet installed. */
  downloadSize?: number;
  dir: string;
  job?: DiarizationJobView;
  /** Its files come with this installation (`RELAY_VOICE_PROVIDED`): used as they are, never installed or removed here. */
  provided?: true;
}

export interface VoiceStatus {
  /** Ready to transcribe using the currently selected mode (`local` or `cloud`). */
  ready: boolean;
  /** Active transcription mode. */
  mode: VoiceEngineMode;
  /** Cloud transcription configuration and readiness. */
  cloud: VoiceCloudStatus;
  engine: VoiceEngineInfo;
  models: VoiceModelInfo[];
  /** The selected local model. */
  model: VoiceModelId;
  language: VoiceLanguage;
  /** `whisper-server` path set in Settings ('' = find it automatically). */
  bin: string;
  /** Where models (and the engine Harness Relay downloads) are kept. */
  dir: string;
  /**
   * The engine and models in `dir` come with this installation (`RELAY_VOICE_PROVIDED`, the Docker offline
   * image's): used as they are; nothing is downloaded, removed or uninstalled there.
   */
  provided?: true;
  platform: string;
  /** The current or last install. */
  job?: VoiceJobView;
  /** The engine process: started on first use, stopped after a while without use. */
  server: 'stopped' | 'starting' | 'running';
  /** Optional local multi-speaker diarization (sherpa-onnx) for meeting notes. */
  diarization?: DiarizationStatus;
}

export interface VoiceSettingsUpdate {
  mode?: VoiceEngineMode;
  cloudBackend?: string;
  cloudModel?: string;
  cloudApi?: VoiceCloudApi;
  model?: VoiceModelId;
  language?: VoiceLanguage;
  bin?: string;
  diarization?: boolean;
}

// --- Voice output (text-to-speech & spoken round briefings) -----------------------------------

export const TTS_MODES = ['browser', 'local', 'cloud'] as const;
export type TtsEngineMode = (typeof TTS_MODES)[number];

export const TTS_SPEECH_DEPTHS = ['focus', 'full'] as const;
export type TtsSpeechDepth = (typeof TTS_SPEECH_DEPTHS)[number];

export const TTS_OPENAI_MODELS = ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'] as const;

export const TTS_OPENAI_VOICES = ['nova', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'sage', 'shimmer', 'verse'] as const;

export const TTS_LOCAL_MODELS = ['kokoro-v1.1', 'kokoro-int8-v1.1'] as const;
export type TtsLocalModelId = (typeof TTS_LOCAL_MODELS)[number];

export const TTS_GPU_MODELS = ['qwen3-base-0.6b'] as const;
export type TtsGpuModelId = (typeof TTS_GPU_MODELS)[number];

export const TTS_LOCAL_BACKENDS = ['auto', 'sherpa-cpu', 'qwen-cuda', 'mlx-metal'] as const;
export type TtsLocalBackendPref = (typeof TTS_LOCAL_BACKENDS)[number];
export type TtsLocalBackendId = Exclude<TtsLocalBackendPref, 'auto'>;

export type TtsGpuKind = 'metal' | 'cuda' | 'rocm' | 'none';
export type TtsCudaWheelTag = 'cu130' | 'cu128' | 'cu126' | 'cu124' | 'cu121';
export type TtsCudaMemorySource = 'discrete-vram' | 'unified-ram' | 'unknown';
export type TtsMemoryFit = OllamaMemoryFit;

export interface TtsHardwareInfo {
  platform: string;
  gpu: TtsGpuKind;
  gpuLabel: string;
  cudaMajor?: 12 | 13;
  cudaWheelTag?: TtsCudaWheelTag;
  /** True when the active GPU shares unified system memory (Apple Silicon Metal or Linux ARM64 NVIDIA unified-memory SoCs like GB10/Jetson). */
  unifiedMemory?: boolean;
  /** Total GPU VRAM (CUDA) or unified memory (Apple Silicon / ARM64 unified CUDA) in bytes, when available. */
  gpuMemoryTotalBytes?: number;
  /** Effective available GPU VRAM (CUDA) or unified GPU memory budget in bytes. */
  gpuMemoryAvailableBytes?: number;
  /** Effective available host RAM budget in bytes (for CPU models). */
  ramAvailableBytes?: number;
  recommendedBackend: TtsLocalBackendId;
}

export interface TtsLocalBackendInfo {
  id: TtsLocalBackendId;
  installed: boolean;
  supported: boolean;
  recommended: boolean;
  downloadSize?: number;
  /** Estimated runtime GPU/RAM memory needed by this backend's model in bytes. */
  requiredMemoryBytes?: number;
  /** Effective GPU/RAM memory budget relevant to this backend in bytes. */
  availableMemoryBytes?: number;
  /** Memory fit assessment matching Ollama's `fits | tight | insufficient | unknown` scale. */
  fit?: TtsMemoryFit;
  problem?: string;
}

/** Maximum characters accepted per single server-side TTS synthesis request. */
export const TTS_MAX_CHARS = 2000;

/** Supported playback speed multipliers. */
export const TTS_RATES = [0.85, 1, 1.25, 1.5, 1.75, 2] as const;

export interface TtsSettings {
  mode: TtsEngineMode;
  speechDepth: TtsSpeechDepth;
  autoRead: boolean;
  /** Speak member replies sentence by sentence while streaming (works with both `focus` and `full` depths). */
  streamRead: boolean;
  rate: number;
  distinctVoices: boolean;
  speakerCue: boolean;
  cloudBackend: string;
  cloudModel: string;
  cloudVoice: string;
  localModel: TtsLocalModelId;
  localGpuModel: TtsGpuModelId;
  localBackend: TtsLocalBackendPref;
  localBin: string;
  /** Transcript paired with a custom reference WAV clip for Qwen3-TTS Base voice cloning (`''` = built-in TW voice). */
  localRefVoiceText: string;
  /** `''` = auto-pick first configured model connection; `'none'` = rule-based digest only; else `<backend>/<model>`. */
  briefingModel: string;
}

export interface TtsCloudBackend {
  id: string;
  label: string;
  kind: 'openai' | 'endpoint';
  configured: boolean;
  baseUrl?: string;
  models: string[];
}

export interface TtsCloudStatus {
  backend: string;
  model: string;
  voice: string;
  backends: TtsCloudBackend[];
  ready: boolean;
  label?: string;
  problem?: string;
}

export interface TtsLocalModelInfo {
  id: TtsLocalModelId;
  size: number;
  downloaded: boolean;
  recommended: boolean;
  url: string;
  /** Estimated runtime RAM needed in bytes. */
  requiredMemoryBytes?: number;
  /** Memory fit assessment against host RAM budget. */
  fit?: TtsMemoryFit;
}

export interface TtsGpuModelInfo {
  id: TtsGpuModelId;
  size: number;
  downloaded: boolean;
  recommended: boolean;
  url: string;
  requiredMemoryBytes: number;
  fit: TtsMemoryFit;
  /** True for zero-shot reference-audio voice-cloning models (`qwen3-base-0.6b`). */
  voiceClone?: true;
}

export interface TtsRefVoiceInfo {
  source: 'builtin-tw' | 'custom';
  text: string;
  hasCustomAudio: boolean;
  customBytes?: number;
}

export interface TtsLocalEngineInfo {
  installed: boolean;
  path?: string;
  source?: VoiceEngineSource;
  version?: string;
  supported: boolean;
  downloadSize?: number;
  problem?: string;
}

export type TtsJobStep = 'engine' | 'model' | 'check';

export interface TtsJobView {
  id: string;
  model: TtsLocalModelId;
  gpuModel?: TtsGpuModelId;
  backend: TtsLocalBackendId;
  state: LoginState;
  steps: TtsJobStep[];
  step: TtsJobStep;
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  startedAt: number;
  finishedAt?: number;
  log: string;
  error?: string;
}

export interface TtsBriefingModelOption {
  id: string;
  label: string;
}

export interface TtsBriefingStatus {
  model: string;
  resolvedModel?: string;
  resolvedLabel?: string;
  available: TtsBriefingModelOption[];
  ready: boolean;
}

export type TtsWarmupState = 'idle' | 'warming' | 'ready' | 'failed';

export interface TtsWarmupStatus {
  state: TtsWarmupState;
  model?: TtsLocalModelId;
  gpuModel?: TtsGpuModelId;
  backend?: TtsLocalBackendId;
  ms?: number;
  error?: string;
}

export interface TtsStatus {
  ready: boolean;
  mode: TtsEngineMode;
  speechDepth: TtsSpeechDepth;
  autoRead: boolean;
  streamRead: boolean;
  rate: number;
  distinctVoices: boolean;
  speakerCue: boolean;
  cloud: TtsCloudStatus;
  local: {
    ready: boolean;
    backend: TtsLocalBackendPref;
    activeBackend: TtsLocalBackendId;
    hardware: TtsHardwareInfo;
    backends: TtsLocalBackendInfo[];
    engine: TtsLocalEngineInfo;
    models: TtsLocalModelInfo[];
    model: TtsLocalModelId;
    gpuModels: TtsGpuModelInfo[];
    gpuModel: TtsGpuModelId;
    refVoice: TtsRefVoiceInfo;
    bin: string;
    dir: string;
    provided?: true;
    job?: TtsJobView;
    warmup: TtsWarmupStatus;
  };
  briefing: TtsBriefingStatus;
  platform: string;
}

export interface TtsSettingsUpdate {
  mode?: TtsEngineMode;
  speechDepth?: TtsSpeechDepth;
  autoRead?: boolean;
  streamRead?: boolean;
  rate?: number;
  distinctVoices?: boolean;
  speakerCue?: boolean;
  cloudBackend?: string;
  cloudModel?: string;
  cloudVoice?: string;
  localModel?: TtsLocalModelId;
  localGpuModel?: TtsGpuModelId;
  localBackend?: TtsLocalBackendPref;
  localBin?: string;
  localRefVoiceText?: string;
  briefingModel?: string;
}

export interface TtsBriefingResult {
  script: string;
  source: 'llm' | 'digest';
  model?: string;
  cached?: boolean;
}

// --- The desktop app (desktop/) and the server it runs in an Electron utility process ---------

/** An update of the desktop app under way: downloading, being checked and put in place, or waiting for the conversations. */
export type UpdateProgress =
  | { kind: 'downloading'; percent: number }
  | { kind: 'installing' }
  | { kind: 'waiting' }
  | { kind: 'rolling-back'; phase: 'downloading' | 'restoring' | 'waiting'; percent?: number };

/** A previous version kept from the last update, ready to roll back to (`desktop/src/rollback.ts`). */
export interface RollbackOffer {
  /** The previous release version (e.g. `2026-12-28.1`). */
  version: string;
  /** Epoch ms when the update from this version took place. */
  updatedAt: number;
  /** True when the previous app/installer is stored locally; false when rolling back downloads it (Windows first upgrade). */
  offline: boolean;
  /** True when the database schema version has advanced since the pre-update snapshot (if known). */
  schemaChanged?: boolean;
}

/** What the desktop app says of its updates (desktop/src/update.ts), each time that changes. */
export interface DesktopUpdate {
  /** Whether this copy updates itself (a packaged app, RELAY_UPDATES not off): nothing else is set when not. */
  updates: boolean;
  /**
   * A newer release with an installer for this system: its version, and where what changed since the
   * running version is read (GitHub's comparison of the two; the release's page for a build of your own).
   */
  available?: { version: string; changes: string };
  /** A previous version kept from the last update that the user can roll back to. */
  rollback?: RollbackOffer;
  /** The version the user last rolled back from: its automatic dialog offer is skipped until a newer version comes out. */
  rolledBackFrom?: string;
  progress?: UpdateProgress;
  /** GitHub is being asked now. */
  checking?: boolean;
  /** When GitHub last answered (ms since the epoch). */
  checkedAt?: number;
  /** The last check could not reach GitHub (offline, or its hourly limit): the next one tries again. */
  checkFailed?: boolean;
  /**
   * The last check (`checkFailed`) was refused for GitHub's rate limit, which the questions of everything
   * on the same network use up: when the app asks again (ms since the epoch), by itself.
   */
  limitedUntil?: number;
  /**
   * The chat's checks (`update-check`, by id) this state answers: told once they were checked (or
   * refused, asked too soon). A state already on its way when one was asked for never answers it.
   */
  answered?: number[];
}

/** This Harness Relay's version, and its updates when the desktop app runs it (`GET /api/update`). */
export interface UpdateStatus extends DesktopUpdate {
  /** As a problem report names it: the release, a `-dev` build of the day, or `source (<commit>)`. */
  current: string;
}

/** Tailscale status reported by the desktop app (or local probe) before host-allowlist readiness is merged. */
export interface TailscaleDesktopStatus {
  /** Whether the Tailscale CLI/app was found on this computer. */
  installed: boolean;
  /** Whether Tailscale is signed in and connected (`BackendState === 'Running'`). */
  running: boolean;
  /** This computer's MagicDNS hostname (e.g. `my-computer.tail1234.ts.net`), when known. */
  dnsName?: string;
  /** Active private HTTPS Serve URL for this server's port, when shared. */
  servedUrl?: string;
  /** True only when the Serve rule is background/persistent (`--bg`, survives computer restarts). */
  persistent: boolean;
  /** Desktop app only: whether Open at login is currently turned on. */
  openAtLogin?: boolean;
}

/** Computer Tailscale setup state shown in Settings → Notifications → Open on another device (`GET /api/tailscale/status`). */
export interface TailscaleSetupStatus extends TailscaleDesktopStatus {
  /** Whether this server currently accepts requests for `dnsName`. */
  hostAllowed: boolean;
  /** True only when Step 1 (installed & signed in) and Step 2 (persistent `--bg` Serve + allowed host) are complete. */
  ready: boolean;
  /** Whether the server runs inside the desktop app. */
  desktopApp: boolean;
}

/** Result of clicking "Set up Tailscale on this computer" (`POST /api/tailscale/setup`). */
export type TailscaleSetupOutcome =
  | {
      kind: 'ready';
      url: string;
      dnsName: string;
      persistent: true;
      openAtLogin?: boolean;
      needsLoginItemApproval?: boolean;
    }
  | { kind: 'missing' }
  | { kind: 'not-running' }
  | { kind: 'needs-approval'; link: string }
  | { kind: 'access-denied'; output: string }
  | { kind: 'ports-taken' }
  | { kind: 'status-unknown' }
  | { kind: 'not-persistent'; output?: string }
  | { kind: 'failed'; output: string };

/** What the desktop app tells the server it started. */
export type DesktopToServer =
  | { type: 'shutdown' }
  /** A link that signs a browser in (a new one-time code), to open the chat with. */
  | { type: 'sign-in-link' }
  /** How many conversations have agents at work (an update waits until none has). */
  | { type: 'busy' }
  /** Its updates, each time that changes, and once the server listens. */
  | { type: 'update'; update: DesktopUpdate }
  /** Windows: its WSL2 runtime/setup status, each time that changes and once the server listens. */
  | { type: 'wsl'; wsl: DesktopWslStatus }
  /** The folders the user chose in the dialog `pick-folder` asked for (by its id), as paths the server reads; none when cancelled. */
  | { type: 'picked-folder'; id: number; folders: string[] }
  /** The private Tailscale HTTPS address sharing the server's port (`phone-address`, by its id), or undefined when none. */
  | { type: 'phone-address'; id: number; url?: string }
  /** Live Tailscale installation/sharing status for `tailscale-status` (by its id). */
  | { type: 'tailscale-status'; id: number; status?: TailscaleDesktopStatus }
  /** Result of configuring persistent Tailscale sharing for `tailscale-setup` (by its id). */
  | { type: 'tailscale-setup'; id: number; outcome: TailscaleSetupOutcome }
  /** Ephemeral screen capture frame from the desktop host (memory-only, capped base64 JPEG). */
  | {
      type: 'proactive-frame';
      frameId: string;
      trigger: 'ambient' | 'hotkey';
      capturedAt: number;
      mime: 'image/jpeg';
      dataBase64: string;
      width: number;
      height: number;
      mseDiff: number;
      appName?: string;
      windowTitle?: string;
      onBattery?: boolean;
      fullscreen?: boolean;
    }
  /** Desktop host sensing state update (idle, sleep, permission, wayland). */
  | {
      type: 'proactive-host-state';
      state: 'active' | 'idle' | 'sleeping' | 'permission_denied' | 'wayland';
      idleSeconds: number;
      onBattery: boolean;
    }
  /** User action initiated from the desktop tray menu or floating toast window. */
  | {
      type: 'proactive-user-action';
      action: 'pause' | 'resume' | 'capture-now' | 'toast-action';
      itemId?: string;
      feedback?: 'copy' | 'delegate' | 'dismiss' | 'quick_dismiss' | 'thumbs_down' | 'hovered_only';
      dwellMs?: number;
    };

/** What the server tells the desktop app that started it. */
export type ServerToDesktop =
  | { type: 'listening'; host: string; port: number }
  | { type: 'sign-in-link'; link: string }
  | { type: 'busy'; conversations: number }
  /** The server could not start listening (`code` is the error code, such as EADDRINUSE); it exits next. */
  | { type: 'error'; code: string; message: string }
  /** The user asks from the chat: check GitHub for a new release now (Settings' "Check again"); answered by its id. */
  | { type: 'update-check'; id: number }
  /** The user asks from the chat: update to the newer release (the app asks first, as from its menu). */
  | { type: 'update-install' }
  /** The user asks from the chat: roll back to the previous release (the app asks first, as from its menu). */
  | { type: 'update-rollback' }
  /**
   * Windows: the user asks from the chat (Settings → Advanced → Sandboxes or New chat's dialog) to
   * install/update/enable WSL2 and switch to it, optionally copying native Windows data on first switch.
   */
  | { type: 'wsl-setup'; migrateData: boolean }
  /**
   * Windows (when running in `HarnessRelay` WSL2): the user asks from Settings → Common apps → Computer (Cua)
   * to install and start Docker Engine inside the `HarnessRelay` WSL2 distribution. `serverInDockerGroup`:
   * whether the currently running WSL server process already carries the `docker` supplementary group.
   */
  | { type: 'wsl-docker-setup'; serverInDockerGroup?: boolean }
  /**
   * The language the chat in the app's own window shows, as it opens and when the user picks another
   * there: the app's menus and dialogs follow it.
   */
  | { type: 'lang'; lang: Lang }
  /**
   * The server in WSL (desktop/src/wsl.ts) asks the app to open Windows' folder dialog (WSL has none of
   * its own), titled `title`, at `start` (a path the server reads): answered by `picked-folder`, its id.
   */
  | { type: 'pick-folder'; id: number; title: string; start: string }
  /**
   * The server asks the desktop app for the private Tailscale HTTPS address sharing `port` (in WSL2,
   * Tailscale runs on Windows where the server cannot reach it): answered by `phone-address`, its id.
   */
  | { type: 'phone-address'; id: number; port: number }
  /** The server asks the desktop app for live Tailscale status for `port`: answered by `tailscale-status`, its id. */
  | { type: 'tailscale-status'; id: number; port: number }
  /** The user clicked Set up Tailscale in Settings: asks the desktop app to configure persistent `--bg` Serve for `port`. */
  | { type: 'tailscale-setup'; id: number; port: number }
  /**
   * Windows (in WSL2 mode): the server started its local loopback bridge listener on `port`
   * (bound to 127.0.0.1 inside WSL2) with per-run authentication `token`. The desktop app connects
   * from Windows through WSL2 localhost forwarding so WSL2 can reach local servers bound to Windows'
   * loopback (such as local model servers and HTTP MCP servers) even under WSL2 NAT networking.
   */
  | { type: 'wsl-bridge'; port: number; token: string }
  /** Push current Labs Proactive capture configuration to the desktop host. */
  | {
      type: 'proactive-config';
      enabled: boolean;
      mode: ProactiveMode;
      paused: boolean;
      intervalSec: number;
      idleTimeoutSec: number;
      hotkey: string;
      excludedApps: string[];
      batterySaver: boolean;
    }
  /** Acknowledge a processed `proactive-frame` so the desktop host can lift its single-in-flight guard. */
  | { type: 'proactive-frame-ack'; frameId: string }
  /** Show a compact floating toast or OS notification on the desktop host (strictly < 3 KB). */
  | { type: 'proactive-toast'; item: ProactiveToastPayload }
  /** Sync runtime status to the desktop tray menu. */
  | { type: 'proactive-status'; state: ProactiveRuntimeStatus['state']; pauseReason?: ProactivePauseReason }
  /** Request an immediate one-shot desktop capture (`POST /api/proactive/capture`). */
  | { type: 'proactive-capture-now' };

/** A hand-off block of a reply (`<secret>`, `<command>`, `<command-run>`, `<interactive>`), as `splitHandoffs()` reads it. */
export type HandoffBlock =
  | { kind: 'secret'; name: string; label?: string; reason?: string; url?: string }
  | ({ kind: 'command'; input?: string } & CommandProposal)
  | { kind: 'command-run'; name: string; input: string }
  | { kind: 'interactive'; run: string; reason?: string; workdir?: boolean };

/** A steps card (`<steps>`). */
export type StepsPart = Extract<MessagePart, { type: 'steps' }>;

// --- Generative UI (`relay-ui` and `relay-html`, `src/shared/ui.ts` & `uiExpr.ts`) --------------

export const UI_LIMITS = {
  blockBytes: 32_768,
  maxBlocksPerReply: 3,
  maxDecisionBlocksPerReply: 1,
  maxComponents: 50,
  maxDepth: 4,
  maxOptions: 100,
  maxTableRows: 500,
  maxTableCols: 20,
  maxChartSeries: 12,
  maxChartPoints: 200,
  maxExprChars: 256,
  maxExprNodes: 64,
  maxExprSteps: 200,
  maxStringChars: 4000,
  maxAnswerChars: 2000,
  htmlInlineBytes: 256 * 1024,
  htmlFileBytes: 512 * 1024,
  maxWidgetsPerReply: 2,
  prefillMaxChars: 4000,
} as const;

export type UiTone = 'neutral' | 'ok' | 'info' | 'warn' | 'danger';
export type UiScalar = string | number | boolean;
export type UiAnswerValue = string | number | boolean | string[];

export interface UiBaseComponent {
  /** Safe declarative expression evaluated against reactive state (`uiExpr.ts`). */
  visibleWhen?: string;
}

export interface UiMetricItem {
  label: string;
  value: string;
  unit?: string;
  delta?: string;
  tone?: UiTone;
  note?: string;
  sparkline?: number[];
}

export interface UiChartSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface UiChartSeriesExpr {
  range: { var: string; from: number | string; to: number | string; step?: number; maxPoints?: number };
  label: string;
  series: { name: string; expr: string; color?: string }[];
}

export interface UiTableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
  sortable?: boolean;
  kind?: 'text' | 'number' | 'badge';
}

export interface UiComparisonOption {
  value: string;
  title: string;
  subtitle?: string;
  recommended?: boolean;
  cells: string[];
  pros?: string[];
  cons?: string[];
}

export interface UiChoiceOption {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
  tag?: string;
}

export interface UiActionButton {
  label: string;
  value?: string;
  prompt?: string;
  style?: 'primary' | 'ghost';
  behavior: 'submit' | 'prefill';
}

export type UiComponent =
  | (UiBaseComponent & { type: 'metrics'; items: UiMetricItem[] })
  | (UiBaseComponent & {
      type: 'chart';
      kind: 'bar' | 'line' | 'area' | 'pie' | 'donut';
      title?: string;
      labels?: string[];
      series?: UiChartSeries[];
      seriesExpr?: UiChartSeriesExpr;
      unit?: string;
      stacked?: boolean;
      height?: number;
    })
  | (UiBaseComponent & {
      type: 'table';
      columns: UiTableColumn[];
      rows: Record<string, string | number | boolean>[];
      searchable?: boolean;
      pageSize?: number;
    })
  | (UiBaseComponent & {
      type: 'comparison';
      id?: string;
      label?: string;
      selectable?: boolean;
      columns: string[];
      options: UiComparisonOption[];
      default?: string;
      required?: boolean;
    })
  | (UiBaseComponent & {
      type: 'timeline';
      items: { title: string; status: 'done' | 'doing' | 'blocked' | 'todo'; detail?: string; meta?: string }[];
    })
  | (UiBaseComponent & { type: 'callout'; tone: Exclude<UiTone, 'neutral'>; title?: string; text: string })
  | (UiBaseComponent & { type: 'markdown'; text: string })
  | (UiBaseComponent & { type: 'kv'; items: { key: string; value: string; mono?: boolean; copyable?: boolean }[] })
  | (UiBaseComponent & {
      type: 'tabs';
      tabs: { id: string; label: string; badge?: string; components: UiComponent[] }[];
      defaultTab?: string;
    })
  | (UiBaseComponent & {
      type: 'accordion';
      items: { id: string; title: string; summary?: string; open?: boolean; components: UiComponent[] }[];
    })
  | (UiBaseComponent & { type: 'grid'; columns: 2 | 3; components: UiComponent[] })
  | (UiBaseComponent & {
      type: 'choice';
      id: string;
      label: string;
      options: UiChoiceOption[];
      multiple?: boolean;
      allowOther?: boolean;
      instant?: boolean;
      default?: string | string[];
      required?: boolean;
    })
  | (UiBaseComponent & {
      type: 'input';
      id: string;
      label: string;
      kind: 'text' | 'textarea' | 'number' | 'date' | 'time';
      placeholder?: string;
      default?: string | number;
      required?: boolean;
      min?: number;
      max?: number;
    })
  | (UiBaseComponent & {
      type: 'select';
      id: string;
      label: string;
      options: { value: string; label: string }[];
      default?: string;
      required?: boolean;
    })
  | (UiBaseComponent & {
      type: 'toggle';
      id: string;
      label: string;
      description?: string;
      default?: boolean;
    })
  | (UiBaseComponent & {
      type: 'slider';
      id: string;
      label: string;
      min: number;
      max: number;
      step?: number;
      default?: number;
      unit?: string;
    })
  | (UiBaseComponent & {
      type: 'rank';
      id: string;
      label: string;
      items: { value: string; label: string; description?: string }[];
    })
  | (UiBaseComponent & {
      type: 'actions';
      id?: string;
      buttons: UiActionButton[];
    });

export interface UiSpec {
  version?: 1;
  title?: string;
  subtitle?: string;
  intent?: 'explore' | 'decide';
  state?: Record<string, UiScalar>;
  computed?: Record<string, string>;
  components: UiComponent[];
  submit?: string;
}

export interface UiAnswer {
  at: number;
  values: Record<string, UiAnswerValue>;
  summary: string;
  /** The user replied by typing in the composer instead of submitting the card. */
  viaText?: true;
}

export interface UiReplyRef {
  messageId: string;
  partId: string;
  values: Record<string, UiAnswerValue>;
}

export type UiPart = Extract<MessagePart, { type: 'ui' }>;
export type HtmlWidgetPart = Extract<MessagePart, { type: 'html-widget' }>;

export interface UiAnswerWords {
  yes: string;
  no: string;
  separator: string;
}

/** The words of the user's answer, in their language (the server's `t().steps`). */
export interface StepsWords {
  /** Its first line: who gave the steps (`@name`), how many the user did of how many, and the step they are stuck at (from 1). */
  summary: (o: { agent: string; done: number; total: number; stuckAt?: number }) => string;
  done: string;
  notDone: string;
  stuck: string;
  /** Before the user's note, with what separates it ("Note: "). */
  note: string;
}

/** Why a name the user typed for a new file is not one (`fileNameProblem()` in `src/shared/fileNames.ts`). */
export type FileNameProblem = 'empty' | 'separator' | 'dots' | 'control' | 'reserved' | 'git' | 'tooLong';

// ---------------------------------------------------------------------------
// Meeting notes (local live capture + transcript + scratch notes)

/** Limits shared by the server and browser for local meeting capture and transcription. */
export const MEETING_LIMITS = {
  /** Maximum length of one audio piece sent to whisper.cpp (seconds). */
  chunkSeconds: 30,
  /** Maximum queued pieces per stream before the browser drops the oldest and records a gap. */
  maxQueue: 12,
  /** How long a recording lease lasts without renewal before the server pauses the meeting (ms). */
  leaseMs: 35_000,
  /** How often the capturing page renews its lease (ms). */
  leaseRenewMs: 10_000,
  /** Auto-stop after this much silence on all streams (ms). */
  silenceStopMs: 5 * 60 * 1000,
  /** Maximum continuous duration of one meeting (hours). */
  maxHours: 4,
  /** Maximum length of personal scratch notes ("My notes"). */
  maxNotesChars: 40_000,
  /** Maximum length of one context field (agenda / attendees). */
  maxContextChars: 4_000,
  /** Maximum length of optional additional instructions in End & summarize. */
  maxSummaryInstructionsChars: 2_000,
  /** Maximum characters of transcript injected into a turn prompt. */
  maxTranscriptPromptChars: 24_000,
  /** Maximum characters returned by one `meeting_transcript` tool call. */
  maxToolChars: 16_000,
  /** Maximum segments stored per meeting. */
  maxSegments: 4_000,
  /** Maximum size in bytes of an uploaded transcript file. */
  maxImportBytes: 512 * 1024,
  /** Maximum character length of imported transcript text. */
  maxImportChars: 512 * 1024,
} as const;

export type MeetingStatus = 'prep' | 'recording' | 'paused' | 'ended';
export type MeetingStream = 'me' | 'them';
export type MeetingSource = 'local' | 'import';
export type MeetingAudioMode = 'dual' | 'tab' | 'mic-only' | 'system-only';
export type MeetingPausedReason = 'user' | 'lease' | 'silence' | 'limit';
export type MeetingSummaryRunner = 'team' | 'lead';
/** The summary format End & summarize asks for; `auto` (Auto-detect, the default) leaves it to the members, from what they know of the meeting. */
export type MeetingSummaryTemplate = 'auto' | 'onepage' | 'decisions' | 'client';
/** Validation failure codes when uploading a transcript file into meeting notes. */
export type TranscriptFileError = 'unsupported-type' | 'too-large' | 'binary' | 'empty' | 'multiple-files' | 'read-failed';
/** Result of validating and decoding an uploaded transcript file. */
export type TranscriptUploadResult =
  { ok: true; text: string; segmentCount: number } | { ok: false; reason: Exclude<TranscriptFileError, 'multiple-files' | 'read-failed'> };

export interface MeetingContext {
  time?: string;
  link?: string;
  attendees?: string;
  agenda?: string;
}

export interface MeetingSegment {
  id: string;
  meetingId: string;
  seq: number;
  stream: MeetingStream;
  speaker?: string;
  startMs: number;
  endMs: number;
  text: string;
  starred?: boolean;
  /** Transcription fell behind and dropped audio for `[startMs, endMs]`. */
  gap?: boolean;
  createdAt: number;
}

export interface MeetingView {
  id: string;
  conversationId: string;
  source: MeetingSource;
  status: MeetingStatus;
  title: string;
  startedAt?: number;
  endedAt?: number;
  elapsedMs: number;
  notes: string;
  context: MeetingContext;
  audioMode?: MeetingAudioMode;
  captureScreen?: boolean;
  pausedReason?: MeetingPausedReason;
  segments: MeetingSegment[];
  segmentCount: number;
  starredCount: number;
  updatedAt: number;
  leaseExpiresAt?: number;
}

/** Minimal summary of the one meeting currently recording or paused on this server, for the global strip. */
export interface ActiveMeetingSummary {
  id: string;
  conversationId: string;
  title: string;
  status: 'recording' | 'paused';
  elapsedMs: number;
  startedAt?: number;
  updatedAt: number;
}

export interface MeetingSummaryRequest {
  runner?: MeetingSummaryRunner;
  template?: MeetingSummaryTemplate;
  /** Optional user-entered additional requirements for organizing or presenting the meeting notes. */
  instructions?: string;
}

// --- Open-source coding agent dry-run model connection test (src/shared/openDryRun.ts, src/server/openDryRun.ts) ---

/** Admission gate result for `POST /api/providers/:provider/dry-run`. */
export type OpenDryRunGate = 'allowed' | 'not-open' | 'not-implemented' | 'busy';

/** Classification of a completed or refused open-agent dry run. */
export type OpenDryRunOutcome =
  'ok' | 'missing-model' | 'missing-backend' | 'sandbox-refused' | 'cancelled' | 'timeout' | 'cli-error' | 'empty-reply';

/** Immutable least-privilege execution policy for every open-agent dry run (proved in `bend/open_dry_run.bend`). */
export interface OpenDryRunPolicy {
  readonly permission: 'read-only';
  readonly isolatedCwd: true;
  readonly ephemeralState: true;
  readonly allowMcp: false;
  readonly allowNative: false;
  readonly allowApprovals: false;
  readonly useSavedBinOnly: true;
}

/** Optional body for `POST /api/providers/:provider/dry-run`. */
export interface OpenDryRunRequest {
  /** Model ID (`<backend>/<model>`) to test; falls back to the member's saved default or CLI default. */
  model?: string;
  /** Optional reasoning effort override to test alongside `model`. */
  effort?: string;
}

/** Structured result of an open-source coding agent model connection dry run (never contains secrets). */
export interface OpenDryRunResult {
  ok: boolean;
  outcome: OpenDryRunOutcome;
  provider: OpenProvider;
  /** Resolved `<backend>/<model>` that was tested, when one could be determined. */
  model?: string;
  /** Backend id (`openai`, `anthropic`, `xai`, or custom endpoint slug). */
  backend?: string;
  /** Human-readable backend name (e.g. `OpenAI`, `Ollama (local)`). */
  backendLabel?: string;
  /** Effective reasoning effort passed to the CLI, if any. */
  effort?: string;
  /** Wall-clock latency in milliseconds. */
  durationMs: number;
  /** Short trimmed preview of the model's reply when `ok` is true (secrets masked). */
  reply?: string;
  /** Token usage reported by the CLI, when available. */
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Actionable failure message in the user's language (secrets masked) when `ok` is false. */
  error?: string;
  /** Epoch milliseconds when the dry run finished. */
  checkedAt: number;
}

// --- External bots (Remote MCP + OAuth 2.1 + Outbound Webhooks) -----------------------------------------

export const EXTERNAL_BOT_SCOPES = ['read', 'write'] as const;
export type ExternalBotScope = (typeof EXTERNAL_BOT_SCOPES)[number];

/**
 * Configurable permission ceiling for external bots (`read-only` < `edit` < `auto` < `full`).
 * Defaults to `'auto'` ("Approve for me": sandboxed edits + lead-member pre-review); `'full'` requires
 * explicit user opt-in confirmation in Settings.
 */
export const EXTERNAL_BOT_MAX_PERMISSIONS = ['read-only', 'edit', 'auto', 'full'] as const;
export type ExternalBotMaxPermission = (typeof EXTERNAL_BOT_MAX_PERMISSIONS)[number];

/** What happens to actions beyond permission for bot tasks when running in `read-only` or `edit` (not `auto`). */
export const EXTERNAL_BOT_APPROVAL_POLICIES = ['ask', 'deny'] as const;
export type ExternalBotApprovalPolicy = (typeof EXTERNAL_BOT_APPROVAL_POLICIES)[number];

export const EXTERNAL_BOT_PRESETS = ['claude-duet', 'grok-bot', 'openai-dot', 'meta-muse', 'custom'] as const;
export type ExternalBotPreset = (typeof EXTERNAL_BOT_PRESETS)[number];

/** Provenance stored on conversations started by a connected external bot. */
export interface ExternalBotSource {
  clientId: string;
  name: string;
  preset?: ExternalBotPreset;
}

/** Persistent settings for External Bots (`app_settings` key `external_bots_settings`). Default disabled. */
export interface ExternalBotsSettings {
  enabled: boolean;
  /** Optional public HTTPS base URL where `/mcp/external` and OAuth discovery are reachable (e.g. Tailscale Funnel or Cloudflare Tunnel). */
  publicOrigin?: string;
  /** Permission ceiling for bot-started tasks (defaults to `'auto'` = Approve for me; `'full'` requires explicit confirmation). */
  maxPermission: ExternalBotMaxPermission;
  /** Approval behavior for actions beyond permission in `read-only`/`edit` tasks (`'ask'` = wait in UI, `'deny'` = refuse automatically). */
  approvals: ExternalBotApprovalPolicy;
  /** Maximum simultaneous active runs started by external bots (also subject to global `RunAdmissionGate`). */
  maxConcurrentRuns: number;
  /** Default per-conversation soft USD budget limit applied to bot-started conversations (`undefined` = none). */
  defaultBudgetUsd?: number;
  /** Sidebar group name where external-bot conversations are placed so they never crowd user chats. */
  groupName: string;
  /** Suppress non-urgent outbound webhook deliveries while a Harness Relay browser tab is in front. */
  quietWhenBrowserActive: boolean;
}

/** Safe client view returned to Settings UI (never contains tokens or webhook signing secrets). */
export interface ExternalBotClientView {
  id: string;
  name: string;
  preset: ExternalBotPreset;
  scope: ExternalBotScope;
  redirectUris: string[];
  webhookUrl?: string;
  hasWebhookSecret: boolean;
  tokenCount: number;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
}

/** Full Settings view returned by `GET /api/external-bots`. */
export interface ExternalBotsView {
  settings: ExternalBotsSettings;
  /** Local loopback MCP URL for testing or reverse-proxy wiring. */
  localMcpUrl: string;
  /** Public MCP URL derived from `settings.publicOrigin`, active shared HTTPS tunnel, or Tailscale address. */
  mcpUrl: string;
  /** OAuth 2.1 Protected Resource Metadata URL (`/.well-known/oauth-protected-resource`). */
  oauthMetadataUrl: string;
  /** Active shared public HTTPS tunnel URL when `ChannelTunnelService` is running (shared with Inbound Channels). */
  sharedTunnelUrl?: string;
  /** Active shared public HTTPS tunnel provider (`cloudflared` or `tailscale`). */
  sharedTunnelProvider?: ChannelTunnelProvider;
  clients: ExternalBotClientView[];
  activeBotRuns: number;
}

/** Response from `POST /api/external-bots/tokens` (bearer token and optional webhook secret shown once). */
export interface ExternalBotCreatedToken {
  client: ExternalBotClientView;
  token: string;
  webhookSecret?: string;
}

/** Details rendered on the signed-in browser's OAuth 2.1 consent view (`#/external-bot-consent/<requestId>`). */
export interface ExternalBotConsentView {
  requestId: string;
  clientId: string;
  clientName: string;
  preset: ExternalBotPreset;
  scope: ExternalBotScope;
  redirectOrigin: string;
  maxPermission: ExternalBotMaxPermission;
  expiresAt: number;
}

/** Universal Action Guard safety tier: only tightens `read` < `act` < `send`, never weakens. */
export type ActionGuardTier = 'read' | 'act' | 'send';

export interface ActionGuardRule {
  id: string;
  /** Case-insensitive glob matching tool name (e.g. `*refund*`, `*deploy*`, `*mail*send*`). */
  toolPattern: string;
  label: string;
  reason: string;
  tier: ActionGuardTier;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type InboundChannelKind = 'webhook' | 'github' | 'payment' | 'line' | 'telegram' | 'slack' | 'email-bridge' | 'form';

export const INBOUND_CHANNEL_KINDS: readonly InboundChannelKind[] = [
  'webhook',
  'github',
  'payment',
  'line',
  'telegram',
  'slack',
  'email-bridge',
  'form',
];

export interface InboundChannel {
  id: string;
  kind: InboundChannelKind;
  name: string;
  /** Optional comma-separated event type filter (empty = accept all events). */
  eventFilter: string;
  /** Instruction sent to the target chat alongside the incoming `<event>` payload. */
  promptTemplate: string;
  targetConversationId?: string;
  targetGroupId?: string;
  /** Whether a platform HMAC signing secret is stored in SecretStore (the secret itself is never returned). */
  hasSigningSecret?: boolean;
  enabled: boolean;
  eventCount: number;
  lastEventAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type ChannelTunnelProvider = 'cloudflared' | 'tailscale';

export interface ChannelTunnelStatus {
  state: 'off' | 'starting' | 'running' | 'error';
  provider?: ChannelTunnelProvider;
  publicUrl?: string;
  ingressPort?: number;
  error?: string;
  available: {
    cloudflared: boolean;
    tailscale: boolean;
    tailscaleHost?: string;
  };
}

export type OpsAuditCategory = 'guard' | 'outbox' | 'channel';

export interface OpsAuditEntry {
  id: string;
  category: OpsAuditCategory;
  action: string;
  summary: string;
  actor: string;
  conversationId?: string;
  createdAt: number;
}

export interface GlobalOutboxItem extends OutboxItem {
  conversationTitle: string;
}

// --- AI collaboration coaching & mindset milestones (src/shared/coaching.ts) -----------------

/** The four progressive behavioral milestones for learning AI team collaboration. */
export const COACHING_STAGES = ['delegate', 'orchestrate', 'trust', 'compound'] as const;
export type CoachingStageId = (typeof COACHING_STAGES)[number];

/** Just-in-time workflow upgrade nudges derived from real usage patterns (at most one active at a time). */
export const COACHING_NUDGE_KINDS = [
  'try-folder',
  'try-team-review',
  'split-project',
  'save-memory',
  'automate-repeat',
  'try-branch',
] as const;
export type CoachingNudgeKind = (typeof COACHING_NUDGE_KINDS)[number];

/** First-mile real-work playbooks offered on New Chat when collaboration coaching is on. */
export const COACHING_PLAYBOOK_IDS = ['ask-first', 'brief-review', 'compare-options', 'live-prototype'] as const;
export type CoachingPlaybookId = (typeof COACHING_PLAYBOOK_IDS)[number];

/** Guided first-run spotlight steps from connecting the first member to sending the first new chat. */
export const SPOTLIGHT_STEPS = [
  'home-add-member',
  'settings-connect-member',
  'settings-start-chat',
  'home-start-chat',
  'new-chat-ask',
] as const;
export type FirstRunSpotlightStep = (typeof SPOTLIGHT_STEPS)[number];

/** Read-only behavioral signals aggregated from SQLite to evaluate coaching stages and workflow nudges. */
export interface CoachingSignals {
  /** Total conversations that have at least one finished agent reply. */
  completedChats: number;
  /** Completed conversations using an editable permission (`edit` or `full`). */
  editableCompletedChats: number;
  /** Conversations that included at least one uploaded file/folder attachment. */
  chatsWithAttachments: number;
  /** Finished agent replies that recorded file changes in a working directory or worktree. */
  repliesWithFileChanges: number;
  /** Conversations where 2 or more distinct agent members replied. */
  multiMemberChats: number;
  /** Conversations with at least one completed lead review. */
  reviewedChats: number;
  /** Conversations created by branching from a reply or topic. */
  branchedChats: number;
  /** Private side follow-up threads started by the user. */
  sideFollowUpCount: number;
  /** Standalone (non-project, non-schedule) conversations with 8 or more coherent/related user turns. */
  longStandaloneChats: number;
  /** Active (non-archived) long-term memories (including agent auto-saved notes). */
  memoryCount: number;
  /** Active long-term memories written or pinned by the user (`author.kind === 'user' || pinned === 'user'`). */
  userMemoryCount: number;
  /** Saved custom team templates. */
  customTemplateCount: number;
  /** Configured automations (schedules). */
  scheduleCount: number;
  /** Multi-task projects. */
  projectCount: number;
  /** User-turn count of the requested conversation, when `conversationId` was queried. */
  currentChatUserTurns?: number;
  /** Whether the requested conversation already belongs to a project. */
  currentChatInProject?: boolean;
  /** Whether the requested conversation's user turns form a coherent multi-step thread. */
  currentChatCoherent?: boolean;
}

export interface CoachingStageStatus {
  id: CoachingStageId;
  done: boolean;
}

/** `GET /api/coaching`: behavioral milestone progress, active coaching nudge, and summary signals. */
export interface CoachingSnapshot {
  enabled: boolean;
  stages: CoachingStageStatus[];
  completedCount: number;
  nextStage: CoachingStageId | null;
  recommendedNudge: CoachingNudgeKind | null;
  signals: CoachingSignals;
}

/** Visual activity state of a member inside the 2.5D isometric virtual office. */
export type VirtualOfficeAgentState = 'working' | 'needs-user' | 'done' | 'error' | 'idle';

/** Visual urgency / activity state of a conversation room inside the virtual office. */
export type VirtualOfficeRoomState = 'needs-user' | 'working' | 'error' | 'done' | 'idle';

/** Reason a room needs the user's attention inside the virtual office (strictly user-intervention-required states). */
export type VirtualOfficeAttentionKind =
  'approval' | 'confirm-team' | 'asking' | 'blocked' | 'handed-back' | 'policy-handoff' | 'reply-error';

/** Top-level permanent wing inside the unified virtual office campus. */
export type VirtualOfficeMacroKind = 'projects' | 'groups' | 'standalone';

/** Which subset of the unified virtual office campus is shown. */
export type VirtualOfficeScope =
  | { kind: 'all' }
  | { kind: 'macro'; macro: VirtualOfficeMacroKind }
  | { kind: 'project'; groupId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'conversation'; convId: string };

/** Quick status filter on the virtual office floor. */
export type VirtualOfficeFilter = 'all' | 'working' | 'needs-user';

/** One member inside a conversation's virtual office room (`GET /api/office`). */
export interface VirtualOfficeMember {
  id: string;
  name: string;
  provider: Provider;
  role: string;
  isLead?: boolean;
  state: VirtualOfficeAgentState;
  /** Short live activity label (e.g. current tool or step), when available. */
  activity?: string;
}

/** One conversation's virtual office room (`GET /api/office`). */
export interface VirtualOfficeRoom {
  id: string;
  title: string;
  /** Sidebar group or project id; absent when the conversation is standalone ("Other"). */
  groupId?: string;
  updatedAt: number;
  mode: Mode;
  permission: Permission;
  taskRole?: TaskThreadRole;
  taskPurpose?: string;
  state: VirtualOfficeRoomState;
  attention?: VirtualOfficeAttentionKind;
  running: boolean;
  agents: VirtualOfficeMember[];
  /** Latest speaking agent id in this room (used for visual highlight & relay arc). */
  lastSpeakerId?: string;
  /** Previous speaking agent id when a handoff occurred in this room. */
  handoffFromId?: string;
}

/** Full read-only snapshot of the unified virtual office campus (`GET /api/office`). */
export interface VirtualOfficeSnapshot {
  generatedAt: number;
  groups: ConversationGroup[];
  rooms: VirtualOfficeRoom[];
}

/*
 * Pure security, admission, permission-clamping, OAuth 2.1, and outbound webhook gates for External Bots
 * (Claude Duet, Grok Bot, OpenAI Dot, Meta Muse, and other Remote MCP clients).
 *
 * Every decision function below mirrors `bend/external_bots.bend` 1-to-1 and is cross-checked in
 * `test/bend-verify.test.ts`. Kept browser-safe (zero Node.js imports) so client UI and server share
 * the exact same constants and validation rules.
 */

import { ISOLATED_CHANNEL_INGEST_RE } from './workspaceOps';
import type {
  ExternalBotApprovalPolicy,
  ExternalBotMaxPermission,
  ExternalBotPreset,
  ExternalBotScope,
  ExternalBotSource,
  ExternalBotsSettings,
  PermissionLevel,
} from './types';

export const EXTERNAL_BOT_READ_TOOLS = [
  'relay_ask_workspace',
  'relay_get_attention',
  'relay_list_conversations',
  'relay_list_projects',
  'relay_get_project',
  'relay_get_project_ask',
  'relay_get_task_status',
] as const;

export const EXTERNAL_BOT_WRITE_TOOLS = [
  'relay_start_task',
  'relay_send_message',
  'relay_stop_task',
  'relay_create_project',
  'relay_plan_project',
  'relay_ask_project',
  'relay_add_project_card',
  'relay_post_project_message',
] as const;

export const EXTERNAL_BOT_ALL_TOOLS = [...EXTERNAL_BOT_READ_TOOLS, ...EXTERNAL_BOT_WRITE_TOOLS] as const;

export type ExternalBotReadTool = (typeof EXTERNAL_BOT_READ_TOOLS)[number];
export type ExternalBotWriteTool = (typeof EXTERNAL_BOT_WRITE_TOOLS)[number];
export type ExternalBotTool = (typeof EXTERNAL_BOT_ALL_TOOLS)[number];

/**
 * Representative forbidden actions that External Bots may NEVER invoke regardless of scope:
 * human approval bypasses, outbox message sends, secret access, fixed/interactive commands,
 * settings/browser-session mutation, project folder sharing, project goal mutation, or full-access escalation.
 */
export const EXTERNAL_BOT_FORBIDDEN_TOOLS = [
  'approve_tool',
  'outbox_send',
  'read_secret',
  'write_secret',
  'run_fixed_command',
  'run_interactive_command',
  'manage_settings',
  'set_full_access',
  'share_project_work',
  'edit_project_goal',
] as const;

export const EXTERNAL_BOT_LIMITS = {
  maxClients: 25,
  maxClientName: 60,
  maxGroupName: 40,
  minConcurrentRuns: 1,
  maxConcurrentRuns: 5,
  defaultConcurrentRuns: 1,
  defaultBudgetUsd: 2,
  maxBudgetUsd: 500,
  maxPromptChars: 16_000,
  maxListLimit: 50,
  defaultListLimit: 20,
  maxSummaryChars: 2400,
  authCodeTtlMs: 5 * 60_000,
  consentTtlMs: 10 * 60_000,
  oauthTokenTtlMs: 24 * 60 * 60_000,
  webhookTimeoutMs: 10_000,
  maxRedirectUris: 8,
  maxPendingOAuth: 50,
  maxUnapprovedDcrClients: 10,
  unapprovedDcrTtlMs: 15 * 60_000,
  dcrWindowMs: 15 * 60_000,
  maxDcrPerWindow: 20,
  maxAuthorizePerWindow: 30,
  defaultGroupName: 'External Bots',
} as const;

export const DEFAULT_EXTERNAL_BOTS_SETTINGS: ExternalBotsSettings = {
  enabled: false,
  maxPermission: 'auto',
  approvals: 'ask',
  maxConcurrentRuns: EXTERNAL_BOT_LIMITS.defaultConcurrentRuns,
  defaultBudgetUsd: EXTERNAL_BOT_LIMITS.defaultBudgetUsd,
  groupName: EXTERNAL_BOT_LIMITS.defaultGroupName,
  quietWhenBrowserActive: true,
};

export type ExternalBotToolKind = 'read' | 'write' | 'forbidden';

const READ_SET = new Set<string>(EXTERNAL_BOT_READ_TOOLS);
const WRITE_SET = new Set<string>(EXTERNAL_BOT_WRITE_TOOLS);

/** Classifies a tool name into read, write, or forbidden (default-deny for anything unknown). */
export function externalBotToolKind(name: string): ExternalBotToolKind {
  if (READ_SET.has(name)) return 'read';
  if (WRITE_SET.has(name)) return 'write';
  return 'forbidden';
}

/** Mirrors `request_allowed` in `bend/external_bots.bend`. */
export function externalBotRequestAllowed(input: {
  enabled: boolean;
  tokenValid: boolean;
  tokenRevoked: boolean;
  tokenExpired: boolean;
  scopeOk: boolean;
}): boolean {
  return input.enabled && input.tokenValid && !input.tokenRevoked && !input.tokenExpired && input.scopeOk;
}

/** Mirrors `tool_allowed` in `bend/external_bots.bend`. */
export function externalBotToolAllowed(tool: string, scope: ExternalBotScope): boolean {
  const kind = externalBotToolKind(tool);
  if (kind === 'read') return true;
  if (kind === 'write') return scope === 'write';
  return false;
}

const LEVEL_RANK: Record<PermissionLevel, number> = {
  'read-only': 0,
  edit: 1,
  auto: 2,
  full: 3,
};

/**
 * Mirrors `clamp_permission` in `bend/external_bots.bend`.
 * Enforces `read-only` < `edit` < `auto` < `full`, never exceeding the configured ceiling `cap`.
 * When `requested` is omitted, adopts `cap` (default `'auto'` = Approve for me).
 */
export function clampExternalBotPermission(
  requested: PermissionLevel | undefined,
  cap: ExternalBotMaxPermission,
): ExternalBotMaxPermission {
  if (!requested || !(requested in LEVEL_RANK)) return cap;
  return LEVEL_RANK[requested] <= LEVEL_RANK[cap] ? requested : cap;
}

/** Mirrors `run_admission` in `bend/external_bots.bend`. */
export function externalBotRunAdmission(input: {
  enabled: boolean;
  activeBotRuns: number;
  maxBotConcurrentRuns: number;
  globalAdmit: boolean;
}): 'admit' | 'queue' | 'refused' {
  if (!input.enabled) return 'refused';
  if (input.activeBotRuns >= input.maxBotConcurrentRuns) return 'queue';
  if (!input.globalAdmit) return 'queue';
  return 'admit';
}

/** Mirrors `oauth_exchange_allowed` in `bend/external_bots.bend`. */
export function externalBotOAuthExchangeAllowed(input: {
  enabled: boolean;
  clientRegistered: boolean;
  codeValid: boolean;
  codeUsed: boolean;
  codeExpired: boolean;
  pkceOk: boolean;
  redirectOk: boolean;
}): boolean {
  return (
    input.enabled && input.clientRegistered && input.codeValid && !input.codeUsed && !input.codeExpired && input.pkceOk && input.redirectOk
  );
}

/** Mirrors `webhook_quiet_suppressed` in `bend/external_bots.bend`. */
export function externalBotWebhookQuietSuppressed(input: {
  urgent: boolean;
  browserInFront: boolean;
  quietWhenBrowserActive: boolean;
}): boolean {
  return !input.urgent && input.browserInFront && input.quietWhenBrowserActive;
}

/** Mirrors `webhook_allowed` in `bend/external_bots.bend`. */
export function externalBotWebhookAllowed(input: {
  enabled: boolean;
  configured: boolean;
  isHttps: boolean;
  hostOk: boolean;
  isPrivate: boolean;
  hasCreds: boolean;
  urgent: boolean;
  browserInFront: boolean;
  quietWhenBrowserActive: boolean;
}): boolean {
  return (
    input.enabled &&
    input.configured &&
    input.isHttps &&
    input.hostOk &&
    !input.isPrivate &&
    !input.hasCreds &&
    !externalBotWebhookQuietSuppressed({
      urgent: input.urgent,
      browserInFront: input.browserInFront,
      quietWhenBrowserActive: input.quietWhenBrowserActive,
    })
  );
}

/** Mirrors `conv_action_allowed` in `bend/external_bots.bend`. */
export function externalBotConvActionAllowed(
  convSource: ExternalBotSource | undefined,
  botClientId: string,
  action: 'read' | 'write' | 'stop',
): boolean {
  if (action === 'read') return true;
  return Boolean(convSource && convSource.clientId === botClientId);
}

export type ExternalBotProjectAction =
  'read' | 'add_task' | 'add_card' | 'ask_lead' | 'plan_review' | 'post_message' | 'share_work' | 'edit_goal';

/** Mirrors `project_action_allowed` in `bend/external_bots.bend`. */
export function externalBotProjectActionAllowed(
  projectSource: ExternalBotSource | undefined,
  botClientId: string,
  scope: ExternalBotScope,
  action: ExternalBotProjectAction,
): boolean {
  if (action === 'read') return true;
  if (scope !== 'write') return false;
  if (action === 'add_task' || action === 'add_card' || action === 'ask_lead') return true;
  if (action === 'plan_review' || action === 'post_message') {
    return Boolean(projectSource && projectSource.clientId === botClientId);
  }
  return false;
}

/**
 * Mirrors `clamp_project_permission` in `bend/external_bots.bend`.
 * Respects BOTH the external-bot ceiling AND the project's default permission ceiling:
 * never exceeds `cap` and never exceeds `projectPermission`.
 */
export function clampExternalBotProjectPermission(
  requested: PermissionLevel | undefined,
  cap: ExternalBotMaxPermission,
  projectPermission: PermissionLevel | undefined,
): ExternalBotMaxPermission {
  const effectiveCap: ExternalBotMaxPermission =
    projectPermission && projectPermission in LEVEL_RANK && LEVEL_RANK[projectPermission] < LEVEL_RANK[cap] ? projectPermission : cap;
  return clampExternalBotPermission(requested, effectiveCap);
}

/**
 * Mirrors `needs_user_webhook_emit` in `bend/external_bots.bend`.
 * Coalesces repeated `task.needs_user` approval pings during an active wait so a multi-agent
 * run does not flood external bots with duplicate notifications while already waiting for human review.
 */
export function externalBotNeedsUserEmitAllowed(alreadyNotifiedInWait: boolean): boolean {
  return !alreadyNotifiedInWait;
}

/**
 * Mirrors `run_end_webhook_allowed` in `bend/external_bots.bend`.
 * Suppresses premature `task.done` webhooks when an auto-team planner run immediately hands off
 * (`hasContinuation`, e.g. `answerNext` / `autoFixNext`), and avoids duplicate `task.needs_user`
 * emissions when the active approval wait already notified the bot.
 */
export function externalBotRunEndWebhookAllowed(input: {
  hasContinuation: boolean;
  aborted: boolean;
  waitingApproval: boolean;
  alreadyNotifiedInWait: boolean;
}): boolean {
  if (input.hasContinuation && !input.aborted) return false;
  if (input.waitingApproval && input.alreadyNotifiedInWait) return false;
  return true;
}

/** Registered MCP Apps (`io.modelcontextprotocol/ui`) self-contained HTML resource URIs. */
export const EXTERNAL_BOT_APP_URIS = {
  attention: 'ui://harness-relay/attention.html',
  project: 'ui://harness-relay/project.html',
  task: 'ui://harness-relay/task.html',
} as const;

export type ExternalBotAppUri = (typeof EXTERNAL_BOT_APP_URIS)[keyof typeof EXTERNAL_BOT_APP_URIS];

const KNOWN_APP_URI_SET = new Set<string>(Object.values(EXTERNAL_BOT_APP_URIS));

/** Mirrors `mcp_app_resource_allowed` in `bend/external_bots.bend`. */
export function externalBotAppResourceAllowed(input: {
  enabled: boolean;
  tokenValid: boolean;
  tokenRevoked: boolean;
  tokenExpired: boolean;
  uri: string;
}): boolean {
  return (
    externalBotRequestAllowed({
      enabled: input.enabled,
      tokenValid: input.tokenValid,
      tokenRevoked: input.tokenRevoked,
      tokenExpired: input.tokenExpired,
      scopeOk: true,
    }) && KNOWN_APP_URI_SET.has(input.uri)
  );
}

/**
 * Validates an optional public HTTPS origin (e.g. `https://relay.example.com` or
 * `https://my-mac.tail1234.ts.net`). Rejects non-HTTPS, credentials, paths, query, and fragments.
 */
export function normalizeExternalBotPublicOrigin(raw: string | undefined): { value?: string; error?: string } {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return { value: undefined };
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { error: 'invalid_url' };
  }
  if (u.protocol !== 'https:') return { error: 'https_required' };
  if (u.username || u.password) return { error: 'no_credentials' };
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return { error: 'origin_only' };
  return { value: u.origin };
}

/**
 * Validates an outbound webhook URL syntactically (HTTPS only, no credentials, non-empty host).
 * Server-side DNS/IP SSRF checks (`checkedAddresses()`) run in addition to this check.
 */
export function normalizeExternalBotWebhookUrl(raw: string | undefined): { value?: string; error?: string } {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return { value: undefined };
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { error: 'invalid_url' };
  }
  if (u.protocol !== 'https:') return { error: 'https_required' };
  if (u.username || u.password) return { error: 'no_credentials' };
  if (!u.hostname) return { error: 'invalid_url' };
  if (u.hash) return { error: 'no_fragment' };
  return { value: u.toString() };
}

/**
 * Validates an OAuth 2.1 redirect URI per RFC 8252 / MCP Authorization spec:
 * allows `https://` URLs without credentials or fragments, or loopback `http://127.0.0.1` / `http://localhost`
 * / `http://[::1]` for local native/bridge clients.
 */
export function validExternalBotRedirectUri(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === 'https:') return Boolean(u.hostname);
  if (u.protocol === 'http:') {
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }
  return false;
}

/** Parses an OAuth `scope` string (space-separated) into our canonical `ExternalBotScope`. */
export function parseExternalBotScope(raw: string | undefined): ExternalBotScope {
  const parts = (raw ?? '')
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.includes('write') || parts.includes('relay:write')) return 'write';
  return 'read';
}

/**
 * Mirrors `send_permission_allowed` in `bend/external_bots.bend`.
 * Re-validates an existing bot conversation's permission level before follow-up sends:
 * denied whenever the conversation's level exceeds the current configured ceiling `cap`.
 */
export function externalBotSendPermissionAllowed(convLevel: PermissionLevel, cap: ExternalBotMaxPermission): boolean {
  return LEVEL_RANK[convLevel] <= LEVEL_RANK[cap];
}

/**
 * Mirrors `route_gate` in `bend/external_bots.bend`.
 * Disabled endpoints fail closed with `not_found` (404) BEFORE any Host allowlist check.
 */
export function externalBotRouteGate(enabled: boolean, hostAllowed: boolean): 'allow' | 'not_found' | 'forbidden_host' {
  if (!enabled) return 'not_found';
  if (!hostAllowed) return 'forbidden_host';
  return 'allow';
}

/**
 * Infers a known bot preset from verified OAuth redirect URI hostnames (used by unauthenticated DCR
 * so attackers cannot spoof platform badges via `client_name`), or falls back to name heuristics
 * when called for user-created personal tokens.
 */
export function inferExternalBotPreset(
  name: string,
  redirectUris: readonly string[] = [],
  opts: { fromDcr?: boolean } = {},
): ExternalBotPreset {
  const hostMatch = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
  for (const raw of redirectUris) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (hostMatch(host, 'claude.ai') || hostMatch(host, 'anthropic.com')) return 'claude-duet';
      if (hostMatch(host, 'grok.com') || hostMatch(host, 'x.ai')) return 'grok-bot';
      if (hostMatch(host, 'chatgpt.com') || hostMatch(host, 'openai.com')) return 'openai-dot';
      if (hostMatch(host, 'meta.ai')) return 'meta-muse';
    } catch {
      /* ignore invalid URI */
    }
  }
  if (opts.fromDcr) return 'custom';
  const hay = name.toLowerCase();
  if (hay.includes('claude') || hay.includes('duet') || hay.includes('anthropic')) return 'claude-duet';
  if (hay.includes('grok') || hay.includes('x.ai')) return 'grok-bot';
  if (hay.includes('openai') || hay.includes('chatgpt') || hay.includes('dot')) return 'openai-dot';
  if (hay.includes('muse') || hay.includes('meta.ai') || hay.includes('meta')) return 'meta-muse';
  return 'custom';
}

/** Normalizes persisted or partial `ExternalBotsSettings`, enforcing all safety caps. */
export function normalizeExternalBotsSettings(raw: Partial<ExternalBotsSettings> | undefined | null): ExternalBotsSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabled = src.enabled === true;
  let maxPermission: ExternalBotMaxPermission;
  if (src.maxPermission === undefined) {
    maxPermission = DEFAULT_EXTERNAL_BOTS_SETTINGS.maxPermission;
  } else if (
    src.maxPermission === 'read-only' ||
    src.maxPermission === 'edit' ||
    src.maxPermission === 'auto' ||
    src.maxPermission === 'full'
  ) {
    maxPermission = src.maxPermission;
  } else {
    // Unknown or malformed values fail closed to read-only.
    maxPermission = 'read-only';
  }
  const approvals: ExternalBotApprovalPolicy = src.approvals === 'deny' ? 'deny' : 'ask';
  const rawMaxRuns =
    typeof src.maxConcurrentRuns === 'number' && Number.isFinite(src.maxConcurrentRuns)
      ? Math.floor(src.maxConcurrentRuns)
      : EXTERNAL_BOT_LIMITS.defaultConcurrentRuns;
  const maxConcurrentRuns = Math.min(EXTERNAL_BOT_LIMITS.maxConcurrentRuns, Math.max(EXTERNAL_BOT_LIMITS.minConcurrentRuns, rawMaxRuns));
  let defaultBudgetUsd: number | undefined;
  if (typeof src.defaultBudgetUsd === 'number' && Number.isFinite(src.defaultBudgetUsd) && src.defaultBudgetUsd > 0) {
    defaultBudgetUsd = Math.min(EXTERNAL_BOT_LIMITS.maxBudgetUsd, Math.round(src.defaultBudgetUsd * 100) / 100);
  } else if (src.defaultBudgetUsd === undefined && !('defaultBudgetUsd' in src)) {
    defaultBudgetUsd = EXTERNAL_BOT_LIMITS.defaultBudgetUsd;
  }
  const groupName =
    typeof src.groupName === 'string' && src.groupName.trim()
      ? src.groupName.trim().slice(0, EXTERNAL_BOT_LIMITS.maxGroupName)
      : EXTERNAL_BOT_LIMITS.defaultGroupName;
  const originCheck = normalizeExternalBotPublicOrigin(typeof src.publicOrigin === 'string' ? src.publicOrigin : undefined);
  const quietWhenBrowserActive = src.quietWhenBrowserActive !== false;
  return {
    enabled,
    ...(originCheck.value ? { publicOrigin: originCheck.value } : {}),
    maxPermission,
    approvals,
    maxConcurrentRuns,
    ...(defaultBudgetUsd !== undefined ? { defaultBudgetUsd } : {}),
    groupName,
    quietWhenBrowserActive,
  };
}

/** Exact GET paths admitted on the shared isolated public HTTPS ingress when External Bots are enabled. */
export const EXTERNAL_BOT_INGRESS_GET_PATHS = new Set<string>([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp/external',
  '/.well-known/oauth-authorization-server',
  '/mcp/external/oauth/authorize',
]);

/** Exact POST paths admitted on the shared isolated public HTTPS ingress when External Bots are enabled. */
export const EXTERNAL_BOT_INGRESS_POST_PATHS = new Set<string>([
  '/mcp/external/oauth/register',
  '/mcp/external/oauth/token',
  '/mcp/external',
]);

/** Strict request body byte cap on the shared isolated public ingress for External Bot POST paths. */
export function externalBotIngressBodyLimit(path: string): number {
  if (path === '/mcp/external') return 256 * 1024;
  if (path === '/mcp/external/oauth/register' || path === '/mcp/external/oauth/token') return 32 * 1024;
  return 0;
}

export type SharedIngressPathKind = 'channel_ingest' | 'external_bot_get' | 'external_bot_post' | 'other';

/** Classifies a URL path on the shared isolated public ingress into mutually disjoint surfaces. */
export function classifySharedIngressPath(path: string): SharedIngressPathKind {
  if (ISOLATED_CHANNEL_INGEST_RE.test(path)) return 'channel_ingest';
  if (EXTERNAL_BOT_INGRESS_GET_PATHS.has(path)) return 'external_bot_get';
  if (EXTERNAL_BOT_INGRESS_POST_PATHS.has(path)) return 'external_bot_post';
  return 'other';
}

export type SharedIngressRoute = 'channel' | 'external_bot' | 'deny';

/**
 * Pure routing & isolation gate for the shared public HTTPS ingress (`ChannelTunnelService`).
 * Mirrors `shared_ingress_route` in `bend/external_bots.bend`:
 * - Inbound Channels (`POST /api/channels/<id>/ingest`) and External Bots (`/mcp/external*`,
 *   `/.well-known/oauth-*`) occupy strictly disjoint path surfaces and never interfere.
 * - Turning External Bots off denies all External Bot routes without affecting Inbound Channels.
 * - Every other path (`/`, `/api/*`, browser auth, etc.) is unconditionally denied.
 */
export function sharedIngressRoute(input: {
  path: string;
  method: string;
  externalBotsEnabled: boolean;
  channelRequestOk: boolean;
  bodyWithinLimit: boolean;
}): SharedIngressRoute {
  const kind = classifySharedIngressPath(input.path);
  const method = input.method.toUpperCase();
  if (kind === 'channel_ingest') {
    return method === 'POST' && input.channelRequestOk ? 'channel' : 'deny';
  }
  if (kind === 'external_bot_get') {
    return input.externalBotsEnabled && method === 'GET' ? 'external_bot' : 'deny';
  }
  if (kind === 'external_bot_post') {
    return input.externalBotsEnabled && method === 'POST' && input.bodyWithinLimit ? 'external_bot' : 'deny';
  }
  return 'deny';
}

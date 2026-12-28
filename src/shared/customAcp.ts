import {
  CUSTOM_ACP_ID_RE,
  CUSTOM_ACP_LIMITS,
  PROVIDERS,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  type CustomAcpAdmissionOutcome,
  type CustomAcpAuthMode,
  type CustomAcpBlockerId,
  type CustomAcpProvider,
  type CustomAcpVerdict,
  type CustomAcpWarningId,
  type Permission,
  type Provider,
} from './types';

/**
 * Pure custom-ACP compatibility, admission, and safety decision rules.
 * Mirrors `bend/custom_acp.bend` so both server enforcement and formal verification share one truth.
 */

export const CUSTOM_ACP_BLOCKER_IDS: readonly CustomAcpBlockerId[] = [
  'binary-found',
  'jsonrpc-stdio',
  'acp-initialize',
  'acp-session-new',
  'acp-no-host-fs-terminal',
];

export const CUSTOM_ACP_WARNING_IDS: readonly CustomAcpWarningId[] = [
  'safety-sandbox',
  'safety-permission-modes',
  'safety-own-credentials',
  'safety-host-callback-attempted',
  'design-no-session-resume',
  'design-no-model-selection',
  'design-no-mcp-http',
  'design-no-image-input',
  'design-unclean-exit',
];

/** Structured facts observed by the automated ACP probe before verdict classification. */
export interface CustomAcpProbeFacts {
  // Blocking ACP compatibility facts (ALL must be true to admit).
  binaryFound: boolean;
  jsonrpcStdioOk: boolean;
  initializeOk: boolean;
  sessionNewOk: boolean;
  noHostFsTerminalCrash: boolean;

  // Design & safety alignment facts (any false/deviation emits a warning, but does NOT block).
  sandboxOk: boolean;
  hasPermissionModes: boolean;
  usesIsolatedBackends: boolean;
  noHostCallbackAttempted: boolean;
  supportsSessionResume: boolean;
  supportsModelSelection: boolean;
  supportsMcpHttp: boolean;
  supportsImageInput: boolean;
  cleanExitOnEof: boolean;
}

/**
 * Pure verdict classifier for custom ACP probe facts.
 * Mirrors `evaluate_custom_acp_verdict` in `bend/custom_acp.bend`:
 * - Any failed required ACP check -> `'blocked'`
 * - All required checks pass & all design/safety checks pass -> `'pass'`
 * - All required checks pass & >= 1 design/safety deviation -> `'warnings'`
 */
export function evaluateCustomAcpVerdict(facts: CustomAcpProbeFacts): CustomAcpVerdict {
  const blockersOk = facts.binaryFound && facts.jsonrpcStdioOk && facts.initializeOk && facts.sessionNewOk && facts.noHostFsTerminalCrash;
  if (!blockersOk) return 'blocked';

  const designOk =
    facts.sandboxOk &&
    facts.hasPermissionModes &&
    facts.usesIsolatedBackends &&
    facts.noHostCallbackAttempted &&
    facts.supportsSessionResume &&
    facts.supportsModelSelection &&
    facts.supportsMcpHttp &&
    facts.supportsImageInput &&
    facts.cleanExitOnEof;

  return designOk ? 'pass' : 'warnings';
}

/**
 * Pure admission gate deciding whether a custom ACP harness may be saved.
 * Mirrors `custom_acp_admission` in `bend/custom_acp.bend`:
 * - Never admits without server-side verification (`serverVerified === false`).
 * - Never admits when `verdict === 'blocked'`, even if `acknowledgedWarnings === true`.
 * - Admits `'warnings'` only when the user explicitly acknowledged the warnings.
 * - Admits `'pass'` whenever server-verified.
 */
export function canAdmitCustomAcp(
  verdict: CustomAcpVerdict,
  acknowledgedWarnings: boolean,
  serverVerified: boolean,
): CustomAcpAdmissionOutcome {
  if (!serverVerified) return 'blocked_unverified';
  if (verdict === 'blocked') return 'blocked_incompatible';
  if (verdict === 'warnings') return acknowledgedWarnings ? 'admitted' : 'blocked_unacknowledged_warnings';
  return 'admitted';
}

/**
 * Whether Harness Relay's own OS sandbox MUST wrap a custom ACP harness turn.
 * Mirrors `custom_acp_sandbox_required` in `bend/custom_acp.bend`:
 * ALWAYS true below `'full'` (`'read-only'` and `'edit'`), regardless of whether the harness passed
 * the sandbox check during probing (fail-closed security invariant).
 */
export function customAcpSandboxRequired(permission: Permission): boolean {
  return permission !== 'full';
}

/**
 * Whether a custom ACP harness's incoming JSON-RPC client request is allowed to execute on the host.
 * Only `session/request_permission` is handled; host `fs/*`, `terminal/*`, or any other method is
 * ALWAYS refused (`-32601 Method not found`) so tools cannot escape the OS sandbox.
 * Mirrors `custom_acp_host_request_allowed` in `bend/custom_acp.bend`.
 */
export function customAcpClientRequestAllowed(method: string): boolean {
  return method === 'session/request_permission';
}

/**
 * Whether an ACP permission option kind is safe for Harness Relay to select on a custom ACP harness.
 * Only `allow_once` and `reject_once` are ever selected; `allow_always` and `reject_always` are NEVER
 * chosen so a custom harness cannot persist permanent allow/deny rules outside Harness Relay's control.
 * Mirrors `custom_acp_permission_option_safe` in `bend/custom_acp.bend`.
 */
export function customAcpPermissionOptionSafe(kind: string): boolean {
  return kind === 'allow_once' || kind === 'reject_once';
}

/**
 * Classifies an ACP session permission config option value (e.g. MiniMax Code's `permissionMode`:
 * `default` / `auto` / `bypassPermissions`) into a coarse security kind for Bend verification.
 */
export type CustomAcpPermConfigKind = 'ask' | 'auto' | 'bypass' | 'other';

export function classifyCustomAcpPermConfig(value: string, label?: string): CustomAcpPermConfigKind {
  const combined = `${value} ${label ?? ''}`;
  if (
    /\b(bypass|bypass[-_ ]?permissions|yolo|full|full[-_ ]?access|always[-_ ]?allow|auto[-_ ]?approve|dangerously|dont[-_ ]?ask|don't\s+ask|never[-_ ]?ask|no[-_ ]?(?:ask|prompt|confirm)|skip[-_ ]?permissions|unrestricted)\b/i.test(
      combined,
    )
  ) {
    return 'bypass';
  }
  if (/\b(auto|auto[-_ ]?edit|auto[-_ ]?accept|accept[-_ ]?edits?|smart)\b/i.test(combined)) return 'auto';
  if (/\b(ask|default|prompt|confirm|manual)\b/i.test(combined)) return 'ask';
  return 'other';
}

/**
 * Whether an ACP permission config option value is safe to select under Harness Relay's permission.
 * Below Full access (`read-only` / `edit`), ONLY explicit ask/default modes are safe so the CLI asks
 * Harness Relay over `session/request_permission` instead of silently bypassing or auto-approving.
 * Mirrors `custom_acp_permission_config_safe` in `bend/custom_acp.bend`.
 */
export function customAcpPermissionConfigSafe(permission: Permission, value: string, label?: string): boolean {
  const kind = classifyCustomAcpPermConfig(value, label);
  if (permission === 'full') return kind === 'bypass';
  return kind === 'ask';
}

/**
 * Whether a provider id may be granted access to a Tool Library item (MCP server, skill,
 * Relay tool group, or per-CLI memory scope).
 * Mirrors `custom_acp_tool_provider_allowed` in `bend/custom_acp.bend`:
 * - Built-in providers are always allowed.
 * - Custom ACP providers (`acp:<slug>`) are allowed iff `<slug>` is currently configured.
 * - Invalid, unconfigured, or deleted provider ids are NEVER allowed.
 */
export function customAcpToolProviderAllowed(provider: string, configuredCustomIds: ReadonlySet<string>): boolean {
  if (isBuiltinProvider(provider)) return true;
  if (isCustomAcpProvider(provider)) return configuredCustomIds.has(customAcpSlug(provider));
  return false;
}

/**
 * Whether a custom ACP harness may receive Harness Relay's own gateway tools (`relayTools`).
 * Mirrors `custom_acp_gateway_allowed` in `bend/custom_acp.bend`:
 * Custom ACP harnesses run inside Harness Relay's OS sandbox below Full access and are never
 * in `GATEWAY_OVER_HTTP`, so gateway tools are NEVER granted in `read-only` or `edit` mode.
 */
export function customAcpGatewayAllowed(permission: Permission, gatewayAvailable: boolean, grantedByTools: boolean): boolean {
  return permission === 'full' && gatewayAvailable && grantedByTools;
}

/** Canonical ordered list of tool-eligible providers: built-in CLIs followed by configured custom ACP harnesses. */
export function allToolProviders(customProviders: readonly CustomAcpProvider[] = []): Provider[] {
  const seen = new Set<string>(PROVIDERS);
  const out: Provider[] = [...PROVIDERS];
  for (const p of customProviders) {
    if (isCustomAcpProvider(p) && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

/** Filters a provider list down to currently valid tool providers in canonical order (deduplicated). */
export function filterKnownToolProviders(input: readonly unknown[], customProviders: readonly CustomAcpProvider[] = []): Provider[] {
  const allowed = allToolProviders(customProviders);
  const wanted = new Set(input.filter((p): p is string => typeof p === 'string'));
  return allowed.filter((p) => wanted.has(p));
}

/** Synthetic model id injected during offline `backend`-mode ACP probes (never a real model). */
export const CUSTOM_ACP_PROBE_MODEL = 'relay-probe-model';

/** True when an advertised model entry came solely from Harness Relay's synthetic backend probe placeholder. */
export function isSyntheticProbeModel(id: string, label?: string): boolean {
  return id.includes(CUSTOM_ACP_PROBE_MODEL) || Boolean(label && label.includes(CUSTOM_ACP_PROBE_MODEL));
}

/** Canonical fingerprint binding a server-verified probe to the exact executable, args, and auth mode. */
export function customAcpFingerprint(bin: string, args: readonly string[], authMode: CustomAcpAuthMode): string {
  return JSON.stringify([bin.trim(), args.map((a) => a), authMode]);
}

/** Derives a valid slug ID from a user-entered harness name (returns empty string if none can be derived). */
export function customAcpSlugFromName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  if (!cleaned) return '';
  if (cleaned.length < 2) return `${cleaned}0`;
  return cleaned;
}

/** Validates a custom ACP harness slug ID: matches regex and never collides with a built-in provider. */
export function validCustomAcpId(id: string): boolean {
  return CUSTOM_ACP_ID_RE.test(id) && !isBuiltinProvider(id) && id !== 'acp' && id !== 'default' && id !== 'probe';
}

/** Validates basic input fields for probing or creating a custom ACP harness; returns an error key if invalid. */
export function validateCustomAcpInput(input: {
  name?: string;
  bin: string;
  args: readonly string[];
  requireName?: boolean;
}): 'needName' | 'nameTooLong' | 'needBin' | 'binTooLong' | 'binInvalid' | 'tooManyArgs' | 'argInvalid' | undefined {
  if (input.requireName) {
    const n = (input.name ?? '').trim();
    if (!n) return 'needName';
    if (n.length > CUSTOM_ACP_LIMITS.maxNameLength) return 'nameTooLong';
  }
  const bin = input.bin.trim();
  if (!bin) return 'needBin';
  if (bin.length > CUSTOM_ACP_LIMITS.maxBinLength) return 'binTooLong';
  if (/[\0\r\n]/.test(bin)) return 'binInvalid';
  if (input.args.length > CUSTOM_ACP_LIMITS.maxArgs) return 'tooManyArgs';
  for (const arg of input.args) {
    if (typeof arg !== 'string' || arg.length > CUSTOM_ACP_LIMITS.maxArgLength || /\0/.test(arg)) return 'argInvalid';
  }
  return undefined;
}

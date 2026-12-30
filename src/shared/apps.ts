import type { Provider, RelayToolGroup } from './types';

/** Official MCP endpoints for the catalog and its saved connections. */
export const APP_SERVERS = {
  notion: 'https://mcp.notion.com/mcp',
  heptabase: 'https://api.heptabase.com/mcp',
  slack: 'https://mcp.slack.com/mcp',
  linear: 'https://mcp.linear.app/mcp',
  sentry: 'https://mcp.sentry.dev/mcp',
  openalex: 'https://mcp.openalex.org/mcp',
  figma: 'https://mcp.figma.com/mcp',
  vercel: 'https://mcp.vercel.com',
  datadog: 'https://mcp.datadoghq.com/v1/mcp',
  atlassian: 'https://mcp.atlassian.com/v2/mcp',
  gitlab: 'https://gitlab.com/api/v4/mcp',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
  miro: 'https://mcp.miro.com/',
  canva: 'https://mcp.canva.com/mcp',
  webflow: 'https://mcp.webflow.com/mcp',
  semrush: 'https://mcp.semrush.com/v1/mcp',
  posthog: 'https://mcp.posthog.com/mcp',
  mixpanel: 'https://mcp.mixpanel.com/mcp',
  amplitude: 'https://mcp.amplitude.com/mcp',
  motherduck: 'https://api.motherduck.com/mcp',
  hex: 'https://app.hex.tech/mcp',
  stripe: 'https://mcp.stripe.com',
  quartr: 'https://mcp.quartr.com/mcp',
  morningstar: 'https://mcp.morningstar.com/mcp',
  factset: 'https://mcp.factset.com/mcp',
  pitchbook: 'https://mcp.pitchbook.com/mcp',
  granola: 'https://mcp.granola.ai/mcp',
  fireflies: 'https://api.fireflies.ai/mcp',
  intercom: 'https://mcp.intercom.com/mcp',
  calendly: 'https://mcp.calendly.com/',
  airtable: 'https://mcp.airtable.com',
  monday: 'https://mcp.monday.com/mcp',
  clickup: 'https://mcp.clickup.com/mcp',
  meshy: 'https://mcp.meshy.ai/mcp',
  tripo3d: 'https://msapi.tripo3d.ai/mcp',
  spline: 'https://mcp.spline.design/mcp',
  scenario: 'https://mcp.scenario.com/mcp',
  expo: 'https://mcp.expo.dev/mcp',
  browserstack: 'https://mcp.browserstack.com/mcp',
  revenuecat: 'https://mcp.revenuecat.ai/mcp',
  launchdarkly: 'https://mcp.launchdarkly.com/mcp',
  espressif: 'https://mcp.espressif.com/docs',
  nordic: 'https://aidev.nordicsemi.com/mcp',
  neon: 'https://mcp.neon.tech/mcp',
  supabase: 'https://mcp.supabase.com/mcp',
  prisma: 'https://mcp.prisma.io/mcp',
  dagster: 'https://mcp.agent.dagster.cloud/mcp',
  greenhouse: 'https://mcp.greenhouse.io/mcp',
  ramp: 'https://mcp.ramp.com/mcp',
  mercury: 'https://mcp.mercury.com/mcp',
  paypal: 'https://mcp.paypal.com/mcp',
  square: 'https://mcp.squareup.com/mcp',
  klaviyo: 'https://mcp.klaviyo.com/mcp',
  mux: 'https://mcp.mux.com',
  sanity: 'https://mcp.sanity.io',
  framer: 'https://mcp.framer.com/mcp',
  honeycomb: 'https://mcp.honeycomb.io/mcp',
  netlify: 'https://netlify-mcp.netlify.app/mcp',
  socket: 'https://mcp.socket.dev/',
  'cloudflare-radar': 'https://radar.mcp.cloudflare.com/mcp',
  'cloudflare-auditlogs': 'https://auditlogs.mcp.cloudflare.com/mcp',
  chainguard: 'https://apk.cgr.dev/mcp',
} as const;

/** Recognize the official Slack host even when a user types a different path or adds a trailing slash. */
export function isSlackMcp(url: string | undefined): boolean {
  return !!url && URL.canParse(url) && new URL(url).hostname.replace(/\.$/, '') === 'mcp.slack.com';
}

export interface HostedAppSpec {
  codexPackage: string;
  codexSlug: string;
  claudeName: string;
  claudeDirectory?: string;
  codexPlugin?: string;
  codexConnector?: string;
  /** True only when Codex exposes a verified read-only self-profile tool for explicit account verification. */
  profileVerification?: true;
}

/** The providers' official directory entries and the exact names/IDs returned by their CLIs.
 * Codex plugin/read supplies the app ID; it is distinct from the plugin's directory ID. */
export const HOSTED_APPS: Record<import('./types').HostedApp, HostedAppSpec> = {
  slack: {
    codexPackage: 'slack@openai-curated-remote',
    codexSlug: 'slack',
    claudeName: 'claude.ai Slack',
    claudeDirectory: '597f662f-36de-437e-836e-5a81013cbfbe',
    codexPlugin: 'plugin_asdk_app_69a1d78e929881919bba0dbda1f6436d',
    codexConnector: 'asdk_app_69a1d78e929881919bba0dbda1f6436d',
    profileVerification: true,
  },
  gmail: {
    codexPackage: 'gmail@openai-curated-remote',
    codexSlug: 'gmail',
    claudeName: 'claude.ai Gmail',
  },
  'google-calendar': {
    codexPackage: 'google-calendar@openai-curated-remote',
    codexSlug: 'google-calendar',
    claudeName: 'claude.ai Google Calendar',
  },
  'google-drive': {
    codexPackage: 'google-drive@openai-curated-remote',
    codexSlug: 'google-drive',
    claudeName: 'claude.ai Google Drive',
  },
  'outlook-mail': {
    codexPackage: 'outlook-email@openai-curated-remote',
    codexSlug: 'outlook-email',
    claudeName: 'claude.ai Microsoft 365',
  },
  'outlook-calendar': {
    codexPackage: 'outlook-calendar@openai-curated-remote',
    codexSlug: 'outlook-calendar',
    claudeName: 'claude.ai Microsoft 365',
  },
};

/**
 * Resolves the effective Codex hosted status after an optional verification pass.
 * Mirrors `hosted_codex_effective_status` in `bend/features.bend`:
 * - Only apps with explicit read-only self-profile verification can be promoted from `available` to `connected`.
 * - Non-profile apps remain `available` even if `verified` is mistakenly passed.
 */
export function hostedCodexEffectiveStatus(
  raw: import('./types').HostedAppStatus,
  hasProfileVerification: boolean,
  profileVerified: boolean,
): import('./types').HostedAppStatus {
  if (raw !== 'available') return raw;
  return hasProfileVerification && profileVerified ? 'connected' : 'available';
}

export const DRAFT_APPS = ['mail', 'calendar', 'teams', 'slack', 'drive', 'notion', 'heptabase', 'obsidian', 'github', 'browser'] as const;
export type DraftApp = (typeof DRAFT_APPS)[number];
export type DraftAppState = 'ready' | 'needs-connection' | 'needs-assistant' | 'needs-install' | 'needs-verification' | 'unavailable';
export type DraftAppAvailability = Record<DraftApp, DraftAppState>;

export const LOCAL_DRAFT_APPS = [
  'mail',
  'calendar',
  'drive',
  'notion',
  'heptabase',
  'obsidian',
  'browser',
] as const satisfies readonly DraftApp[];

/** Built-in Relay tool groups granted to all configured members by default until explicitly changed. */
export const DEFAULT_ENABLED_RELAY_GROUPS = ['browser'] as const satisfies readonly RelayToolGroup[];

export function isDefaultEnabledRelayGroup(group: RelayToolGroup): boolean {
  return (DEFAULT_ENABLED_RELAY_GROUPS as readonly RelayToolGroup[]).includes(group);
}

/**
 * Resolves the effective member providers for a built-in Relay tool group.
 * Mirrors `relay_group_effective_access` in `bend/features.bend`:
 * - An explicitly saved provider list (`stored[group] !== undefined`) always wins, including `[]` to disable.
 * - Otherwise, explicit `onDemand` keeps default grants empty so the lead member attaches it per task.
 * - Otherwise, default-enabled groups (`browser`) are granted to all configured members (`allProviders`).
 * - All other groups default to empty (`[]`) until opted in.
 */
export function resolveRelayGroupProviders(
  group: RelayToolGroup,
  stored: Partial<Record<RelayToolGroup, Provider[]>> | undefined,
  onDemand: readonly RelayToolGroup[] | undefined,
  allProviders: readonly Provider[],
  filter: (list: readonly unknown[]) => Provider[],
): Provider[] {
  if (stored && Object.prototype.hasOwnProperty.call(stored, group) && stored[group] !== undefined) {
    return filter(stored[group]!);
  }
  if (onDemand?.includes(group)) return [];
  if (isDefaultEnabledRelayGroup(group)) return [...allProviders];
  return [];
}

/** Built-in MCP server name for opt-in local Chromium browser connection (`chrome-devtools-mcp`). */
export const LOCAL_CHROME_MCP_NAME = 'local_chrome';

/** Default loopback CDP endpoint for Edge, Brave, Arc, Vivaldi, Chromium, or custom Chrome profiles. */
export const DEFAULT_LOCAL_CDP_URL = 'http://127.0.0.1:9222';

/** Fixed base arguments for `chrome-devtools-mcp` in auto-connect mode with telemetry disabled. */
export const LOCAL_CHROME_MCP_ARGS = [
  '-y',
  'chrome-devtools-mcp@latest',
  '--autoConnect',
  '--no-usage-statistics',
  '--no-performance-crux',
] as const;

/** Builds the fixed `chrome-devtools-mcp` arguments for either `auto` (Chrome 144+) or loopback `cdp` mode. */
export function localChromeMcpArgs(mode: 'auto' | 'cdp', cdpUrl?: string): string[] {
  if (mode === 'cdp' && cdpUrl) {
    return ['-y', 'chrome-devtools-mcp@latest', '--browserUrl', cdpUrl, '--no-usage-statistics', '--no-performance-crux'];
  }
  return [...LOCAL_CHROME_MCP_ARGS];
}

export interface LocalCdpUrlCheckInput {
  isHttp: boolean;
  isLoopbackHost: boolean;
  hasValidPort: boolean;
  isRelayPort: boolean;
  hasCredentialsOrExtra: boolean;
}

/**
 * Pure policy for whether a custom `--browserUrl` CDP endpoint is safe to connect to.
 * Mirrors `local_chrome_cdp_url_allowed` in `bend/security.bend`:
 * strictly `http://` on a loopback host (`127.0.0.1`, `localhost`, `[::1]`) with an explicit port
 * outside Harness Relay's own ports, and with no embedded credentials, path, query, or fragment.
 */
export function localChromeCdpUrlAllowed(o: LocalCdpUrlCheckInput): boolean {
  return o.isHttp && o.isLoopbackHost && o.hasValidPort && !o.isRelayPort && !o.hasCredentialsOrExtra;
}

/**
 * Parses and validates a loopback CDP endpoint URL (e.g. `http://127.0.0.1:9222`), returning its
 * canonical origin (`http://host:port`) when allowed, or `{ error }` explaining why not.
 */
export function parseLocalCdpUrl(
  raw: string,
  relayPorts: readonly number[] = [],
): { url: string; port: number } | { error: 'invalid' | 'relay-port' } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || /\s/.test(trimmed)) return { error: 'invalid' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: 'invalid' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLoopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const isHttp = parsed.protocol === 'http:';
  const port = parsed.port ? Number(parsed.port) : 0;
  const hasValidPort = Number.isInteger(port) && port >= 1 && port <= 65535;
  const isRelayPort = hasValidPort && relayPorts.includes(port);
  const hasCredentialsOrExtra =
    Boolean(parsed.username) ||
    Boolean(parsed.password) ||
    (parsed.pathname !== '' && parsed.pathname !== '/') ||
    Boolean(parsed.search) ||
    Boolean(parsed.hash);
  if (
    !localChromeCdpUrlAllowed({
      isHttp,
      isLoopbackHost,
      hasValidPort,
      isRelayPort,
      hasCredentialsOrExtra,
    })
  ) {
    return { error: isHttp && isLoopbackHost && hasValidPort && isRelayPort && !hasCredentialsOrExtra ? 'relay-port' : 'invalid' };
  }
  return { url: parsed.origin, port };
}

/** Whether an agent CLI can run a stdio MCP server such as `local_chrome` (Copilot ACP takes HTTP/SSE only). */
export function cliSupportsLocalChromeMcp(provider: Provider): boolean {
  return provider !== 'copilot';
}

export interface LocalChromeTurnInput {
  /** User explicitly enabled Advanced: Connect my local browser (default false). */
  enabled: boolean;
  /** This agent has access to the built-in Browser tool group on this turn. */
  hasBrowserAccess: boolean;
  /** Unattended / scheduled run: never allowed to attach to the user's personal browser. */
  unattended: boolean;
  /** Server runs in a local desktop GUI session (not headless, SSH, or container). */
  desktopAvailable: boolean;
  /** `npx` executable was found on PATH. */
  npxAvailable: boolean;
  /** Agent CLI accepts stdio MCP servers. */
  cliSupportsStdioMcp: boolean;
  /** Agent CLI runs stdio MCP servers inside its OS sandbox below full access. */
  sandboxedMcp: boolean;
  /** Turn runs with full access permission. */
  isFullAccess: boolean;
  /** Connection mode configuration is valid (`auto`, or `cdp` with a validated loopback non-Relay URL). */
  modeConfigOk: boolean;
}

/**
 * Single source of truth for whether a turn may attach the opt-in `local_chrome` MCP server.
 * Mirrors `local_chrome_turn_allowed` in `bend/security.bend`:
 * - Strictly opt-in (`enabled` must be true).
 * - Requires Browser access on the turn, a local desktop GUI session, `npx`, a CLI that supports stdio MCP,
 *   and valid connection mode config (`auto` or a validated loopback non-Relay `cdp` URL).
 * - Strictly forbidden on unattended/scheduled runs.
 * - Forbidden below full access for CLIs whose OS sandbox traps stdio MCP servers.
 */
export function localChromeTurnAllowed(o: LocalChromeTurnInput): boolean {
  if (
    !o.enabled ||
    !o.hasBrowserAccess ||
    o.unattended ||
    !o.desktopAvailable ||
    !o.npxAvailable ||
    !o.cliSupportsStdioMcp ||
    !o.modeConfigOk
  ) {
    return false;
  }
  if (o.sandboxedMcp && !o.isFullAccess) return false;
  return true;
}

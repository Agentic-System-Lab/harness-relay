/**
 * Sharing the server with the user's tailnet, for their phone (docs/remote-access.md): the same
 * `tailscale serve --bg <port>` the guide has people type, run from the app's menu.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { isTailscaleIpv4 } from '../shared/previewDomain';
import type { TailscaleDesktopStatus, TailscaleSetupOutcome } from '../shared/types';
import { searchDirs, wslDrives } from './executable';
import { capture, type SpawnResult } from './process';

/** Reads an environment variable (case-insensitively on Windows, where plain objects may keep `Path` or `PROGRAMFILES`). */
function envVar(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (env[name] !== undefined) return env[name];
  if (platform !== 'win32') return undefined;
  const lower = name.toLowerCase();
  return Object.entries(env).find(([k]) => k.toLowerCase() === lower)?.[1];
}

/** Standard Windows Tailscale CLI locations (modern `Tailscale` and legacy `Tailscale IPN`). */
function windowsKnownTailscales(env: NodeJS.ProcessEnv): string[] {
  const roots = [
    envVar(env, 'ProgramFiles', 'win32')?.trim() || 'C:\\Program Files',
    envVar(env, 'ProgramW6432', 'win32'),
    envVar(env, 'ProgramFiles(x86)', 'win32'),
  ]
    .map((r) => r?.trim().replace(/[\\/]+$/, ''))
    .filter((r): r is string => Boolean(r));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    const key = root.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`${root}\\Tailscale\\tailscale.exe`, `${root}\\Tailscale IPN\\tailscale.exe`);
  }
  return out;
}

/** Fixed Windows Tailscale CLI paths reachable from a user's own WSL2 distro (never scans Windows PATH). */
function wslWindowsTailscales(mounts: readonly string[]): string[] {
  const out: string[] = [];
  for (const mount of mounts) {
    out.push(
      posix.join(mount, 'Program Files', 'Tailscale', 'tailscale.exe'),
      posix.join(mount, 'Program Files', 'Tailscale IPN', 'tailscale.exe'),
      posix.join(mount, 'Program Files (x86)', 'Tailscale', 'tailscale.exe'),
      posix.join(mount, 'Program Files (x86)', 'Tailscale IPN', 'tailscale.exe'),
    );
  }
  return out;
}

/** The tailscale command: on PATH, or where the Tailscale apps put it. */
export function findTailscale(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
  mounts: readonly string[] = platform === 'linux' ? wslDrives() : [],
): string | undefined {
  const name = platform === 'win32' ? 'tailscale.exe' : 'tailscale';
  const sep = platform === 'win32' ? ';' : ':';
  // Windows paths keep their own separators, so the parts are joined with `\` there.
  const joinDir = (dir: string) => (platform === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${name}` : posix.join(dir, name));
  const rawPath = envVar(env, 'PATH', platform) ?? '';
  const dirs =
    platform === 'win32'
      ? rawPath
          .split(sep)
          .map((d) =>
            d
              .trim()
              .replace(/^"+|"+$/g, '')
              .trim(),
          )
          .filter(Boolean)
      : searchDirs(rawPath, mounts);
  for (const dir of dirs) {
    const candidate = joinDir(dir);
    if (exists(candidate)) return candidate;
  }
  const known =
    platform === 'darwin'
      ? // The Mac app (standalone or App Store) answers the CLI's commands itself.
        ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']
      : platform === 'win32'
        ? windowsKnownTailscales(env)
        : ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale', ...wslWindowsTailscales(mounts)];
  return known.find((p) => exists(p));
}

export interface TailscaleStatus {
  /** Signed in and connected. */
  running: boolean;
  /** This computer's name in the tailnet (MagicDNS), such as my-computer.tail1234.ts.net. */
  dnsName?: string;
  /** This computer's private Tailscale IPv4 (`100.64.0.0/10`), if connected. */
  tailscaleIpv4?: string;
}

/** Reads `tailscale status --json`. */
export function parseStatus(json: string): TailscaleStatus {
  try {
    const s = JSON.parse(json) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: unknown } };
    const dnsName = s.Self?.DNSName?.trim().replace(/\.$/, '').toLowerCase() || undefined;
    const ips = Array.isArray(s.Self?.TailscaleIPs) ? s.Self.TailscaleIPs : [];
    const tailscaleIpv4 = ips.find((ip): ip is string => typeof ip === 'string' && isTailscaleIpv4(ip));
    return { running: s.BackendState === 'Running', dnsName, ...(tailscaleIpv4 ? { tailscaleIpv4 } : {}) };
  } catch {
    return { running: false };
  }
}

/** Whether a serve handler's target is this computer's `port`. */
function proxiesTo(target: unknown, port: number): boolean {
  if (typeof target !== 'string') return false;
  const m = /^(?:https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])?:?(\d+)\/?$/i.exec(target.trim());
  return !!m && Number(m[2]) === port;
}

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean; HTTP?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown; Path?: string; Text?: string }> }>;
  /** `<name>:<port>` published to the internet (Funnel). */
  AllowFunnel?: Record<string, boolean>;
  /** Ephemeral foreground `tailscale serve` sessions (started without `--bg`), keyed by session ID. */
  Foreground?: Record<string, ServeConfig>;
}

function serveConfig(json: string): ServeConfig | undefined {
  try {
    const config = JSON.parse(json) as ServeConfig | null;
    return config && typeof config === 'object' && !Array.isArray(config) ? config : undefined;
  } catch {
    return undefined;
  }
}

/** Normalizes a Serve `<host>:<port>` key (case-insensitive, stripping any trailing DNS dot before `:`). */
function normalizeHostPort(hostPort: string): string {
  return hostPort
    .trim()
    .toLowerCase()
    .replace(/\.(:|$)/, '$1');
}

/** Parses a Serve `<host>:<port>` key, requiring a non-empty host and valid port 1–65535. */
function parseHostPort(hostPort: string): { normalized: string; host: string; portStr: string } | undefined {
  const normalized = normalizeHostPort(hostPort);
  const m = /^([^:\s]+):([1-9]\d{0,4})$/.exec(normalized);
  if (!m) return undefined;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { normalized, host: m[1]!, portStr: m[2]! };
}

/** Top-level serve configuration plus any active foreground `tailscale serve` sessions. */
function serveLayers(config: ServeConfig): ServeConfig[] {
  const fg = config.Foreground && typeof config.Foreground === 'object' ? Object.values(config.Foreground) : [];
  return [config, ...fg.filter((layer): layer is ServeConfig => Boolean(layer && typeof layer === 'object' && !Array.isArray(layer)))];
}

function hasFunnelOnHostPort(layers: readonly ServeConfig[], normalizedHostPort: string): boolean {
  return layers.some((layer) =>
    Object.entries(layer.AllowFunnel ?? {}).some(([hp, on]) => Boolean(on) && normalizeHostPort(hp) === normalizedHostPort),
  );
}

function hasFunnelOnPort(layers: readonly ServeConfig[], https: number): boolean {
  const suffix = `:${https}`;
  return layers.some((layer) =>
    Object.entries(layer.AllowFunnel ?? {}).some(([hp, on]) => Boolean(on) && normalizeHostPort(hp).endsWith(suffix)),
  );
}

function hasTcpConflict(layers: readonly ServeConfig[], portStr: string): boolean {
  return layers.some((layer) => {
    const listener = layer.TCP?.[portStr];
    return Boolean(listener?.HTTP || listener?.TCPForward);
  });
}

function hasWebConflict(layers: readonly ServeConfig[], normalizedHostPort: string, port: number): boolean {
  return layers.some((layer) =>
    Object.entries(layer.Web ?? {}).some(([hp, web]) => {
      if (normalizeHostPort(hp) !== normalizedHostPort) return false;
      if (Object.keys(web?.Handlers ?? {}).some((path) => path !== '/')) return true;
      const root = web?.Handlers?.['/'];
      return Boolean(root && !proxiesTo(root.Proxy, port));
    }),
  );
}

/** Strict validation for a MagicDNS `.ts.net` hostname (no scheme, port, path, whitespace, or non-ts.net domain). */
const TS_NET_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.ts\.net$/i;

/** Returns canonical lowercase `.ts.net` hostname when valid, otherwise undefined. */
export function normalizeTsNetHost(host: string | undefined): string | undefined {
  const trimmed = host?.trim().replace(/\.$/, '').toLowerCase();
  return trimmed && TS_NET_HOST_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * The address the tailnet reaches `port` at, from `tailscale serve status --json`, together with
 * whether that rule is persistent across computer restarts (top-level `--bg` Web entry) rather than
 * an ephemeral `Foreground` session.
 * Mirrors `tailscale_serve_entry_allowed` in `bend/security.bend`.
 */
export function servedUrlState(json: string, port: number): { url?: string; persistent: boolean } {
  const config = serveConfig(json);
  if (!config) return { persistent: false };
  const layers = serveLayers(config);
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    for (const [hostPort, web] of Object.entries(layer.Web ?? {})) {
      const parsed = parseHostPort(hostPort);
      if (!parsed) continue;
      if (hasTcpConflict(layers, parsed.portStr) || hasFunnelOnHostPort(layers, parsed.normalized)) continue;
      if (hasWebConflict(layers, parsed.normalized, port)) continue;
      const root = web?.Handlers?.['/'];
      if (!root || !proxiesTo(root.Proxy, port)) continue;
      return {
        url: `https://${parsed.host}${parsed.portStr === '443' ? '' : `:${parsed.portStr}`}`,
        persistent: i === 0,
      };
    }
  }
  return { persistent: false };
}

/**
 * The address the tailnet reaches `port` at, from `tailscale serve status --json`, or undefined when
 * the port is not shared. Covers both background (`--bg`) and foreground `tailscale serve` sessions.
 * Mirrors `tailscale_serve_entry_allowed` in `bend/security.bend`.
 */
export function servedUrl(json: string, port: number): string | undefined {
  return servedUrlState(json, port).url;
}

/** The HTTPS ports tried for sharing, in order: Tailscale's usual ones. */
export const HTTPS_PORTS = [443, 8443, 10000] as const;

/**
 * Pick a private HTTPS port where Relay can be the only handler. Leave existing HTTP listeners,
 * TCP forwards, other web handlers, foreground sessions and Funnel ports alone. Return undefined if every port is taken.
 */
export function freeHttpsPort(json: string, port: number): number | undefined {
  const config = serveConfig(json) ?? {};
  const layers = serveLayers(config);
  return HTTPS_PORTS.find((https) => {
    if (hasTcpConflict(layers, String(https))) return false; // the whole port goes elsewhere
    if (hasFunnelOnPort(layers, https)) return false;
    for (const layer of layers) {
      for (const [hostPort, web] of Object.entries(layer.Web ?? {})) {
        if (!normalizeHostPort(hostPort).endsWith(`:${https}`)) continue;
        if (Object.keys(web?.Handlers ?? {}).some((path) => path !== '/')) return false;
        const root = web?.Handlers?.['/'];
        if (root && !proxiesTo(root.Proxy, port)) return false;
      }
    }
    return true;
  });
}

export type PhoneAddressRoute = 'none' | 'desktop-parent' | 'local-tailscale';

/**
 * Where the server resolves the active Tailscale Serve address for pairing QR codes:
 * - `'none'` when `RELAY_ALLOWED_HOSTS` lists no `.ts.net` host (never spawns Tailscale or asks parent);
 * - `'desktop-parent'` when started by the desktop app (so WSL2 asks Windows where Tailscale runs);
 * - `'local-tailscale'` otherwise (`npm start` / standalone server).
 * Mirrors `phone_address_route` in `bend/security.bend`.
 */
export function phoneAddressRoute(extraHosts: readonly string[], hasDesktopParent: boolean): PhoneAddressRoute {
  if (!extraHosts.some((name) => name.trim().toLowerCase().endsWith('.ts.net'))) return 'none';
  return hasDesktopParent ? 'desktop-parent' : 'local-tailscale';
}

/** Resolves the live Tailscale Serve HTTPS address for `port`, via the desktop parent or local `tailscale`. */
export async function resolvePhoneAddress(o: {
  extraHosts: readonly string[];
  port: number;
  askParent?: (port: number) => Promise<string | undefined>;
  localServedUrl: (port: number) => Promise<string | undefined>;
}): Promise<string | undefined> {
  const route = phoneAddressRoute(o.extraHosts, Boolean(o.askParent));
  if (route === 'none') return undefined;
  if (route === 'desktop-parent') return o.askParent!(o.port);
  return o.localServedUrl(o.port);
}

export type SharePlan =
  /** `port` is shared already, at this address. */
  | { kind: 'shared'; url: string }
  /** Share it on this HTTPS port. */
  | { kind: 'share'; https: number }
  /** Every HTTPS port tried shares something else. */
  | { kind: 'ports-taken' }
  /**
   * What the computer shares could not be read (the command failed, timed out or printed something
   * that is not its JSON): nothing is shared then, since it could take over a port in use or Funnel.
   */
  | { kind: 'unknown' };

function statusJsonValid(status: string | undefined): status is string {
  if (status === undefined) return false;
  const trimmed = status.trim();
  return trimmed === '' || trimmed === 'null' || serveConfig(status) !== undefined;
}

/** What "Share with your phone" does, from `tailscale serve status --json` (undefined: it could not be read). */
export function sharePlan(status: string | undefined, port: number): SharePlan {
  if (!statusJsonValid(status)) return { kind: 'unknown' };
  const url = servedUrl(status, port);
  if (url) return { kind: 'shared', url };
  const https = freeHttpsPort(status, port);
  return https === undefined ? { kind: 'ports-taken' } : { kind: 'share', https };
}

/**
 * Like `sharePlan()`, but requires a **persistent** (`--bg`, top-level `Web`) Serve rule before
 * reporting `'shared'`. An ephemeral `Foreground` share is NOT treated as already persistently shared
 * so setup upgrades it to `tailscale serve --bg` (surviving computer restarts).
 * Mirrors `tailscale_persistent_plan` in `bend/security.bend`.
 */
export function persistentSharePlan(status: string | undefined, port: number): SharePlan {
  if (!statusJsonValid(status)) return { kind: 'unknown' };
  const state = servedUrlState(status, port);
  if (state.url && state.persistent) return { kind: 'shared', url: state.url };
  const https = freeHttpsPort(status, port);
  return https === undefined ? { kind: 'ports-taken' } : { kind: 'share', https };
}

/**
 * Whether this computer's 2-step Tailscale setup is complete and will persist across computer restarts:
 * Step 1 (installed & signed in) AND Step 2 (persistent `--bg` Serve rule AND server allows the `.ts.net` host).
 * Mirrors `tailscale_setup_ready` in `bend/security.bend`.
 */
export function isTailscaleSetupReady(o: { installed: boolean; running: boolean; persistent: boolean; hostAllowed: boolean }): boolean {
  return o.installed && o.running && o.persistent && o.hostAllowed;
}

/** A page of Tailscale's that the user must open (to turn Serve or HTTPS on), from a command's output. */
export function tailscaleLink(output: string): string | undefined {
  for (const m of output.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const url = new URL(m[0]);
      if (url.hostname === 'login.tailscale.com' || url.hostname === 'tailscale.com') return url.href;
    } catch {
      /* not a URL */
    }
  }
  return undefined;
}

export type ShareResult =
  | { kind: 'shared'; url?: string }
  /** Serve or HTTPS has to be turned on for the tailnet first, on this page. */
  | { kind: 'needs-approval'; link: string }
  /** On Linux, changing Tailscale's settings takes root, or `tailscale set --operator=$USER`. */
  | { kind: 'access-denied'; output: string }
  | { kind: 'failed'; output: string };

/** What `tailscale serve --bg <port>` did, from its exit and its output. */
export function shareOutcome(r: Pick<SpawnResult, 'code' | 'stdout' | 'stderr' | 'timedOut'>): ShareResult {
  const output = `${r.stdout}\n${r.stderr}`.trim();
  if (r.code === 0 && !r.timedOut) {
    const url = /https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?/i.exec(output)?.[0]?.toLowerCase();
    return { kind: 'shared', url };
  }
  const link = tailscaleLink(output);
  if (link) return { kind: 'needs-approval', link };
  if (/access denied|permission denied|operator/i.test(output)) return { kind: 'access-denied', output };
  return { kind: 'failed', output: output || (r.timedOut ? 'timed out' : `exit code ${r.code}`) };
}

/** The tailscale command, with the environment the app runs the CLIs in. */
export class Tailscale {
  private timeouts: { query: number; share: number };

  constructor(
    readonly bin: string,
    private env: NodeJS.ProcessEnv,
    timeouts: { query?: number; share?: number } = {},
  ) {
    this.timeouts = { query: timeouts.query ?? 8000, share: timeouts.share ?? 20_000 };
  }

  async status(): Promise<TailscaleStatus> {
    try {
      const r = await capture(this.bin, ['status', '--json'], this.env, { timeoutMs: this.timeouts.query, maxCapture: 4 * 1024 * 1024 });
      return parseStatus(r.stdout);
    } catch {
      return { running: false };
    }
  }

  /** `tailscale serve status --json`, or undefined when it cannot be read. */
  async serveStatus(): Promise<string | undefined> {
    try {
      const r = await capture(this.bin, ['serve', 'status', '--json'], this.env, { timeoutMs: this.timeouts.query });
      return r.code === 0 ? r.stdout : undefined;
    } catch {
      return undefined;
    }
  }

  async servedUrl(port: number): Promise<string | undefined> {
    const json = await this.serveStatus();
    return json === undefined ? undefined : servedUrl(json, port);
  }

  /**
   * Shares `port` over HTTPS in the tailnet, on `https` (443 unless something else is shared there);
   * the sharing stays on across restarts (`--bg`).
   */
  async share(port: number, https = 443): Promise<ShareResult> {
    try {
      // When Serve is not enabled yet, the command prints a link and waits: it is stopped after a while.
      const args = ['serve', '--bg', ...(https === 443 ? [] : [`--https=${https}`]), String(port)];
      const r = await capture(this.bin, args, this.env, { timeoutMs: this.timeouts.share });
      return shareOutcome(r);
    } catch (err) {
      return { kind: 'failed', output: (err as Error).message };
    }
  }
}

/** Minimal Tailscale client surface for testing `inspectTailscale()` and `setupPersistentTailscale()`. */
export type TailscaleClient = Pick<Tailscale, 'status' | 'serveStatus' | 'share'>;

/** Probes local Tailscale installation, connection, and whether `port` has a persistent `--bg` Serve rule. */
export async function inspectTailscale(
  tailscale: TailscaleClient | undefined,
  port: number,
  extra?: { openAtLogin?: boolean },
): Promise<TailscaleDesktopStatus> {
  const base = extra?.openAtLogin !== undefined ? { openAtLogin: extra.openAtLogin } : {};
  if (!tailscale) return { installed: false, running: false, persistent: false, ...base };
  const [status, serveJson] = await Promise.all([tailscale.status(), tailscale.serveStatus()]);
  const served = status.running && serveJson !== undefined ? servedUrlState(serveJson, port) : { persistent: false };
  const dnsName = normalizeTsNetHost(status.dnsName);
  return {
    installed: true,
    running: status.running,
    ...(dnsName ? { dnsName } : {}),
    ...(served.url ? { servedUrl: served.url } : {}),
    persistent: served.persistent,
    ...base,
  };
}

/**
 * Configures persistent (`--bg`) Tailscale Serve sharing for `port` and verifies afterward that
 * `tailscale serve status --json` reports a top-level background rule (surviving computer restarts).
 */
export async function setupPersistentTailscale(tailscale: TailscaleClient | undefined, port: number): Promise<TailscaleSetupOutcome> {
  if (!tailscale) return { kind: 'missing' };
  const status = await tailscale.status();
  const dnsName = normalizeTsNetHost(status.dnsName);
  if (!status.running || !dnsName) return { kind: 'not-running' };
  const plan = persistentSharePlan(await tailscale.serveStatus(), port);
  if (plan.kind === 'unknown') return { kind: 'status-unknown' };
  if (plan.kind === 'ports-taken') return { kind: 'ports-taken' };
  if (plan.kind === 'shared') {
    return { kind: 'ready', url: plan.url, dnsName, persistent: true };
  }
  const result = await tailscale.share(port, plan.https);
  if (result.kind === 'needs-approval') return { kind: 'needs-approval', link: result.link };
  if (result.kind === 'access-denied') return { kind: 'access-denied', output: result.output.slice(-800) };
  if (result.kind === 'failed') return { kind: 'failed', output: result.output.slice(-800) };
  // Verify the rule is truly persistent (`--bg`) in `tailscale serve status --json` so it survives a reboot.
  const afterJson = await tailscale.serveStatus();
  const after = afterJson !== undefined ? servedUrlState(afterJson, port) : { persistent: false };
  if (!after.url || !after.persistent) {
    return { kind: 'not-persistent', ...(result.url ? { output: result.url } : {}) };
  }
  return { kind: 'ready', url: after.url, dnsName, persistent: true };
}

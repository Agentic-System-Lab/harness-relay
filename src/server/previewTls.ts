/**
 * Built-in, zero-dependency remote preview HTTPS manager:
 * - Automates wildcard DNS (`DuckDNS` or `Cloudflare`) targeting the computer's private Tailscale IPv4 (`100.64.0.0/10`)
 * - Obtains & auto-renews wildcard TLS certificates (`*.<domain>`) via pure-Node Let's Encrypt ACME v2 DNS-01 (`acme.ts`)
 * - Serves ONLY active managed remote preview hostnames & WebSockets on a dedicated `node:https` listener bound
 *   exclusively to the private Tailscale IPv4 on an unprivileged port (default 8444) — never exposing `/api/*`,
 *   `*.localhost`, or the chat UI
 * - Provides a 3-step automated verification check (`dns`, `tls`, `proxy`) for both automatic and manual domains.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve4, resolve6 } from 'node:dns/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https';
import { Readable, type Duplex } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { connect as tlsConnect } from 'node:tls';
import {
  isTailscaleIpv4,
  isValidPreviewTlsPort,
  normalizeDuckDnsDomain,
  previewTlsBindAllowed,
  validatePreviewDomain,
  validatePreviewDomainSyntax,
} from '../shared/previewDomain';
import {
  PREVIEW_HTTPS_PORT_DEFAULT,
  type PreviewAutoCheckResult,
  type PreviewAutoCheckStepResult,
  type PreviewAutoProvider,
  type PreviewAutoSetupRequest,
  type PreviewAutoSetupView,
  type PreviewDomainSettingsView,
} from '../shared/types';
import { obtainWildcardCertificate, parseCertExpiryMs, type AcmeFetchOptions } from './acme';
import { AppPreviews } from './appPreviews';
import type { Database } from './db';
import { HttpError } from './errors';
import { t } from './i18n';
import {
  cloudflareCreateAcmeTxt,
  cloudflareDeleteRecord,
  cloudflareResolveZone,
  cloudflareUpsertWildcardA,
  duckDnsClearTxt,
  duckDnsSetIp,
  duckDnsSetTxt,
  type PreviewDnsTransport,
} from './previewDns';
import { maskSecret, type SecretStore } from './secrets';
import type { SettingsStore } from './settings';
import type { TailscaleClient } from './tailscale';

const SETTINGS_KEY = 'preview_auto_tls';
const SECRET_TOKEN = 'preview:auto-token';
const SECRET_ACME_KEY = 'preview:acme-key';
const SECRET_TLS_KEY = 'preview:tls-key';
const PROBE_PREFIX = '/.well-known/relay-preview-check/';
const PROBE_TTL_MS = 15_000;
const MAX_ACTIVE_PROBES = 8;
const RENEW_CHECK_MS = 12 * 60 * 60 * 1000;
const RENEW_BEFORE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 10_000;

interface StoredAutoMeta {
  provider: PreviewAutoProvider;
  domain: string;
  port: number;
  targetIp: string;
  certChainPem: string;
  certExpiresAt: number;
}

export interface ActiveProbe {
  nonce: string;
  expectedHost: string;
  port: number;
  expiresAt: number;
}

/** True when `host` refers to `localhost` or any `*.localhost` host (never permitted on the Tailscale HTTPS listener). */
export function isLocalhostPreviewHost(host: string): boolean {
  const clean = host.trim().toLowerCase().split(':')[0]?.replace(/\.$/, '') ?? '';
  return clean === 'localhost' || clean.endsWith('.localhost');
}

/**
 * Strict remote-only host gate for Relay's built-in Tailscale preview HTTPS listener:
 * admits ONLY `p-<hex>.<managedDomain>` (with matching port when `expectedPort` is set),
 * rejecting `*.localhost`, `@`, whitespace, malformed hosts, and any domain other than the active managed domain.
 */
export function isManagedRemotePreviewHost(host: string, managedDomain: string | undefined, expectedPort?: number): boolean {
  if (!host || !managedDomain) return false;
  const raw = host.trim().toLowerCase();
  if (!raw || /[\s@\\/?#]/.test(raw)) return false;
  const cleanDomain = managedDomain.trim().toLowerCase().replace(/\.$/, '');
  if (!validatePreviewDomainSyntax(cleanDomain).ok) return false;
  if (isLocalhostPreviewHost(raw)) return false;
  const m = /^(p-[a-f0-9]+)\.([a-z0-9.-]+?)(?::(\d{1,5}))?$/.exec(raw);
  if (!m) return false;
  const domainPart = m[2]!.replace(/\.$/, '');
  if (domainPart !== cleanDomain) return false;
  if (expectedPort !== undefined) {
    const portPart = m[3] ? Number(m[3]) : 443;
    if (portPart !== expectedPort) return false;
  }
  return true;
}

/** Compares an incoming `Host` header against a probe's expected host, normalizing optional `:443` when port is 443. */
export function probeHostMatches(host: string, expectedHost: string, expectedPort?: number): boolean {
  const norm = (h: string): string => {
    const s = h.trim().toLowerCase();
    if (!s || /[\s@\\/?#]/.test(s)) return '';
    if (expectedPort === 443 && s.endsWith(':443')) return s.slice(0, -4);
    return s;
  };
  const a = norm(host);
  const b = norm(expectedHost);
  return Boolean(a && b && a === b);
}

/**
 * Security gate for requests reaching Relay's preview-only HTTPS listener (`bend/security.bend`:
 * `preview_tls_request_allowed`). Always rejects `*.localhost`; serves ONLY active managed remote
 * preview hostnames or a valid active one-time health probe whose `Host` matches `expectedHost` —
 * never `/api/*`, sign-in, or chat UI routes.
 */
export function previewTlsRequestAllowed(
  isRemotePreviewHost: boolean,
  isLocalhostHost: boolean,
  isValidProbe: boolean,
  probeHostMatchesFlag: boolean,
): boolean {
  if (isLocalhostHost) return false;
  return isRemotePreviewHost || (isValidProbe && probeHostMatchesFlag);
}

/** Constant-time validation of a one-time 3-step health probe path (`/.well-known/relay-preview-check/<nonce>`). */
export function previewProbePathMatch(
  pathname: string,
  probe: Pick<ActiveProbe, 'nonce' | 'expiresAt'> | undefined,
  now = Date.now(),
): boolean {
  if (!probe || now > probe.expiresAt || !pathname.startsWith(PROBE_PREFIX)) return false;
  const candidate = pathname.slice(PROBE_PREFIX.length);
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(probe.nonce, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Removes any accidental occurrences of a raw secret value from error messages before logging or returning to the UI. */
function redactSecret(message: string, secret?: string): string {
  const clean = secret?.trim();
  if (!clean) return message;
  return message.split(clean).join('[redacted]');
}

export interface PreviewTlsManagerOptions {
  secrets?: SecretStore;
  tailscale?: TailscaleClient;
  acme?: AcmeFetchOptions;
  dns?: PreviewDnsTransport;
  /** Override DNS/TLS/HTTP check functions or bind address ONLY in offline tests. */
  testHooks?: {
    bindHost?: string;
    tailscaleIp?: string;
    resolve4?: (host: string) => Promise<string[]>;
    resolve6?: (host: string) => Promise<string[]>;
    probeConnectHost?: string;
    ca?: string | Buffer;
  };
}

/** Convert a Node `IncomingMessage` on the preview-only HTTPS server into a Web `Request` with disconnect abort wiring. */
async function toWebRequest(req: IncomingMessage, res: ServerResponse, host: string): Promise<{ request: Request; cleanup: () => void }> {
  const method = req.method ?? 'GET';
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }
  const ac = new AbortController();
  const onDisconnect = () => {
    if (!res.writableEnded) ac.abort();
  };
  req.once('aborted', onDisconnect);
  res.once('close', onDisconnect);
  const cleanup = () => {
    req.off('aborted', onDisconnect);
    res.off('close', onDisconnect);
  };

  const hasBody = method !== 'GET' && method !== 'HEAD';
  let body: Uint8Array | undefined;
  if (hasBody) {
    const chunks: Buffer[] = [];
    let total = 0;
    const limit = 16 * 1024 * 1024;
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += b.length;
      if (total > limit) {
        cleanup();
        throw new Error('Request body too large');
      }
      chunks.push(b);
    }
    body = Buffer.concat(chunks);
  }
  const url = `https://${host}${req.url ?? '/'}`;
  return {
    request: new Request(url, {
      method,
      headers,
      signal: ac.signal,
      ...(body ? { body: body as BodyInit } : {}),
    }),
    cleanup,
  };
}

/** Streams a Web `Response` to a Node `ServerResponse` (preserving SSE / chunked streaming with backpressure). */
async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  if (res.writableEnded || res.destroyed) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    res.setHeader(key, value);
  });
  if (setCookies.length) res.setHeader('set-cookie', setCookies);
  res.statusCode = response.status;
  if (!response.body) {
    res.end();
    return;
  }
  res.flushHeaders();
  const nodeStream = Readable.fromWeb(response.body as unknown as NodeReadableStream);
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off('finish', onFinish);
      res.off('close', onClose);
      res.off('error', onErr);
      nodeStream.off('error', onErr);
    };
    const onFinish = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      nodeStream.destroy();
      resolve();
    };
    const onErr = (err: Error) => {
      cleanup();
      nodeStream.destroy();
      if (!res.destroyed) res.destroy();
      reject(err);
    };
    res.once('finish', onFinish);
    res.once('close', onClose);
    res.once('error', onErr);
    nodeStream.once('error', onErr);
    nodeStream.pipe(res);
  });
}

export class PreviewTlsManager {
  private server?: HttpsServer;
  private listeningHost?: string;
  private listeningPort?: number;
  private managedDomain?: string;
  private lastError?: string;
  private busy = false;
  private activeProbes = new Map<string, ActiveProbe>();
  private renewTimer?: ReturnType<typeof setInterval>;

  constructor(
    private db: Database,
    private settings: SettingsStore,
    private previews: AppPreviews,
    private opts: PreviewTlsManagerOptions = {},
  ) {}

  isBusy(): boolean {
    return this.busy;
  }

  private loadMeta(): StoredAutoMeta | undefined {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SETTINGS_KEY) as { value?: string } | undefined;
    if (!row?.value) return undefined;
    try {
      const parsed = JSON.parse(row.value) as Partial<StoredAutoMeta>;
      if (
        (parsed.provider !== 'duckdns' && parsed.provider !== 'cloudflare') ||
        typeof parsed.domain !== 'string' ||
        !validatePreviewDomainSyntax(parsed.domain).ok ||
        !isValidPreviewTlsPort(parsed.port) ||
        typeof parsed.targetIp !== 'string' ||
        typeof parsed.certChainPem !== 'string' ||
        typeof parsed.certExpiresAt !== 'number'
      ) {
        return undefined;
      }
      return parsed as StoredAutoMeta;
    } catch {
      return undefined;
    }
  }

  private saveMeta(meta: StoredAutoMeta): void {
    this.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(SETTINGS_KEY, JSON.stringify(meta));
  }

  private deleteMeta(): void {
    this.db.prepare('DELETE FROM app_settings WHERE key = ?').run(SETTINGS_KEY);
  }

  private readSecret(name: string): string | null {
    if (!this.opts.secrets) return null;
    try {
      return this.opts.secrets.get(name);
    } catch {
      return null;
    }
  }

  private writeSecret(name: string, value: string): void {
    if (!this.opts.secrets) {
      throw new HttpError(503, 'Credential storage is not available for saving remote preview tokens and TLS keys.');
    }
    this.opts.secrets.set(name, value);
  }

  private deleteSecret(name: string): void {
    if (!this.opts.secrets) return;
    try {
      this.opts.secrets.delete(name);
    } catch {
      /* ignore */
    }
  }

  /** Non-secret public view for `GET /api/settings/preview-domain` (tokens & private keys are never returned). */
  view(): PreviewAutoSetupView | undefined {
    const meta = this.loadMeta();
    if (!meta) return undefined;
    const token = this.readSecret(SECRET_TOKEN);
    const hasToken = Boolean(token);
    return {
      provider: meta.provider,
      domain: meta.domain,
      port: this.listeningPort ?? meta.port,
      targetIp: meta.targetIp,
      hasToken,
      ...(token ? { tokenMasked: maskSecret(token) } : {}),
      certExpiresAt: meta.certExpiresAt,
      listenerActive: Boolean(this.server?.listening),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  /** Effective non-443 HTTPS port when Relay's built-in preview TLS listener manages `effectiveDomain`. */
  activeHttpsPort(effectiveDomain?: string): number | undefined {
    const meta = this.loadMeta();
    if (!meta || !effectiveDomain) return undefined;
    if (meta.domain !== effectiveDomain.trim().toLowerCase()) return undefined;
    const port = this.listeningPort ?? meta.port;
    return isValidPreviewTlsPort(port) ? port : undefined;
  }

  /** Enriches `SettingsStore.previewDomainView()` with automatic TLS state and detected Tailscale IPv4. */
  async fullView(envDomain?: string): Promise<PreviewDomainSettingsView> {
    const base = this.settings.previewDomainView(envDomain);
    const rawAuto = this.view();
    const auto = rawAuto && base.effective === rawAuto.domain ? rawAuto : undefined;
    const httpsPort = this.activeHttpsPort(base.effective);
    const ts = await this.detectTailscale();
    return {
      ...base,
      ...(httpsPort !== undefined ? { httpsPort } : {}),
      ...(auto ? { auto } : {}),
      ...(ts.ip ? { detectedTailscaleIp: ts.ip } : {}),
      tailscaleRunning: ts.running,
    };
  }

  private pruneExpiredProbes(now = Date.now()): void {
    for (const [key, probe] of this.activeProbes) {
      if (now > probe.expiresAt) this.activeProbes.delete(key);
    }
  }

  /**
   * Answers a matching 15-second single-use `GET` health probe whose `Host` matches `expectedHost`
   * (also called from `app.ts` for manual reverse proxies). Consumes the nonce on first match.
   */
  matchProbe(pathname: string, host: string, method = 'GET'): { ok: true; host: string } | undefined {
    if (method.toUpperCase() !== 'GET') return undefined;
    const now = Date.now();
    this.pruneExpiredProbes(now);
    for (const [key, probe] of this.activeProbes) {
      if (previewProbePathMatch(pathname, probe, now) && probeHostMatches(host, probe.expectedHost, probe.port)) {
        this.activeProbes.delete(key);
        return { ok: true, host: host.toLowerCase() };
      }
    }
    return undefined;
  }

  private async detectTailscale(): Promise<{ running: boolean; ip?: string }> {
    if (this.opts.testHooks?.tailscaleIp) {
      return { running: true, ip: this.opts.testHooks.tailscaleIp };
    }
    if (!this.opts.tailscale) return { running: false };
    const status = await this.opts.tailscale.status();
    return { running: status.running, ...(status.tailscaleIpv4 ? { ip: status.tailscaleIpv4 } : {}) };
  }

  /**
   * Called after `PUT /api/settings/preview-domain` changes or clears the manual domain.
   * If the effective domain no longer matches the Auto HTTPS managed domain, stops the listener,
   * cancels automatic renewal, and clears stored Auto HTTPS state & secrets so renewal never
   * overwrites the user's manual choice.
   */
  async onManualDomainChange(effectiveDomain: string | undefined): Promise<void> {
    const meta = this.loadMeta();
    if (!meta) return;
    if (effectiveDomain && effectiveDomain.trim().toLowerCase() === meta.domain) return;
    await this.stop();
    this.deleteSecret(SECRET_TOKEN);
    this.deleteSecret(SECRET_ACME_KEY);
    this.deleteSecret(SECRET_TLS_KEY);
    this.deleteMeta();
    this.lastError = undefined;
  }

  /** Starts the built-in preview-only HTTPS listener on startup when a valid managed cert is active. */
  async startIfConfigured(envDomain?: string): Promise<void> {
    const meta = this.loadMeta();
    if (!meta) return;
    const effective = this.settings.previewDomain(envDomain);
    if (effective !== meta.domain) return;
    const tlsKeyPem = this.readSecret(SECRET_TLS_KEY);
    if (!tlsKeyPem) {
      this.lastError = 'Saved TLS private key is missing from credential storage. Re-run automatic setup.';
      return;
    }
    // Reconcile bind IP if Tailscale assigned a new IPv4 while the server was stopped.
    let bindIp = meta.targetIp;
    const ts = await this.detectTailscale().catch(() => ({ running: false as const, ip: undefined }));
    if (ts.running && ts.ip && (this.opts.testHooks?.tailscaleIp || isTailscaleIpv4(ts.ip))) {
      bindIp = ts.ip;
    }
    try {
      await this.startListener(bindIp, meta.port, tlsKeyPem, meta.certChainPem, meta.domain);
      if (bindIp !== meta.targetIp) {
        this.saveMeta({ ...meta, targetIp: bindIp });
      }
      this.lastError = undefined;
      this.scheduleRenewal(envDomain);
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error('[preview-tls] could not start preview HTTPS listener:', err);
    }
  }

  private scheduleRenewal(envDomain?: string): void {
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.renewTimer = setInterval(() => {
      const meta = this.loadMeta();
      if (!meta || this.busy) return;
      if (this.settings.previewDomain(envDomain) !== meta.domain) return;
      if (meta.certExpiresAt - Date.now() < RENEW_BEFORE_EXPIRY_MS) {
        void this.renew(envDomain).catch((err) => {
          this.lastError = (err as Error).message;
          console.error('[preview-tls] automatic certificate renewal failed:', err);
        });
      }
    }, RENEW_CHECK_MS);
    this.renewTimer.unref();
  }

  private async startListener(targetIp: string, port: number, keyPem: string, certPem: string, domain: string): Promise<void> {
    const bindHost = this.opts.testHooks?.bindHost ?? targetIp;
    if (!this.opts.testHooks?.bindHost && !previewTlsBindAllowed(bindHost, port)) {
      throw new Error(`Refused to bind preview HTTPS listener on ${bindHost}:${port} (requires Tailscale IPv4 and port 1024-65535).`);
    }
    if (this.server?.listening && this.listeningPort === port && this.listeningHost === bindHost) {
      this.server.setSecureContext({ key: keyPem, cert: certPem });
      this.managedDomain = domain;
      return;
    }
    // Bind the new listener BEFORE stopping the previous one so a port-in-use error never kills a working listener.
    const previous = this.server;
    const server = createHttpsServer({ key: keyPem, cert: certPem, minVersion: 'TLSv1.2' }, (req, res) => {
      void this.handleHttp(req, res).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('Preview error');
        }
      });
    });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const host = (req.headers.host ?? '').toLowerCase();
      const localhostHost = isLocalhostPreviewHost(host);
      const remoteHostMatch = isManagedRemotePreviewHost(host, this.managedDomain, this.listeningPort);
      if (!previewTlsRequestAllowed(remoteHostMatch, localhostHost, false, false)) {
        socket.destroy();
        return;
      }
      this.previews.upgrade(req, socket, head, host, false).catch(() => socket.destroy());
    });
    const boundPort = await new Promise<number>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, bindHost);
    });
    this.server = server;
    this.listeningHost = bindHost;
    this.listeningPort = boundPort;
    this.managedDomain = domain;
    if (previous) {
      await new Promise<void>((resolve) => {
        previous.close(() => resolve());
        previous.closeAllConnections?.();
      });
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = (req.headers.host ?? '').toLowerCase();
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';
    const localhostHost = isLocalhostPreviewHost(host);
    const probe = localhostHost ? undefined : this.matchProbe(pathname, host, method);
    const remoteHostMatch = isManagedRemotePreviewHost(host, this.managedDomain, this.listeningPort);
    if (!previewTlsRequestAllowed(remoteHostMatch, localhostHost, Boolean(probe), Boolean(probe))) {
      res.statusCode = 404;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('Not found');
      return;
    }
    if (probe) {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify(probe));
      return;
    }
    const { request, cleanup } = await toWebRequest(req, res, host);
    try {
      const webRes = await this.previews.fetch(request, host, false);
      await writeWebResponse(res, webRes);
    } finally {
      cleanup();
    }
  }

  private async stopListener(): Promise<void> {
    const current = this.server;
    this.server = undefined;
    this.listeningHost = undefined;
    this.listeningPort = undefined;
    this.managedDomain = undefined;
    if (!current) return;
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
      current.closeAllConnections?.();
    });
  }

  /** One-click automatic DuckDNS / Cloudflare setup: DNS -> ACME DNS-01 -> start listener -> persist encrypted. */
  async setup(
    req: PreviewAutoSetupRequest,
    opts: { envDomain?: string; parentHosts?: readonly string[] } = {},
  ): Promise<PreviewDomainSettingsView> {
    if (this.busy) throw new HttpError(409, t().previewAutoBusy);
    this.busy = true;
    let rawToken = '';
    try {
      // Fail fast before mutating DNS or consuming Let's Encrypt rate limits if credential storage is unavailable.
      if (!this.opts.secrets) {
        throw new HttpError(503, 'Credential storage is not available for saving remote preview tokens and TLS keys.');
      }
      const provider = req.provider;
      if (provider !== 'duckdns' && provider !== 'cloudflare') {
        throw new HttpError(400, t().previewAutoProviderInvalid);
      }
      const port = req.port ?? PREVIEW_HTTPS_PORT_DEFAULT;
      if (!isValidPreviewTlsPort(port)) {
        throw new HttpError(400, t().previewAutoPortInvalid);
      }

      let domain: string;
      let duckLabel = '';
      if (provider === 'duckdns') {
        const norm = normalizeDuckDnsDomain(req.domain ?? '');
        if (!norm.ok) throw new HttpError(400, t().previewAutoDuckDnsInvalid);
        domain = norm.domain;
        duckLabel = norm.label;
      } else {
        const syntax = validatePreviewDomainSyntax(req.domain ?? '');
        if (!syntax.ok) {
          throw new HttpError(400, syntax.error === 'localhost' ? t().previewDomainLocalhost : t().previewDomainInvalid);
        }
        domain = syntax.domain;
      }

      // Enforce SEC-12 same-site isolation against Host and Origin before making any external DNS/ACME calls.
      for (const parentHost of opts.parentHosts ?? []) {
        if (!parentHost) continue;
        const checked = validatePreviewDomain(domain, parentHost);
        if (!checked.ok) {
          throw new HttpError(
            400,
            checked.error === 'same-site'
              ? t().previewDomainSameSite
              : checked.error === 'localhost'
                ? t().previewDomainLocalhost
                : t().previewDomainInvalid,
          );
        }
      }

      const existing = this.loadMeta();
      rawToken = (req.token?.trim() || (existing?.provider === provider ? this.readSecret(SECRET_TOKEN)?.trim() : '')) ?? '';
      if (!rawToken) throw new HttpError(400, t().previewAutoTokenRequired);

      const ts = await this.detectTailscale();
      if (!ts.running || !ts.ip || (!this.opts.testHooks?.tailscaleIp && !isTailscaleIpv4(ts.ip))) {
        throw new HttpError(400, t().previewAutoTailscaleRequired);
      }
      const targetIp = ts.ip;

      // 1. Update wildcard DNS to point to this computer's private Tailscale IPv4.
      let cfZoneId = '';
      if (provider === 'duckdns') {
        await duckDnsSetIp(duckLabel, rawToken, targetIp, this.opts.dns);
      } else {
        const zone = await cloudflareResolveZone(domain, rawToken, this.opts.dns);
        cfZoneId = zone.zoneId;
        await cloudflareUpsertWildcardA(cfZoneId, domain, targetIp, rawToken, this.opts.dns);
      }

      // 2. Obtain wildcard TLS certificate (`*.<domain>`) via pure-Node ACME v2 DNS-01.
      let cfTxtRecordId: string | undefined;
      const existingAccountKey = this.readSecret(SECRET_ACME_KEY) ?? undefined;
      const cert = await obtainWildcardCertificate(
        domain,
        {
          setTxt: async (value) => {
            if (provider === 'duckdns') {
              await duckDnsSetTxt(duckLabel, rawToken, value, this.opts.dns);
            } else {
              cfTxtRecordId = await cloudflareCreateAcmeTxt(cfZoneId, domain, value, rawToken, this.opts.dns);
            }
          },
          clearTxt: async () => {
            if (provider === 'duckdns') {
              await duckDnsClearTxt(duckLabel, rawToken, this.opts.dns);
            } else if (cfTxtRecordId) {
              const id = cfTxtRecordId;
              cfTxtRecordId = undefined;
              await cloudflareDeleteRecord(cfZoneId, id, rawToken, this.opts.dns);
            }
          },
        },
        { ...this.opts.acme, existingAccountKeyPem: existingAccountKey },
      );

      // 3. Bind/reload listener FIRST so a port-in-use error never commits broken DB state or kills a live listener.
      await this.startListener(targetIp, port, cert.privateKeyPem, cert.certChainPem, domain);

      // 4. Persist encrypted secrets, effective domain, and metadata after listener bind succeeds.
      this.writeSecret(SECRET_TOKEN, rawToken);
      this.writeSecret(SECRET_ACME_KEY, cert.accountKeyPem);
      this.writeSecret(SECRET_TLS_KEY, cert.privateKeyPem);
      const saved = this.settings.setPreviewDomain(domain, { envDomain: opts.envDomain, parentHosts: opts.parentHosts });
      if ('error' in saved) throw new HttpError(400, saved.error);

      const meta: StoredAutoMeta = {
        provider,
        domain,
        port: this.listeningPort ?? port,
        targetIp,
        certChainPem: cert.certChainPem,
        certExpiresAt: cert.expiresAt,
      };
      this.saveMeta(meta);
      this.lastError = undefined;
      this.scheduleRenewal(opts.envDomain);
      return this.fullView(opts.envDomain);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const msg = redactSecret((err as Error).message || 'Automatic setup failed.', rawToken);
      this.lastError = msg;
      throw new HttpError(502, msg);
    } finally {
      this.busy = false;
    }
  }

  /** Renews the stored automatic wildcard certificate and hot-reloads the running listener. */
  async renew(envDomain?: string, parentHosts?: readonly string[]): Promise<PreviewDomainSettingsView> {
    const meta = this.loadMeta();
    if (!meta) throw new HttpError(400, t().previewAutoNotConfigured);
    return this.setup({ provider: meta.provider, domain: meta.domain, port: meta.port }, { envDomain, parentHosts });
  }

  /** Stops the preview-only HTTPS listener and deletes stored tokens, TLS keys, and managed domain override. */
  async disable(envDomain?: string): Promise<PreviewDomainSettingsView> {
    if (this.busy) throw new HttpError(409, t().previewAutoBusy);
    await this.stop();
    this.deleteSecret(SECRET_TOKEN);
    this.deleteSecret(SECRET_ACME_KEY);
    this.deleteSecret(SECRET_TLS_KEY);
    this.deleteMeta();
    this.lastError = undefined;
    this.settings.setPreviewDomain(null, { envDomain });
    return this.fullView(envDomain);
  }

  /**
   * 3-step automated verification (`dns`, `tls`, `proxy`) for any configured remote preview domain
   * (works for both one-click DuckDNS/Cloudflare managed TLS and manual reverse proxies).
   */
  async check(effectiveDomain: string | undefined, httpsPort?: number): Promise<PreviewAutoCheckResult> {
    const checkedAt = Date.now();
    const syntax = effectiveDomain ? validatePreviewDomainSyntax(effectiveDomain) : undefined;
    if (!syntax?.ok) {
      throw new HttpError(400, t().previewDomainInvalid);
    }
    const domain = syntax.domain;
    const meta = this.loadMeta();
    const managedAuto = meta && meta.domain === domain ? meta : undefined;
    const port = httpsPort ?? this.activeHttpsPort(domain) ?? 443;
    const testHost = `p-check-${randomBytes(6).toString('hex')}.${domain}`;
    const hostWithPort = port === 443 ? testHost : `${testHost}:${port}`;
    const steps: PreviewAutoCheckStepResult[] = [];

    // Step 1: Wildcard DNS lookup (IPv4 first, IPv6 fallback for manual reverse proxies; exact IP check for Auto HTTPS)
    let resolvedIps: string[] = [];
    try {
      const lookup4 = this.opts.testHooks?.resolve4 ?? resolve4;
      const lookup6 = this.opts.testHooks?.resolve6 ?? resolve6;
      try {
        resolvedIps = await lookup4(testHost);
      } catch (err4) {
        if (managedAuto) throw err4;
        resolvedIps = await lookup6(testHost);
      }
      if (!resolvedIps.length) throw new Error('No DNS A/AAAA records returned');
      if (managedAuto && !resolvedIps.includes(managedAuto.targetIp)) {
        throw new Error(`Resolved ${resolvedIps.join(', ')} instead of Tailscale IP ${managedAuto.targetIp}`);
      }
      steps.push({ id: 'dns', ok: true, detail: t().previewCheckDnsOk(testHost, resolvedIps[0]!) });
    } catch (err) {
      steps.push({ id: 'dns', ok: false, detail: t().previewCheckDnsFail(testHost, (err as Error).message) });
      steps.push({ id: 'tls', ok: false, detail: t().previewCheckSkipped });
      steps.push({ id: 'proxy', ok: false, detail: t().previewCheckSkipped });
      return { ok: false, domain, port, steps, checkedAt };
    }

    // Step 2: Wildcard HTTPS TLS handshake & cert validity
    const connectHost = this.opts.testHooks?.probeConnectHost ?? resolvedIps[0]!;
    const tlsCa = this.opts.testHooks?.ca;
    try {
      const certInfo = await new Promise<{ validTo: string }>((resolve, reject) => {
        const socket = tlsConnect(
          { host: connectHost, port, servername: testHost, rejectUnauthorized: true, ...(tlsCa ? { ca: tlsCa } : {}) },
          () => {
            clearTimeout(timer);
            const peer = socket.getPeerCertificate();
            socket.end();
            if (!peer || !peer.valid_to) return reject(new Error('No peer certificate returned'));
            resolve({ validTo: peer.valid_to });
          },
        );
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error('TLS handshake timed out'));
        }, CHECK_TIMEOUT_MS);
        socket.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      const expiry = parseCertExpiryMsOrDate(certInfo.validTo);
      steps.push({ id: 'tls', ok: true, detail: t().previewCheckTlsOk(domain, expiry) });
    } catch (err) {
      steps.push({ id: 'tls', ok: false, detail: t().previewCheckTlsFail(domain, (err as Error).message) });
      steps.push({ id: 'proxy', ok: false, detail: t().previewCheckSkipped });
      return { ok: false, domain, port, steps, checkedAt };
    }

    // Step 3: Host-preserving single-use GET HTTPS probe directly to Relay (bounded size + hard wall-clock timer)
    const nonce = randomBytes(16).toString('hex');
    this.pruneExpiredProbes();
    while (this.activeProbes.size >= MAX_ACTIVE_PROBES) {
      const oldest = this.activeProbes.keys().next().value;
      if (oldest === undefined) break;
      this.activeProbes.delete(oldest);
    }
    this.activeProbes.set(nonce, { nonce, expectedHost: hostWithPort, port, expiresAt: Date.now() + PROBE_TTL_MS });
    try {
      const body = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(wallTimer);
          fn();
        };
        const req = httpsRequest(
          {
            host: connectHost,
            port,
            servername: testHost,
            path: `${PROBE_PREFIX}${nonce}`,
            method: 'GET',
            headers: { Host: hostWithPort, Connection: 'close' },
            rejectUnauthorized: true,
            ...(tlsCa ? { ca: tlsCa } : {}),
          },
          (res) => {
            const chunks: Buffer[] = [];
            let total = 0;
            res.on('data', (c: Buffer) => {
              total += c.length;
              if (total > 16_384) {
                req.destroy(new Error('HTTPS probe response exceeded size limit'));
                return;
              }
              chunks.push(c);
            });
            res.once('error', (err) => finish(() => reject(err)));
            res.once('end', () => {
              if (res.statusCode !== 200) {
                return finish(() => reject(new Error(`Unexpected HTTP status ${res.statusCode ?? 0}`)));
              }
              finish(() => resolve(Buffer.concat(chunks).toString('utf8')));
            });
          },
        );
        const wallTimer = setTimeout(() => {
          req.destroy(new Error('HTTPS probe timed out'));
        }, CHECK_TIMEOUT_MS);
        req.once('error', (err) => finish(() => reject(err)));
        req.end();
      });
      const parsed = JSON.parse(body) as { ok?: boolean; host?: string };
      if (!parsed.ok || !parsed.host || !probeHostMatches(parsed.host, hostWithPort, port)) {
        throw new Error(`Host header mismatch (expected ${hostWithPort}, received ${parsed.host ?? 'none'})`);
      }
      steps.push({ id: 'proxy', ok: true, detail: t().previewCheckProxyOk(hostWithPort) });
    } catch (err) {
      steps.push({ id: 'proxy', ok: false, detail: t().previewCheckProxyFail(hostWithPort, (err as Error).message) });
    } finally {
      this.activeProbes.delete(nonce);
    }

    return { ok: steps.every((s) => s.ok), domain, port, steps, checkedAt };
  }

  /** Stops the preview-only HTTPS listener and background renewal timer cleanly. */
  async stop(): Promise<void> {
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = undefined;
    }
    this.activeProbes.clear();
    await this.stopListener();
  }
}

function parseCertExpiryMsOrDate(validTo: string): string {
  try {
    const ms = Date.parse(validTo);
    if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10);
  } catch {
    /* ignore */
  }
  return validTo;
}

export { parseCertExpiryMs };

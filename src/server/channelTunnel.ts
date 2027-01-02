import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { ChannelTunnelProvider, ChannelTunnelStatus, InboundChannelKind } from '../shared/types';
import { TRACKING_LIMITS } from '../shared/types';
import { classifySharedIngressPath, externalBotIngressBodyLimit, sharedIngressRoute } from '../shared/externalBots';
import { ISOLATED_CHANNEL_INGEST_RE, isolatedIngressAllowed } from '../shared/workspaceOps';
import { findOnPath } from './executable';
import { killTree, lfLines, runProcess, spawnInteractive } from './process';
import { findTailscale, normalizeTsNetHost, parseStatus } from './tailscale';

const TAILSCALE_FUNNEL_PORT = 8443;
const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const STRIPE_TOLERANCE_SEC = 300;
const TUNNEL_START_TIMEOUT_MS = 20_000;

export interface ChannelAuthHeaders {
  authorization?: string;
  relayToken?: string;
  stripeSignature?: string;
  githubSignature?: string;
  lineSignature?: string;
}

export interface IngressDispatchResult {
  status: number;
  body: Record<string, unknown>;
}

export type IsolatedIngressHandler = (
  channelId: string,
  rawBody: Buffer,
  headers: ChannelAuthHeaders,
) => Promise<IngressDispatchResult> | IngressDispatchResult;

/** Dispatches an allowlisted External Bot request (`/mcp/external*`, `/.well-known/oauth-*`) on the shared isolated ingress. */
export type ExternalBotIngressHandler = (req: Request, meta: { publicOrigin?: string }) => Promise<Response> | Response;

/** Safe request headers forwarded from the isolated public ingress to the External Bots sub-app (strips cookies/forwarding headers). */
const EXTERNAL_BOT_FORWARD_HEADERS = [
  'host',
  'authorization',
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'user-agent',
] as const;

function safeEqualUtf8(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length || a.length % 2 !== 0) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/**
 * Verifies platform native webhook HMAC signatures in constant time over the exact raw request bytes:
 * - Stripe (`Stripe-Signature`: `t=<unix_sec>,v1=<hex>`, enforcing a 5-minute replay window)
 * - GitHub (`X-Hub-Signature-256`: `sha256=<hex>`)
 * - LINE (`X-Line-Signature`: `<base64>`)
 */
export function verifyChannelHmac(
  kind: InboundChannelKind,
  secret: string,
  rawBody: Buffer,
  headers: Pick<ChannelAuthHeaders, 'stripeSignature' | 'githubSignature' | 'lineSignature'>,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret) return false;

  const allowStripe = kind !== 'github' && kind !== 'line';
  const allowGithub = kind !== 'payment' && kind !== 'line';
  const allowLine = kind !== 'payment' && kind !== 'github';

  if (allowStripe && headers.stripeSignature) {
    const parts = headers.stripeSignature.split(',').map((s) => s.trim());
    let ts: number | undefined;
    const v1s: string[] = [];
    for (const part of parts) {
      const [k, v] = part.split('=');
      if (k === 't' && v && /^\d+$/.test(v)) ts = Number(v);
      else if (k === 'v1' && v) v1s.push(v);
    }
    if (ts !== undefined && v1s.length > 0 && Math.abs(nowSec - ts) <= STRIPE_TOLERANCE_SEC) {
      const expected = createHmac('sha256', secret).update(`${ts}.`).update(rawBody).digest('hex');
      if (v1s.some((sig) => safeEqualHex(expected, sig))) return true;
    }
  }

  if (allowGithub && headers.githubSignature) {
    const m = /^sha256=([0-9a-f]{64})$/i.exec(headers.githubSignature.trim());
    if (m) {
      const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
      if (safeEqualHex(expected, m[1]!)) return true;
    }
  }

  if (allowLine && headers.lineSignature) {
    const expected = createHmac('sha256', secret).update(rawBody).digest('base64');
    if (safeEqualUtf8(expected, headers.lineSignature.trim())) return true;
  }

  return false;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

/** Reads an HTTP request body up to `maxBytes` bytes; resolves `null` if the limit is exceeded. */
export function readNodeBodyLimited(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const clHeader = req.headers['content-length'];
    if (typeof clHeader === 'string' && /^\d+$/.test(clHeader) && Number(clHeader) > maxBytes) {
      req.resume();
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        chunks.length = 0;
        req.resume();
        finish(() => resolve(null));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      finish(() => resolve(Buffer.concat(chunks)));
    });
    req.on('close', () => {
      if (!req.complete) finish(() => reject(new Error('Client closed connection before body completed')));
    });
    req.on('error', (err) => {
      finish(() => reject(err));
    });
  });
}

function headerStr(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
}

/**
 * Shared isolated public HTTPS ingress + one-click tunnel manager for BOTH Inbound Channels and External Bots.
 *
 * Security model (5 defenses):
 * 1. Never exposes the main Harness Relay server (`:8787`). Runs a dedicated loopback-only HTTP server
 *    on an ephemeral port (`127.0.0.1:0`) that ONLY routes two mutually disjoint, allowlisted surfaces
 *    (`sharedIngressRoute` in `bend/external_bots.bend`):
 *    - Inbound Channels: `POST /api/channels/<uuid>/ingest`
 *    - External Bots (only when enabled): `POST /mcp/external`, `/mcp/external/oauth/*`, `/.well-known/oauth-*`
 *    Every other method or path (`/`, `/api/*`, browser sessions, settings) immediately receives `404`.
 * 2. Strict `Content-Type` / body byte caps (`TRACKING_LIMITS.eventBytes` for channels; 256 KB MCP / 32 KB OAuth).
 * 3. Mandatory per-surface cryptographic verification (Bearer SHA-256 / Stripe-GitHub-LINE HMAC for channels;
 *    OAuth 2.1 PKCE S256 / Bearer SHA-256 for external bots).
 * 4. Off by default; starts only on explicit user action (`POST /api/channels/tunnel/start`) via
 *    `cloudflared` (tracked child via `process.ts`) or `tailscale funnel --bg --https=8443` (never `:443`).
 * 5. Cleanly closes the ingress server and stops the tunnel on `stop()` / server shutdown.
 */
export class ChannelTunnelService {
  private ingressServer?: Server;
  private ingressPort?: number;
  private ingressHandler?: IsolatedIngressHandler;
  private externalBotHandler?: ExternalBotIngressHandler;
  private externalBotsEnabled?: () => boolean;
  private state: ChannelTunnelStatus['state'] = 'off';
  private provider?: ChannelTunnelProvider;
  private publicUrl?: string;
  private error?: string;
  private cloudflaredChild?: ChildProcess;
  private cloudflaredHomeDir?: string;
  private inflightStart?: Promise<ChannelTunnelStatus>;
  private inflightStop?: Promise<void>;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  activeIngressPort(): number | undefined {
    return this.ingressPort;
  }

  /** Active public HTTPS URL when the shared tunnel is running (undefined when off or starting). */
  activePublicUrl(): string | undefined {
    return this.state === 'running' ? this.publicUrl : undefined;
  }

  /** Active tunnel provider when running (`cloudflared` or `tailscale`). */
  activeProvider(): ChannelTunnelProvider | undefined {
    return this.state === 'running' ? this.provider : undefined;
  }

  setIngressHandler(handler: IsolatedIngressHandler): void {
    this.ingressHandler = handler;
  }

  /** Wires the opt-in External Bots isolated Hono sub-app onto the same public ingress without touching main `/api/*`. */
  setExternalBotHandler(handler: ExternalBotIngressHandler, isEnabled: () => boolean): void {
    this.externalBotHandler = handler;
    this.externalBotsEnabled = isEnabled;
  }

  /** Starts (or reuses) the isolated loopback-only ingress HTTP server. Exposed for tests too. */
  async ensureIngressServer(): Promise<number> {
    if (this.ingressServer && this.ingressPort) return this.ingressPort;
    const server = createServer((req, res) => {
      void this.handleIngressRequest(req, res);
    });
    // Tight Slowloris / connection limits for an internet-reachable receiver.
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.keepAliveTimeout = 5_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    if (!addr || typeof addr !== 'object') {
      server.close();
      throw new Error('Could not determine isolated ingress port.');
    }
    this.ingressServer = server;
    this.ingressPort = addr.port;
    return addr.port;
  }

  private async handleIngressRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    const rawPath = rawUrl.split('?')[0] ?? '/';
    const pathKind = classifySharedIngressPath(rawPath);

    if (pathKind === 'channel_ingest') {
      const match = ISOLATED_CHANNEL_INGEST_RE.exec(rawPath);
      if (method !== 'POST' || !match) {
        return sendJson(res, 404, { error: 'Not found' });
      }
      const contentType = headerStr(req, 'content-type') ?? '';
      const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (mediaType !== 'application/json') {
        return sendJson(res, 415, { error: 'Content-Type must be application/json' });
      }
      let rawBody: Buffer | null;
      try {
        rawBody = await readNodeBodyLimited(req, TRACKING_LIMITS.eventBytes);
      } catch {
        return sendJson(res, 400, { error: 'Could not read request body' });
      }
      if (rawBody === null) {
        return sendJson(res, 413, { error: 'Payload too large' });
      }
      if (
        !isolatedIngressAllowed({
          method,
          path: rawPath,
          contentType,
          bodyWithinLimit: true,
          authOk: true,
        }) ||
        sharedIngressRoute({
          path: rawPath,
          method,
          externalBotsEnabled: Boolean(this.externalBotsEnabled?.()),
          channelRequestOk: true,
          bodyWithinLimit: true,
        }) !== 'channel'
      ) {
        return sendJson(res, 404, { error: 'Not found' });
      }
      if (!this.ingressHandler) {
        return sendJson(res, 503, { error: 'Channel ingress unavailable' });
      }
      try {
        const result = await this.ingressHandler(match[1]!, rawBody, {
          authorization: headerStr(req, 'authorization'),
          relayToken: headerStr(req, 'x-relay-token'),
          stripeSignature: headerStr(req, 'stripe-signature'),
          githubSignature: headerStr(req, 'x-hub-signature-256'),
          lineSignature: headerStr(req, 'x-line-signature'),
        });
        return sendJson(res, result.status, result.body);
      } catch (err) {
        console.error('[channelTunnel] isolated ingress error:', err);
        return sendJson(res, 500, { error: 'Internal error' });
      }
    }

    if (pathKind === 'external_bot_get' || pathKind === 'external_bot_post') {
      const enabled = Boolean(this.externalBotHandler && this.externalBotsEnabled?.());
      const route = sharedIngressRoute({
        path: rawPath,
        method,
        externalBotsEnabled: enabled,
        channelRequestOk: false,
        bodyWithinLimit: true,
      });
      if (route !== 'external_bot' || !this.externalBotHandler) {
        return sendJson(res, 404, { error: enabled ? 'Not found' : 'External bots are disabled' });
      }
      let rawBody: Buffer | undefined;
      if (method === 'POST') {
        const limit = externalBotIngressBodyLimit(rawPath);
        try {
          const read = await readNodeBodyLimited(req, limit);
          if (read === null) {
            return sendJson(res, 413, { error: 'Payload too large' });
          }
          rawBody = read;
        } catch {
          return sendJson(res, 400, { error: 'Could not read request body' });
        }
      }
      try {
        const headers = new Headers();
        for (const name of EXTERNAL_BOT_FORWARD_HEADERS) {
          const val = headerStr(req, name);
          if (val !== undefined) headers.set(name, val);
        }
        const hostForUrl = headers.get('host') || '127.0.0.1';
        const webReq = new Request(`http://${hostForUrl}${rawUrl}`, {
          method,
          headers,
          ...(rawBody !== undefined ? { body: new Uint8Array(rawBody) } : {}),
        });
        const response = await this.externalBotHandler(webReq, { publicOrigin: this.activePublicUrl() });
        const outHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          outHeaders[key] = value;
        });
        const buf = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, outHeaders);
        res.end(buf);
        return;
      } catch (err) {
        console.error('[channelTunnel] external-bot ingress error:', err);
        return sendJson(res, 500, { error: 'Internal error' });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  private async probeAvailable(): Promise<ChannelTunnelStatus['available']> {
    const cloudflared = Boolean(findOnPath('cloudflared', this.env, process.platform));
    const tsBin = findTailscale(this.env);
    let tailscaleHost: string | undefined;
    if (tsBin) {
      try {
        const res = await runProcess({
          bin: tsBin,
          args: ['status', '--json'],
          cwd: process.cwd(),
          env: this.env,
          timeoutMs: 4000,
          maxCapture: 128 * 1024,
        });
        if (res.code === 0) {
          const parsed = parseStatus(res.stdout);
          if (parsed.running) tailscaleHost = normalizeTsNetHost(parsed.dnsName);
        }
      } catch {
        /* ignore probe errors */
      }
    }
    return {
      cloudflared,
      tailscale: Boolean(tsBin && tailscaleHost),
      ...(tailscaleHost ? { tailscaleHost } : {}),
    };
  }

  async status(): Promise<ChannelTunnelStatus> {
    const available = await this.probeAvailable();
    return {
      state: this.state,
      ...(this.provider ? { provider: this.provider } : {}),
      ...(this.publicUrl ? { publicUrl: this.publicUrl } : {}),
      ...(this.ingressPort ? { ingressPort: this.ingressPort } : {}),
      ...(this.error ? { error: this.error } : {}),
      available,
    };
  }

  async start(requested: 'auto' | ChannelTunnelProvider = 'auto'): Promise<ChannelTunnelStatus> {
    if (this.inflightStart) return this.inflightStart;
    if (this.inflightStop) await this.inflightStop;
    if (this.state === 'running' && this.publicUrl) return this.status();
    const run = this.startInternal(requested).finally(() => {
      if (this.inflightStart === run) this.inflightStart = undefined;
    });
    this.inflightStart = run;
    return run;
  }

  private async startInternal(requested: 'auto' | ChannelTunnelProvider): Promise<ChannelTunnelStatus> {
    await this.stopInternal();
    const available = await this.probeAvailable();
    const chosen: ChannelTunnelProvider | undefined =
      requested === 'auto' ? (available.cloudflared ? 'cloudflared' : available.tailscale ? 'tailscale' : undefined) : requested;

    if (!chosen) {
      this.state = 'error';
      this.error = 'No tunnel CLI found. Install cloudflared (recommended) or sign in to Tailscale first.';
      return this.status();
    }

    this.state = 'starting';
    this.provider = chosen;
    this.error = undefined;

    try {
      const port = await this.ensureIngressServer();
      if (chosen === 'cloudflared') {
        const bin = findOnPath('cloudflared', this.env, process.platform);
        if (!bin) throw new Error('cloudflared is not installed on PATH.');
        const url = await this.startCloudflared(bin, port);
        this.publicUrl = url;
        this.state = 'running';
      } else {
        const bin = findTailscale(this.env);
        if (!bin || !available.tailscaleHost) {
          throw new Error('Tailscale is not running or has no HTTPS .ts.net hostname.');
        }
        const res = await runProcess({
          bin,
          args: ['funnel', '--bg', `--https=${TAILSCALE_FUNNEL_PORT}`, `http://127.0.0.1:${port}`],
          cwd: process.cwd(),
          env: this.env,
          timeoutMs: 15_000,
          maxCapture: 16 * 1024,
        });
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || res.stdout.trim() || 'Could not enable Tailscale Funnel on port 8443.');
        }
        this.publicUrl = `https://${available.tailscaleHost}:${TAILSCALE_FUNNEL_PORT}`;
        this.state = 'running';
      }
      return this.status();
    } catch (err) {
      await this.stopInternal();
      this.state = 'error';
      this.error = (err as Error).message;
      return this.status();
    }
  }

  private startCloudflared(bin: string, port: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      // Run cloudflared with an empty temporary HOME/USERPROFILE so an existing user
      // ~/.cloudflared/config.yml (e.g. a named tunnel whose ingress ends in http_status:404)
      // never overrides the Quick Tunnel's --url target.
      const cleanHome = mkdtempSync(join(tmpdir(), 'relay-cf-quick-'));
      this.cloudflaredHomeDir = cleanHome;
      const isolatedEnv: NodeJS.ProcessEnv = { ...this.env, HOME: cleanHome, USERPROFILE: cleanHome };
      const cleanupHome = () => {
        if (this.cloudflaredHomeDir === cleanHome) this.cloudflaredHomeDir = undefined;
        try {
          rmSync(cleanHome, { recursive: true, force: true });
        } catch {
          /* ignore temp cleanup errors */
        }
      };
      const child = spawnInteractive(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], isolatedEnv);
      this.cloudflaredChild = child;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killTree(child, 'SIGTERM');
        cleanupHome();
        reject(new Error('Timed out waiting for Cloudflare Quick Tunnel URL.'));
      }, TUNNEL_START_TIMEOUT_MS);

      const onLine = (line: string) => {
        const m = TRY_CLOUDFLARE_RE.exec(line);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[0].toLowerCase());
        }
      };
      const outLines = lfLines(onLine);
      const errLines = lfLines(onLine);
      child.stdout?.on('data', (chunk: Buffer) => outLines.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => errLines.push(chunk));
      child.once('error', (err) => {
        cleanupHome();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      child.once('close', (code) => {
        cleanupHome();
        if (this.cloudflaredChild === child) {
          this.cloudflaredChild = undefined;
          if (this.state === 'running') {
            this.state = 'off';
            this.publicUrl = undefined;
          }
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited before opening a tunnel (code ${code ?? 'unknown'}).`));
        }
      });
    });
  }

  async stop(): Promise<ChannelTunnelStatus> {
    if (this.inflightStart) {
      await this.inflightStart.catch(() => undefined);
    }
    if (this.inflightStop) {
      await this.inflightStop;
      return this.status();
    }
    const run = this.stopInternal().finally(() => {
      if (this.inflightStop === run) this.inflightStop = undefined;
    });
    this.inflightStop = run;
    await run;
    return this.status();
  }

  private async stopInternal(): Promise<void> {
    if (this.cloudflaredChild) {
      const child = this.cloudflaredChild;
      this.cloudflaredChild = undefined;
      killTree(child, 'SIGTERM');
    }
    if (this.cloudflaredHomeDir) {
      const dir = this.cloudflaredHomeDir;
      this.cloudflaredHomeDir = undefined;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore temp cleanup errors */
      }
    }
    if (this.provider === 'tailscale' && this.state === 'running') {
      const bin = findTailscale(this.env);
      if (bin) {
        await runProcess({
          bin,
          args: ['funnel', `--https=${TAILSCALE_FUNNEL_PORT}`, 'off'],
          cwd: process.cwd(),
          env: this.env,
          timeoutMs: 8000,
          maxCapture: 4096,
        }).catch(() => undefined);
      }
    }
    if (this.ingressServer) {
      const srv = this.ingressServer;
      this.ingressServer = undefined;
      this.ingressPort = undefined;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    this.state = 'off';
    this.provider = undefined;
    this.publicUrl = undefined;
    this.error = undefined;
  }
}

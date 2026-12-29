import { createHash, randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { DEFAULT_COST_PROXY_MAX_BODY_MB, type CompactionUsage } from '../shared/types';
import {
  BlockPatchStore,
  looksLikeErrorOutput,
  type CompactionLevel,
  type CompactionOptions,
  type PatchStoreStats,
} from './toolOutputCompact';
import { isLoopbackHost, relayPorts } from './relaySandbox';
import { getWslHostBridge, wslBridgeCreateConnection } from './wslHostBridge';

/**
 * Phase 2 (Loopback LLM Interposition Proxy):
 * Pure Node.js HTTP proxy bound strictly to `127.0.0.1` that intercepts outbound LLM requests
 * (Anthropic Messages, OpenAI Chat Completions, OpenAI Responses), applies deterministic zero-cache-
 * invalidation Tool Output Compaction via a per-session BlockPatchStore, streams upstream responses
 * back transparently, and captures exact provider token usage & prompt-cache prefix stability metrics.
 */

export type ProxyDialect = 'anthropic' | 'openai-chat' | 'openai-responses' | 'passthrough';

/**
 * Pure loopback proxy admission rule (mirrored in `bend/cost_optimization.bend`):
 * admits ONLY loopback Host requests with NO Origin header targeting an active registered route.
 */
export function proxyRequestAdmitted(o: { loopbackHost: boolean; hasOrigin: boolean; knownRoute: boolean }): boolean {
  return o.loopbackHost && !o.hasOrigin && o.knownRoute;
}

/**
 * Pure route eligibility rule (mirrored in `bend/cost_optimization.bend`):
 * routes traffic through the cost proxy ONLY when the proxy is listening and the target is a
 * user-configured custom endpoint, a supported first-party CLI upstream (Claude Code Anthropic,
 * Codex OpenAI API-key, or Grok first-party), or an open agent's configured API backend
 * (`openai`, `anthropic`, `xai`).
 */
export function proxyRouteEligible(o: {
  proxyReady: boolean;
  isCustomEndpoint: boolean;
  isSupportedFirstParty: boolean;
  isOpenApiBackend: boolean;
}): boolean {
  return o.proxyReady && (o.isCustomEndpoint || o.isSupportedFirstParty || o.isOpenApiBackend);
}

/**
 * Pure per-call savings accounting gate (mirrored in `bend/cost_optimization.bend` as `proxy_call_counts_savings`):
 * credits saved characters ONLY for non-passthrough LLM requests that received a successful 2xx response
 * and actually avoided at least one character of tool output.
 */
export function proxyCallCountsSavings(o: { isPassthrough: boolean; statusOk: boolean; hasSavedChars: boolean }): boolean {
  return !o.isPassthrough && o.statusOk && o.hasSavedChars;
}

export interface LlmCallRecord {
  index: number;
  dialect: ProxyDialect;
  path: string;
  model?: string;
  status: number;
  durationMs: number;
  requestBytesBefore: number;
  requestBytesAfter: number;
  toolBlocksCompactedThisTurn: number;
  savedCharsThisCall: number;
  prefixStable: boolean | null;
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

export interface ProxyRouteMetrics {
  routeId: string;
  upstream: string;
  level: CompactionLevel;
  llmCalls: number;
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  prefixStableTurns: number;
  prefixDriftTurns: number;
  /** Cumulative tool-output characters avoided across successful (2xx) non-passthrough LLM calls on this route. */
  requestSavedChars: number;
  patchStats: PatchStoreStats;
  calls: LlmCallRecord[];
}

export interface ProxyRouteHandle {
  /** Base URL to hand to the CLI (e.g. `http://127.0.0.1:<port>/r/<token>`). */
  baseUrl: string;
  routeId: string;
  metrics(): ProxyRouteMetrics;
  close(): void;
}

interface ActiveRoute {
  id: string;
  upstream: string;
  level: CompactionLevel;
  store: BlockPatchStore;
  /**
   * Serialized (`cache_control`-stripped) message hashes per conversation thread root (`messageHashes[0]`)
   * from the previous successful 2xx call, isolating main turns from auxiliary/subagent threads on the same route.
   */
  prefixBaselines: Map<string, string[]>;
  prefixStableTurns: number;
  prefixDriftTurns: number;
  totalCalls: number;
  totalInputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalRequestSavedChars: number;
  calls: LlmCallRecord[];
}

const MAX_RECORDED_CALLS = 200;
const MAX_PREFIX_BASELINES = 16;
const DEFAULT_MAX_BODY_BYTES = DEFAULT_COST_PROXY_MAX_BODY_MB * 1024 * 1024;
const HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'accept-encoding',
  'proxy-connection',
  'upgrade',
]);

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}

/** Recursively omit Anthropic's ephemeral `cache_control` breakpoint keys so breakpoint moves do not look like prefix drift. */
function stripCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCacheControl);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'cache_control') continue;
      out[k] = stripCacheControl(v);
    }
    return out;
  }
  return value;
}

function hashMessageForPrefix(message: unknown): string {
  return sha256(JSON.stringify(stripCacheControl(message)));
}

function summarizeToolInput(name: string, input: unknown): string {
  if (!input || typeof input !== 'object') return name;
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'pattern', 'command', 'cmd', 'sql', 'url']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      const s = val.trim().replace(/\s+/g, ' ');
      return `${name} ${s.length > 48 ? `${s.slice(0, 47)}…` : s}`;
    }
  }
  return name;
}

export function detectDialect(pathname: string): ProxyDialect {
  if (/\/(?:v1\/)?messages\/?$/.test(pathname)) return 'anthropic';
  if (/\/chat\/completions\/?$/.test(pathname)) return 'openai-chat';
  if (/\/responses\/?$/.test(pathname)) return 'openai-responses';
  return 'passthrough';
}

/**
 * Safely resolve an incoming proxy sub-path against a pinned upstream base URL.
 * Rejects path-traversal segments (`..`) and deduplicates a `/v1` segment when the pinned
 * upstream already ends in `/v1` (e.g., Ollama/vLLM/LM Studio endpoints with Claude Code).
 */
export function resolveProxyTargetUrl(upstream: string, restPath: string): string | undefined {
  const qIdx = restPath.indexOf('?');
  const rawPathname = qIdx >= 0 ? restPath.slice(0, qIdx) : restPath;
  const query = qIdx >= 0 ? restPath.slice(qIdx) : '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return undefined;
  }
  const segments = decoded.split('/');
  if (segments.some((s) => s === '..' || s.includes('\\'))) return undefined;
  let normalizedPath = rawPathname.startsWith('/') ? rawPathname : `/${rawPathname}`;
  if (/\/v1$/i.test(upstream) && /^\/v1(?:\/|$)/i.test(normalizedPath)) {
    normalizedPath = normalizedPath.slice(3) || '/';
  }
  return `${upstream}${normalizedPath}${query}`;
}

/**
 * Rewrite tool output blocks in a parsed LLM request body using the route's BlockPatchStore.
 * Pure & idempotent: returns mutated copy plus per-turn stats and message hashes for prefix checks.
 */
export function rewriteRequestPayload(
  dialect: ProxyDialect,
  payload: Record<string, unknown>,
  store: BlockPatchStore,
): { payload: Record<string, unknown>; compactedThisTurn: number; savedCharsThisCall: number; messageHashes: string[] } {
  let compactedThisTurn = 0;
  let savedCharsThisCall = 0;

  if (dialect === 'anthropic' && Array.isArray(payload.messages)) {
    const toolLabels = new Map<string, string>();
    const messages = payload.messages as Array<Record<string, unknown>>;

    // First pass: collect tool_use labels so pointers name the source tool & file.
    for (const msg of messages) {
      if (!Array.isArray(msg.content)) continue;
      for (const block of msg.content as Array<Record<string, unknown>>) {
        if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
          toolLabels.set(block.id, summarizeToolInput(block.name, block.input));
        }
      }
    }

    // Second pass: compact tool_result blocks via BlockPatchStore, restricting pointers to earlier
    // tool outputs actually visible in THIS request's messages (protects subagents & post-compaction).
    const visibleCallIds = new Set<string>();
    const nextMessages = messages.map((msg) => {
      if (!Array.isArray(msg.content)) return msg;
      let msgChanged = false;
      const nextContent = (msg.content as Array<Record<string, unknown>>).map((block) => {
        if (block?.type !== 'tool_result') return block;
        const toolUseId = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
        const isError = Boolean(block.is_error);
        const label = toolLabels.get(toolUseId) ?? '';

        if (typeof block.content === 'string') {
          const res = store.compactBlock(toolUseId, block.content, { label, isError, visibleCallIds });
          visibleCallIds.add(toolUseId);
          if (res.changed) {
            msgChanged = true;
            if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
            if (!res.cached) compactedThisTurn++;
            return { ...block, content: res.text };
          }
          return block;
        }
        if (Array.isArray(block.content)) {
          let partChanged = false;
          const nextParts = (block.content as Array<Record<string, unknown>>).map((part, idx) => {
            if (part?.type !== 'text' || typeof part.text !== 'string') return part;
            const partId = `${toolUseId}#${idx}`;
            const res = store.compactBlock(partId, part.text, { label, isError, visibleCallIds });
            visibleCallIds.add(partId);
            if (res.changed) {
              partChanged = true;
              if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
              if (!res.cached) compactedThisTurn++;
              return { ...part, text: res.text };
            }
            return part;
          });
          if (partChanged) {
            msgChanged = true;
            return { ...block, content: nextParts };
          }
        }
        return block;
      });
      return msgChanged ? { ...msg, content: nextContent } : msg;
    });

    const nextPayload =
      compactedThisTurn > 0 || nextMessages.some((m, i) => m !== messages[i]) ? { ...payload, messages: nextMessages } : payload;
    const messageHashes = nextMessages.map(hashMessageForPrefix);
    return { payload: nextPayload, compactedThisTurn, savedCharsThisCall, messageHashes };
  }

  if (dialect === 'openai-chat' && Array.isArray(payload.messages)) {
    const toolLabels = new Map<string, string>();
    const messages = payload.messages as Array<Record<string, unknown>>;

    for (const msg of messages) {
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls as Array<Record<string, unknown>>) {
          const fn = tc?.function as Record<string, unknown> | undefined;
          if (typeof tc?.id === 'string' && typeof fn?.name === 'string') {
            let parsedArgs: unknown;
            try {
              parsedArgs = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : fn.arguments;
            } catch {
              parsedArgs = undefined;
            }
            toolLabels.set(tc.id, summarizeToolInput(fn.name, parsedArgs));
          }
        }
      }
    }

    const visibleCallIds = new Set<string>();
    const nextMessages = messages.map((msg) => {
      if (msg.role !== 'tool') return msg;
      const callId = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : '';
      const label = toolLabels.get(callId) ?? '';
      if (typeof msg.content === 'string') {
        const res = store.compactBlock(callId, msg.content, {
          label,
          isError: looksLikeErrorOutput(msg.content),
          visibleCallIds,
        });
        visibleCallIds.add(callId);
        if (res.changed) {
          if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
          if (!res.cached) compactedThisTurn++;
          return { ...msg, content: res.text };
        }
      } else if (Array.isArray(msg.content)) {
        const parts = msg.content as Array<Record<string, unknown>>;
        const callIsError = parts.some((p) => p?.type === 'text' && typeof p.text === 'string' && looksLikeErrorOutput(p.text));
        let partChanged = false;
        const nextParts = parts.map((part, idx) => {
          if (part?.type !== 'text' || typeof part.text !== 'string') return part;
          const partId = `${callId}#${idx}`;
          const res = store.compactBlock(partId, part.text, {
            label,
            isError: callIsError,
            visibleCallIds,
          });
          visibleCallIds.add(partId);
          if (res.changed) {
            partChanged = true;
            if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
            if (!res.cached) compactedThisTurn++;
            return { ...part, text: res.text };
          }
          return part;
        });
        if (partChanged) return { ...msg, content: nextParts };
      }
      return msg;
    });

    const nextPayload = nextMessages.some((m, i) => m !== messages[i]) ? { ...payload, messages: nextMessages } : payload;
    const messageHashes = nextMessages.map(hashMessageForPrefix);
    return { payload: nextPayload, compactedThisTurn, savedCharsThisCall, messageHashes };
  }

  if (dialect === 'openai-responses' && Array.isArray(payload.input)) {
    const toolLabels = new Map<string, string>();
    const items = payload.input as Array<Record<string, unknown>>;

    for (const item of items) {
      if (
        (item?.type === 'function_call' || item?.type === 'custom_tool_call') &&
        typeof item.call_id === 'string' &&
        typeof item.name === 'string'
      ) {
        let parsedArgs: unknown;
        const rawArgs = item.arguments ?? item.input;
        try {
          parsedArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
        } catch {
          parsedArgs = undefined;
        }
        toolLabels.set(item.call_id, summarizeToolInput(item.name, parsedArgs));
      } else if (item?.type === 'local_shell_call' && typeof item.call_id === 'string') {
        const action = item.action as { command?: unknown } | undefined;
        const cmd = Array.isArray(action?.command) ? action.command.join(' ') : action?.command;
        toolLabels.set(item.call_id, summarizeToolInput('shell', cmd ? { cmd } : undefined));
      }
    }

    const visibleCallIds = new Set<string>();
    const nextItems = items.map((item) => {
      if (item?.type !== 'function_call_output' && item?.type !== 'custom_tool_call_output' && item?.type !== 'local_shell_call_output') {
        return item;
      }
      const callId = typeof item.call_id === 'string' ? item.call_id : '';
      const label = toolLabels.get(callId) ?? '';
      if (typeof item.output === 'string') {
        const res = store.compactBlock(callId, item.output, {
          label,
          isError: looksLikeErrorOutput(item.output),
          visibleCallIds,
        });
        visibleCallIds.add(callId);
        if (res.changed) {
          if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
          if (!res.cached) compactedThisTurn++;
          return { ...item, output: res.text };
        }
        return item;
      }
      if (Array.isArray(item.output)) {
        const parts = item.output as Array<Record<string, unknown>>;
        const callIsError = parts.some(
          (p) => (p?.type === 'input_text' || p?.type === 'text') && typeof p.text === 'string' && looksLikeErrorOutput(p.text),
        );
        let partChanged = false;
        const nextParts = parts.map((part, idx) => {
          if ((part?.type !== 'input_text' && part?.type !== 'text') || typeof part.text !== 'string') return part;
          const partId = `${callId}#${idx}`;
          const res = store.compactBlock(partId, part.text, {
            label,
            isError: callIsError,
            visibleCallIds,
          });
          visibleCallIds.add(partId);
          if (res.changed) {
            partChanged = true;
            if (res.savedChars > 0) savedCharsThisCall += res.savedChars;
            if (!res.cached) compactedThisTurn++;
            return { ...part, text: res.text };
          }
          return part;
        });
        if (partChanged) return { ...item, output: nextParts };
      }
      return item;
    });

    const nextPayload = nextItems.some((m, i) => m !== items[i]) ? { ...payload, input: nextItems } : payload;
    const messageHashes = nextItems.map(hashMessageForPrefix);
    return { payload: nextPayload, compactedThisTurn, savedCharsThisCall, messageHashes };
  }

  return { payload, compactedThisTurn: 0, savedCharsThisCall: 0, messageHashes: [] };
}

interface ParsedUsage {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

function emptyUsage(): ParsedUsage {
  return { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
}

function mergeUsageObj(acc: ParsedUsage, u: Record<string, unknown> | undefined): void {
  if (!u || typeof u !== 'object') return;
  if (typeof u.input_tokens === 'number') acc.inputTokens = u.input_tokens;
  if (typeof u.prompt_tokens === 'number') acc.inputTokens = u.prompt_tokens;
  if (typeof u.cache_creation_input_tokens === 'number') acc.cacheCreationTokens = u.cache_creation_input_tokens;
  if (typeof u.cache_read_input_tokens === 'number') acc.cacheReadTokens = u.cache_read_input_tokens;
  if (typeof u.output_tokens === 'number') acc.outputTokens = Math.max(acc.outputTokens, u.output_tokens);
  if (typeof u.completion_tokens === 'number') acc.outputTokens = Math.max(acc.outputTokens, u.completion_tokens);

  // OpenAI cached tokens live under prompt_tokens_details or input_tokens_details
  const details = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
  if (details && typeof details.cached_tokens === 'number') {
    acc.cacheReadTokens = details.cached_tokens;
  }
}

/** Parse one SSE `data:` line and fold any token usage fields into `usage` without buffering the whole stream. */
export function parseSseUsageLine(line: string, usage: ParsedUsage): void {
  if (!line.startsWith('data:')) return;
  const data = line.slice(5).trim();
  if (!data || data === '[DONE]') return;
  // Fast pre-check: skip JSON.parse on streaming text delta frames that carry no usage metadata.
  if (!data.includes('usage')) return;
  try {
    const ev = JSON.parse(data) as Record<string, unknown>;
    if (ev.type === 'message_start' && ev.message && typeof ev.message === 'object') {
      mergeUsageObj(usage, (ev.message as Record<string, unknown>).usage as Record<string, unknown> | undefined);
    } else if (ev.type === 'message_delta' && ev.usage) {
      mergeUsageObj(usage, ev.usage as Record<string, unknown>);
    } else if (ev.type === 'response.completed' && ev.response && typeof ev.response === 'object') {
      mergeUsageObj(usage, (ev.response as Record<string, unknown>).usage as Record<string, unknown> | undefined);
    } else if (ev.usage) {
      mergeUsageObj(usage, ev.usage as Record<string, unknown>);
    }
  } catch {
    // ignore non-JSON SSE frames
  }
}

/** Extract token usage from either a JSON body or an SSE stream buffer. */
export function extractUsageFromResponse(contentType: string, rawBody: string): ParsedUsage {
  const usage = emptyUsage();
  if (/text\/event-stream/i.test(contentType)) {
    for (const line of rawBody.split(/\r?\n/)) parseSseUsageLine(line, usage);
    return usage;
  }

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    mergeUsageObj(usage, parsed.usage as Record<string, unknown> | undefined);
  } catch {
    // ignore non-JSON bodies
  }
  return usage;
}

/** Check whether the previous turn's message hashes remain a strict prefix of the current turn's messages. */
function checkPrefixStability(prev: readonly string[], curr: readonly string[]): boolean | null {
  if (!prev.length || curr.length < prev.length) return null;
  // Ignore the very last message of `prev` if the harness appends/splits cache_control on the last user turn;
  // check strict equality on all earlier turns `0 .. prev.length - 2` (or `0` when length === 1).
  const checkLen = prev.length > 1 ? prev.length - 1 : 1;
  for (let i = 0; i < checkLen; i++) {
    if (prev[i] !== curr[i]) return false;
  }
  return true;
}

/**
 * Pure Node.js loopback LLM cost-optimization proxy.
 * One server instance can host multiple isolated per-turn or per-session routes.
 */
export class LlmCostProxy {
  private server?: Server;
  private port?: number;
  private readonly routes = new Map<string, ActiveRoute>();
  private readonly maxBodyBytes: number;

  constructor(o: { maxBodyBytes?: number } = {}) {
    this.maxBodyBytes = o.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  async start(): Promise<number> {
    if (this.port !== undefined) return this.port;
    const server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Proxy error' }));
        } else if (!res.destroyed) {
          res.destroy();
        }
      });
    });
    server.on('clientError', (_err, socket) => {
      if (!socket.destroyed) socket.destroy();
    });
    // Reject WebSocket upgrade attempts (e.g. Codex probing `/responses` over WS) with 426 so
    // clients immediately fall back to standard HTTP SSE where payload compaction applies.
    server.on('upgrade', (req, socket) => {
      socket.on('error', () => {
        if (!socket.destroyed) socket.destroy();
      });
      const port = this.port;
      const host = req.headers.host?.toLowerCase();
      const loopbackHost = Boolean(port && (host === `127.0.0.1:${port}` || host === `localhost:${port}`));
      const hasOrigin = req.headers.origin !== undefined;
      const rawUrl = req.url ?? '/';
      const match = /^\/r\/([A-Za-z0-9_-]{16,64})(\/.*)?$/.exec(rawUrl);
      const knownRoute = Boolean(match && this.routes.has(match[1]!));
      if (!proxyRequestAdmitted({ loopbackHost, hasOrigin, knownRoute })) {
        const status = !loopbackHost || hasOrigin ? '403 Forbidden' : '404 Not Found';
        socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      socket.end('HTTP/1.1 426 Upgrade Required\r\nUpgrade: HTTP/1.1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
    return this.port;
  }

  listeningPort(): number | undefined {
    return this.port;
  }

  /** Create an isolated loopback route forwarding to a pinned upstream base URL. */
  createRoute(upstreamBaseUrl: string, o: CompactionOptions = {}): ProxyRouteHandle {
    if (this.port === undefined) throw new Error('LlmCostProxy must be started before creating routes.');
    const parsed = new URL(upstreamBaseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Unsupported upstream protocol: ${parsed.protocol}`);
    }
    const id = randomBytes(16).toString('base64url');
    const level: CompactionLevel = o.level ?? 'medium';
    const route: ActiveRoute = {
      id,
      upstream: upstreamBaseUrl.replace(/\/+$/, ''),
      level,
      store: new BlockPatchStore(o),
      prefixBaselines: new Map(),
      prefixStableTurns: 0,
      prefixDriftTurns: 0,
      totalCalls: 0,
      totalInputTokens: 0,
      totalCacheCreationTokens: 0,
      totalCacheReadTokens: 0,
      totalOutputTokens: 0,
      totalRequestSavedChars: 0,
      calls: [],
    };
    this.routes.set(id, route);
    return {
      routeId: id,
      baseUrl: `http://127.0.0.1:${this.port}/r/${id}`,
      metrics: () => this.metricsOf(route),
      close: () => {
        this.routes.delete(id);
      },
    };
  }

  async stop(): Promise<void> {
    this.routes.clear();
    const srv = this.server;
    this.server = undefined;
    this.port = undefined;
    if (!srv) return;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private metricsOf(r: ActiveRoute): ProxyRouteMetrics {
    return {
      routeId: r.id,
      upstream: r.upstream,
      level: r.level,
      llmCalls: r.totalCalls,
      inputTokens: r.totalInputTokens,
      cacheCreationTokens: r.totalCacheCreationTokens,
      cacheReadTokens: r.totalCacheReadTokens,
      outputTokens: r.totalOutputTokens,
      prefixStableTurns: r.prefixStableTurns,
      prefixDriftTurns: r.prefixDriftTurns,
      requestSavedChars: r.totalRequestSavedChars,
      patchStats: r.store.stats(),
      calls: [...r.calls],
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = this.port;
    const host = req.headers.host?.toLowerCase();
    const loopbackHost = Boolean(port && (host === `127.0.0.1:${port}` || host === `localhost:${port}`));
    const hasOrigin = req.headers.origin !== undefined;
    const rawUrl = req.url ?? '/';
    const match = /^\/r\/([A-Za-z0-9_-]{16,64})(\/.*)?$/.exec(rawUrl);
    const route = match ? this.routes.get(match[1]!) : undefined;

    if (!proxyRequestAdmitted({ loopbackHost, hasOrigin, knownRoute: Boolean(route) })) {
      if (!loopbackHost) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden host' }));
        return;
      }
      if (hasOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Origin not allowed' }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: match ? 'Route closed or unknown' : 'Unknown proxy route' }));
      return;
    }
    const activeRoute = route!;
    const restPath = match![2] || '/';
    const targetUrl = resolveProxyTargetUrl(activeRoute.upstream, restPath);
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid proxy path' }));
      return;
    }
    const pathname = restPath.split('?')[0]!;
    const dialect = detectDialect(pathname);

    // Read request body
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > this.maxBodyBytes) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request too large' }));
          return;
        }
        chunks.push(buf);
      }
    } catch {
      return;
    }

    const rawBody = Buffer.concat(chunks);
    let outBody: Buffer = rawBody;
    let model: string | undefined;
    let compactedThisTurn = 0;
    let savedCharsThisCall = 0;
    let messageHashes: string[] = [];
    const reqEncoding = req.headers['content-encoding']?.trim().toLowerCase();
    const isCompressed = Boolean(reqEncoding && reqEncoding !== 'identity');

    if (
      dialect !== 'passthrough' &&
      !isCompressed &&
      req.method === 'POST' &&
      rawBody.length > 0 &&
      /application\/json/i.test(req.headers['content-type'] ?? '')
    ) {
      try {
        const parsed = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
        if (typeof parsed.model === 'string') model = parsed.model;
        const rewritten = rewriteRequestPayload(dialect, parsed, activeRoute.store);
        compactedThisTurn = rewritten.compactedThisTurn;
        savedCharsThisCall = rewritten.savedCharsThisCall;
        messageHashes = rewritten.messageHashes;
        if (rewritten.payload !== parsed) {
          outBody = Buffer.from(JSON.stringify(rewritten.payload), 'utf8');
        }
      } catch {
        // Forward untouched on parse error
      }
    }

    // Build upstream headers (preserve auth & provider headers; drop hop-by-hop headers)
    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (HOP_HEADERS.has(lower)) continue;
      if (lower === 'content-encoding' && outBody !== rawBody) continue;
      forwardHeaders[lower] = Array.isArray(v) ? v.join(', ') : v;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      forwardHeaders['content-length'] = String(outBody.length);
    }

    const parsedTarget = new URL(targetUrl);
    const requester = parsedTarget.protocol === 'https:' ? httpsRequest : httpRequest;
    const t0 = performance.now();
    const ac = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    req.on('close', onClientClose);
    res.on('close', onClientClose);

    await new Promise<void>((resolveDone) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        req.off('close', onClientClose);
        res.off('close', onClientClose);
        resolveDone();
      };

      const bridge = getWslHostBridge();
      const targetPort = Number(parsedTarget.port || (parsedTarget.protocol === 'https:' ? 443 : 80));
      const useBridge = Boolean(
        bridge?.connected() &&
        (parsedTarget.protocol === 'http:' || parsedTarget.protocol === 'https:') &&
        isLoopbackHost(parsedTarget.hostname) &&
        !relayPorts().includes(targetPort),
      );
      const upstreamReq = requester(
        parsedTarget,
        {
          method: req.method,
          headers: forwardHeaders,
          signal: ac.signal,
          ...(useBridge
            ? { agent: false, createConnection: wslBridgeCreateConnection(parsedTarget.protocol as 'http:' | 'https:', bridge!, ac.signal) }
            : {}),
        },
        (upstreamRes) => {
          const resHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (['transfer-encoding', 'content-length', 'connection'].includes(lower)) continue;
            resHeaders[lower] = Array.isArray(v) ? v.join(', ') : v;
          }
          const status = upstreamRes.statusCode ?? 502;
          if (!res.headersSent && !res.destroyed) res.writeHead(status, resHeaders);

          const contentType = String(upstreamRes.headers['content-type'] ?? '');
          const resEncoding = String(upstreamRes.headers['content-encoding'] ?? '').toLowerCase();
          const isSse = /text\/event-stream/i.test(contentType);
          const sseUsage = emptyUsage();
          const sseDecoder = isSse ? new StringDecoder('utf8') : undefined;
          let sseCarry = '';
          let sseDiscardLine = false;
          // OpenAI Responses API `response.completed` can serialize the whole turn output + `usage` on one SSE line;
          // discard non-usage delta lines early while allowing large usage-bearing lines up to 8 MiB.
          const SSE_DELTA_DISCARD_AT = 8 * 1024;
          const SSE_USAGE_LINE_CAP = 8 * 1024 * 1024;
          const collected: Buffer[] = [];
          let collectedLen = 0;
          const COLLECT_CAP = 4 * 1024 * 1024;

          upstreamRes.on('data', (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (res.destroyed) {
              upstreamRes.destroy();
              return;
            }
            if (!res.write(buf)) {
              upstreamRes.pause();
              res.once('drain', () => {
                if (!upstreamRes.destroyed) upstreamRes.resume();
              });
            }
            if (resEncoding || dialect === 'passthrough') return;
            if (isSse) {
              // Incrementally scan SSE lines for usage without buffering megabytes of streamed text deltas.
              const decoded = sseDecoder!.write(buf);
              let start = 0;
              for (;;) {
                const nl = decoded.indexOf('\n', start);
                if (nl < 0) break;
                if (sseDiscardLine) {
                  sseDiscardLine = false;
                  sseCarry = '';
                } else {
                  const rawLine = sseCarry + decoded.slice(start, nl);
                  sseCarry = '';
                  parseSseUsageLine(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine, sseUsage);
                }
                start = nl + 1;
              }
              if (!sseDiscardLine && start < decoded.length) {
                sseCarry += decoded.slice(start);
                if (sseCarry.length > SSE_DELTA_DISCARD_AT) {
                  // Drop lines that cannot carry usage (non-`data:` lines or pure delta frames) immediately.
                  const isData = sseCarry.startsWith('data:');
                  const head = sseCarry.slice(0, 256);
                  const isPureDelta =
                    head.includes('"content_block_delta"') ||
                    head.includes('"response.output_text.delta"') ||
                    head.includes('"response.function_call_arguments.delta"');
                  if (!isData || isPureDelta || sseCarry.length > SSE_USAGE_LINE_CAP) {
                    sseCarry = '';
                    sseDiscardLine = true;
                  }
                }
              }
            } else if (collectedLen < COLLECT_CAP) {
              collected.push(buf);
              collectedLen += buf.length;
            }
          });

          upstreamRes.on('error', () => {
            if (!res.destroyed) res.destroy();
            done();
          });

          upstreamRes.on('end', () => {
            if (!res.writableEnded && !res.destroyed) res.end();
            if (dialect !== 'passthrough') {
              let usage: ParsedUsage;
              if (resEncoding) {
                usage = emptyUsage();
              } else if (isSse) {
                const tail = (sseDiscardLine ? '' : sseCarry) + (sseDecoder?.end() ?? '');
                if (tail && !sseDiscardLine) {
                  for (const line of tail.split(/\r?\n/)) parseSseUsageLine(line, sseUsage);
                }
                usage = sseUsage;
              } else {
                usage = extractUsageFromResponse(contentType, Buffer.concat(collected).toString('utf8'));
              }
              activeRoute.totalCalls++;
              activeRoute.totalInputTokens += usage.inputTokens;
              activeRoute.totalCacheCreationTokens += usage.cacheCreationTokens;
              activeRoute.totalCacheReadTokens += usage.cacheReadTokens;
              activeRoute.totalOutputTokens += usage.outputTokens;
              const statusOk = status >= 200 && status < 300;
              const countedSavedChars = proxyCallCountsSavings({
                isPassthrough: (dialect as ProxyDialect) === 'passthrough',
                statusOk,
                hasSavedChars: savedCharsThisCall > 0,
              })
                ? savedCharsThisCall
                : 0;
              activeRoute.totalRequestSavedChars += countedSavedChars;
              let prefixStable: boolean | null = null;
              if (statusOk && messageHashes.length > 0) {
                const rootKey = messageHashes[0]!;
                const prev = activeRoute.prefixBaselines.get(rootKey);
                if (prev) {
                  prefixStable = checkPrefixStability(prev, messageHashes);
                  if (prefixStable === true) activeRoute.prefixStableTurns++;
                  else if (prefixStable === false) activeRoute.prefixDriftTurns++;
                }
                if (!prev || messageHashes.length >= prev.length) {
                  activeRoute.prefixBaselines.delete(rootKey);
                  activeRoute.prefixBaselines.set(rootKey, messageHashes);
                  if (activeRoute.prefixBaselines.size > MAX_PREFIX_BASELINES) {
                    const oldest = activeRoute.prefixBaselines.keys().next().value;
                    if (oldest !== undefined) activeRoute.prefixBaselines.delete(oldest);
                  }
                }
              }
              if (activeRoute.calls.length >= MAX_RECORDED_CALLS) activeRoute.calls.shift();
              activeRoute.calls.push({
                index: activeRoute.totalCalls,
                dialect,
                path: pathname,
                ...(model ? { model } : {}),
                status,
                durationMs: Math.round(performance.now() - t0),
                requestBytesBefore: rawBody.length,
                requestBytesAfter: outBody.length,
                toolBlocksCompactedThisTurn: compactedThisTurn,
                savedCharsThisCall: countedSavedChars,
                prefixStable,
                ...usage,
              });
            }
            done();
          });
        },
      );

      upstreamReq.on('error', (err) => {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Upstream request failed: ${err.message}` }));
        } else if (!res.destroyed) {
          res.destroy();
        }
        done();
      });

      if (req.method !== 'GET' && req.method !== 'HEAD' && outBody.length > 0) {
        upstreamReq.write(outBody);
      }
      upstreamReq.end();
    });
  }
}

/**
 * Compute the non-negative per-attempt compaction delta between two cumulative `ProxyRouteMetrics` snapshots
 * taken on the same route before and after one CLI attempt. Returns `undefined` when no proxied LLM activity occurred.
 */
export function diffProxyMetrics(before: ProxyRouteMetrics, after: ProxyRouteMetrics): CompactionUsage | undefined {
  const delta = (a: number, b: number) => Math.max(0, Math.floor(a - b));
  const llmCalls = delta(after.llmCalls, before.llmCalls);
  const compactedBlocks = delta(after.patchStats.compactedBlocks, before.patchStats.compactedBlocks);
  const pointerHits = delta(after.patchStats.pointerHits, before.patchStats.pointerHits);
  const savedChars = delta(after.patchStats.savedChars, before.patchStats.savedChars);
  const requestSavedChars = delta(after.requestSavedChars, before.requestSavedChars);
  const prefixStableTurns = delta(after.prefixStableTurns, before.prefixStableTurns);
  const prefixDriftTurns = delta(after.prefixDriftTurns, before.prefixDriftTurns);
  if (llmCalls === 0 && requestSavedChars === 0) return undefined;
  return {
    ...(after.level !== 'off' ? { level: after.level } : {}),
    llmCalls,
    compactedBlocks,
    pointerHits,
    savedChars,
    requestSavedChars,
    prefixStableTurns,
    prefixDriftTurns,
  };
}

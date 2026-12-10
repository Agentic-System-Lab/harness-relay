/**
 * Live HTTP Reverse-Proxy Metering Gateway (Phase 2 — Runner Architecture §4.2, Spec §8.2/§8.6/§8.8).
 *
 * Serves:
 *   - GET  /v1/models                         (and /exec/:execId/:component/v1/models)
 *   - POST /v1/messages                       (Anthropic Messages API)
 *   - POST /v1/responses                      (OpenAI Responses API)
 *   - POST /v1/chat/completions               (OpenAI-compatible Chat Completions API)
 *   - All three also mounted at /exec/:execId/:component/v1/... so CLI endpoints carry
 *     execution + component attribution purely in base URL without custom CLI headers.
 *
 * Capabilities:
 * - Secret broker: injects upstream API keys on the gateway side; API keys NEVER enter Trial Pods.
 * - Prompt cache control: optionally strips `cache_control` markers and records `cache_stripped`.
 * - Verifiable Track H hard cold-cost cap: rejects pre-flight with HTTP 402 before forwarding.
 * - Multi-protocol usage extraction (JSON & SSE) + rate-limit header capture + immutable JSONL ledger.
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { DecimalString } from '../contracts/decimal.ts';
import type { BillingComponent, NormalizedTokenBuckets, RateCard, UsageEvent } from '../contracts/types.ts';
import { rateUsageEvent } from './costEngine.ts';
import { MeteringGateway, type GatewayLedgerRecord } from './gateway.ts';

export interface GatewayUpstreamTarget {
  /** Base URL without trailing slash, e.g. http://127.0.0.1:11434 or https://api.openai.com */
  base_url: string;
  /** Secret API key injected by gateway (never exposed to pod) */
  api_key?: string;
  /** Auth header style: 'bearer' (default) or 'x-api-key' (Anthropic) */
  auth_mode?: 'bearer' | 'x-api-key' | 'none';
  billing_provider: string;
  extra_headers?: Record<string, string>;
}

export interface ExecutionGatewayTag {
  execution_id: string;
  attempt: number;
  component: BillingComponent;
  billing_identity_id: string;
  quota_pool_id: string;
  billing_provider: string;
  strip_prompt_cache?: boolean;
  hard_cap_usd?: DecimalString;
  max_inflight_cold_usd?: DecimalString;
}

export interface MeteringGatewayServerOptions {
  gateway?: MeteringGateway;
  rate_card: RateCard;
  upstream: GatewayUpstreamTarget;
  ledger_file_path?: string;
  default_models?: string[];
}

function stripCacheControlRecursive(value: unknown): { cleaned: unknown; stripped: boolean } {
  if (!value || typeof value !== 'object') return { cleaned: value, stripped: false };
  if (Array.isArray(value)) {
    let anyStripped = false;
    const arr = value.map((item) => {
      const r = stripCacheControlRecursive(item);
      if (r.stripped) anyStripped = true;
      return r.cleaned;
    });
    return { cleaned: arr, stripped: anyStripped };
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let anyStripped = false;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'cache_control') {
      anyStripped = true;
      continue;
    }
    const r = stripCacheControlRecursive(v);
    if (r.stripped) anyStripped = true;
    out[k] = r.cleaned;
  }
  return { cleaned: out, stripped: anyStripped };
}

function extractRateLimitHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((val, key) => {
    const lower = key.toLowerCase();
    if (lower.includes('ratelimit') || lower.includes('rate-limit') || lower === 'retry-after') {
      out[lower] = val;
    }
  });
  return out;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Normalize provider-specific JSON usage payload into Spec §8.2 mutually exclusive buckets.
 */
export function parseProtocolUsage(
  protocol: 'messages' | 'responses' | 'chat_completions',
  body: Record<string, unknown>,
): { model_resolved_raw: string | null; normalized: NormalizedTokenBuckets } {
  const modelRaw = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
  const usage = (body.usage && typeof body.usage === 'object' ? body.usage : {}) as Record<string, unknown>;

  if (protocol === 'messages') {
    // Anthropic Messages API: input_tokens is uncached; cache_read & cache_creation are separate!
    const inputUncached = numOrNull(usage.input_tokens);
    const cacheRead = numOrNull(usage.cache_read_input_tokens) ?? (inputUncached !== null ? 0 : null);
    const cacheCreate = numOrNull(usage.cache_creation_input_tokens);
    const outputTotal = numOrNull(usage.output_tokens);
    const reasoning = numOrNull(usage.reasoning_tokens) ?? (outputTotal !== null ? 0 : null);
    const outputNonReasoning = outputTotal !== null && reasoning !== null ? Math.max(0, outputTotal - reasoning) : outputTotal;
    const cacheCreationObj =
      usage.cache_creation && typeof usage.cache_creation === 'object' ? (usage.cache_creation as Record<string, unknown>) : null;
    const ttl5m = cacheCreationObj ? numOrNull(cacheCreationObj.ephemeral_5m_input_tokens) : null;
    const ttl1h = cacheCreationObj ? numOrNull(cacheCreationObj.ephemeral_1h_input_tokens) : null;
    let cacheWriteByClass: Record<string, number> = {};
    if ((ttl5m ?? 0) > 0 || (ttl1h ?? 0) > 0) {
      if (ttl5m && ttl5m > 0) cacheWriteByClass['5m'] = ttl5m;
      if (ttl1h && ttl1h > 0) cacheWriteByClass['1h'] = ttl1h;
    } else if (cacheCreate !== null && cacheCreate > 0) {
      cacheWriteByClass = { '5m': cacheCreate };
    }
    return {
      model_resolved_raw: modelRaw,
      normalized: {
        input_uncached: inputUncached,
        cache_read: cacheRead,
        cache_write_by_class: cacheWriteByClass,
        output_nonreasoning: outputNonReasoning,
        reasoning,
        credits_by_class: null,
      },
    };
  }

  if (protocol === 'responses') {
    // OpenAI Responses API: input_tokens includes cached_tokens; output_tokens includes reasoning_tokens
    const inputTotal = numOrNull(usage.input_tokens);
    const inDetails = (usage.input_tokens_details ?? {}) as Record<string, unknown>;
    const cacheRead = numOrNull(inDetails.cached_tokens) ?? (inputTotal !== null ? 0 : null);
    const inputUncached = inputTotal !== null && cacheRead !== null ? inputTotal - cacheRead : null;

    const outputTotal = numOrNull(usage.output_tokens);
    const outDetails = (usage.output_tokens_details ?? {}) as Record<string, unknown>;
    const reasoning = numOrNull(outDetails.reasoning_tokens) ?? (outputTotal !== null ? 0 : null);
    const outputNonReasoning = outputTotal !== null && reasoning !== null ? outputTotal - reasoning : null;

    return {
      model_resolved_raw: modelRaw,
      normalized: {
        input_uncached: inputUncached,
        cache_read: cacheRead,
        cache_write_by_class: {},
        output_nonreasoning: outputNonReasoning,
        reasoning,
        credits_by_class: null,
      },
    };
  }

  // OpenAI-compatible Chat Completions: prompt_tokens includes cached_tokens; completion_tokens includes reasoning_tokens
  const promptTotal = numOrNull(usage.prompt_tokens) ?? numOrNull(usage.input_tokens);
  const pDetails = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const cacheRead = numOrNull(pDetails.cached_tokens) ?? (promptTotal !== null ? 0 : null);
  const inputUncached = promptTotal !== null && cacheRead !== null ? promptTotal - cacheRead : null;

  const compTotal = numOrNull(usage.completion_tokens) ?? numOrNull(usage.output_tokens);
  const cDetails = (usage.completion_tokens_details ?? {}) as Record<string, unknown>;
  const reasoning = numOrNull(cDetails.reasoning_tokens) ?? (compTotal !== null ? 0 : null);
  const outputNonReasoning = compTotal !== null && reasoning !== null ? compTotal - reasoning : null;

  return {
    model_resolved_raw: modelRaw,
    normalized: {
      input_uncached: inputUncached,
      cache_read: cacheRead,
      cache_write_by_class: {},
      output_nonreasoning: outputNonReasoning,
      reasoning,
      credits_by_class: null,
    },
  };
}

/** Parse final usage & model from an SSE response body across Messages / Responses / Chat Completions. */
function parseSseUsage(
  protocol: 'messages' | 'responses' | 'chat_completions',
  sseText: string,
): { model_resolved_raw: string | null; normalized: NormalizedTokenBuckets } {
  let mergedModel: string | null = null;
  const mergedUsage: Record<string, unknown> = {};

  for (const rawLine of sseText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') continue;
    try {
      const obj = JSON.parse(payloadStr) as Record<string, unknown>;
      if (typeof obj.model === 'string') mergedModel = obj.model;
      const msgObj = obj.message as Record<string, unknown> | undefined;
      if (msgObj && typeof msgObj.model === 'string') mergedModel = msgObj.model;
      if (msgObj && msgObj.usage && typeof msgObj.usage === 'object') {
        Object.assign(mergedUsage, msgObj.usage);
      }
      const respObj = obj.response as Record<string, unknown> | undefined;
      if (respObj && typeof respObj.model === 'string') mergedModel = respObj.model;
      if (respObj && respObj.usage && typeof respObj.usage === 'object') {
        Object.assign(mergedUsage, respObj.usage);
      }
      if (obj.usage && typeof obj.usage === 'object') {
        Object.assign(mergedUsage, obj.usage);
      }
    } catch {
      // Ignore non-JSON SSE chunks
    }
  }

  return parseProtocolUsage(protocol, { model: mergedModel, usage: mergedUsage });
}

export class MeteringGatewayServer {
  readonly gateway: MeteringGateway;
  private readonly rateCard: RateCard;
  private readonly upstream: GatewayUpstreamTarget;
  private readonly ledgerFilePath: string | null;
  private readonly defaultModels: string[];
  private readonly execTags = new Map<string, ExecutionGatewayTag>();
  private server: http.Server | null = null;
  private boundPort: number | null = null;

  constructor(options: MeteringGatewayServerOptions) {
    this.gateway = options.gateway ?? new MeteringGateway();
    this.rateCard = options.rate_card;
    this.upstream = options.upstream;
    this.ledgerFilePath = options.ledger_file_path ?? null;
    this.defaultModels = options.default_models ?? ['qwen-3-coder-32b-20261015', 'gpt-5.2-20261101'];
    if (this.ledgerFilePath) {
      fs.mkdirSync(path.dirname(this.ledgerFilePath), { recursive: true });
    }
  }

  registerExecution(tag: ExecutionGatewayTag): void {
    this.execTags.set(tag.execution_id, tag);
    if (tag.hard_cap_usd) {
      this.gateway.setHardCap(tag.execution_id, tag.hard_cap_usd);
    }
  }

  get baseUrl(): string {
    if (!this.boundPort) throw new Error('MeteringGatewayServer is not started');
    return `http://127.0.0.1:${this.boundPort}`;
  }

  /** Endpoint base URL for a specific execution & component (`.../exec/<id>/<comp>/v1`). */
  endpointUrlFor(executionId: string, component: BillingComponent = 'member'): string {
    return `${this.baseUrl}/exec/${encodeURIComponent(executionId)}/${encodeURIComponent(component)}/v1`;
  }

  async start(port = 0): Promise<string> {
    if (this.server) return this.baseUrl;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `MeteringGateway error: ${(err as Error).message}` } }));
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '127.0.0.1', () => resolve());
    });
    this.boundPort = (this.server.address() as AddressInfo).port;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>((resolve) => {
      srv.closeAllConnections();
      srv.close(() => resolve());
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    const [pathname, query] = rawUrl.split('?');

    // Extract optional /exec/:executionId/:component prefix
    let executionId = String(req.headers['x-bench-execution-id'] ?? 'exec_untagged');
    let component = String(req.headers['x-bench-component'] ?? 'member') as BillingComponent;
    let apiPath = pathname;

    const prefixMatch = /^\/exec\/([^/]+)\/([^/]+)(\/v1\/.*)$/.exec(pathname);
    if (prefixMatch) {
      executionId = decodeURIComponent(prefixMatch[1]);
      component = decodeURIComponent(prefixMatch[2]) as BillingComponent;
      apiPath = prefixMatch[3];
    }

    // Model discovery pass-through for Harness Relay Settings
    if (req.method === 'GET' && (apiPath === '/v1/models' || apiPath.startsWith('/v1/models/'))) {
      const upstreamUrl = `${this.upstream.base_url.replace(/\/$/, '')}${apiPath}${query ? `?${query}` : ''}`;
      try {
        const upRes = await fetch(upstreamUrl, { headers: this.upstreamAuthHeaders() });
        if (upRes.ok) {
          const text = await upRes.text();
          res.writeHead(upRes.status, { 'content-type': upRes.headers.get('content-type') ?? 'application/json' });
          res.end(text);
          return;
        }
      } catch {
        // Fallback to configured default models list
      }
      if (apiPath === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: this.defaultModels.map((id) => ({ id, object: 'model', created: 0, owned_by: this.upstream.billing_provider })),
          }),
        );
        return;
      }
      const requestedModel = decodeURIComponent(apiPath.slice('/v1/models/'.length));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: requestedModel, object: 'model' }));
      return;
    }

    const protocol: 'messages' | 'responses' | 'chat_completions' | null =
      apiPath === '/v1/messages'
        ? 'messages'
        : apiPath === '/v1/responses'
          ? 'responses'
          : apiPath === '/v1/chat/completions'
            ? 'chat_completions'
            : null;

    if (req.method !== 'POST' || !protocol) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unsupported route ${req.method} ${apiPath}` } }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBodyText = Buffer.concat(chunks).toString('utf8');
    let parsedReqBody: Record<string, unknown> = {};
    try {
      parsedReqBody = rawBodyText ? (JSON.parse(rawBodyText) as Record<string, unknown>) : {};
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid JSON request body' } }));
      return;
    }

    const tag = this.execTags.get(executionId);
    const attempt = Number(req.headers['x-bench-attempt'] ?? tag?.attempt ?? 1);
    const poolId = String(req.headers['x-bench-pool-id'] ?? tag?.quota_pool_id ?? 'pool_default');
    const identityId = String(req.headers['x-bench-identity-id'] ?? tag?.billing_identity_id ?? 'bid_default');
    const billingProvider = String(req.headers['x-bench-provider'] ?? tag?.billing_provider ?? this.upstream.billing_provider);

    // Track H verifiable pre-flight hard cap check (ONLY for member/subagent/tool, NEVER judge)
    if (tag?.hard_cap_usd && (component === 'member' || component === 'subagent' || component === 'tool')) {
      const capCheck = this.gateway.checkHardCapPreflight(executionId, tag.max_inflight_cold_usd ?? '0.05');
      if (!capCheck.allowed) {
        const rec = this.recordAndPersist({
          execution_id: executionId,
          attempt,
          component,
          protocol,
          billing_identity_id: identityId,
          quota_pool_id: poolId,
          billing_provider: billingProvider,
          model_resolved_raw: typeof parsedReqBody.model === 'string' ? parsedReqBody.model : null,
          http_status: 402,
          rate_limit_headers: {},
          normalized: {
            input_uncached: 0,
            cache_read: 0,
            cache_write_by_class: {},
            output_nonreasoning: 0,
            reasoning: 0,
            credits_by_class: null,
          },
          cold_cost_usd: '0',
          cache_stripped: false,
        });
        res.writeHead(402, { 'content-type': 'application/json', 'x-bench-event-id': rec.event_id });
        res.end(
          JSON.stringify({
            error: {
              type: 'budget_cap_exceeded',
              message: capCheck.reason ?? 'Hard cold budget cap reached',
              cumulative_cold_usd: capCheck.cumulative_cold_usd,
              cap_usd: capCheck.cap_usd,
            },
          }),
        );
        return;
      }
    }

    // Optional prompt cache stripping (Spec §8.2.1 & Runner §4.5)
    let forwardBodyObj = parsedReqBody;
    let cacheStripped = false;
    if (tag?.strip_prompt_cache) {
      const stripped = stripCacheControlRecursive(parsedReqBody);
      forwardBodyObj = stripped.cleaned as Record<string, unknown>;
      cacheStripped = stripped.stripped || true;
    }

    const upstreamUrl = `${this.upstream.base_url.replace(/\/$/, '')}${apiPath}${query ? `?${query}` : ''}`;
    const forwardHeaders: Record<string, string> = {
      'content-type': 'application/json',
      ...this.upstreamAuthHeaders(),
    };
    if (typeof req.headers['anthropic-version'] === 'string') {
      forwardHeaders['anthropic-version'] = req.headers['anthropic-version'];
    }

    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: forwardHeaders,
      body: JSON.stringify(forwardBodyObj),
    });

    const resContentType = upstreamRes.headers.get('content-type') ?? 'application/json';
    const resText = await upstreamRes.text();
    const rateLimitHeaders = extractRateLimitHeaders(upstreamRes.headers);

    // Parse usage & resolved model from response
    let usageParsed: { model_resolved_raw: string | null; normalized: NormalizedTokenBuckets };
    if (resContentType.includes('text/event-stream')) {
      usageParsed = parseSseUsage(protocol, resText);
    } else {
      try {
        const json = JSON.parse(resText) as Record<string, unknown>;
        usageParsed = parseProtocolUsage(protocol, json);
      } catch {
        usageParsed = {
          model_resolved_raw: typeof parsedReqBody.model === 'string' ? parsedReqBody.model : null,
          normalized: {
            input_uncached: null,
            cache_read: null,
            cache_write_by_class: null,
            output_nonreasoning: null,
            reasoning: null,
            credits_by_class: null,
          },
        };
      }
    }

    const modelResolved = usageParsed.model_resolved_raw ?? (typeof parsedReqBody.model === 'string' ? parsedReqBody.model : null);

    // Rate cold cost immediately for Track H cumulative tracking
    const tmpEvent: UsageEvent = {
      event_id: 'tmp',
      attempt,
      component,
      billing_identity_id: identityId,
      quota_pool_id: poolId,
      billing_provider: billingProvider,
      model_sku: modelResolved,
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: `gateway-${protocol}/1`,
      evidence_ref: null,
      normalized: usageParsed.normalized,
      cache_evidence_ref: null,
      batch_warm_cache: (usageParsed.normalized.cache_read ?? 0) > 0 ? 'possible' : 'none',
    };
    const rated = rateUsageEvent(tmpEvent, this.rateCard, 'endpoint');
    const coldCostUsd = rated.cold.value ?? rated.cold.upper ?? null;

    const ledgerRec = this.recordAndPersist({
      execution_id: executionId,
      attempt,
      component,
      protocol,
      billing_identity_id: identityId,
      quota_pool_id: poolId,
      billing_provider: billingProvider,
      model_resolved_raw: modelResolved,
      http_status: upstreamRes.status,
      rate_limit_headers: rateLimitHeaders,
      normalized: usageParsed.normalized,
      cold_cost_usd: coldCostUsd,
      cache_stripped: cacheStripped,
    });

    const outHeaders: Record<string, string> = {
      'content-type': resContentType,
      'x-bench-event-id': ledgerRec.event_id,
      ...rateLimitHeaders,
    };
    res.writeHead(upstreamRes.status, outHeaders);
    res.end(resText);
  }

  private upstreamAuthHeaders(): Record<string, string> {
    const h: Record<string, string> = { ...(this.upstream.extra_headers ?? {}) };
    const mode = this.upstream.auth_mode ?? 'bearer';
    if (this.upstream.api_key && mode === 'bearer') {
      h.authorization = `Bearer ${this.upstream.api_key}`;
    } else if (this.upstream.api_key && mode === 'x-api-key') {
      h['x-api-key'] = this.upstream.api_key;
    }
    return h;
  }

  private recordAndPersist(input: Omit<GatewayLedgerRecord, 'event_id' | 'recorded_at'>): GatewayLedgerRecord {
    const rec = this.gateway.recordResponse(input);
    if (this.ledgerFilePath) {
      fs.appendFileSync(this.ledgerFilePath, `${JSON.stringify(rec)}\n`, 'utf8');
    }
    return rec;
  }
}

import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import {
  EXTERNAL_BOT_LIMITS,
  clampExternalBotPermission,
  externalBotConvActionAllowed,
  externalBotRunAdmission,
  externalBotSendPermissionAllowed,
  externalBotToolAllowed,
  parseExternalBotScope,
} from '../shared/externalBots';
import { admitRun } from '../shared/runAdmission';
import {
  pendingPlan,
  type Conversation,
  type ExternalBotScope,
  type ExternalBotsSettings,
  type MessagePart,
  type Permission,
} from '../shared/types';
import { handedBack } from '../shared/handBack';
import { needsOf } from '../shared/notify';
import type { ExternalBotsStore, VerifiedBotToken } from './externalBotsStore';
import type { Orchestrator } from './orchestrator';
import { agentFolderOptions, relayFolderRefusal } from './protect';
import { redactSecrets } from './redact';
import type { SettingsStore } from './settings';
import type { Store } from './store';
import { validateSettings } from './validate';

/*
 * External Bot Remote MCP (Streamable HTTP) + OAuth 2.1 (RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256).
 *
 * Designed for cloud personal AI agents (Claude Duet, Grok Bot, OpenAI Dot, Meta Muse) without altering
 * Harness Relay's local browser auth or user experience:
 * - Opt-in (default OFF): every `/mcp/external*` and `/.well-known/oauth-*` route returns 404 when disabled.
 * - Strictly separate from `/api/*` (browser cookie + X-Relay-Key) and internal `ToolGateway` (CLI tools).
 * - Never exposes approvals, outbox sends, secrets, fixed/interactive commands, settings, or `full` access.
 * - Every text response is redacted through `redactSecrets()`.
 * - Bot-initiated chats are placed in a dedicated sidebar group (`External Bots`) with `botSource` provenance,
 *   clamped permission, optional soft budget, and dedicated + global run concurrency limits.
 */

export interface ExternalMcpDeps {
  externalBots: ExternalBotsStore;
  store: Store;
  settings: SettingsStore;
  orchestrator: Orchestrator;
  defaultCwds: () => { cwd: string; extraCwds: string[] };
  baseUrlFor: (c: Context, cfg: ExternalBotsSettings) => string;
  /**
   * Resolves where the browser consent UI lives for an `/oauth/authorize` request:
   * - `sameOrigin: true`: the request Host already serves Harness Relay's Web UI (`/` + `/api/*`), so 302 directly.
   * - `sameOrigin: false`: split-tunnel deployment (only `/mcp/external` + `/.well-known/oauth-*` exposed publicly),
   *   so render a minimal self-contained HTML handoff page linking to the user's private `uiBase`.
   */
  consentOriginFor?: (c: Context) => Promise<{ sameOrigin: boolean; uiBase: string }> | { sameOrigin: boolean; uiBase: string };
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

const READ_TOOL_DEFS: readonly McpToolDef[] = [
  {
    name: 'relay_get_attention',
    description:
      'Returns the deterministic zero-token Attention Digest of everything currently needing the user in Harness Relay (approvals, questions, outbox drafts, handbacks, project reviews), with deep links. Always read-only and secret-redacted.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_list_conversations',
    description:
      'Lists recent Harness Relay conversations with redacted titles, status, and deep links. Set mineOnly=true to list only conversations created by this bot.',
    inputSchema: {
      type: 'object',
      properties: {
        mineOnly: { type: 'boolean', description: 'Only return conversations started by this bot client.' },
        limit: { type: 'integer', minimum: 1, maximum: EXTERNAL_BOT_LIMITS.maxListLimit },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_list_projects',
    description: 'Lists Harness Relay projects (task groups) with redacted names, goals, and task counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_get_task_status',
    description:
      'Returns compact status, latest redacted agent reply summary, pending human-action flags (approval/question/outbox), and deep link for a conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'The conversation ID to inspect.' },
      },
      required: ['conversationId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_ask_workspace',
    description:
      'Searches recent redacted conversations, projects, and attention items across Harness Relay to answer a read-only status question without starting any coding agents.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords or question about your Harness Relay workspace.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
];

const WRITE_TOOL_DEFS: readonly McpToolDef[] = [
  {
    name: 'relay_start_task',
    description:
      'Starts a new asynchronous Harness Relay team conversation in the External Bots group and returns immediately with its conversationId and deep link. Permissions are clamped to the configured ceiling (never full-access). Human approvals and outbox sends always remain in Harness Relay UI.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The task or question to give the Harness Relay team.' },
        title: { type: 'string', description: 'Optional short conversation title.' },
        cwd: { type: 'string', description: 'Optional existing working directory path on the Harness Relay machine.' },
        permission: {
          type: 'string',
          enum: ['read-only', 'edit'],
          description: 'Requested permission level (clamped by server settings; full-access is never permitted).',
        },
        mode: { type: 'string', enum: ['roundtable', 'parallel', 'relay'], description: 'Turn scheduling mode (default: roundtable).' },
        rounds: { type: 'integer', minimum: 1, maximum: 5, description: 'Number of rounds (default: 2).' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_send_message',
    description:
      'Sends a follow-up message to an existing conversation that was created by this same bot client. Cannot modify human-initiated or other bots’ conversations.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'The bot-owned conversation ID.' },
        text: { type: 'string', description: 'Follow-up message text.' },
      },
      required: ['conversationId', 'text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_stop_task',
    description: 'Stops a running team turn in a conversation created by this same bot client.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'The bot-owned conversation ID to stop.' },
      },
      required: ['conversationId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

function extractBearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1];
}

function mcpResult(data: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function messagePlainText(parts: readonly MessagePart[]): string {
  return parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

function conversationUrl(baseUrl: string, convId: string): string {
  return `${baseUrl}/#/c/${encodeURIComponent(convId)}`;
}

/** Summarizes a conversation safely for an external bot (redacted, compact, zero secrets). */
function summarizeConversation(conv: Conversation, deps: ExternalMcpDeps, baseUrl: string) {
  const running = deps.orchestrator.isRunning(conv.id);
  const waitingApproval = deps.orchestrator.isWaiting(conv.id);
  const confirmTeam = Boolean(pendingPlan(conv.messages));
  const askingUser = Boolean(conv.pause);
  const isHandedBack = handedBack(conv.messages);
  const pendingOutbox = conv.messages.reduce((n, m) => n + m.parts.filter((p) => p.type === 'outbox' && p.status === 'pending').length, 0);
  const needsHuman: string[] = [];
  if (waitingApproval) needsHuman.push('approval');
  if (confirmTeam) needsHuman.push('confirm_team');
  if (askingUser) needsHuman.push('answer_question');
  if (isHandedBack) needsHuman.push('handback');
  if (pendingOutbox > 0) needsHuman.push('outbox_confirm');

  const agentReplies = conv.messages.filter((m) => m.author.kind === 'agent');
  const latest = agentReplies.at(-1);
  const latestText = latest ? redactSecrets(messagePlainText(latest.parts)).slice(0, EXTERNAL_BOT_LIMITS.maxSummaryChars) : '';

  const status = running
    ? 'running'
    : needsHuman.length > 0
      ? 'needs_user'
      : latest?.status === 'error'
        ? 'error'
        : agentReplies.length > 0
          ? 'done'
          : 'idle';

  const latestAuthor = latest?.author;
  const latestAuthorName =
    latestAuthor?.kind === 'agent'
      ? (conv.agents.find((a) => a.id === latestAuthor.agentId)?.name ?? latestAuthor.agentId)
      : latestAuthor?.kind;

  return {
    conversationId: conv.id,
    title: redactSecrets(conv.title),
    status,
    running,
    permission: conv.settings.permission,
    needsHuman,
    ...(needsHuman.length > 0
      ? {
          humanActionNote:
            'Human confirmation is required inside Harness Relay UI (external bots cannot approve commands, send outbox items, or access secrets).',
        }
      : {}),
    ...(latest
      ? {
          latestReply: {
            author: latestAuthorName,
            status: latest.status,
            summary: latestText,
            createdAt: latest.createdAt,
          },
        }
      : {}),
    messageCount: conv.messages.length,
    updatedAt: conv.updatedAt,
    ...(conv.botSource ? { botSource: { clientId: conv.botSource.clientId, name: conv.botSource.name } } : {}),
    url: conversationUrl(baseUrl, conv.id),
  };
}

/** Parses an `application/x-www-form-urlencoded` or `application/json` request body into flat string parameters. */
async function readFormOrJsonParams(c: Context): Promise<Record<string, string>> {
  const ct = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  const raw = await c.req.text();
  if (raw.length > 32 * 1024) return {};
  if (ct === 'application/json') {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') out[k] = v;
      return out;
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

/** Mounts External Bot OAuth 2.1 + Streamable HTTP MCP routes onto `app` (all 404 when disabled). */
export function mountExternalBotRoutes(app: Hono, deps: ExternalMcpDeps): void {
  const enabledCfg = (): ExternalBotsSettings | undefined => {
    const cfg = deps.settings.externalBotsSettings();
    return cfg.enabled ? cfg : undefined;
  };

  // --- OAuth 2.1 Discovery (RFC 9728 + RFC 8414) ----------------------------------------

  const protectedResourceDoc = (c: Context, cfg: ExternalBotsSettings) => {
    const origin = deps.baseUrlFor(c, cfg);
    return {
      resource: `${origin}/mcp/external`,
      authorization_servers: [origin],
      scopes_supported: ['read', 'write'],
      bearer_methods_supported: ['header'],
      resource_name: 'Harness Relay External Bots MCP',
    };
  };

  app.get('/.well-known/oauth-protected-resource', (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    return c.json(protectedResourceDoc(c, cfg));
  });

  app.get('/.well-known/oauth-protected-resource/mcp/external', (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    return c.json(protectedResourceDoc(c, cfg));
  });

  app.get('/.well-known/oauth-authorization-server', (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const origin = deps.baseUrlFor(c, cfg);
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/mcp/external/oauth/authorize`,
      token_endpoint: `${origin}/mcp/external/oauth/token`,
      registration_endpoint: `${origin}/mcp/external/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['read', 'write'],
    });
  });

  // --- OAuth 2.1 Dynamic Client Registration (RFC 7591) ---------------------------------

  app.post('/mcp/external/oauth/register', async (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    let bodyObj: Record<string, unknown>;
    try {
      const raw = await c.req.text();
      if (raw.length > 32 * 1024) return c.json({ error: 'invalid_client_metadata' }, 400);
      bodyObj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'invalid_client_metadata' }, 400);
    }
    const clientName = typeof bodyObj.client_name === 'string' ? bodyObj.client_name : '';
    const redirectUris = Array.isArray(bodyObj.redirect_uris)
      ? bodyObj.redirect_uris.filter((u): u is string => typeof u === 'string')
      : [];
    const scope = parseExternalBotScope(typeof bodyObj.scope === 'string' ? bodyObj.scope : undefined);
    try {
      const { client } = deps.externalBots.registerOAuthClient({ clientName, redirectUris, scope });
      return c.json(
        {
          client_id: client.id,
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          scope: client.scope,
        },
        201,
      );
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'rate_limit_exceeded') {
        return c.json({ error: 'temporarily_unavailable', error_description: 'Too many registration requests; try again later' }, 429);
      }
      return c.json({ error: 'invalid_client_metadata', error_description: msg }, 400);
    }
  });

  // --- OAuth 2.1 Authorization Endpoint (redirects or hands off to Harness Relay signed-in UI) ---

  const escapeHtml = (s: string) =>
    s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);

  app.get('/mcp/external/oauth/authorize', async (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const responseType = c.req.query('response_type');
    const clientId = c.req.query('client_id') ?? '';
    const redirectUri = c.req.query('redirect_uri') ?? '';
    const codeChallenge = c.req.query('code_challenge') ?? '';
    const codeChallengeMethod = c.req.query('code_challenge_method') ?? '';
    const state = c.req.query('state');
    const scope = parseExternalBotScope(c.req.query('scope'));

    if (responseType !== 'code' || codeChallengeMethod !== 'S256') {
      return c.json({ error: 'invalid_request', error_description: 'response_type=code and PKCE S256 are required' }, 400);
    }
    let pending: { requestId: string; expiresAt: number } | undefined;
    try {
      pending = deps.externalBots.createPendingConsent({
        clientId,
        redirectUri,
        scope,
        state,
        codeChallenge,
      });
    } catch (err) {
      if ((err as Error).message === 'rate_limit_exceeded') {
        return c.json({ error: 'temporarily_unavailable', error_description: 'Too many pending authorization requests' }, 429);
      }
      throw err;
    }
    if (!pending) {
      return c.json(
        { error: 'invalid_request', error_description: 'Unknown client, invalid redirect_uri, or invalid PKCE challenge' },
        400,
      );
    }
    const consentPath = `/#/external-bot-consent/${encodeURIComponent(pending.requestId)}`;
    const target = deps.consentOriginFor ? await deps.consentOriginFor(c) : { sameOrigin: true, uiBase: '' };
    if (target.sameOrigin) {
      // Request Host already serves Harness Relay's Web UI (`/` + `/api/*`): redirect directly.
      return c.redirect(consentPath, 302);
    }
    // Split-tunnel deployment (`/` and `/api/*` stay private): serve a zero-dependency handoff page
    // linking straight to the user's private local/tailnet Harness Relay UI.
    const privateUrl = `${target.uiBase.replace(/\/+$/, '')}${consentPath}`;
    const safeUrl = escapeHtml(privateUrl);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    return c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>` +
        `<title>Authorize external bot · Harness Relay</title>` +
        `<style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;margin:0;padding:32px 16px;background:#f7f7f8;color:#111;display:flex;justify-content:center}` +
        `.card{max-width:520px;width:100%;background:#fff;border:1px solid #e5e5e7;border-radius:16px;padding:24px;box-sizing:border-box}` +
        `h1{margin:0 0 12px;font-size:20px}p{margin:0 0 14px;line-height:1.5;color:#444}code{display:block;padding:10px 12px;background:#f3f4f6;border-radius:10px;word-break:break-all;font-size:12.5px;margin-bottom:16px}` +
        `a.btn{display:inline-block;padding:11px 18px;border-radius:999px;background:#111;color:#fff;text-decoration:none;font-weight:600}` +
        `@media(prefers-color-scheme:dark){body{background:#141415;color:#f5f5f7}.card{background:#1d1d1f;border-color:#2e2e32}p{color:#b0b0b8}code{background:#26262a;color:#f5f5f7}a.btn{background:#f5f5f7;color:#111}}</style></head>` +
        `<body><main class="card"><h1>Continue in Harness Relay</h1>` +
        `<p>Your Harness Relay Web UI is kept private on your device. Open the link below in your signed-in Harness Relay browser to review and approve this external bot connection:</p>` +
        `<p><a class="btn" href="${safeUrl}">Open in Harness Relay</a></p>` +
        `<code>${safeUrl}</code>` +
        `<p>This request expires in 10 minutes.</p></main></body></html>`,
    );
  });

  // --- OAuth 2.1 Token Exchange Endpoint ------------------------------------------------

  app.post('/mcp/external/oauth/token', async (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const params = await readFormOrJsonParams(c);
    if (params.grant_type !== 'authorization_code') {
      return c.json({ error: 'unsupported_grant_type' }, 400);
    }
    const result = deps.externalBots.exchangeOAuthCode({
      enabled: cfg.enabled,
      clientId: params.client_id ?? '',
      code: params.code ?? '',
      redirectUri: params.redirect_uri ?? '',
      codeVerifier: params.code_verifier ?? '',
    });
    if (!result) {
      return c.json({ error: 'invalid_grant' }, 400);
    }
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    return c.json({
      access_token: result.accessToken,
      token_type: 'Bearer',
      expires_in: result.expiresIn,
      scope: result.scope,
    });
  });

  // --- Streamable HTTP MCP Endpoint (`/mcp/external`) -----------------------------------

  const authenticate = (c: Context, cfg: ExternalBotsSettings): VerifiedBotToken | Response => {
    const rawToken = extractBearer(c.req.header('authorization'));
    const verified = deps.externalBots.verifyBearerToken(rawToken, cfg.enabled, 'read');
    if (!verified) {
      const origin = deps.baseUrlFor(c, cfg);
      c.header('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/external"`);
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return verified;
  };

  app.get('/mcp/external', (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const auth = authenticate(c, cfg);
    if (auth instanceof Response) return auth;
    return c.json({ error: 'Use HTTP POST with JSON-RPC 2.0 for Streamable HTTP MCP requests' }, 405);
  });

  app.delete('/mcp/external', (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const auth = authenticate(c, cfg);
    if (auth instanceof Response) return auth;
    return c.body(null, 204);
  });

  app.post('/mcp/external', async (c) => {
    const cfg = enabledCfg();
    if (!cfg) return c.json({ error: 'External bots are disabled' }, 404);
    const auth = authenticate(c, cfg);
    if (auth instanceof Response) return auth;

    const ct = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (ct !== 'application/json') {
      return c.json(rpcError(null, -32700, 'Content-Type must be application/json'), 415);
    }

    let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    try {
      const raw = await c.req.text();
      if (raw.length > 256 * 1024) return c.json(rpcError(null, -32600, 'Request body too large'), 413);
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return c.json(rpcError(null, -32700, 'Parse error'), 400);
    }

    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return c.json(rpcError(msg?.id, -32600, 'Invalid Request'), 400);
    }

    const baseUrl = deps.baseUrlFor(c, cfg);

    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return c.body(null, 202);
    }

    if (msg.method === 'initialize') {
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as { protocolVersion?: unknown };
      const version = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : '2025-03-26';
      return c.json(
        rpcResult(msg.id, {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: 'harness-relay-external-bots', version: '1.0.0' },
          instructions:
            'Harness Relay External Bots MCP. Use async start/status tools for team tasks. Human approvals, outbox sends, secrets, and full-access commands always stay inside Harness Relay UI.',
        }),
      );
    }

    if (msg.method === 'ping') {
      return c.json(rpcResult(msg.id, {}));
    }

    if (msg.method === 'tools/list') {
      const tools = auth.scope === 'write' ? [...READ_TOOL_DEFS, ...WRITE_TOOL_DEFS] : [...READ_TOOL_DEFS];
      return c.json(rpcResult(msg.id, { tools }));
    }

    if (msg.method === 'tools/call') {
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as {
        name?: unknown;
        arguments?: unknown;
      };
      const toolName = typeof params.name === 'string' ? params.name : '';
      const args = (
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      ) as Record<string, unknown>;

      if (!externalBotToolAllowed(toolName, auth.scope)) {
        return c.json(
          rpcResult(
            msg.id,
            mcpResult(
              {
                error: 'tool_not_allowed',
                message: `Tool "${toolName}" is not permitted for scope "${auth.scope}".`,
              },
              true,
            ),
          ),
        );
      }

      try {
        const res = await dispatchTool(toolName, args, auth, cfg, deps, baseUrl);
        return c.json(rpcResult(msg.id, res));
      } catch (err) {
        return c.json(rpcResult(msg.id, mcpResult({ error: (err as Error).message }, true)));
      }
    }

    return c.json(rpcError(msg.id, -32601, `Method not found: ${msg.method}`), 200);
  });
}

async function dispatchTool(
  toolName: string,
  args: Record<string, unknown>,
  auth: VerifiedBotToken,
  cfg: ExternalBotsSettings,
  deps: ExternalMcpDeps,
  baseUrl: string,
) {
  switch (toolName) {
    case 'relay_get_attention': {
      const digest = deps.orchestrator.attentionDigest({ kind: 'all' });
      const items = digest.items.map((item) => ({
        kind: item.kind,
        priority: item.priority,
        title: redactSecrets(item.title),
        ...(item.detail ? { detail: redactSecrets(item.detail) } : {}),
        since: item.since,
        ...(item.ref.conversationId
          ? { conversationId: item.ref.conversationId, url: conversationUrl(baseUrl, item.ref.conversationId) }
          : {}),
        ...(item.ref.groupId ? { groupId: item.ref.groupId, url: `${baseUrl}/#/task/${encodeURIComponent(item.ref.groupId)}` } : {}),
      }));
      return mcpResult({
        total: items.length + digest.truncated,
        truncated: digest.truncated,
        counts: digest.counts,
        items,
      });
    }

    case 'relay_list_conversations': {
      const mineOnly = args.mineOnly === true;
      const rawLimit =
        typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : EXTERNAL_BOT_LIMITS.defaultListLimit;
      const limit = Math.min(EXTERNAL_BOT_LIMITS.maxListLimit, Math.max(1, rawLimit));
      const all = deps.store.list(
        (id) => deps.orchestrator.isRunning(id),
        (id) => deps.orchestrator.isWaiting(id),
      );
      const filtered = mineOnly ? all.filter((c) => c.botSource?.clientId === auth.clientId) : all;
      const conversations = filtered.slice(0, limit).map((c) => ({
        conversationId: c.id,
        title: redactSecrets(c.title),
        running: c.running,
        needs: needsOf(c) ?? null,
        updatedAt: c.updatedAt,
        ...(c.botSource ? { botSource: { clientId: c.botSource.clientId, name: c.botSource.name } } : {}),
        url: conversationUrl(baseUrl, c.id),
      }));
      return mcpResult({ count: conversations.length, total: filtered.length, conversations });
    }

    case 'relay_list_projects': {
      const groups = deps.store.listGroups().filter((g) => Boolean(g.task));
      const allConvs = deps.store.list(
        (id) => deps.orchestrator.isRunning(id),
        (id) => deps.orchestrator.isWaiting(id),
      );
      const projects = groups.map((g) => {
        const threads = allConvs.filter((c) => c.groupId === g.id);
        return {
          groupId: g.id,
          name: redactSecrets(g.name),
          goal: redactSecrets(g.task?.goal ?? '').slice(0, 400),
          threadCount: threads.length,
          runningCount: threads.filter((t) => t.running).length,
          url: `${baseUrl}/#/task/${encodeURIComponent(g.id)}`,
        };
      });
      return mcpResult({ count: projects.length, projects });
    }

    case 'relay_get_task_status': {
      const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      if (!conversationId) return mcpResult({ error: 'conversationId is required' }, true);
      const conv = deps.store.get(conversationId);
      if (!conv) return mcpResult({ error: 'Conversation not found' }, true);
      if (!externalBotConvActionAllowed(conv.botSource, auth.clientId, 'read')) {
        return mcpResult({ error: 'Not allowed to read this conversation' }, true);
      }
      return mcpResult(summarizeConversation(conv, deps, baseUrl));
    }

    case 'relay_ask_workspace': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return mcpResult({ error: 'query is required' }, true);
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
        .slice(0, 8);
      const allConvs = deps.store.list(
        (id) => deps.orchestrator.isRunning(id),
        (id) => deps.orchestrator.isWaiting(id),
      );
      const matchingConvs = allConvs
        .map((c) => ({ conv: c, safeTitle: redactSecrets(c.title) }))
        .filter(({ safeTitle }) => !terms.length || terms.some((term) => safeTitle.toLowerCase().includes(term)))
        .slice(0, 10)
        .map(({ conv: c, safeTitle }) => ({
          conversationId: c.id,
          title: safeTitle,
          running: c.running,
          needs: needsOf(c) ?? null,
          updatedAt: c.updatedAt,
          url: conversationUrl(baseUrl, c.id),
        }));
      const digest = deps.orchestrator.attentionDigest({ kind: 'all' });
      const matchingAttention = digest.items
        .map((i) => ({
          kind: i.kind,
          title: redactSecrets(i.title),
          detail: i.detail ? redactSecrets(i.detail) : undefined,
        }))
        .filter((i) => !terms.length || terms.some((term) => `${i.title} ${i.detail ?? ''}`.toLowerCase().includes(term)))
        .slice(0, 10)
        .map((i) => ({
          kind: i.kind,
          title: i.title,
          ...(i.detail ? { detail: i.detail } : {}),
        }));
      return mcpResult({
        query: redactSecrets(query),
        activeRuns: allConvs.filter((c) => c.running).length,
        attentionTotal: digest.items.length + digest.truncated,
        matchingConversations: matchingConvs,
        matchingAttention,
      });
    }

    case 'relay_start_task': {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) return mcpResult({ error: 'prompt is required' }, true);
      if (prompt.length > EXTERNAL_BOT_LIMITS.maxPromptChars) {
        return mcpResult({ error: `prompt exceeds ${EXTERNAL_BOT_LIMITS.maxPromptChars} characters` }, true);
      }

      const activeBotRuns = deps.orchestrator.activeExternalBotRuns();
      const globalLimit = deps.settings.limits().globalMaxConcurrentRuns;
      const globalDecision = admitRun({
        limit: globalLimit,
        activeSeats: deps.orchestrator.admission.activeCount,
        entryPoint: 'external-bot',
        hasSeat: false,
      });
      const botDecision = externalBotRunAdmission({
        enabled: cfg.enabled,
        activeBotRuns,
        maxBotConcurrentRuns: cfg.maxConcurrentRuns,
        globalAdmit: globalDecision === 'admit',
      });
      if (botDecision === 'refused') return mcpResult({ error: 'External bots are disabled' }, true);
      const convId = randomUUID();
      const slotReserved = deps.orchestrator.reserveExternalBotSlot(convId, cfg.maxConcurrentRuns);
      if ((botDecision === 'queue' && activeBotRuns >= cfg.maxConcurrentRuns) || !slotReserved) {
        deps.orchestrator.releaseExternalBotSlot(convId);
        return mcpResult(
          {
            error: 'bot_concurrency_limit',
            message: `External bot concurrency limit (${cfg.maxConcurrentRuns}) reached. Wait for an active bot task to finish or stop one first.`,
            activeBotRuns: deps.orchestrator.activeExternalBotRuns(),
            maxConcurrentRuns: cfg.maxConcurrentRuns,
          },
          true,
        );
      }

      let createdConv = false;
      try {
        const requestedPerm = typeof args.permission === 'string' ? (args.permission as Permission) : undefined;
        const clampedPermission = clampExternalBotPermission(requestedPerm, cfg.maxPermission);
        const requestedMode = args.mode === 'parallel' || args.mode === 'relay' || args.mode === 'roundtable' ? args.mode : 'roundtable';
        const requestedRounds =
          typeof args.rounds === 'number' && Number.isInteger(args.rounds) && args.rounds >= 1 && args.rounds <= 5 ? args.rounds : 2;

        const defaultCwds = deps.defaultCwds();
        const requestedCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined;
        const rawSettings = {
          mode: requestedMode,
          rounds: requestedRounds,
          permission: clampedPermission,
          autoTeam: true,
          autoConfirm: true,
          ...(requestedCwd ? { cwd: requestedCwd } : {}),
        };
        // Validate & expand `~` FIRST (with `create = false`), then enforce Harness Relay's protected-folder
        // refusal using full `agentFolderOptions(deps.settings)` so `~`, `~/.claude`, `RELAY_ROOT`, custom
        // `agentHome`, `accountsDir`, `formerAgentHomes`, `signInHomes`, and CLI `bins` can never get `edit`.
        const validated = validateSettings(rawSettings, defaultCwds, false);
        const relayRefusal =
          validated.permission === 'edit'
            ? relayFolderRefusal(
                { permission: 'edit', cwd: validated.cwd, extraCwds: validated.extraCwds },
                agentFolderOptions(deps.settings),
              )
            : undefined;
        const finalSettings = relayRefusal ? { ...validated, permission: 'read-only' as const } : validated;

        const group = deps.store.ensureExternalBotsGroup(cfg.groupName);
        const now = Date.now();
        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim().slice(0, 80)
            : prompt.split(/\r?\n/)[0]!.trim().slice(0, 60) || 'External bot task';
        const conv: Conversation = {
          id: convId,
          title,
          createdAt: now,
          updatedAt: now,
          agents: [],
          settings: finalSettings,
          messages: [],
          agentState: {},
          worktrees: {},
          ...(cfg.defaultBudgetUsd ? { budget: { maxCostUsd: cfg.defaultBudgetUsd } } : {}),
          botSource: {
            clientId: auth.clientId,
            name: auth.clientName,
            preset: auth.preset,
          },
        };
        deps.store.create(conv);
        createdConv = true;
        deps.store.moveToGroup(conv.id, group.id);
        const { queued } = await deps.orchestrator.send(conv.id, prompt, undefined, false, undefined, { externalBot: true });

        return mcpResult({
          conversationId: conv.id,
          title: redactSecrets(conv.title),
          status: queued || globalDecision === 'queue' ? 'queued' : 'running',
          permission: finalSettings.permission,
          group: group.name,
          ...(conv.budget?.maxCostUsd !== undefined ? { budgetUsd: conv.budget.maxCostUsd } : {}),
          url: conversationUrl(baseUrl, conv.id),
        });
      } catch (err) {
        if (createdConv) {
          try {
            deps.store.delete(convId);
          } catch {
            /* best effort cleanup of empty conversation */
          }
        }
        throw err;
      } finally {
        deps.orchestrator.releaseExternalBotSlot(convId);
      }
    }

    case 'relay_send_message': {
      const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!conversationId || !text) return mcpResult({ error: 'conversationId and text are required' }, true);
      if (text.length > EXTERNAL_BOT_LIMITS.maxPromptChars) {
        return mcpResult({ error: `text exceeds ${EXTERNAL_BOT_LIMITS.maxPromptChars} characters` }, true);
      }
      const conv = deps.store.get(conversationId);
      if (!conv) return mcpResult({ error: 'Conversation not found' }, true);
      if (!externalBotConvActionAllowed(conv.botSource, auth.clientId, 'write')) {
        return mcpResult(
          {
            error: 'forbidden_conversation',
            message: 'External bots can only send messages to conversations created by the same bot client.',
          },
          true,
        );
      }
      if (!externalBotSendPermissionAllowed(conv.settings.permission, cfg.maxPermission)) {
        return mcpResult(
          {
            error: 'permission_ceiling_exceeded',
            message: `Conversation permission (${conv.settings.permission}) exceeds the current external-bot ceiling (${cfg.maxPermission}).`,
          },
          true,
        );
      }
      const isAlreadyRunning = deps.orchestrator.isRunning(conv.id);
      const activeBotRuns = deps.orchestrator.activeExternalBotRuns();
      const globalDecision = admitRun({
        limit: deps.settings.limits().globalMaxConcurrentRuns,
        activeSeats: deps.orchestrator.admission.activeCount,
        entryPoint: 'external-bot',
        hasSeat: isAlreadyRunning,
      });
      const botDecision = externalBotRunAdmission({
        enabled: cfg.enabled,
        activeBotRuns: isAlreadyRunning ? Math.max(0, activeBotRuns - 1) : activeBotRuns,
        maxBotConcurrentRuns: cfg.maxConcurrentRuns,
        globalAdmit: globalDecision === 'admit',
      });
      if (botDecision === 'refused') return mcpResult({ error: 'External bots are disabled' }, true);
      const reserved = isAlreadyRunning || deps.orchestrator.reserveExternalBotSlot(conv.id, cfg.maxConcurrentRuns);
      if (!reserved) {
        return mcpResult(
          {
            error: 'bot_concurrency_limit',
            message: `External bot concurrency limit (${cfg.maxConcurrentRuns}) reached.`,
          },
          true,
        );
      }
      try {
        const { queued } = await deps.orchestrator.send(conv.id, text, undefined, false, undefined, { externalBot: true });
        return mcpResult({
          conversationId: conv.id,
          status: queued || globalDecision === 'queue' ? 'queued' : 'running',
          url: conversationUrl(baseUrl, conv.id),
        });
      } finally {
        deps.orchestrator.releaseExternalBotSlot(conv.id);
      }
    }

    case 'relay_stop_task': {
      const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      if (!conversationId) return mcpResult({ error: 'conversationId is required' }, true);
      const conv = deps.store.get(conversationId);
      if (!conv) return mcpResult({ error: 'Conversation not found' }, true);
      if (!externalBotConvActionAllowed(conv.botSource, auth.clientId, 'stop')) {
        return mcpResult(
          {
            error: 'forbidden_conversation',
            message: 'External bots can only stop conversations created by the same bot client.',
          },
          true,
        );
      }
      deps.orchestrator.stop(conv.id);
      return mcpResult({ conversationId: conv.id, stopped: true, url: conversationUrl(baseUrl, conv.id) });
    }

    default:
      return mcpResult({ error: `Unknown tool: ${toolName}` }, true);
  }
}

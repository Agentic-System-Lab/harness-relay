import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import {
  EXTERNAL_BOT_LIMITS,
  clampExternalBotPermission,
  clampExternalBotProjectPermission,
  externalBotAppResourceAllowed,
  externalBotConvActionAllowed,
  externalBotProjectActionAllowed,
  externalBotRunAdmission,
  externalBotSendPermissionAllowed,
  externalBotToolAllowed,
  parseExternalBotScope,
} from '../shared/externalBots';
import { admitRun } from '../shared/runAdmission';
import {
  GROUP_LIMITS,
  PROJECT_ASK_LIMITS,
  REVISE_REQUEST_MAX,
  TASK_CARD_STATUSES,
  TASK_LIMITS,
  levelSettings,
  pendingPlan,
  permissionLevel,
  type Conversation,
  type ConversationGroup,
  type ExternalBotScope,
  type ExternalBotsSettings,
  type MessagePart,
  type PermissionLevel,
  type TaskCardStatus,
} from '../shared/types';
import { handedBack } from '../shared/handBack';
import { needsOf } from '../shared/notify';
import {
  EXTERNAL_BOT_APP_RESOURCES,
  EXTERNAL_BOT_TOOL_APP_URI,
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  renderExternalBotAppHtml,
} from './externalBotApps';
import type { ExternalBotsStore, VerifiedBotToken } from './externalBotsStore';
import type { Orchestrator } from './orchestrator';
import { projectRoot } from './projectFolders';
import { agentFolderOptions, relayFolderRefusal } from './protect';
import { redactSecrets } from './redact';
import type { SettingsStore } from './settings';
import type { Store } from './store';
import { expandPath, validDirectories, validateSettings } from './validate';

/*
 * External Bot Remote MCP (Streamable HTTP) + OAuth 2.1 (RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256).
 *
 * Designed for cloud personal AI agents (Claude Duet, Grok Bot, OpenAI Dot, Meta Muse) without altering
 * Harness Relay's local browser auth or user experience:
 * - Opt-in (default OFF): every `/mcp/external*` and `/.well-known/oauth-*` route returns 404 when disabled.
 * - Strictly separate from `/api/*` (browser cookie + X-Relay-Key) and internal `ToolGateway` (CLI tools).
 * - Never exposes approvals, outbox sends, secrets, fixed/interactive commands, or settings mutation;
 *   defaults to `'auto'` ("Approve for me"), and `'full'` is only reachable when explicitly confirmed in Settings.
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
   * Resolves the private Web UI base URL for deep links (`/#/c/<id>`, `/#/task/<id>`) returned in MCP
   * responses and MCP Apps cards. In split-tunnel deployments (`publicOrigin` exposes only `/mcp/external`
   * and `/.well-known/oauth-*`), this returns the user's private Tailscale Serve or local loopback UI origin
   * rather than the public tunnel origin (which returns 404 for `/`). Defaults to `baseUrlFor`.
   */
  uiBaseFor?: (c: Context, cfg: ExternalBotsSettings) => Promise<string> | string;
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
      'Lists recent Harness Relay conversations with redacted titles, status, project membership, and deep links. Set mineOnly=true to list only conversations created by this bot.',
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
    description:
      'Lists Harness Relay projects (task groups) with redacted names, goals, execution progress, plan state, attention count, and deep links. Set mineOnly=true to list only projects created by this bot.',
    inputSchema: {
      type: 'object',
      properties: {
        mineOnly: { type: 'boolean', description: 'Only return projects created by this bot client.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_get_project',
    description:
      'Returns the redacted Project Board for a project (groupId): goal, progress, tasks/threads with dependencies and stalled flags, board cards, recent messages, pending items for the user, plan state, ledger entries, and project attention digest.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The project (group) ID to inspect.' },
      },
      required: ['groupId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_get_project_ask',
    description: 'Reads the current status and redacted Q&A messages of a read-only Ask-the-Project thread started with relay_ask_project.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The project (group) ID.' },
        askId: { type: 'string', description: 'The Ask-the-Project thread ID.' },
      },
      required: ['groupId', 'askId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_get_task_status',
    description:
      'Returns compact status, latest redacted agent reply summary, pending human-action flags (approval/question/outbox), project membership, and deep link for a conversation.',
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
      'Searches recent redacted conversations, projects, board cards, and attention items across Harness Relay to answer a read-only status question without starting any coding agents.',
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
      'Starts a new asynchronous Harness Relay team conversation in the External Bots group — or inside a specific Project when groupId is provided — and returns immediately with its conversationId and deep link. Permissions are clamped to the user’s configured ceiling (default: "auto" = Approve for me, where the lead member pre-approves routine sandboxed commands and escalates only risky/publish actions) and any project permission ceiling. Human approvals, project folder sharing, and outbox sends always remain in Harness Relay UI.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The task or question to give the Harness Relay team.' },
        title: { type: 'string', description: 'Optional short conversation title.' },
        groupId: {
          type: 'string',
          description:
            'Optional existing Project (group) ID to place this new bot task inside (inherits project folder worktree isolation).',
        },
        purpose: {
          type: 'string',
          description: 'Optional short purpose describing this task’s role inside the project (only used with groupId).',
        },
        cwd: {
          type: 'string',
          description:
            'Optional existing working directory path on the Harness Relay machine (ignored/rejected when project has a fixed folder).',
        },
        permission: {
          type: 'string',
          enum: ['read-only', 'edit', 'auto', 'full'],
          description:
            'Requested permission level (defaults to the configured ceiling, usually "auto" = Approve for me; always clamped to server settings and project permission).',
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
  {
    name: 'relay_create_project',
    description:
      'Creates a new bot-owned Harness Relay Project (task group) with a goal, default permission clamped to the configured external-bot ceiling (default: "auto" = Approve for me), soft spending budget, optional existing project folder, and optional review-mode lead planning.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Project name (max 40 characters).' },
        goal: { type: 'string', description: 'What the project is trying to achieve.' },
        root: { type: 'string', description: 'Optional existing folder path on the Harness Relay machine to use as the project folder.' },
        permission: {
          type: 'string',
          enum: ['read-only', 'edit', 'auto', 'full'],
          description: 'Default task permission for this project (clamped to the server external-bot ceiling; default: "auto").',
        },
        review: {
          type: 'string',
          enum: ['auto', 'manual'],
          description: 'Whether completed tasks wait for manual human review on the board (default: auto).',
        },
        planMode: {
          type: 'string',
          enum: ['none', 'review'],
          description: 'Set to "review" to ask the lead member to draft a task plan on the board for review (never auto-spawns tasks).',
        },
      },
      required: ['name', 'goal'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_plan_project',
    description:
      'Asks the lead member to draft or revise a review-mode task plan on a Project created by this same bot client. Proposed plans always wait on the board for review (never auto-spawn unbounded tasks).',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The bot-owned project (group) ID.' },
        request: { type: 'string', description: 'Optional guidance or revision request for the lead planner.' },
      },
      required: ['groupId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_ask_project',
    description:
      'Asks a project’s lead member a read-only question about the project (Ask the Project) without waking execution tasks or modifying files. Returns an askId to poll with relay_get_project_ask.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The project (group) ID to ask about.' },
        question: { type: 'string', description: 'The question for the project lead member.' },
        askId: { type: 'string', description: 'Optional existing Ask-the-Project thread ID for a follow-up question.' },
      },
      required: ['groupId', 'question'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_add_project_card',
    description: 'Adds a bot-attributed card to a Project board (cannot overwrite human cards or approve cards).',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The project (group) ID.' },
        title: { type: 'string', description: 'Short card title.' },
        notes: { type: 'string', description: 'Optional card notes.' },
        status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done'], description: 'Initial card status (default: todo).' },
        threadId: { type: 'string', description: 'Optional task thread ID in this project associated with the card.' },
      },
      required: ['groupId', 'title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'relay_post_project_message',
    description:
      'Posts a bot-attributed message on a Project board created by this same bot client. Optional "to" may address only a bot-owned thread in the same project (never wakes human threads or impersonates human board messages).',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'The bot-owned project (group) ID.' },
        text: { type: 'string', description: 'Message text.' },
        to: { type: 'string', description: 'Optional bot-owned thread ID in this project to address and wake.' },
      },
      required: ['groupId', 'text'],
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
    ...(!isError && data && typeof data === 'object' && !Array.isArray(data) ? { structuredContent: data } : {}),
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

function projectUrl(baseUrl: string, groupId: string): string {
  return `${baseUrl}/#/task/${encodeURIComponent(groupId)}`;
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

  const groupId = deps.store.groupOf(conv.id);
  const projectGroup = groupId ? deps.store.getGroup(groupId) : undefined;

  return {
    conversationId: conv.id,
    title: redactSecrets(conv.title),
    status,
    running,
    permission: permissionLevel(conv.settings),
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
    ...(projectGroup?.task
      ? { groupId: projectGroup.id, projectName: redactSecrets(projectGroup.name), projectUrl: projectUrl(baseUrl, projectGroup.id) }
      : {}),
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

    const uiBase = deps.uiBaseFor ? await Promise.resolve(deps.uiBaseFor(c, cfg)) : deps.baseUrlFor(c, cfg);

    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return c.body(null, 202);
    }

    if (msg.method === 'initialize') {
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as { protocolVersion?: unknown };
      const version = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : '2025-03-26';
      return c.json(
        rpcResult(msg.id, {
          protocolVersion: version,
          capabilities: {
            tools: {},
            resources: {},
            extensions: {
              [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
            },
          },
          serverInfo: { name: 'harness-relay-external-bots', version: '1.0.0' },
          instructions:
            'Harness Relay External Bots MCP. Use async start/status tools for team tasks and Projects tools for boards. Tasks default to the user’s configured permission ceiling (Approve for me by default). Human approvals, outbox sends, secrets, and project-folder sharing always stay inside Harness Relay UI.',
        }),
      );
    }

    if (msg.method === 'ping') {
      return c.json(rpcResult(msg.id, {}));
    }

    if (msg.method === 'tools/list') {
      const rawTools = auth.scope === 'write' ? [...READ_TOOL_DEFS, ...WRITE_TOOL_DEFS] : [...READ_TOOL_DEFS];
      const tools = rawTools.map((tool) => {
        const resourceUri = EXTERNAL_BOT_TOOL_APP_URI[tool.name];
        return resourceUri
          ? {
              ...tool,
              _meta: {
                ui: { resourceUri },
                'ui/resourceUri': resourceUri,
              },
            }
          : tool;
      });
      return c.json(rpcResult(msg.id, { tools }));
    }

    if (msg.method === 'resources/list') {
      return c.json(rpcResult(msg.id, { resources: EXTERNAL_BOT_APP_RESOURCES }));
    }

    if (msg.method === 'resources/read') {
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as { uri?: unknown };
      const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
      if (
        !externalBotAppResourceAllowed({
          enabled: cfg.enabled,
          tokenValid: true,
          tokenRevoked: false,
          tokenExpired: false,
          uri,
        })
      ) {
        return c.json(rpcError(msg.id, -32602, `Unknown UI resource: ${uri || '(empty)'}`), 200);
      }
      const html = renderExternalBotAppHtml(uri);
      if (!html) return c.json(rpcError(msg.id, -32602, `Unknown UI resource: ${uri}`), 200);
      return c.json(
        rpcResult(msg.id, {
          contents: [
            {
              uri,
              mimeType: MCP_APP_MIME_TYPE,
              text: html,
              _meta: { ui: { csp: {}, prefersBorder: true } },
            },
          ],
        }),
      );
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
        const res = await dispatchTool(toolName, args, auth, cfg, deps, uiBase);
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
        ...(c.groupId ? { groupId: c.groupId } : {}),
        ...(c.botSource ? { botSource: { clientId: c.botSource.clientId, name: c.botSource.name } } : {}),
        url: conversationUrl(baseUrl, c.id),
      }));
      return mcpResult({ count: conversations.length, total: filtered.length, conversations });
    }

    case 'relay_list_projects': {
      const mineOnly = args.mineOnly === true;
      const allGroups = deps.orchestrator.listGroups().filter((g) => Boolean(g.task));
      const groups = mineOnly ? allGroups.filter((g) => g.botSource?.clientId === auth.clientId) : allGroups;
      const allConvs = deps.store.list(
        (id) => deps.orchestrator.isRunning(id),
        (id) => deps.orchestrator.isWaiting(id),
      );
      const projects = groups.map((g) => {
        const threads = allConvs.filter((c) => c.groupId === g.id);
        const attention = deps.orchestrator.attentionDigest({ kind: 'project', groupId: g.id });
        return {
          groupId: g.id,
          name: redactSecrets(g.name),
          goal: redactSecrets(g.task?.goal ?? '').slice(0, 400),
          threadCount: threads.length,
          runningCount: threads.filter((t) => t.running).length,
          ...(g.task?.progress ? { progress: g.task.progress } : {}),
          ...(g.task?.planState ? { planState: g.task.planState } : {}),
          permission: g.task?.permission ?? 'auto',
          review: g.task?.review ?? 'auto',
          hasFolder: Boolean(g.task?.root),
          attentionCount: attention.items.length + attention.truncated,
          ...(g.botSource ? { botSource: { clientId: g.botSource.clientId, name: g.botSource.name } } : {}),
          url: projectUrl(baseUrl, g.id),
        };
      });
      return mcpResult({ count: projects.length, projects });
    }

    case 'relay_get_project': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      if (!groupId) return mcpResult({ error: 'groupId is required' }, true);
      const group = deps.orchestrator.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'read')) {
        return mcpResult({ error: 'Not allowed to read this project' }, true);
      }
      const board = deps.orchestrator.taskBoard(group.id);
      if (!board) return mcpResult({ error: 'Project board not found' }, true);
      const allConvs = deps.store.list(
        (id) => deps.orchestrator.isRunning(id),
        (id) => deps.orchestrator.isWaiting(id),
      );
      const convById = new Map(allConvs.map((c) => [c.id, c]));
      const threads = board.threads.map((th) => {
        const c = convById.get(th.id);
        return {
          conversationId: th.id,
          title: redactSecrets(th.title),
          ...(th.purpose ? { purpose: redactSecrets(th.purpose) } : {}),
          ...(th.role ? { role: th.role } : {}),
          running: c?.running ?? false,
          ...(th.finished !== undefined ? { finished: th.finished } : {}),
          ...(th.held ? { held: true } : {}),
          ...(th.waitsFor?.length ? { waitsFor: th.waitsFor } : {}),
          ...(th.stalled ? { stalled: th.stalled, blockingCount: th.blockingCount ?? 0 } : {}),
          ...(th.unshared !== undefined ? { unshared: th.unshared } : {}),
          needs: c ? (needsOf(c) ?? null) : null,
          ...(c?.botSource ? { botSource: { clientId: c.botSource.clientId, name: c.botSource.name } } : {}),
          url: conversationUrl(baseUrl, th.id),
        };
      });
      const cards = board.cards.slice(0, 50).map((card) => ({
        id: card.id,
        title: redactSecrets(card.title),
        ...(card.notes ? { notes: redactSecrets(card.notes).slice(0, 400) } : {}),
        status: card.status,
        ...(card.threadId ? { threadId: card.threadId } : {}),
        author: card.author.kind === 'user' ? 'user' : redactSecrets(card.author.name),
        updatedAt: card.updatedAt,
      }));
      const recentMessages = board.messages.slice(-20).map((m) => ({
        id: m.id,
        seq: m.seq,
        from: m.from ? redactSecrets(m.from.name || m.from.title) : 'user',
        ...(m.to ? { to: { threadId: m.to.threadId, title: redactSecrets(m.to.title) } } : {}),
        ...(m.toUser ? { toUser: true, handled: Boolean(m.handledAt) } : {}),
        ...(m.toLead ? { toLead: true, askId: m.askId } : {}),
        ...(m.held ? { held: true } : {}),
        text: redactSecrets(m.text).slice(0, 400),
        createdAt: m.createdAt,
      }));
      const pendingForUser = board.pendingForUser.slice(0, 20).map((m) => ({
        id: m.id,
        seq: m.seq,
        from: m.from ? redactSecrets(m.from.name || m.from.title) : 'user',
        text: redactSecrets(m.text).slice(0, 400),
        createdAt: m.createdAt,
      }));
      const asks = (board.asks ?? []).slice(0, 10).map((a) => ({
        askId: a.threadId,
        question: redactSecrets(a.question).slice(0, 240),
        status: a.status,
        turns: a.turns,
        updatedAt: a.updatedAt,
      }));
      const plan = board.plan
        ? {
            state: board.plan.state,
            mode: board.plan.mode,
            ...(board.plan.version ? { version: board.plan.version } : {}),
            ...(board.plan.error ? { error: redactSecrets(board.plan.error) } : {}),
            ...(board.plan.threads?.length
              ? {
                  threads: board.plan.threads.map((pt) => ({
                    title: redactSecrets(pt.title),
                    ...(pt.purpose ? { purpose: redactSecrets(pt.purpose) } : {}),
                    ...(pt.dependsOn?.length ? { dependsOn: pt.dependsOn.map((d) => redactSecrets(d)) } : {}),
                  })),
                }
              : {}),
          }
        : undefined;
      const ledger = deps.store
        .projectLedger(group.id)
        .slice(0, 20)
        .map((e) => ({
          id: e.id,
          category: e.category,
          state: e.state,
          text: redactSecrets(e.text).slice(0, 300),
        }));
      const attention = deps.orchestrator.attentionDigest({ kind: 'project', groupId: group.id });
      return mcpResult({
        groupId: group.id,
        name: redactSecrets(group.name),
        goal: redactSecrets(group.task.goal),
        hasFolder: Boolean(group.task.root),
        permission: group.task.permission ?? 'auto',
        review: group.task.review ?? 'auto',
        ...(group.task.progress ? { progress: group.task.progress } : {}),
        ...(group.task.budget?.maxCostUsd !== undefined ? { budgetUsd: group.task.budget.maxCostUsd } : {}),
        ...(group.botSource ? { botSource: { clientId: group.botSource.clientId, name: group.botSource.name } } : {}),
        threads,
        cards,
        recentMessages,
        pendingForUser,
        ...(asks.length ? { asks } : {}),
        ...(plan ? { plan } : {}),
        ...(ledger.length ? { ledger } : {}),
        attention: {
          total: attention.items.length + attention.truncated,
          counts: attention.counts,
          items: attention.items.slice(0, 15).map((item) => ({
            kind: item.kind,
            priority: item.priority,
            title: redactSecrets(item.title),
            ...(item.detail ? { detail: redactSecrets(item.detail) } : {}),
            ...(item.ref.conversationId
              ? { conversationId: item.ref.conversationId, url: conversationUrl(baseUrl, item.ref.conversationId) }
              : {}),
          })),
        },
        url: projectUrl(baseUrl, group.id),
      });
    }

    case 'relay_get_project_ask': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      const askId = typeof args.askId === 'string' ? args.askId.trim() : '';
      if (!groupId || !askId) return mcpResult({ error: 'groupId and askId are required' }, true);
      const group = deps.store.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'read')) {
        return mcpResult({ error: 'Not allowed to read this project' }, true);
      }
      const ask = deps.store.projectAskThread(group.id, askId);
      if (!ask) return mcpResult({ error: 'Ask thread not found' }, true);
      const lastAgent = [...ask.messages].reverse().find((m) => m.role === 'agent');
      return mcpResult({
        groupId: group.id,
        askId: ask.id,
        leadName: redactSecrets(ask.leadName),
        status: lastAgent?.status ?? 'streaming',
        updatedAt: ask.updatedAt,
        messages: ask.messages.map((m) => ({
          id: m.id,
          role: m.role,
          status: m.status,
          text: redactSecrets(m.text).slice(0, EXTERNAL_BOT_LIMITS.maxSummaryChars),
          ...(m.error ? { error: redactSecrets(m.error) } : {}),
          createdAt: m.createdAt,
        })),
        url: projectUrl(baseUrl, group.id),
      });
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
          ...(c.groupId ? { groupId: c.groupId } : {}),
          updatedAt: c.updatedAt,
          url: conversationUrl(baseUrl, c.id),
        }));
      const matchingProjects = deps.orchestrator
        .listGroups()
        .filter((g) => Boolean(g.task))
        .map((g) => {
          const safeName = redactSecrets(g.name);
          const safeGoal = redactSecrets(g.task?.goal ?? '').slice(0, 300);
          const cards = (deps.store.taskBoard(g.id)?.cards ?? []).map((card) => redactSecrets(card.title));
          const haystack = `${safeName} ${safeGoal} ${cards.join(' ')}`.toLowerCase();
          return { g, safeName, safeGoal, haystack };
        })
        .filter(({ haystack }) => !terms.length || terms.some((term) => haystack.includes(term)))
        .slice(0, 10)
        .map(({ g, safeName, safeGoal }) => ({
          groupId: g.id,
          name: safeName,
          goal: safeGoal,
          ...(g.task?.progress ? { progress: g.task.progress } : {}),
          url: projectUrl(baseUrl, g.id),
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
        matchingProjects,
        matchingAttention,
      });
    }

    case 'relay_start_task': {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) return mcpResult({ error: 'prompt is required' }, true);
      if (prompt.length > EXTERNAL_BOT_LIMITS.maxPromptChars) {
        return mcpResult({ error: `prompt exceeds ${EXTERNAL_BOT_LIMITS.maxPromptChars} characters` }, true);
      }

      const targetGroupId = typeof args.groupId === 'string' && args.groupId.trim() ? args.groupId.trim() : undefined;
      let targetProject: ConversationGroup | undefined;
      if (targetGroupId) {
        targetProject = deps.store.getGroup(targetGroupId);
        if (!targetProject?.task) {
          return mcpResult({ error: 'Project not found' }, true);
        }
        if (!externalBotProjectActionAllowed(targetProject.botSource, auth.clientId, auth.scope, 'add_task')) {
          return mcpResult({ error: 'forbidden_project', message: 'Not allowed to add tasks to this project.' }, true);
        }
        if (deps.orchestrator.isUpdatingProjectFolders(targetProject.id)) {
          return mcpResult(
            {
              error: 'project_folders_busy',
              message: 'Project folders are currently being updated; try again shortly.',
            },
            true,
          );
        }
      }
      const purpose =
        targetProject && typeof args.purpose === 'string' && args.purpose.trim()
          ? args.purpose.trim().slice(0, TASK_LIMITS.purposeChars)
          : undefined;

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
        const requestedPerm = typeof args.permission === 'string' ? (args.permission as PermissionLevel) : undefined;
        const clampedLevel = targetProject?.task
          ? clampExternalBotProjectPermission(requestedPerm, cfg.maxPermission, targetProject.task.permission ?? 'auto')
          : clampExternalBotPermission(requestedPerm, cfg.maxPermission);
        const requestedMode = args.mode === 'parallel' || args.mode === 'relay' || args.mode === 'roundtable' ? args.mode : 'roundtable';
        const requestedRounds =
          typeof args.rounds === 'number' && Number.isInteger(args.rounds) && args.rounds >= 1 && args.rounds <= 5 ? args.rounds : 2;

        const defaultCwds = deps.defaultCwds();
        const projectFolder = targetProject?.task?.root;
        const projectExtraRoots = projectFolder ? (targetProject?.task?.extraRoots ?? []) : [];
        const requestedCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined;
        if (projectFolder && requestedCwd && expandPath(requestedCwd) !== expandPath(projectFolder)) {
          return mcpResult(
            {
              error: 'project_folder_fixed',
              message: 'This project uses a fixed project folder; omit cwd to inherit it in an isolated worktree.',
            },
            true,
          );
        }
        const effectiveCwd = projectFolder ?? requestedCwd;
        const permParts = levelSettings(clampedLevel, { approvals: cfg.approvals });
        const rawSettings = {
          mode: requestedMode,
          rounds: requestedRounds,
          ...permParts,
          autoTeam: true,
          autoConfirm: true,
          ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
          ...(projectExtraRoots.length ? { extraCwds: [...projectExtraRoots] } : {}),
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
        const finalSettings = relayRefusal
          ? {
              ...validated,
              ...levelSettings('read-only', { approvals: cfg.approvals }),
            }
          : validated;
        if (finalSettings.approvals === undefined) delete finalSettings.approvals;

        const group = targetProject ?? deps.store.ensureExternalBotsGroup(cfg.groupName);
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
        if (purpose) deps.store.setTaskPurpose(conv.id, purpose, 'agent');
        if (projectFolder) {
          await deps.orchestrator.giveProjectFolder(conv.id, projectFolder, undefined, projectExtraRoots);
        }
        const { queued } = await deps.orchestrator.send(conv.id, prompt, undefined, false, undefined, { externalBot: true });

        return mcpResult({
          conversationId: conv.id,
          title: redactSecrets(conv.title),
          status: queued || globalDecision === 'queue' ? 'queued' : 'running',
          permission: permissionLevel(finalSettings),
          ...(finalSettings.approvals === 'deny' ? { approvals: 'deny' as const } : {}),
          group: redactSecrets(group.name),
          ...(targetProject ? { groupId: targetProject.id, projectUrl: projectUrl(baseUrl, targetProject.id) } : {}),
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
      const convLevel = permissionLevel(conv.settings);
      if (!externalBotSendPermissionAllowed(convLevel, cfg.maxPermission)) {
        return mcpResult(
          {
            error: 'permission_ceiling_exceeded',
            message: `Conversation permission (${convLevel}) exceeds the current external-bot ceiling (${cfg.maxPermission}).`,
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

    case 'relay_create_project': {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
      if (!name) return mcpResult({ error: 'name is required' }, true);
      if (name.length > GROUP_LIMITS.maxName) {
        return mcpResult({ error: `name exceeds ${GROUP_LIMITS.maxName} characters` }, true);
      }
      if (!goal) return mcpResult({ error: 'goal is required' }, true);
      if (goal.length > TASK_LIMITS.goalChars) {
        return mcpResult({ error: `goal exceeds ${TASK_LIMITS.goalChars} characters` }, true);
      }
      const existingGroups = deps.store.listGroups();
      if (existingGroups.length >= GROUP_LIMITS.maxGroups) {
        return mcpResult({ error: `Maximum number of groups/projects (${GROUP_LIMITS.maxGroups}) reached` }, true);
      }
      if (existingGroups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
        return mcpResult({ error: `A group or project named "${name}" already exists` }, true);
      }

      const requestedPerm = typeof args.permission === 'string' ? (args.permission as PermissionLevel) : undefined;
      const clampedPermission = clampExternalBotPermission(requestedPerm, cfg.maxPermission);
      const review = args.review === 'manual' ? ('manual' as const) : ('auto' as const);
      const planMode = args.planMode === 'review' ? 'review' : 'none';

      let resolvedRoot: string | undefined;
      const requestedRoot = typeof args.root === 'string' && args.root.trim() ? args.root.trim() : undefined;
      if (requestedRoot) {
        const expanded = expandPath(requestedRoot);
        const beforeRefusal = relayFolderRefusal({ permission: 'edit', cwd: expanded }, agentFolderOptions(deps.settings));
        if (beforeRefusal) return mcpResult({ error: beforeRefusal }, true);
        const asked = validDirectories(requestedRoot, undefined, false, 'root').cwd;
        const afterRefusal = relayFolderRefusal({ permission: 'edit', cwd: asked }, agentFolderOptions(deps.settings));
        if (afterRefusal) return mcpResult({ error: afterRefusal }, true);
        resolvedRoot = await projectRoot(asked);
      }

      const groupId = randomUUID();
      const now = Date.now();
      deps.store.createBotProject({
        id: groupId,
        name,
        goal,
        botSource: {
          clientId: auth.clientId,
          name: auth.clientName,
          preset: auth.preset,
        },
        now,
        ...(resolvedRoot ? { root: resolvedRoot } : {}),
        permission: clampedPermission,
        review,
        ...(cfg.defaultBudgetUsd ? { budget: { maxCostUsd: cfg.defaultBudgetUsd } } : {}),
      });
      if (planMode === 'review') {
        try {
          deps.orchestrator.planProject(groupId, 'review');
        } catch (err) {
          try {
            deps.store.deleteGroup(groupId);
          } catch {
            /* best effort cleanup */
          }
          throw err;
        }
      }

      const created = deps.orchestrator.getGroup(groupId);
      return mcpResult({
        groupId,
        name: redactSecrets(name),
        goal: redactSecrets(goal),
        permission: clampedPermission,
        review,
        hasFolder: Boolean(resolvedRoot),
        ...(cfg.defaultBudgetUsd !== undefined ? { budgetUsd: cfg.defaultBudgetUsd } : {}),
        ...(created?.task?.planState ? { planState: created.task.planState } : {}),
        url: projectUrl(baseUrl, groupId),
      });
    }

    case 'relay_plan_project': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      if (!groupId) return mcpResult({ error: 'groupId is required' }, true);
      const group = deps.store.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'plan_review')) {
        return mcpResult(
          {
            error: 'forbidden_project',
            message: 'External bots can only trigger planning on projects created by the same bot client.',
          },
          true,
        );
      }
      const request = typeof args.request === 'string' ? args.request.trim().slice(0, REVISE_REQUEST_MAX) : '';
      deps.orchestrator.planProject(group.id, 'review', request);
      const board = deps.orchestrator.taskBoard(group.id);
      return mcpResult({
        groupId: group.id,
        planState: board?.plan?.state ?? 'planning',
        mode: 'review',
        url: projectUrl(baseUrl, group.id),
      });
    }

    case 'relay_ask_project': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      const question = typeof args.question === 'string' ? args.question.trim() : '';
      if (!groupId || !question) return mcpResult({ error: 'groupId and question are required' }, true);
      if (question.length > PROJECT_ASK_LIMITS.questionChars) {
        return mcpResult({ error: `question exceeds ${PROJECT_ASK_LIMITS.questionChars} characters` }, true);
      }
      const group = deps.store.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'ask_lead')) {
        return mcpResult({ error: 'forbidden_project', message: 'Not allowed to ask this project.' }, true);
      }
      const askId = typeof args.askId === 'string' && args.askId.trim() ? args.askId.trim() : undefined;
      const started = deps.orchestrator.startProjectAsk(group.id, question, askId);
      return mcpResult({
        groupId: group.id,
        askId: started.thread.id,
        status: 'streaming',
        leadName: redactSecrets(started.thread.leadName),
        url: projectUrl(baseUrl, group.id),
      });
    }

    case 'relay_add_project_card': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!groupId || !title) return mcpResult({ error: 'groupId and title are required' }, true);
      if (title.length > TASK_LIMITS.cardTitleChars) {
        return mcpResult({ error: `title exceeds ${TASK_LIMITS.cardTitleChars} characters` }, true);
      }
      const notes = typeof args.notes === 'string' && args.notes.trim() ? args.notes.trim() : undefined;
      if (notes && notes.length > TASK_LIMITS.cardNotesChars) {
        return mcpResult({ error: `notes exceeds ${TASK_LIMITS.cardNotesChars} characters` }, true);
      }
      const group = deps.store.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'add_card')) {
        return mcpResult({ error: 'forbidden_project', message: 'Not allowed to add cards to this project.' }, true);
      }
      const status: TaskCardStatus =
        typeof args.status === 'string' && (TASK_CARD_STATUSES as readonly string[]).includes(args.status)
          ? (args.status as TaskCardStatus)
          : 'todo';
      const rawThreadId = typeof args.threadId === 'string' && args.threadId.trim() ? args.threadId.trim() : undefined;
      if (rawThreadId && !deps.store.taskThreads(group.id).some((th) => th.id === rawThreadId)) {
        return mcpResult({ error: 'threadId does not belong to this project' }, true);
      }
      const maxCards = deps.settings.limits().projectMaxCards;
      const card = deps.store.addTaskCard(
        group.id,
        {
          title,
          ...(notes ? { notes } : {}),
          status,
          ...(rawThreadId ? { threadId: rawThreadId } : {}),
          author: { kind: 'agent', threadId: `bot:${auth.clientId}`, name: auth.clientName },
        },
        Date.now(),
        maxCards,
      );
      if (!card) return mcpResult({ error: `Project card limit (${maxCards}) reached` }, true);
      return mcpResult({
        groupId: group.id,
        card: {
          id: card.id,
          title: redactSecrets(card.title),
          ...(card.notes ? { notes: redactSecrets(card.notes) } : {}),
          status: card.status,
          ...(card.threadId ? { threadId: card.threadId } : {}),
          author: redactSecrets(auth.clientName),
        },
        url: projectUrl(baseUrl, group.id),
      });
    }

    case 'relay_post_project_message': {
      const groupId = typeof args.groupId === 'string' ? args.groupId.trim() : '';
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!groupId || !text) return mcpResult({ error: 'groupId and text are required' }, true);
      if (text.length > TASK_LIMITS.messageChars) {
        return mcpResult({ error: `text exceeds ${TASK_LIMITS.messageChars} characters` }, true);
      }
      const group = deps.store.getGroup(groupId);
      if (!group?.task) return mcpResult({ error: 'Project not found' }, true);
      if (!externalBotProjectActionAllowed(group.botSource, auth.clientId, auth.scope, 'post_message')) {
        return mcpResult(
          {
            error: 'forbidden_project',
            message: 'External bots can only post board messages on projects created by the same bot client.',
          },
          true,
        );
      }
      const rawTo = typeof args.to === 'string' && args.to.trim() ? args.to.trim() : undefined;
      let targetConv: Conversation | undefined;
      if (rawTo) {
        if (!deps.store.taskThreads(group.id).some((th) => th.id === rawTo)) {
          return mcpResult({ error: 'Target thread does not belong to this project' }, true);
        }
        targetConv = deps.store.get(rawTo);
        if (!targetConv || !externalBotConvActionAllowed(targetConv.botSource, auth.clientId, 'write')) {
          return mcpResult(
            {
              error: 'forbidden_conversation',
              message: 'External bots can only address project threads created by the same bot client.',
            },
            true,
          );
        }
        const targetLevel = permissionLevel(targetConv.settings);
        if (!externalBotSendPermissionAllowed(targetLevel, cfg.maxPermission)) {
          return mcpResult(
            {
              error: 'permission_ceiling_exceeded',
              message: `Target thread permission (${targetLevel}) exceeds the current external-bot ceiling (${cfg.maxPermission}).`,
            },
            true,
          );
        }
      }
      const fromPermission = cfg.maxPermission === 'read-only' ? 'read-only' : cfg.maxPermission === 'full' ? 'full' : 'edit';
      const sent = deps.store.addTaskMessage(group.id, {
        from: { threadId: `bot:${auth.clientId}`, title: auth.clientName, name: auth.clientName },
        fromPermission,
        ...(targetConv ? { to: { threadId: targetConv.id, title: targetConv.title } } : {}),
        text,
      });
      let wakeDeferred = false;
      if (targetConv) {
        const activeBotRuns = deps.orchestrator.activeExternalBotRuns();
        const globalDecision = admitRun({
          limit: deps.settings.limits().globalMaxConcurrentRuns,
          activeSeats: deps.orchestrator.admission.activeCount,
          entryPoint: 'external-bot',
          hasSeat: deps.orchestrator.isRunning(targetConv.id),
        });
        const botDecision = externalBotRunAdmission({
          enabled: cfg.enabled,
          activeBotRuns,
          maxBotConcurrentRuns: cfg.maxConcurrentRuns,
          globalAdmit: globalDecision === 'admit',
        });
        if (botDecision === 'admit' && deps.orchestrator.reserveExternalBotSlot(targetConv.id, cfg.maxConcurrentRuns)) {
          const woke = deps.orchestrator.wakeThread(targetConv.id, { externalBot: true });
          if (!woke) {
            deps.orchestrator.releaseExternalBotSlot(targetConv.id);
            wakeDeferred = true;
          }
        } else {
          wakeDeferred = true;
        }
      }
      return mcpResult({
        groupId: group.id,
        messageId: sent.id,
        seq: sent.seq,
        ...(targetConv ? { to: targetConv.id } : {}),
        ...(wakeDeferred ? { wakeDeferred: true } : {}),
        url: projectUrl(baseUrl, group.id),
      });
    }

    default:
      return mcpResult({ error: `Unknown tool: ${toolName}` }, true);
  }
}

import { basename } from 'node:path';
import { APP_SERVERS, LOCAL_CHROME_MCP_NAME, cliSupportsLocalChromeMcp, parseLocalCdpUrl } from '../shared/apps';
import {
  CAPABILITY_KEYWORDS,
  RELAY_CAPABILITIES_TOOL,
  RELAY_REQUEST_TOOL,
  capabilitySettingsHref,
  matchesCapabilityQuery,
  toolRequestAllowed,
  toolRequestApplyAction,
} from '../shared/capabilities';
import { distilledSkillMatchesCwds } from '../shared/experience';
import { RECOMMENDED_TOOLS, recommendedToolById } from '../shared/recommendedTools';
import {
  RELAY_TOOL_GROUPS,
  effectiveMemberPermission,
  toolKey,
  type AgentConfig,
  type CapabilityKind,
  type CapabilityStatus,
  type Conversation,
  type OutboxToolRequestPreview,
  type Permission,
  type Provider,
  type RelayToolGroup,
} from '../shared/types';
import { isGatewayFullAccessOnly, isGatewaySandboxedMcp, type GatewayTool } from './gateway';
import { t } from './i18n';
import { normalizeMemoryPath } from './memoryScope';
import type { Outbox } from './outbox';
import type { SettingsStore } from './settings';
import type { Store } from './store';
import { sameMcpUrl } from './tools';

/*
 * Proactive tool capability discovery and in-chat user-confirmed activation (`relay_capabilities` and
 * `relay_request_tool`).
 *
 * Security invariants (proved in bend/security.bend and cross-checked in test/bend-verify.test.ts):
 * - `relay_capabilities` is strictly read-only and returns only non-secret availability metadata
 *   (never tokens, passwords, headers, or raw environment variables).
 * - `relay_request_tool` is `tier: 'send'` and `direct: true`: it can only queue an in-chat Outbox
 *   card for the user to decide (and is excluded from `run_code` scopes); members can never enable
 *   a tool, modify Settings, or escalate permissions themselves.
 * - Unattended runs, already-attached tools, unavailable environments, `needs-full-access` tools,
 *   and duplicate pending cards are strictly refused via `toolRequestAllowed()`.
 * - Confirmation (`send`) re-evaluates live server state via `toolRequestApplyAction()` and
 *   re-fetches `conv`/`agent` after any async probe: `needs-setup` items never auto-enable,
 *   `attached` settles idempotently, `missing`/`unavailable`/`needs-full-access` refuse,
 *   `local_browser` refuses if desktop/npx/mode readiness was lost, and per-member grants stay
 *   scoped to the requesting member in this conversation.
 */

export interface CapabilityProbeDeps {
  github?: () => Promise<boolean>;
  teams?: () => Promise<boolean>;
  gws?: () => boolean;
  outlookPs?: () => boolean;
  computer?: () => boolean;
}

export interface CapabilityDeps {
  store: Pick<Store, 'get' | 'saveMeta'>;
  settings: Pick<SettingsStore, 'tools' | 'relayConnectionReady'>;
  outbox: Pick<Outbox, 'list'>;
  emitConversation?: (conv: Conversation) => void;
  probe?: CapabilityProbeDeps;
}

export interface CapabilityEntry {
  id: string;
  kind: CapabilityKind;
  name: string;
  status: CapabilityStatus;
  summary: string;
  settingsHref: string;
  keywords: readonly string[];
  warning?: string;
  setupHint?: string;
  detail?: string;
  /** Internal grant key on `agent.tools` (`relay:<group>`, `mcp:<id>`, `skill:<dir>`). */
  grantKey?: string;
  /** Internal curated catalog id (`skill:<slug>` or `mcp:<slug>`) for `rec:*` capabilities. */
  recId?: string;
}

export interface CapabilityTurnContext {
  convId: string;
  agentId: string;
  provider?: Provider;
  permission: Permission;
  unattended: boolean;
  /** Optional exact capability ID hint so `prepare`/`send` skip unrelated external async probes. */
  onlyId?: string;
}

const CATALOG_COMMON_APPS = ['notion', 'heptabase'] as const;

const APP_SUMMARIES: Readonly<Record<RelayToolGroup | (typeof CATALOG_COMMON_APPS)[number], string>> = {
  browser: 'Built-in isolated headless Chromium browser for reading pages, clicking, forms, and handover login.',
  computer: 'Isolated Linux virtual desktop (Cua) for GUI apps, visual workflows, and interactive browser sessions.',
  mail: 'Read, search, and draft emails (sending always requires user confirmation in chat).',
  calendar: 'Read calendar schedules and propose new events or invitations (sending requires user confirmation).',
  drive: 'Search and read Google Drive/Docs, and propose Google Doc creations or edits for user confirmation.',
  obsidian: 'Search, read, and propose Markdown note edits in configured local Obsidian vaults.',
  github: 'Read and manage GitHub repositories, issues, and pull requests via signed-in gh CLI.',
  teams: 'Read Microsoft Teams channels/chats and draft messages for user confirmation.',
  slack: 'Read Slack channels and draft messages for user confirmation.',
  notion: 'Search, read, and update Notion pages and databases through official Notion MCP.',
  heptabase: 'Search and read Heptabase cards and whiteboards through official Heptabase MCP.',
};

function resolveAgent(deps: CapabilityDeps, ctx: CapabilityTurnContext): { conv?: Conversation; agent?: AgentConfig; provider: Provider } {
  const conv = deps.store.get(ctx.convId);
  const agent = conv?.agents.find((a) => a.id === ctx.agentId);
  const provider: Provider = ctx.provider ?? agent?.provider ?? 'claude';
  return { conv, agent, provider };
}

function localBrowserDesktopReady(
  deps: CapabilityDeps,
  provider: Provider,
  permission: Permission,
  existingMcpNames: readonly string[],
): {
  ready: boolean;
  mode: 'auto' | 'cdp';
  cdpUrl: string;
  modeConfigOk: boolean;
  desktopAvailable: boolean;
  npxAvailable: boolean;
  chromeAvailable: boolean;
  cliSupportsStdio: boolean;
  sandboxedMcp: boolean;
  nameCollision: boolean;
} {
  const probe = deps.settings.tools.localChromeProbe();
  const npxAvailable = Boolean(probe.npxAvailable && deps.settings.tools.localChromeNpx());
  const mode = deps.settings.tools.localChromeMode();
  const cdpUrl = deps.settings.tools.localChromeCdpUrl();
  const parsedCdp = mode === 'cdp' ? parseLocalCdpUrl(cdpUrl, deps.settings.tools.localChromeRelayPorts()) : undefined;
  const modeConfigOk = mode === 'auto' || Boolean(parsedCdp && 'url' in parsedCdp);
  const cliSupportsStdio = cliSupportsLocalChromeMcp(provider);
  const sandboxedMcp = isGatewaySandboxedMcp(provider);
  const nameCollision = existingMcpNames.includes(LOCAL_CHROME_MCP_NAME);
  const ready =
    probe.desktopAvailable &&
    npxAvailable &&
    cliSupportsStdio &&
    modeConfigOk &&
    !nameCollision &&
    (!sandboxedMcp || permission === 'full');
  return {
    ready,
    mode,
    cdpUrl,
    modeConfigOk,
    desktopAvailable: probe.desktopAvailable,
    npxAvailable,
    chromeAvailable: probe.chromeAvailable,
    cliSupportsStdio,
    sandboxedMcp,
    nameCollision,
  };
}

/**
 * Computes the live, non-secret capability inventory for a specific member turn.
 * Covers: `local_browser`, all built-in Common Apps (`app:*`), catalog OAuth Common Apps
 * (`app:notion`, `app:heptabase`), configured Tool Library MCP servers (`mcp:*`) and Skills (`skill:*`),
 * and curated Recommended Tools (`rec:*`, excluding CLI binaries).
 */
export async function listCapabilities(deps: CapabilityDeps, ctx: CapabilityTurnContext): Promise<CapabilityEntry[]> {
  const { conv, agent, provider } = resolveAgent(deps, ctx);
  const convCwds = conv ? [conv.settings.cwd, ...(conv.settings.extraCwds ?? [])].filter(Boolean) : [];
  const convNormCwds = convCwds.map((c) => normalizeMemoryPath(c)).filter((c): c is string => Boolean(c));
  const agentSpec: Pick<AgentConfig, 'provider' | 'tools'> = {
    provider,
    ...(agent?.tools ? { tools: agent.tools } : {}),
  };
  const lib = deps.settings.tools.view();
  const agentTools = deps.settings.tools.forAgent(agentSpec, convCwds);
  const capText = t().capability;

  const probeGithub = !ctx.onlyId || ctx.onlyId === 'app:github';
  const probeTeams = !ctx.onlyId || ctx.onlyId === 'app:teams';
  const [ghReady, teamsReady] = await Promise.all([
    probeGithub && deps.probe?.github ? deps.probe.github().catch(() => false) : Promise.resolve(false),
    probeTeams && deps.probe?.teams ? deps.probe.teams().catch(() => false) : Promise.resolve(false),
  ]);
  const gwsReady = deps.probe?.gws ? deps.probe.gws() : false;
  const outlookPsReady = deps.probe?.outlookPs ? deps.probe.outlookPs() : false;
  const computerReady = deps.probe?.computer ? deps.probe.computer() : false;

  const baseReady = deps.settings.relayConnectionReady({
    github: ghReady,
    computer: computerReady,
  });
  const connectionReady: Partial<Record<RelayToolGroup, boolean>> = {
    ...baseReady,
    ...(teamsReady ? { teams: true } : {}),
    ...(gwsReady ? { drive: true } : {}),
    ...(outlookPsReady ? { mail: true, calendar: true } : {}),
  };

  const out: CapabilityEntry[] = [];

  // 1. Personal local Chromium browser (`local_browser`)
  const existingMcpNames = agentTools.mcpServers.map((s) => s.name);
  const lb = localBrowserDesktopReady(deps, provider, ctx.permission, existingMcpNames);
  const currentHasBrowser = agentTools.relayGroups.includes('browser');
  const localChromeAttached = Boolean(
    deps.settings.tools.localChromeForTurn({
      provider,
      hasBrowserAccess: currentHasBrowser,
      unattended: ctx.unattended,
      permission: ctx.permission,
      existingMcpNames,
    }),
  );
  let lbStatus: CapabilityStatus;
  let lbDetail: string | undefined;
  if (localChromeAttached) {
    lbStatus = 'attached';
  } else if (ctx.unattended) {
    lbStatus = 'unavailable';
    lbDetail = 'Disabled during unattended or scheduled runs.';
  } else if (lb.nameCollision) {
    lbStatus = 'unavailable';
    lbDetail = `A custom MCP server named "${LOCAL_CHROME_MCP_NAME}" is already attached and collides with built-in local browser mode.`;
  } else if (!lb.desktopAvailable) {
    lbStatus = 'unavailable';
    lbDetail = 'Requires an interactive desktop GUI session (unavailable on headless servers).';
  } else if (!lb.npxAvailable) {
    lbStatus = 'unavailable';
    lbDetail = 'Requires npx (Node.js) on PATH to start chrome-devtools-mcp.';
  } else if (!lb.cliSupportsStdio) {
    lbStatus = 'unavailable';
    lbDetail = `Provider "${provider}" does not support stdio MCP servers.`;
  } else if (!lb.modeConfigOk) {
    lbStatus = 'needs-setup';
    lbDetail = 'Configured local CDP URL is invalid or targets a Harness Relay port; update it in Settings → Tools → Browser.';
  } else if (lb.sandboxedMcp && ctx.permission !== 'full') {
    lbStatus = 'needs-full-access';
    lbDetail = `Provider "${provider}" sandboxes stdio MCP servers below Full access; user must switch to Full access or use an unsandboxed member.`;
  } else {
    lbStatus = 'can-enable';
    lbDetail =
      lb.mode === 'cdp'
        ? `Ready to enable in CDP mode (${lb.cdpUrl}) for Chrome, Edge, Brave, Arc, Vivaldi, or Chromium.`
        : lb.chromeAvailable
          ? 'Ready to enable (Chrome 144+ auto-connect, or switch to CDP mode in Settings for Edge/Brave/Arc/Vivaldi).'
          : 'Ready to enable (requires Chrome 144+ with remote debugging or CDP mode in Settings for Edge/Brave/Arc/Vivaldi).';
  }
  out.push({
    id: 'local_browser',
    kind: 'local_browser',
    name: capText.localBrowserName,
    status: lbStatus,
    summary:
      'Connect your running personal Chromium browser (Chrome 144+ auto-connect, or Edge/Brave/Arc/Vivaldi/Chromium via loopback CDP) with existing logins, multi-tab popups, downloads, and DevTools.',
    settingsHref: capabilitySettingsHref('local_browser'),
    keywords: CAPABILITY_KEYWORDS.local_browser,
    warning: capText.localBrowserWarning,
    setupHint: lb.mode === 'cdp' ? capText.localBrowserCdpHint(lb.cdpUrl) : capText.localBrowserAutoHint,
    ...(lbDetail ? { detail: lbDetail } : {}),
  });

  // 2. Built-in Common Apps (`app:<group>`)
  const gatewayNeedsFull = isGatewayFullAccessOnly(provider) && ctx.permission !== 'full';
  for (const group of RELAY_TOOL_GROUPS) {
    const id = `app:${group}`;
    const attached = agentTools.relayGroups.includes(group);
    const connected = Boolean(connectionReady[group]);
    let status: CapabilityStatus;
    let detail: string | undefined;
    if (attached) {
      status = 'attached';
    } else if (gatewayNeedsFull) {
      status = 'needs-full-access';
      detail = `Provider "${provider}" requires Full access for Harness Relay gateway tools.`;
    } else if (connected) {
      status = 'can-enable';
      detail = 'Connected in Harness Relay; ready to grant to this member for this conversation.';
    } else {
      status = 'needs-setup';
      detail = 'Not connected yet; user can connect or set it up in Settings → Tools → Common apps.';
    }
    out.push({
      id,
      kind: 'app',
      name: capText.appNames[group] ?? group,
      status,
      summary: APP_SUMMARIES[group],
      settingsHref: capabilitySettingsHref('app', group),
      keywords: CAPABILITY_KEYWORDS[id] ?? [group],
      grantKey: toolKey('relay', group),
      ...(detail ? { detail } : {}),
    });
  }

  // 3. Catalog OAuth Common Apps (`app:notion`, `app:heptabase`)
  const coveredServerIds = new Set<string>();
  for (const appKey of CATALOG_COMMON_APPS) {
    const id = `app:${appKey}`;
    const matching = lib.mcpServers.find((s) => s.transport === 'http' && (s.app === appKey || sameMcpUrl(s.url, APP_SERVERS[appKey])));
    if (matching) coveredServerIds.add(matching.id);
    const signedIn = matching?.oauth?.status === 'signed-in';
    const attached = Boolean(matching && agentTools.mcpServers.some((m) => m.name === matching.name));
    let status: CapabilityStatus;
    let detail: string | undefined;
    if (attached) {
      status = 'attached';
    } else if (matching && signedIn) {
      status = 'can-enable';
      detail = 'Signed in; ready to grant to this member for this conversation.';
    } else {
      status = 'needs-setup';
      detail = `Sign in under Settings → Tools → Common apps → ${capText.appNames[appKey] ?? appKey}.`;
    }
    out.push({
      id,
      kind: 'app',
      name: capText.appNames[appKey] ?? appKey,
      status,
      summary: APP_SUMMARIES[appKey],
      settingsHref: capabilitySettingsHref('app', appKey),
      keywords: CAPABILITY_KEYWORDS[id] ?? [appKey],
      ...(matching ? { grantKey: toolKey('mcp', matching.id) } : {}),
      ...(detail ? { detail } : {}),
    });
  }

  // 4. Configured Tool Library MCP servers (`mcp:<id>`)
  const configuredMcpUrls = new Set<string>();
  const configuredMcpApps = new Set<string>();
  for (const server of lib.mcpServers) {
    if (server.url) configuredMcpUrls.add(server.url);
    if (server.app) configuredMcpApps.add(server.app);
    if (coveredServerIds.has(server.id)) continue;
    const attached = agentTools.mcpServers.some((m) => m.name === server.name);
    let status: CapabilityStatus;
    let detail: string | undefined;
    if ((server.app || server.oauth) && server.oauth?.status !== 'signed-in') {
      status = 'needs-setup';
      detail = 'Requires OAuth sign-in in Settings → Tools → Tool library → MCP servers.';
    } else if (attached) {
      status = 'attached';
    } else if (server.transport === 'stdio' && !cliSupportsLocalChromeMcp(provider)) {
      status = 'unavailable';
      detail = `Provider "${provider}" does not support stdio MCP servers.`;
    } else if (server.transport === 'stdio' && isGatewaySandboxedMcp(provider) && ctx.permission !== 'full') {
      status = 'needs-full-access';
      detail = `Provider "${provider}" sandboxes stdio MCP servers below Full access.`;
    } else {
      status = 'can-enable';
      detail = 'Configured in Tool library; ready to grant to this member for this conversation.';
    }
    out.push({
      id: `mcp:${server.id}`,
      kind: 'mcp',
      name: server.name,
      status,
      summary: `Configured ${server.transport.toUpperCase()} MCP server in Tool library.`,
      settingsHref: capabilitySettingsHref('mcp', server.id),
      keywords: [server.name, server.id, server.app ?? '', server.transport, 'mcp'].filter(Boolean),
      grantKey: toolKey('mcp', server.id),
      ...(detail ? { detail } : {}),
    });
  }

  // 5. Configured Tool Library Skills (`skill:<path>`)
  const configuredSkillKeys = new Set<string>();
  for (const skill of lib.skills) {
    if (skill.problem) continue;
    if (skill.cwd && !distilledSkillMatchesCwds('project', normalizeMemoryPath(skill.cwd), convNormCwds)) continue;
    configuredSkillKeys.add(skill.name.toLowerCase());
    configuredSkillKeys.add(basename(skill.path).toLowerCase());
    const attached = agentTools.skills.some((sk) => sk.dir === skill.path);
    out.push({
      id: `skill:${skill.path}`,
      kind: 'skill',
      name: skill.name,
      status: attached ? 'attached' : 'can-enable',
      summary: skill.description || 'Configured skill in Tool library.',
      settingsHref: capabilitySettingsHref('skill', skill.path),
      keywords: [skill.name, basename(skill.path), 'skill'],
      grantKey: toolKey('skill', skill.path),
      ...(attached ? {} : { detail: 'Installed in Tool library; ready to grant to this member for this conversation.' }),
    });
  }

  // 6. Curated Recommended Tools (`rec:<id>`) — offline skills & official HTTPS MCPs not yet installed/disabled
  const disabledRecs = new Set(lib.disabledRecommendations ?? []);
  for (const spec of RECOMMENDED_TOOLS) {
    if (spec.kind === 'cli' || spec.kind === 'relay') continue;
    if (disabledRecs.has(spec.id)) continue;
    if (spec.kind === 'mcp') {
      if (spec.app === 'notion' || spec.app === 'heptabase') continue;
      const alreadyConfigured =
        (spec.app && configuredMcpApps.has(spec.app)) || [...configuredMcpUrls].some((u) => sameMcpUrl(u, spec.url));
      if (alreadyConfigured) continue;
      const canEnable = spec.auth === 'none';
      out.push({
        id: `rec:${spec.id}`,
        kind: 'recommended',
        name: `${spec.officialBy} (${spec.slug})`,
        status: canEnable ? 'can-enable' : 'needs-setup',
        summary: spec.leadSummary,
        settingsHref: capabilitySettingsHref('recommended', spec.id),
        keywords: [spec.slug, spec.officialBy, spec.app ?? '', ...spec.kits, 'mcp', 'recommended'].filter(Boolean),
        recId: spec.id,
        detail: canEnable
          ? 'Curated official HTTPS MCP (no sign-in required); can be added on-demand and granted to this member.'
          : 'Curated official HTTPS MCP requiring OAuth sign-in under Settings → Tools → Common apps (Recommended scenario kits).',
      });
    } else {
      if (configuredSkillKeys.has(spec.slug.toLowerCase())) continue;
      out.push({
        id: `rec:${spec.id}`,
        kind: 'recommended',
        name: spec.slug,
        status: 'can-enable',
        summary: spec.leadSummary,
        settingsHref: capabilitySettingsHref('recommended', spec.id),
        keywords: [spec.slug, ...spec.kits, 'skill', 'recommended'],
        recId: spec.id,
        detail: 'Curated offline Markdown skill; can be installed on-demand and granted to this member.',
      });
    }
  }

  return out;
}

function formatCapabilities(entries: readonly CapabilityEntry[], query: string): string {
  if (!entries.length) {
    return query.trim()
      ? `No Harness Relay capabilities matched "${query.trim()}". Call relay_capabilities without a query to browse all available tools.`
      : 'No Harness Relay capabilities found.';
  }
  const order: readonly CapabilityStatus[] = ['attached', 'can-enable', 'needs-setup', 'needs-full-access', 'unavailable'];
  const headings: Record<CapabilityStatus, string> = {
    attached: 'Already attached on this turn (attached)',
    'can-enable': 'Ready to enable (can-enable — call relay_request_tool to show an Enable card to the user)',
    'needs-setup': 'Available after setup in Settings (needs-setup — call relay_request_tool to show a Settings card to the user)',
    'needs-full-access': 'Blocked below Full access (needs-full-access — cannot be requested by a member; explain to the user if needed)',
    unavailable: 'Unavailable in this environment (unavailable — cannot be requested)',
  };
  const sections: string[] = [];
  for (const status of order) {
    const group = entries.filter((e) => e.status === status);
    if (!group.length) continue;
    const lines = group.map((e) => `- \`${e.id}\` — ${e.name}: ${e.summary}${e.detail ? ` [${e.detail}]` : ''}`);
    sections.push(`## ${headings[status]}\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

function grantKeyOnAgent(deps: CapabilityDeps, conv: Conversation, agent: AgentConfig, key: string): void {
  agent.tools = { ...(agent.tools ?? {}), [key]: true };
  conv.updatedAt = Date.now();
  deps.store.saveMeta(conv);
  deps.emitConversation?.(conv);
}

/**
 * Ungrouped gateway tools offered alongside any gateway grant (`outbox_status`, `relay_guide`):
 * - `relay_capabilities` (`read`): inspect what tools/apps/local browser Harness Relay can provide.
 * - `relay_request_tool` (`send`): propose an in-chat card asking the user to enable or connect a tool.
 */
export function capabilityTools(deps: CapabilityDeps): GatewayTool[] {
  const listTool: GatewayTool = {
    name: RELAY_CAPABILITIES_TOOL,
    tier: 'read',
    description:
      'Inspect what tools, Common Apps, personal local Chromium browser (local_browser), Tool Library MCP servers/skills, and curated Recommended Tools Harness Relay can provide for your current turn, and whether each is already attached, ready to enable, or needs setup in Settings. Always call this before telling the user a tool is unavailable or before calling relay_request_tool.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Optional keyword filter (e.g., "local browser", "chrome", "edge", "mail", "drive", "notion", "figma"). Omit to list all core capabilities and matching library items.',
        },
      },
      additionalProperties: false,
    },
    describe: (args) => ({
      title: args.query ? `Check Harness Relay capabilities (${String(args.query).slice(0, 60)})` : 'Check Harness Relay capabilities',
    }),
    run: async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.slice(0, 120) : '';
      const all = await listCapabilities(deps, {
        convId: ctx.convId,
        agentId: ctx.agentId,
        provider: ctx.provider,
        permission: ctx.permission,
        unattended: ctx.unattended,
      });
      const filtered = query.trim()
        ? all.filter((item) => matchesCapabilityQuery(item, query))
        : [...all.filter((item) => item.kind !== 'recommended'), ...all.filter((item) => item.kind === 'recommended').slice(0, 20)];
      const omitted = !query.trim() ? Math.max(0, all.filter((item) => item.kind === 'recommended').length - 20) : 0;
      const body = formatCapabilities(filtered, query);
      return {
        text: omitted > 0 ? `${body}\n\n(${omitted} more curated recommended tools omitted; pass a query to search all.)` : body,
      };
    },
  };

  const requestTool: GatewayTool = {
    name: RELAY_REQUEST_TOOL,
    tier: 'send',
    direct: true,
    description:
      'Propose an interactive in-chat card asking the user to enable a ready Harness Relay tool (such as local_browser, a connected Common App, an on-demand MCP/skill, or a zero-auth recommended tool) or jump straight to Settings to connect an unconfigured app. Never enables anything without the user clicking the card. Call relay_capabilities first to get the exact capability id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description:
            'Exact capability id returned by relay_capabilities (e.g., "local_browser", "app:mail", "app:notion", "mcp:<id>", "skill:<path>", or "rec:mcp:context7").',
        },
        reason: {
          type: 'string',
          description: 'Short plain-language reason explaining why this tool is needed for the user’s request.',
        },
      },
      required: ['id', 'reason'],
      additionalProperties: false,
    },
    describe: (args) => ({
      title: t().capability.titleEnable(String(args.id ?? '')),
    }),
    prepare: async (args, ctx) => {
      const capId = typeof args.id === 'string' ? args.id.trim() : '';
      const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 300) : '';
      if (!capId) throw new Error('Missing capability "id". Call relay_capabilities first to look up valid ids.');
      if (!reason) throw new Error('Missing "reason": briefly explain to the user why this tool helps.');

      const all = await listCapabilities(deps, {
        convId: ctx.convId,
        agentId: ctx.agentId,
        provider: ctx.provider,
        permission: ctx.permission,
        unattended: ctx.unattended,
        onlyId: capId,
      });
      const cap = all.find((c) => c.id === capId);
      if (!cap) {
        throw new Error(`Unknown capability "${capId}". Call relay_capabilities first to see valid capability ids.`);
      }

      const alreadyPending = deps.outbox
        .list(ctx.convId)
        .some((item) => item.status === 'pending' && item.preview.toolRequest?.capabilityId === cap.id);

      const allowed = toolRequestAllowed({
        isUnattended: ctx.unattended,
        isAttached: cap.status === 'attached',
        isUnavailable: cap.status === 'unavailable',
        isNeedsFullAccess: cap.status === 'needs-full-access',
        alreadyPending,
      });
      if (!allowed) {
        if (ctx.unattended) {
          throw new Error('Cannot request tool changes during an unattended or scheduled run.');
        }
        if (cap.status === 'attached') {
          throw new Error(`Capability "${cap.id}" (${cap.name}) is already attached to this turn; use it directly.`);
        }
        if (alreadyPending) {
          throw new Error(`A pending request card for "${cap.id}" (${cap.name}) is already waiting for the user in this chat.`);
        }
        if (cap.status === 'needs-full-access') {
          throw new Error(
            `Capability "${cap.id}" (${cap.name}) requires Full access and cannot be requested via card. ${cap.detail ?? ''}`.trim(),
          );
        }
        throw new Error(`Capability "${cap.id}" (${cap.name}) is unavailable in this environment. ${cap.detail ?? ''}`.trim());
      }

      const cardStatus: 'can-enable' | 'needs-setup' = cap.status === 'can-enable' ? 'can-enable' : 'needs-setup';
      const c = t().capability;
      const toolRequest: OutboxToolRequestPreview = {
        capabilityId: cap.id,
        kind: cap.kind,
        name: cap.name,
        status: cardStatus,
        settingsHref: cap.settingsHref,
        reason,
        ...(cap.warning ? { warning: cap.warning } : {}),
        ...(cap.setupHint ? { setupHint: cap.setupHint } : {}),
      };
      return {
        title: cardStatus === 'can-enable' ? c.titleEnable(cap.name) : c.titleSetup(cap.name),
        preview: {
          fields: [
            { label: c.toolField, value: cap.name },
            { label: c.reasonField, value: reason },
            { label: c.statusField, value: cardStatus === 'can-enable' ? c.statusCanEnable : c.statusNeedsSetup },
          ],
          toolRequest,
        },
        args: { capabilityId: cap.id, agentId: ctx.agentId },
      };
    },
    send: async (args, item) => {
      const capId = typeof args.capabilityId === 'string' ? args.capabilityId : (item.preview.toolRequest?.capabilityId ?? '');
      const targetAgentId = typeof args.agentId === 'string' ? args.agentId : item.agentId;
      const initialConv = deps.store.get(item.convId);
      if (!initialConv) throw new Error(t().conversationNotFound);
      const initialAgent = initialConv.agents.find((a) => a.id === targetAgentId) ?? initialConv.agents.find((a) => a.id === item.agentId);
      const initialProvider: Provider = initialAgent?.provider ?? 'claude';
      const initialPermission = effectiveMemberPermission(initialConv.settings.permission, initialAgent?.permission);

      const all = await listCapabilities(deps, {
        convId: initialConv.id,
        agentId: initialAgent?.id ?? targetAgentId,
        provider: initialProvider,
        permission: initialPermission,
        unattended: false,
        onlyId: capId,
      });

      // Re-fetch live conversation and member AFTER async probes to prevent mutating detached or deleted state.
      const conv = deps.store.get(item.convId);
      if (!conv) throw new Error(t().conversationNotFound);
      const agent = conv.agents.find((a) => a.id === targetAgentId) ?? conv.agents.find((a) => a.id === item.agentId);
      const provider: Provider = agent?.provider ?? initialProvider;
      const permission = effectiveMemberPermission(conv.settings.permission, agent?.permission);

      const cap = all.find((c) => c.id === capId);
      const isLocalBrowser = capId === 'local_browser';
      const convCwdsNow = [conv.settings.cwd, ...(conv.settings.extraCwds ?? [])].filter(Boolean);
      const agentToolsNow = agent ? deps.settings.tools.forAgent(agent, convCwdsNow) : undefined;
      const lb = isLocalBrowser
        ? localBrowserDesktopReady(deps, provider, permission, agentToolsNow ? agentToolsNow.mcpServers.map((s) => s.name) : [])
        : undefined;

      const action = toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: cap?.status ?? 'missing',
        isLocalBrowser,
        isDesktopReady: Boolean(lb?.ready),
      });

      const name = cap?.name ?? item.preview.toolRequest?.name ?? capId;
      if (action === 'already-attached') {
        return t().capability.alreadyEnabled(name);
      }
      if (action === 'open-settings') {
        throw new Error(t().capability.needsSetupFirst(name));
      }
      if (action === 'refuse' || !cap) {
        throw new Error(t().capability.unavailableNow(name, cap?.detail));
      }

      if (cap.kind === 'local_browser') {
        deps.settings.tools.update({ localChrome: true });
        if (agent) {
          const browserKey = toolKey('relay', 'browser');
          const after = deps.settings.tools.forAgent(agent);
          if (!after.relayGroups.includes('browser')) {
            grantKeyOnAgent(deps, conv, agent, browserKey);
          }
        }
        return t().capability.enabledLocalBrowser(deps.settings.tools.localChromeMode());
      }

      // Member-scoped capabilities require the target member to still exist before mutating Tool Library or conversation.
      if (!agent) {
        throw new Error(t().capability.unavailableNow(name));
      }

      if (cap.kind === 'recommended' && cap.recId) {
        const spec = recommendedToolById(cap.recId);
        if (!spec || (spec.kind !== 'skill' && spec.kind !== 'mcp')) {
          throw new Error(t().capability.unavailableNow(name));
        }
        deps.settings.tools.applyRecommendations({ itemIds: [spec.id], mode: 'on-demand' }, deps.settings.relayConnectionReady());
        const updatedLib = deps.settings.tools.view();
        if (spec.kind === 'skill') {
          const addedSkill = updatedLib.skills.find(
            (s) => basename(s.path).toLowerCase() === spec.slug.toLowerCase() || s.name.toLowerCase() === spec.slug.toLowerCase(),
          );
          if (!addedSkill) throw new Error(t().capability.unavailableNow(name));
          grantKeyOnAgent(deps, conv, agent, toolKey('skill', addedSkill.path));
        } else {
          const addedServer = updatedLib.mcpServers.find(
            (s) => s.transport === 'http' && ((spec.app && s.app === spec.app) || sameMcpUrl(s.url, spec.url)),
          );
          if (!addedServer) throw new Error(t().capability.unavailableNow(name));
          grantKeyOnAgent(deps, conv, agent, toolKey('mcp', addedServer.id));
        }
        return t().capability.enabledForMember(name, agent.name);
      }

      if (cap.grantKey) {
        grantKeyOnAgent(deps, conv, agent, cap.grantKey);
        return t().capability.enabledForMember(name, agent.name);
      }

      throw new Error(t().capability.unavailableNow(name));
    },
  };

  return [listTool, requestTool];
}

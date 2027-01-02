import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  MEMORY_SCOPES,
  PROVIDERS,
  RELAY_TOOL_GROUPS,
  TOOL_LIMITS,
  agentHasTool,
  toolKey,
  type AgentConfig,
  type BuiltinMemoryScope,
  type CustomAcpProvider,
  type KeyStorage,
  type LocalBrowserMode,
  type LocalChromeStatus,
  type MaskedVar,
  type McpServerUpdate,
  type McpServerView,
  type McpTransport,
  type MemoryScope,
  type ObsidianVault,
  type Permission,
  type Provider,
  type RecommendationApplyRequest,
  type RecommendationApplyResult,
  type RecommendationsView,
  type RecommendedToolStatus,
  type RecommendedToolView,
  type RelayToolGroup,
  type SkillCandidate,
  type SkillContentUpdateResult,
  type SkillPreview,
  type SkillView,
  type ToolLibraryUpdate,
  type ToolLibraryView,
} from '../shared/types';
import {
  APP_SERVERS,
  DEFAULT_LOCAL_CDP_URL,
  LOCAL_CHROME_MCP_NAME,
  cliSupportsLocalChromeMcp,
  isSlackMcp,
  localChromeMcpArgs,
  localChromeTurnAllowed,
  parseLocalCdpUrl,
  resolveRelayGroupProviders,
} from '../shared/apps';
import { allToolProviders, customAcpToolProviderAllowed, filterKnownToolProviders } from '../shared/customAcp';
import {
  RECOMMENDED_TOOLS,
  SCENARIO_KITS,
  canAutoInstallCli,
  canEditLibrarySkill,
  canHandCatalogMcpToAgent,
  recommendedToolById,
  validateSkillFormat,
} from '../shared/recommendedTools';
import { distilledSkillMatchesCwds, distilledSkillOnDemandOnActivate } from '../shared/experience';
import type { McpServerSpec } from './agents/types';
import type { Database } from './db';
import { HttpError } from './errors';
import { BREW_DIRS, findOnPath } from './executable';
import { isGatewaySandboxedMcp } from './gateway';
import { t } from './i18n';
import { normalizeMemoryCwds, normalizeMemoryPath } from './memoryScope';
import { canonicalResource } from './oauth/mcp';
import { probeRecommendedCli, type RecommendedCliProbe } from './recommendedCliInstall';
import { RECOMMENDED_SCRIPT_CONTENTS } from './recommendedScripts';
import { RECOMMENDED_SKILL_CONTENTS, materializeRecommendedSkill, recommendedSkillDir } from './recommendedSkills';
import type { SecretStore } from './secrets';
import { DATA_DIR } from './settings';

/*
 * The tool library: MCP servers, skills and memory that Harness Relay gives its agents, the same
 * way for Claude Code, Codex and Grok. Each MCP server and skill is on by default for the agents of
 * the CLIs it lists; the memory has a part for everyone and one per CLI. An agent can make its own
 * exceptions (`AgentConfig.tools`), keyed by a server's id and a skill's folder, so renaming a server
 * or a skill keeps them.
 *
 * The values of an MCP server's environment variables and headers are secrets (tokens): they go to
 * the OS credential store when there is one, else encrypted into the database (secrets.ts), like API
 * keys, and the UI only ever sees them masked.
 * They are kept by the server's id, not its name, so a rename never touches them (a store with
 * case-insensitive names, like Windows', would otherwise see `github` → `GitHub` as one entry).
 *
 * An HTTP server can also sign in itself (MCP's authorization: OAuth, `oauth/mcp.ts`): where it signs in
 * and the client registered there are kept with the server (`oauth`); its refresh token (and a client
 * secret, when its authorization server gave one) go to the credential store as `mcp-oauth.<id>` (a dot,
 * which no server's name has, so no entry of a server named `oauth-…` can be it), and its access token is
 * kept in memory only, by the token broker. Removing the server, changing its URL, or signing it out
 * deletes them (`onMcpOAuthDropped`).
 */

interface StoredServer {
  /** Stays the same when the server is renamed: agents' exceptions are keyed by it. */
  id: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  url: string;
  /** A catalog entry is only handed to agents after sign-in. */
  app?: keyof typeof APP_SERVERS;
  /** Names only; the values are secrets. */
  env: string[];
  headers: string[];
  providers: Provider[];
  /** On-demand mode (only when providers is empty): lead agent may attach per task. */
  onDemand?: boolean;
  /** An HTTP server's own sign-in, once it signed in. */
  oauth?: StoredMcpOAuth;
}

/**
 * An HTTP server's own sign-in (MCP's authorization), as discovery found it and the sign-in left it:
 * its authorization server and the endpoints it publishes, the client registered there (RFC 7591), what
 * its tokens are for, the host they go to, and its state. Its secrets are in the credential store.
 */
export interface StoredMcpOAuth {
  issuer: string;
  authorize: string;
  token: string;
  revoke?: string;
  /** The registration endpoint the client was registered at. */
  registration: string;
  /** The resource its tokens are for (RFC 8707), and the scopes asked for. */
  resource: string;
  scopes: string[];
  clientId: string;
  /** The redirect addresses the client was registered with: a sign-in needing another registers again. */
  redirectUris: string[];
  /** Its client secret goes in a Basic header (`client_secret_basic`), else in the form. */
  secretBasic?: boolean;
  /** The only host its access token goes to: the server's own, when it signed in. */
  host: string;
  status: 'signed-in' | 'reauth';
  signedInAt: number;
  /** Why it needs a new sign-in. */
  error?: string;
  /** Its sign-in brought no refresh token: it lasts as long as its access token. */
  noRefresh?: boolean;
  /** Its authorization server's redirects bring back `iss` (RFC 9207): one without it is refused. */
  issParameter?: boolean;
  /** Its client was refused at a refresh (`invalid_client`, `unauthorized_client`): the next sign-in registers again. */
  clientRefused?: boolean;
}

/** An HTTP server's sign-in secrets, in the credential store as one entry. */
export interface McpOAuthSecrets {
  refresh?: string;
  clientSecret?: string;
}

/** What signing a server out (or removing it, or changing its URL) took away: to revoke at its authorization server. */
export interface DroppedMcpOAuth {
  oauth: StoredMcpOAuth;
  secrets: McpOAuthSecrets;
}

interface Secrets {
  env: Record<string, string>;
  headers: Record<string, string>;
}

type StoredMemory = Record<BuiltinMemoryScope, string> & Partial<Record<CustomAcpProvider, string>>;

interface Stored {
  obsidianVaults?: ObsidianVault[];
  mcpServers: StoredServer[];
  skills: { path: string; providers: Provider[]; onDemand?: boolean; cwd?: string; distilledId?: string }[];
  memory: StoredMemory;
  /** Harness Relay's own tool groups, by the CLIs whose agents get each (`browser` defaults to all members until changed; others start empty). */
  relayTools?: Partial<Record<RelayToolGroup, Provider[]>>;
  /** Harness Relay's own tool groups enabled in on-demand mode (lead agent may attach per task). */
  onDemandRelay?: RelayToolGroup[];
  /** Curated recommendation item IDs the user explicitly disabled (hidden from Auto Team proposals). */
  disabledRecommendations?: string[];
  /** Without a secret store (tests), or saved by an older version: the secret values, by server id. */
  secrets?: Record<string, Secrets>;
  /** Without a secret store (tests): the servers' sign-in secrets, by server id. */
  oauthSecrets?: Record<string, McpOAuthSecrets>;
  /** The browser the browser tools start (Settings), before `RELAY_BROWSER` and the ones found. */
  browser?: string;
  /** Opt-in advanced toggle to also attach a local Chromium browser via `chrome-devtools-mcp`. */
  localChrome?: boolean;
  /** Connection mode for the opt-in local Chromium browser (`auto` = Chrome 144+, `cdp` = loopback CDP URL). */
  localChromeMode?: LocalBrowserMode;
  /** Validated loopback HTTP CDP URL (e.g. `http://127.0.0.1:9222`) when `localChromeMode === 'cdp'`. */
  localChromeCdpUrl?: string;
}

/** A skill an agent can use. */
export interface SkillInfo {
  name: string;
  description: string;
  /** The skill's folder and its SKILL.md. */
  dir: string;
  file: string;
}

/** What one agent gets from the library for a turn. */
export interface AgentTools {
  mcpServers: McpServerSpec[];
  skills: SkillInfo[];
  /** The memory parts the agent gets (for everyone, then for its CLI), when there are any. */
  memory?: string;
  /** Harness Relay's own tool groups the agent gets (through the gateway). */
  relayGroups: RelayToolGroup[];
  /**
   * Its HTTP servers that signed in themselves (by name, and id in the library): each turn gives them an
   * access token in their `Authorization` header (`McpOAuth.forTurn()`).
   */
  oauthServers?: { name: string; id: string }[];
  /** The servers left out of this turn, their sign-in needing a new one or not renewed now, with the user's note. */
  leftOut?: { name: string; reason: 'reauth' | 'failed'; note: string }[];
}

/** Both paths are canonical. A disconnected or offline selection still reserves its own subtree. */
function containsVault(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const SETTINGS_KEY = 'tool_library';
/** A server's entry in the credential store, named after its id. */
const secretName = (serverId: string) => `mcp-${serverId}`;
/** A server's sign-in secrets' entry: a dot no server's id has (ids are names or hex), so never another server's `mcp-<id>`. */
const oauthSecretName = (serverId: string) => `mcp-oauth.${serverId}`;
const SKILL_FILE = 'SKILL.md';
const MAX_DESCRIPTION = 1024;

const emptyMemory = (): StoredMemory => Object.fromEntries(MEMORY_SCOPES.map((s) => [s, ''])) as StoredMemory;

/** An item's CLIs as stored; data saved before items had them has `enabled` instead. */
function storedProviders(v: { providers?: unknown; enabled?: unknown }, custom: readonly CustomAcpProvider[]): Provider[] {
  if (Array.isArray(v.providers)) return filterKnownToolProviders(v.providers, custom);
  return v.enabled === false ? [] : allToolProviders(custom);
}

/** Whether two URLs name the same MCP server: the same canonical URL (`canonicalResource()`), else the same text. */
export function sameMcpUrl(a: string, b: string): boolean {
  try {
    return canonicalResource(a) === canonicalResource(b);
  } catch {
    return a === b;
  }
}

function mask(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 3)}…${value.slice(-3)}`;
}

/**
 * Top-level `key: value` pairs of a Markdown file's YAML front matter. Handles quoted values,
 * `|` / `>` block values and indented continuation lines; nested keys are not read.
 */
export function parseFrontMatter(text: string): Record<string, string> {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  const indented = (i: number) => i < lines.length && /^\s+\S/.test(lines[i]!);
  for (let i = 0; i < lines.length; i++) {
    // The spaces after the colon taken at once (given back one by one, a line break later took their square).
    const kv = /^([A-Za-z0-9_-]+):(?:(?=(\s+))\2(.*)|\s*)$/.exec(lines[i]!);
    if (!kv) continue;
    const key = kv[1]!;
    let value = (kv[3] ?? '').trim();
    if (/^[|>][+-]?$/.test(value)) {
      const folded = value.startsWith('>');
      const block: string[] = [];
      while (i + 1 < lines.length && (indented(i + 1) || lines[i + 1]!.trim() === '')) block.push(lines[++i]!.trim());
      value = folded ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else {
      while (indented(i + 1)) value += ' ' + lines[++i]!.trim();
      if (/^".*"$/.test(value)) {
        try {
          value = JSON.parse(value) as string;
        } catch {
          value = value.slice(1, -1);
        }
      } else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replace(/''/g, "'");
    }
    out[key] = value;
  }
  return out;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const MAX_SCAN = 300;

/**
 * Every skill folder under `path`, for picking: the folder itself when it holds a SKILL.md (or is
 * one), and skill folders up to two levels down, not looking inside a skill or hidden folders.
 */
export function scanSkills(path: string): string[] {
  if (basename(path) === SKILL_FILE && isFile(path)) return [dirname(path)];
  if (!isDir(path)) return [];
  const out = isFile(join(path, SKILL_FILE)) ? [path] : [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= MAX_SCAN) return;
      if (n.startsWith('.') || n === 'node_modules') continue;
      const sub = join(dir, n);
      if (!isDir(sub)) continue;
      if (isFile(join(sub, SKILL_FILE))) out.push(sub);
      else if (depth > 1) walk(sub, depth - 1);
    }
  };
  walk(path, 2);
  return out;
}

/** The skill folders adding `path` adds: the skill it names, or every skill under it. */
export function findSkills(path: string): string[] {
  if (basename(path) === SKILL_FILE && isFile(path)) return [dirname(path)];
  return isFile(join(path, SKILL_FILE)) ? [path] : scanSkills(path);
}

/** A skill's name and description from its SKILL.md; undefined when there is none. */
function readSkill(dir: string): { name: string; description: string } | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, SKILL_FILE), 'utf8');
  } catch {
    return undefined;
  }
  const fm = parseFrontMatter(text);
  return {
    name: (fm.name || basename(dir)).trim().slice(0, 100),
    description: (fm.description ?? '').trim().slice(0, MAX_DESCRIPTION),
  };
}

export class ToolLibrary {
  private data: Stored = { mcpServers: [], skills: [], memory: emptyMemory() };
  /** The secret values, by server id. */
  private secrets = new Map<string, Secrets>();
  /** Without a credential store: the servers' sign-in secrets, by server id. */
  private oauthSecrets = new Map<string, McpOAuthSecrets>();

  constructor(
    private db: Database,
    private keyring?: SecretStore,
    private dataDir = DATA_DIR,
    private customAcpProviders: () => readonly CustomAcpProvider[] = () => [],
  ) {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SETTINGS_KEY) as { value: string } | undefined;
    if (row) {
      try {
        const custom = this.customAcpProviders();
        const customIds = new Set(custom.filter(isCustomAcpProvider).map(customAcpSlug));
        const v = JSON.parse(row.value) as Partial<Stored> & { memory?: unknown; obsidianVault?: unknown; obsidianVaultId?: unknown };
        const memory = emptyMemory();
        if (typeof v.memory === 'string') memory.all = v.memory;
        else if (v.memory && typeof v.memory === 'object') {
          const rawMem = v.memory as Record<string, unknown>;
          for (const scope of MEMORY_SCOPES) {
            const text = rawMem[scope];
            if (typeof text === 'string') memory[scope] = text;
          }
          for (const [scope, text] of Object.entries(rawMem)) {
            if (isCustomAcpProvider(scope) && customIds.has(customAcpSlug(scope)) && typeof text === 'string') {
              memory[scope] = text;
            }
          }
        }
        const relayTools = storedRelayTools(v.relayTools, custom);
        this.data = {
          mcpServers: (Array.isArray(v.mcpServers) ? v.mcpServers : []).map((s) => {
            const providers = storedProviders(s, custom);
            return {
              ...s,
              id: typeof s.id === 'string' && s.id ? s.id : s.name,
              providers,
              ...(s.onDemand === true && !providers.length ? { onDemand: true } : { onDemand: undefined }),
            };
          }),
          skills: (Array.isArray(v.skills) ? v.skills : []).map((s) => {
            const providers = storedProviders(s, custom);
            return {
              path: s.path,
              providers,
              ...(s.onDemand === true && !providers.length ? { onDemand: true } : {}),
              ...(typeof s.cwd === 'string' && s.cwd ? { cwd: s.cwd } : {}),
              ...(typeof s.distilledId === 'string' && s.distilledId ? { distilledId: s.distilledId } : {}),
            };
          }),
          memory,
          obsidianVaults: Array.isArray(v.obsidianVaults)
            ? v.obsidianVaults.filter(
                (entry) => entry && typeof entry.id === 'string' && entry.id && typeof entry.path === 'string' && entry.path,
              )
            : typeof v.obsidianVault === 'string' && v.obsidianVault
              ? [{ id: typeof v.obsidianVaultId === 'string' && v.obsidianVaultId ? v.obsidianVaultId : 'legacy', path: v.obsidianVault }]
              : [],
          relayTools,
          onDemandRelay: storedOnDemandRelay(v.onDemandRelay, relayTools),
          disabledRecommendations: storedDisabledRecommendations(v.disabledRecommendations),
          ...(v.secrets ? { secrets: v.secrets } : {}),
          ...(typeof v.browser === 'string' && v.browser ? { browser: v.browser } : {}),
          ...(v.localChrome === true ? { localChrome: true } : {}),
          ...(v.localChromeMode === 'cdp' ? { localChromeMode: 'cdp' as const } : {}),
          ...(typeof v.localChromeCdpUrl === 'string' && v.localChromeCdpUrl ? { localChromeCdpUrl: v.localChromeCdpUrl } : {}),
        };
        if (!keyring && v.oauthSecrets && typeof v.oauthSecrets === 'object')
          for (const [id, secrets] of Object.entries(v.oauthSecrets)) this.oauthSecrets.set(id, secrets);
      } catch {
        /* keep it empty */
      }
    }
    let moved = false;
    for (const s of this.data.mcpServers) {
      let secrets: Secrets | undefined = this.data.secrets?.[s.id];
      if (keyring && secrets) {
        // Saved as they are (by an older version, or with no store): move the values there, or keep them where they are.
        try {
          this.writeSecrets(s.id, secrets);
          moved = true;
        } catch (err) {
          this.leftInDb.add(s.id);
          console.warn(`[tools] could not move the values of MCP server ${s.name} to the credential store: ${(err as Error).message}`);
        }
      } else if (keyring) {
        try {
          const raw = keyring.get(secretName(s.id));
          if (raw) secrets = JSON.parse(raw) as Secrets;
        } catch (err) {
          this.unreadable.add(s.id);
          console.warn(`[tools] could not read the values of MCP server ${s.name}: ${(err as Error).message}`);
        }
      }
      this.secrets.set(s.id, { env: secrets?.env ?? {}, headers: secrets?.headers ?? {} });
    }
    delete this.data.secrets;
    if (moved) {
      this.save();
      // Write the scrubbed page into the database file now; until a checkpoint the old values stay there.
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    }
  }

  /** With a credential store: servers (ids) whose values are still in the database because moving them failed. */
  private leftInDb = new Set<string>();
  /** Servers (ids) whose values could not be read from the credential store (it may be locked). */
  private unreadable = new Set<string>();

  private knownProviders(): Provider[] {
    return allToolProviders(this.customAcpProviders());
  }

  private filterProviders(list: readonly unknown[]): Provider[] {
    return filterKnownToolProviders(list, this.customAcpProviders());
  }

  private configuredCustomIds(): Set<string> {
    return new Set(this.customAcpProviders().filter(isCustomAcpProvider).map(customAcpSlug));
  }

  /**
   * Removes a deleted custom ACP harness from all tool access lists (MCP servers, skills, Relay
   * tool groups) and deletes its per-CLI shared memory so a future harness with the same slug
   * never inherits stale grants or notes.
   */
  pruneProvider(provider: CustomAcpProvider): boolean {
    let changed = false;
    for (const s of this.data.mcpServers) {
      const next = s.providers.filter((p) => p !== provider);
      if (next.length !== s.providers.length) {
        s.providers = next;
        changed = true;
      }
    }
    for (const s of this.data.skills) {
      const next = s.providers.filter((p) => p !== provider);
      if (next.length !== s.providers.length) {
        s.providers = next;
        changed = true;
      }
    }
    if (this.data.relayTools) {
      for (const group of RELAY_TOOL_GROUPS) {
        const list = this.data.relayTools[group];
        if (!list) continue;
        const next = list.filter((p) => p !== provider);
        if (next.length !== list.length) {
          this.data.relayTools[group] = next;
          changed = true;
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(this.data.memory, provider)) {
      delete this.data.memory[provider];
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  private save(): void {
    const stored: Stored = {
      mcpServers: this.data.mcpServers,
      skills: this.data.skills,
      memory: this.data.memory,
      relayTools: this.data.relayTools ?? {},
      ...(this.data.onDemandRelay?.length ? { onDemandRelay: this.data.onDemandRelay } : {}),
      ...(this.data.disabledRecommendations?.length ? { disabledRecommendations: this.data.disabledRecommendations } : {}),
      obsidianVaults: this.obsidianVaults(),
      ...(this.data.browser ? { browser: this.data.browser } : {}),
      ...(this.data.localChrome === true ? { localChrome: true } : {}),
      ...(this.data.localChromeMode === 'cdp' ? { localChromeMode: 'cdp' as const } : {}),
      ...(this.data.localChromeCdpUrl ? { localChromeCdpUrl: this.data.localChromeCdpUrl } : {}),
    };
    const inDb = this.keyring ? [...this.leftInDb] : [...this.secrets.keys()];
    if (inDb.length) stored.secrets = Object.fromEntries(inDb.map((id) => [id, this.secrets.get(id)!]));
    if (!this.keyring && this.oauthSecrets.size) stored.oauthSecrets = Object.fromEntries(this.oauthSecrets);
    this.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(SETTINGS_KEY, JSON.stringify(stored));
  }

  private get secretStorage(): KeyStorage {
    return this.keyring?.storage ?? 'database';
  }

  private writeSecrets(id: string, secrets: Secrets): void {
    if (!this.keyring) return;
    const empty = !Object.keys(secrets.env).length && !Object.keys(secrets.headers).length;
    try {
      if (empty) this.keyring.delete(secretName(id));
      else this.keyring.set(secretName(id), JSON.stringify(secrets));
    } catch (err) {
      if (empty) return; // nothing was there
      throw new Error(t().secretsFailed((err as Error).message));
    }
  }

  private deleteSecrets(id: string): void {
    this.secrets.delete(id);
    this.leftInDb.delete(id);
    this.unreadable.delete(id);
    try {
      this.keyring?.delete(secretName(id));
    } catch {
      /* nothing stored */
    }
  }

  /** The draft picker only needs default grants. Reading them does not load skills or credentials. */
  relayProviders(group: RelayToolGroup): Provider[] {
    return resolveRelayGroupProviders(group, this.data.relayTools, this.data.onDemandRelay, this.knownProviders(), (list) =>
      this.filterProviders(list),
    );
  }

  signedInAppServers(app: keyof typeof APP_SERVERS) {
    return this.data.mcpServers
      .filter(
        (server) =>
          server.transport === 'http' &&
          server.oauth?.status === 'signed-in' &&
          !this.unreadable.has(server.id) &&
          (server.app === app || sameMcpUrl(server.url, APP_SERVERS[app]) || (app === 'slack' && isSlackMcp(server.url))),
      )
      .map((server) => this.filterProviders(server.providers));
  }

  view(): ToolLibraryView {
    const masked = (names: string[], values: Record<string, string>): MaskedVar[] =>
      names.map((name) => ({ name, masked: mask(values[name] ?? '') }));
    const obsidianVaults = this.obsidianVaults();
    const custom = this.customAcpProviders().filter(isCustomAcpProvider);
    const memory = emptyMemory();
    for (const scope of MEMORY_SCOPES) memory[scope] = this.data.memory[scope] ?? '';
    for (const p of custom) memory[p] = this.data.memory[p] ?? '';
    return {
      obsidianVaults,
      ...(obsidianVaults.length === 1 ? { obsidianVault: obsidianVaults[0].path } : {}),
      mcpServers: this.data.mcpServers.map<McpServerView>((s) => {
        const secrets = this.secrets.get(s.id) ?? { env: {}, headers: {} };
        const providers = this.filterProviders(s.providers);
        return {
          id: s.id,
          ...(s.app ? { app: s.app } : {}),
          name: s.name,
          transport: s.transport,
          command: s.command,
          args: [...s.args],
          url: s.url,
          env: masked(s.env, secrets.env),
          headers: masked(s.headers, secrets.headers),
          providers,
          ...(s.onDemand && !providers.length ? { onDemand: true } : {}),
          ...(s.oauth
            ? { oauth: { status: s.oauth.status, signedInAt: s.oauth.signedInAt, ...(s.oauth.error ? { error: s.oauth.error } : {}) } }
            : {}),
        };
      }),
      skills: this.skills().map(({ dir, providers: rawProviders, onDemand, cwd, distilledId, name, description, problem }) => {
        const providers = this.filterProviders(rawProviders);
        return {
          path: dir,
          name,
          description,
          providers,
          ...(onDemand && !providers.length ? { onDemand: true } : {}),
          ...(cwd ? { cwd } : {}),
          ...(distilledId ? { distilledId } : {}),
          ...(problem ? { problem } : {}),
        };
      }),
      memory,
      relayTools: RELAY_TOOL_GROUPS.map((group) => {
        const providers = this.relayProviders(group);
        const onDemand = !providers.length && Boolean(this.data.onDemandRelay?.includes(group));
        return { group, providers, ...(onDemand ? { onDemand: true } : {}) };
      }),
      ...(this.data.disabledRecommendations?.length ? { disabledRecommendations: [...this.data.disabledRecommendations] } : {}),
      gateway: this.gatewayStatus(),
      browser: {
        ...(this.data.browser ? { path: this.data.browser } : {}),
        ...this.browserStatus(),
        localChrome: {
          enabled: this.localChromeEnabled(),
          mode: this.localChromeMode(),
          ...(this.data.localChromeCdpUrl ? { cdpUrl: this.data.localChromeCdpUrl } : {}),
          ...this.localChromeProbe(),
        },
      },
      secretStorage: this.secretStorage,
    };
  }

  /** Whether the gateway can give agents Harness Relay's tools now (set by the server once it runs one). */
  gatewayStatus: () => ToolLibraryView['gateway'] = () => ({ available: false, reason: 'not-started' });

  /** `RELAY_BROWSER`, and the browser the browser tools would start now (set by the server). */
  browserStatus: () => Pick<ToolLibraryView['browser'], 'env' | 'using'> = () => ({});

  /** Host capability probe for opt-in local Chromium browser connection (set by the server). */
  localChromeProbe: () => Omit<LocalChromeStatus, 'enabled' | 'mode' | 'cdpUrl'> = () => ({
    desktopAvailable: false,
    npxAvailable: false,
    chromeAvailable: false,
  });

  /** Ports owned by Harness Relay itself, which a custom loopback CDP URL may never target (set by the server). */
  localChromeRelayPorts: () => readonly number[] = () => [];

  /** Resolves the `npx` executable for `local_chrome` (overridable in tests). */
  localChromeNpx: () => string | undefined = () => findOnPath('npx', process.env, process.platform, BREW_DIRS);

  /** Whether the user explicitly opted in to connecting their running local browser (off by default). */
  localChromeEnabled(): boolean {
    return this.data.localChrome === true;
  }

  /** Connection mode for opt-in local browser: `auto` (Chrome 144+) or `cdp` (any Chromium browser via loopback URL). */
  localChromeMode(): LocalBrowserMode {
    return this.data.localChromeMode === 'cdp' ? 'cdp' : 'auto';
  }

  /** Effective loopback CDP URL when `localChromeMode() === 'cdp'`. */
  localChromeCdpUrl(): string {
    return this.data.localChromeCdpUrl || DEFAULT_LOCAL_CDP_URL;
  }

  /**
   * Returns the opt-in `local_chrome` stdio MCP server spec for a turn when `localChromeTurnAllowed()` permits it,
   * else undefined. Never attached on unattended runs, headless servers, invalid/Relay-port CDP URLs, or below
   * full access for sandboxed CLIs.
   */
  localChromeForTurn(o: {
    provider: Provider;
    hasBrowserAccess: boolean;
    unattended: boolean;
    permission: Permission;
    existingMcpNames: readonly string[];
  }): McpServerSpec | undefined {
    const probe = this.localChromeProbe();
    const npxBin = probe.npxAvailable ? this.localChromeNpx() : undefined;
    const mode = this.localChromeMode();
    const parsedCdp = mode === 'cdp' ? parseLocalCdpUrl(this.localChromeCdpUrl(), this.localChromeRelayPorts()) : undefined;
    const modeConfigOk = mode === 'auto' || Boolean(parsedCdp && 'url' in parsedCdp);
    const allowed = localChromeTurnAllowed({
      enabled: this.localChromeEnabled(),
      hasBrowserAccess: o.hasBrowserAccess,
      unattended: o.unattended,
      desktopAvailable: probe.desktopAvailable,
      npxAvailable: Boolean(npxBin),
      cliSupportsStdioMcp: cliSupportsLocalChromeMcp(o.provider),
      sandboxedMcp: isGatewaySandboxedMcp(o.provider),
      isFullAccess: o.permission === 'full',
      modeConfigOk,
    });
    if (!allowed || !npxBin) return undefined;
    if (o.existingMcpNames.includes(LOCAL_CHROME_MCP_NAME)) return undefined;
    return {
      name: LOCAL_CHROME_MCP_NAME,
      transport: 'stdio',
      command: npxBin,
      args: localChromeMcpArgs(mode, parsedCdp && 'url' in parsedCdp ? parsedCdp.url : undefined),
      url: '',
      env: {},
      headers: {},
    };
  }

  /** The browser set in Settings, if any: the browser tools start it before any other. */
  browserPath(): string | undefined {
    return this.data.browser;
  }

  obsidianVaults(): ObsidianVault[] {
    return (this.data.obsidianVaults ?? []).map(({ id, path }) => ({ id, path }));
  }

  private saveObsidianVaults(vaults: ObsidianVault[]): ToolLibraryView {
    const previous = this.data.obsidianVaults;
    this.data.obsidianVaults = vaults;
    try {
      this.save();
    } catch (error) {
      this.data.obsidianVaults = previous;
      throw error;
    }
    return this.view();
  }

  /** The legacy single-vault operation cannot replace or disconnect a collection. */
  setObsidianVault(path: string): ToolLibraryView {
    const current = this.obsidianVaults();
    if (current.length > 1) throw new HttpError(409, t().obsidianMultiple);
    if (path === (current[0]?.path ?? '')) return this.view();
    return this.saveObsidianVaults(path ? [{ id: randomUUID(), path }] : []);
  }

  /** The route canonicalizes the entire batch before making this one change. */
  addObsidianVaults(paths: string[]): ToolLibraryView {
    const current = this.obsidianVaults();
    const next = [...current];
    for (const path of paths) {
      if (next.some((v) => relative(v.path, path) === '')) continue;
      if (next.some((v) => containsVault(v.path, path) || containsVault(path, v.path))) throw new HttpError(400, t().obsidianOverlap);
      next.push({ id: randomUUID(), path });
    }
    return next.length === current.length ? this.view() : this.saveObsidianVaults(next);
  }

  removeObsidianVault(id: string): ToolLibraryView {
    const current = this.obsidianVaults();
    const next = current.filter((entry) => entry.id !== id);
    if (next.length === current.length) throw new HttpError(404, t().obsidianVaultMissing);
    return this.saveObsidianVaults(next);
  }

  /** Repeated clicks reuse this app, including after a rename. Never overwrite a server the user added. */
  ensureApp(app: keyof typeof APP_SERVERS): string {
    const found = this.data.mcpServers.find((s) => s.app === app && s.transport === 'http' && s.url === APP_SERVERS[app]);
    // An older browser can still call the Slack catalog route. Only renew an existing grant.
    if (app === 'slack' && !found?.oauth) throw new HttpError(409, t().appsSlackInAssistant);
    if (found) return found.name;
    let name: string = app;
    for (let n = 2; this.data.mcpServers.some((s) => s.name.toLowerCase() === name); n++) name = `${app}-${n}`;
    this.saveServer(name, { transport: 'http', url: APP_SERVERS[app] }, app);
    return name;
  }

  /** Adds an MCP server (no `previousName`) or replaces one (renaming it when the names differ). */
  saveServer(name: string, u: McpServerUpdate, app?: keyof typeof APP_SERVERS): ToolLibraryView {
    const servers = this.data.mcpServers;
    const prev = u.previousName;
    const index = prev === undefined ? -1 : servers.findIndex((s) => s.name === prev);
    if (prev !== undefined && index < 0) throw new HttpError(404, t().mcpNotFound(prev));
    if (servers.some((s) => s.name.toLowerCase() === name.toLowerCase() && s.name !== prev)) {
      throw new HttpError(409, t().mcpExists(name));
    }
    if (index < 0 && servers.length >= TOOL_LIMITS.maxMcpServers) throw new HttpError(400, t().tooManyMcp(TOOL_LIMITS.maxMcpServers));

    const id = index < 0 ? randomUUID().replace(/-/g, '').slice(0, 12) : servers[index]!.id;
    const old = (index >= 0 && this.secrets.get(id)) || { env: {}, headers: {} };
    const http = u.transport === 'http';
    const vars = (http ? u.headers : u.env) ?? [];
    // Values that could not be read cannot be kept: they would be saved empty over the real ones.
    if (index >= 0 && this.unreadable.has(id) && vars.some((v) => v.value === undefined)) {
      throw new HttpError(409, t().secretsUnreadable(servers[index]!.name));
    }
    const pick = (from: Record<string, string>) => Object.fromEntries(vars.map((v) => [v.name, v.value ?? from[v.name] ?? '']));
    const secrets: Secrets = { env: http ? {} : pick(old.env), headers: http ? pick(old.headers) : {} };
    const providers = u.providers !== undefined ? this.filterProviders(u.providers) : this.knownProviders();
    const server: StoredServer = {
      id,
      name,
      transport: u.transport,
      command: http ? '' : (u.command ?? ''),
      args: http ? [] : (u.args ?? []),
      url: http ? (u.url ?? '') : '',
      env: Object.keys(secrets.env),
      headers: Object.keys(secrets.headers),
      providers,
      ...(u.onDemand === true && !providers.length ? { onDemand: true } : {}),
    };
    // Its sign-in stays while it is the same server (renamed, its headers or CLIs changed); another URL,
    // or no longer HTTP, is another server: its tokens go.
    const before = index >= 0 ? servers[index]! : undefined;
    const sameServer = Boolean(before && http && before.transport === 'http' && sameMcpUrl(before.url, server.url));
    if (app) server.app = app;
    else if (before?.app && http && server.url === APP_SERVERS[before.app]) server.app = before.app;
    if (sameServer && before?.oauth) server.oauth = before.oauth;

    // First: when the credential store fails, nothing changes. A rename keeps the same entry.
    this.writeSecrets(id, secrets);
    this.secrets.set(id, secrets);
    this.leftInDb.delete(id);
    this.unreadable.delete(id);
    if (index < 0) servers.push(server);
    else servers[index] = server;
    const dropped = before && !sameServer ? this.dropOAuth(before) : undefined;
    this.save();
    if (before && !sameServer) this.onMcpOAuthDropped(id, dropped);
    return this.view();
  }

  deleteServer(name: string): ToolLibraryView {
    const index = this.data.mcpServers.findIndex((s) => s.name === name);
    if (index < 0) throw new HttpError(404, t().mcpNotFound(name));
    const [server] = this.data.mcpServers.splice(index, 1);
    this.deleteSecrets(server!.id);
    const dropped = this.dropOAuth(server!);
    this.save();
    this.onMcpOAuthDropped(server!.id, dropped);
    return this.view();
  }

  /**
   * Told when a server's sign-in is gone (it was removed, its URL changed, or it signed out), with what it
   * had, if it had signed in: its access token is forgotten, its sign-ins under way end, and its tokens are
   * revoked (set by `McpOAuth`). Also for a server that never signed in, whose sign-in may be under way.
   */
  onMcpOAuthDropped: (serverId: string, dropped: DroppedMcpOAuth | undefined) => void = () => undefined;

  /** Takes a server's sign-in off it, and its secrets out of the credential store; what it had, to revoke. */
  private dropOAuth(server: StoredServer): DroppedMcpOAuth | undefined {
    const oauth = server.oauth;
    const secrets = this.mcpOAuthSecrets(server.id);
    delete server.oauth;
    this.oauthSecrets.delete(server.id);
    try {
      this.keyring?.delete(oauthSecretName(server.id));
    } catch {
      /* nothing stored */
    }
    return oauth ? { oauth, secrets } : undefined;
  }

  /** A server, by its name. */
  mcpServer(name: string): Readonly<StoredServer> | undefined {
    return this.data.mcpServers.find((s) => s.name === name);
  }

  /** A server, by its id. */
  mcpServerById(id: string): Readonly<StoredServer> | undefined {
    return this.data.mcpServers.find((s) => s.id === id);
  }

  /** A server's sign-in secrets (none when it has none, or the credential store cannot be read now). */
  mcpOAuthSecrets(id: string): McpOAuthSecrets {
    if (!this.keyring) return { ...this.oauthSecrets.get(id) };
    try {
      const raw = this.keyring.get(oauthSecretName(id));
      return raw ? (JSON.parse(raw) as McpOAuthSecrets) : {};
    } catch {
      return {};
    }
  }

  /** Writes a server's sign-in secrets (none: deletes them); a credential store that refuses is a 503 that says so. */
  private setMcpOAuthSecrets(id: string, secrets: McpOAuthSecrets): void {
    const kept: McpOAuthSecrets = {
      ...(secrets.refresh ? { refresh: secrets.refresh } : {}),
      ...(secrets.clientSecret ? { clientSecret: secrets.clientSecret } : {}),
    };
    const empty = !kept.refresh && !kept.clientSecret;
    if (!this.keyring) {
      if (empty) this.oauthSecrets.delete(id);
      else this.oauthSecrets.set(id, kept);
      return;
    }
    try {
      if (empty) this.keyring.delete(oauthSecretName(id));
      else this.keyring.set(oauthSecretName(id), JSON.stringify(kept));
    } catch (err) {
      throw new HttpError(503, t().oauthTokenNotSaved((err as Error).message));
    }
  }

  /**
   * A server's sign-in that worked: where it signed in, its client and state, and its secrets. The
   * secrets are written first: when the credential store refuses them, nothing changes.
   */
  mcpSignedIn(id: string, oauth: StoredMcpOAuth, secrets: McpOAuthSecrets): void {
    const server = this.data.mcpServers.find((s) => s.id === id);
    if (!server) throw new HttpError(404, t().mcpNotFound(id));
    this.setMcpOAuthSecrets(id, secrets);
    server.oauth = oauth;
    this.save();
  }

  /** The provider's new refresh token (it rotates them), in place of the one kept. */
  setMcpRefreshToken(id: string, token: string): void {
    this.setMcpOAuthSecrets(id, { ...this.mcpOAuthSecrets(id), refresh: token });
  }

  /** Its sign-in no longer works: it needs a new one (Settings and the turns' notes say so). */
  mcpNeedsSignIn(id: string, why: string): void {
    const server = this.data.mcpServers.find((s) => s.id === id);
    if (!server?.oauth) return;
    server.oauth = { ...server.oauth, status: 'reauth', error: why };
    this.save();
  }

  /** Its client was refused (expired, purged): it needs a new sign-in, which registers a client again. */
  mcpClientRefused(id: string, why: string): void {
    const server = this.data.mcpServers.find((s) => s.id === id);
    if (!server?.oauth) return;
    server.oauth = { ...server.oauth, status: 'reauth', error: why, clientRefused: true };
    this.save();
  }

  /** Signs a server out: its sign-in and its secrets go; what it had comes back, for the caller to revoke (`McpOAuth.signOut()`). */
  mcpSignOut(id: string): DroppedMcpOAuth | undefined {
    const server = this.data.mcpServers.find((s) => s.id === id);
    if (!server) throw new HttpError(404, t().mcpNotFound(id));
    const dropped = this.dropOAuth(server);
    this.save();
    return dropped;
  }

  /** Replaces the skill list and / or the memory. New skill paths are checked; known ones are kept as they are. */
  update(u: ToolLibraryUpdate): ToolLibraryView {
    let nextCdpUrl: string | null | undefined;
    if (u.localChromeCdpUrl !== undefined) {
      const raw = u.localChromeCdpUrl.trim();
      if (!raw) {
        nextCdpUrl = null;
      } else {
        const checked = parseLocalCdpUrl(raw, this.localChromeRelayPorts());
        if ('error' in checked) throw new HttpError(400, t().localCdpUrlInvalid);
        nextCdpUrl = checked.url;
      }
    }
    if (u.skills) {
      const existingByPath = new Map(this.data.skills.map((s) => [s.path, s]));
      const next: { path: string; providers: Provider[]; onDemand?: boolean; cwd?: string; distilledId?: string }[] = [];
      const seen = new Set<string>();
      for (const s of u.skills) {
        const paths = existingByPath.has(s.path) ? [s.path] : findSkills(s.path);
        if (!paths.length) throw new HttpError(400, t().noSkillsIn(s.path));
        const providers = s.providers !== undefined ? this.filterProviders(s.providers) : this.knownProviders();
        for (const path of paths) {
          if (seen.has(path)) continue;
          seen.add(path);
          const prev = existingByPath.get(path);
          next.push({
            path,
            providers,
            ...(s.onDemand === true && !providers.length ? { onDemand: true } : {}),
            ...(prev?.cwd ? { cwd: prev.cwd } : {}),
            ...(prev?.distilledId ? { distilledId: prev.distilledId } : {}),
          });
        }
      }
      if (next.length > TOOL_LIMITS.maxSkills) throw new HttpError(400, t().tooManySkills(TOOL_LIMITS.maxSkills));
      this.data.skills = next;
    }
    if (u.memory) {
      const configuredIds = this.configuredCustomIds();
      const nextMemory: StoredMemory = { ...this.data.memory };
      for (const [scope, text] of Object.entries(u.memory)) {
        if (typeof text !== 'string') continue;
        if (scope === 'all' || customAcpToolProviderAllowed(scope, configuredIds)) {
          nextMemory[scope as MemoryScope] = text;
        }
      }
      this.data.memory = nextMemory;
    }
    if (u.relayTools) {
      const next = { ...(this.data.relayTools ?? {}) };
      const onDemand = new Set(this.data.onDemandRelay ?? []);
      for (const group of RELAY_TOOL_GROUPS) {
        const providers = u.relayTools[group];
        if (providers) {
          const clean = this.filterProviders(providers);
          next[group] = clean;
          if (clean.length) onDemand.delete(group);
        }
      }
      this.data.relayTools = next;
      this.data.onDemandRelay = [...onDemand];
    }
    if (u.relayToolsOnDemand) {
      const onDemand = new Set(this.data.onDemandRelay ?? []);
      const nextRelay = { ...(this.data.relayTools ?? {}) };
      for (const group of RELAY_TOOL_GROUPS) {
        const flag = u.relayToolsOnDemand[group];
        if (flag === true) {
          nextRelay[group] = [];
          onDemand.add(group);
        } else if (flag === false) {
          onDemand.delete(group);
          if (nextRelay[group] === undefined) nextRelay[group] = [];
        }
      }
      this.data.relayTools = nextRelay;
      this.data.onDemandRelay = [...onDemand];
    }
    if (u.browser !== undefined) {
      if (u.browser) this.data.browser = u.browser;
      else delete this.data.browser;
    }
    if (u.localChrome !== undefined) {
      if (u.localChrome) this.data.localChrome = true;
      else delete this.data.localChrome;
    }
    if (u.localChromeMode !== undefined) {
      if (u.localChromeMode === 'cdp') this.data.localChromeMode = 'cdp';
      else delete this.data.localChromeMode;
    }
    if (nextCdpUrl !== undefined) {
      if (nextCdpUrl === null) delete this.data.localChromeCdpUrl;
      else this.data.localChromeCdpUrl = nextCdpUrl;
    }
    this.save();
    return this.view();
  }

  /** The skills under `path`, to pick from before adding them. */
  scanSkills(path: string): SkillCandidate[] {
    const added = new Set(this.data.skills.map((s) => s.path));
    return scanSkills(path).flatMap((dir) => {
      const skill = readSkill(dir);
      return skill ? [{ path: dir, ...skill, added: added.has(dir) }] : [];
    });
  }

  /** The skills as they are on disk now, in list order; later ones with a name taken are marked. */
  private skills(): (SkillInfo & { providers: Provider[]; onDemand?: boolean; cwd?: string; distilledId?: string; problem?: string })[] {
    const names = new Set<string>();
    return this.data.skills.map(({ path, providers, onDemand, cwd, distilledId }) => {
      const skill = readSkill(path);
      const name = skill?.name ?? basename(path);
      let problem: string | undefined;
      if (!skill) problem = t().skillMissing;
      else if (names.has(name.toLowerCase())) problem = t().skillDuplicate(name);
      if (!problem) names.add(name.toLowerCase());
      return {
        name,
        description: skill?.description ?? '',
        dir: path,
        file: join(path, SKILL_FILE),
        providers,
        ...(onDemand && !providers.length ? { onDemand: true } : {}),
        ...(cwd ? { cwd } : {}),
        ...(distilledId ? { distilledId } : {}),
        problem,
      };
    });
  }

  /**
   * Registers (or updates scope metadata for) a distilled skill in the Tool Library.
   * Newly activated distilled skills ALWAYS register in `on-demand` mode (`providers: []`, `onDemand: true`)
   * so they never pollute always-on agent briefings (Bend: `distilled_skill_on_demand_on_activate`).
   */
  registerDistilledSkill(opts: { path: string; cwd?: string; distilledId: string }): void {
    const forceOnDemand = distilledSkillOnDemandOnActivate(true);
    const existing = this.data.skills.find((s) => s.path === opts.path || s.distilledId === opts.distilledId);
    if (existing) {
      existing.path = opts.path;
      existing.distilledId = opts.distilledId;
      if (opts.cwd) existing.cwd = opts.cwd;
      else delete existing.cwd;
      if (!existing.providers.length) existing.onDemand = forceOnDemand;
    } else {
      if (this.data.skills.length >= TOOL_LIMITS.maxSkills) {
        throw new HttpError(400, t().tooManySkills(TOOL_LIMITS.maxSkills));
      }
      this.data.skills.push({
        path: opts.path,
        providers: [],
        onDemand: forceOnDemand,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        distilledId: opts.distilledId,
      });
    }
    this.save();
  }

  /** Removes a distilled skill from the Tool Library by folder path or distilledId. */
  unregisterDistilledSkill(pathOrId: string): boolean {
    const before = this.data.skills.length;
    this.data.skills = this.data.skills.filter((s) => s.path !== pathOrId && s.distilledId !== pathOrId);
    if (this.data.skills.length === before) return false;
    this.save();
    return true;
  }

  /** Tries again to read values the credential store would not give at startup (it may be unlocked now). */
  private readAgain(): void {
    if (!this.keyring) return;
    for (const id of [...this.unreadable]) {
      try {
        const raw = this.keyring.get(secretName(id));
        const secrets = raw ? (JSON.parse(raw) as Partial<Secrets>) : {};
        this.secrets.set(id, { env: secrets.env ?? {}, headers: secrets.headers ?? {} });
        this.unreadable.delete(id);
      } catch {
        /* still locked */
      }
    }
  }

  /**
   * The library items `agent` gets, with the MCP servers' secret values. A server whose values
   * cannot be read is left out: started without its token it would only fail.
   * When `convCwds` is provided, project-scoped distilled skills whose `cwd` does not match any
   * conversation folder are excluded (Bend: `distilled_scope_matches`).
   */
  forAgent(agent: Pick<AgentConfig, 'tools' | 'provider'>, convCwds?: readonly string[]): AgentTools {
    this.readAgain();
    const configuredIds = this.configuredCustomIds();
    const normConvCwds = convCwds ? normalizeMemoryCwds(convCwds) : undefined;
    const on = (key: string, providers: Provider[]) => agentHasTool(agent, key, this.filterProviders(providers).includes(agent.provider));
    const given = this.data.mcpServers.filter(
      (s) => canHandCatalogMcpToAgent(Boolean(s.app), Boolean(s.oauth), this.unreadable.has(s.id)) && on(toolKey('mcp', s.id), s.providers),
    );
    const oauthServers = given.filter((s) => s.transport === 'http' && s.oauth).map((s) => ({ name: s.name, id: s.id }));
    const mcpServers = given.map<McpServerSpec>((s) => {
      const secrets = this.secrets.get(s.id) ?? { env: {}, headers: {} };
      return {
        name: s.name,
        transport: s.transport,
        command: s.command,
        args: [...s.args],
        url: s.url,
        env: { ...secrets.env },
        headers: { ...secrets.headers },
      };
    });
    const skills = this.skills()
      .filter((s) => {
        if (s.problem || !on(toolKey('skill', s.dir), s.providers)) return false;
        if (s.cwd && normConvCwds !== undefined) {
          return distilledSkillMatchesCwds('project', normalizeMemoryPath(s.cwd), normConvCwds);
        }
        return true;
      })
      .map(({ name, description, dir, file }) => ({ name, description, dir, file }));
    const scopes: MemoryScope[] = customAcpToolProviderAllowed(agent.provider, configuredIds) ? ['all', agent.provider] : ['all'];
    const memory = scopes
      .filter((scope) => agentHasTool(agent, toolKey('memory', scope), true))
      .map((scope) => (this.data.memory[scope] ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
    const relayGroups = RELAY_TOOL_GROUPS.filter((g) => on(toolKey('relay', g), this.relayProviders(g)));
    return { mcpServers, skills, ...(memory ? { memory } : {}), relayGroups, ...(oauthServers.length ? { oauthServers } : {}) };
  }

  // --- Curated scenario tool recommendations ----------------------------------------------------

  disabledRecommendations(): string[] {
    return [...(this.data.disabledRecommendations ?? [])];
  }

  private findRecommendedMcp(spec: { url: string; app?: keyof typeof APP_SERVERS }): StoredServer | undefined {
    return this.data.mcpServers.find((s) => s.transport === 'http' && ((spec.app && s.app === spec.app) || sameMcpUrl(s.url, spec.url)));
  }

  private relayConnected(group: RelayToolGroup, connectionReady?: Partial<Record<RelayToolGroup, boolean>>): boolean {
    if (connectionReady && typeof connectionReady[group] === 'boolean') return connectionReady[group]!;
    if (group === 'browser') return Boolean(this.browserStatus().using);
    if (group === 'obsidian') return this.obsidianVaults().length > 0;
    return false;
  }

  /** Live view of all curated scenario kits and items, with applied/on-demand/auth/CLI-installed/disabled status. */
  recommendationsView(
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
    cliInstalled?: Partial<Record<string, boolean | RecommendedCliProbe>>,
    cliProbe?: (slug: string, binary: string) => RecommendedCliProbe,
  ): RecommendationsView {
    const disabledSet = new Set(this.data.disabledRecommendations ?? []);
    const cliCache = new Map<string, RecommendedCliProbe>();
    const probeCli = (slug: string, binary: string): RecommendedCliProbe => {
      if (cliInstalled && Object.prototype.hasOwnProperty.call(cliInstalled, binary)) {
        const override = cliInstalled[binary];
        if (typeof override === 'boolean') {
          return { installed: override, managed: false, canInstall: false };
        }
        if (override) return override;
      }
      if (!cliCache.has(slug)) {
        cliCache.set(slug, cliProbe ? cliProbe(slug, binary) : probeRecommendedCli(slug, binary));
      }
      return cliCache.get(slug)!;
    };
    const items: RecommendedToolView[] = RECOMMENDED_TOOLS.map((spec) => {
      const disabled = disabledSet.has(spec.id);
      if (spec.kind === 'skill') {
        const dir = recommendedSkillDir(spec.slug, this.dataDir)!;
        const entry = this.data.skills.find((s) => s.path === dir);
        const activeProviders = entry ? this.filterProviders(entry.providers) : [];
        let status: RecommendedToolStatus = 'not-applied';
        if (disabled) status = 'disabled';
        else if (entry) status = activeProviders.length ? 'always' : entry.onDemand ? 'on-demand' : 'not-applied';
        return {
          id: spec.id,
          kind: 'skill',
          slug: spec.slug,
          kits: [...spec.kits],
          auth: 'none',
          ...(spec.source ? { source: { ...spec.source } } : {}),
          ...(spec.commandTemplate
            ? {
                commandTemplate: {
                  ...spec.commandTemplate,
                  hosts: [...spec.commandTemplate.hosts],
                  secrets: [...spec.commandTemplate.secrets],
                },
              }
            : {}),
          status,
          ...(entry ? { skillPath: dir } : {}),
        };
      }
      if (spec.kind === 'mcp') {
        const server = this.findRecommendedMcp(spec);
        const activeProviders = server ? this.filterProviders(server.providers) : [];
        let status: RecommendedToolStatus = 'not-applied';
        if (disabled) status = 'disabled';
        else if (server) {
          if (spec.auth === 'oauth' && server.oauth?.status !== 'signed-in') status = 'needs-signin';
          else status = activeProviders.length ? 'always' : server.onDemand ? 'on-demand' : 'not-applied';
        }
        return {
          id: spec.id,
          kind: 'mcp',
          slug: spec.slug,
          kits: [...spec.kits],
          auth: spec.auth,
          officialBy: spec.officialBy,
          url: spec.url,
          ...(spec.app ? { app: spec.app } : {}),
          ...(spec.readOnly ? { readOnly: true } : {}),
          status,
          ...(server ? { serverName: server.name } : {}),
        };
      }
      if (spec.kind === 'cli') {
        const probe = probeCli(spec.slug, spec.binary);
        return {
          id: spec.id,
          kind: 'cli',
          slug: spec.slug,
          kits: [...spec.kits],
          auth: 'none',
          officialBy: spec.officialBy,
          binary: spec.binary,
          docsUrl: spec.docsUrl,
          installHint: spec.installHint,
          sandboxNote: spec.sandboxNote,
          ...(probe.canInstall ? { cliCanInstall: true } : {}),
          ...(probe.managed ? { cliManaged: true } : {}),
          ...(probe.version ? { cliVersion: probe.version } : {}),
          status: disabled ? 'disabled' : probe.installed ? 'installed' : 'not-installed',
        };
      }
      const connected = this.relayConnected(spec.group, connectionReady);
      const providers = this.relayProviders(spec.group);
      const onDemand = Boolean(this.data.onDemandRelay?.includes(spec.group));
      let status: RecommendedToolStatus = 'not-applied';
      if (disabled) status = 'disabled';
      else if (!connected) status = 'needs-connection';
      else if (providers.length) status = 'always';
      else if (onDemand) status = 'on-demand';
      return {
        id: spec.id,
        kind: 'relay',
        slug: spec.group,
        group: spec.group,
        kits: [...spec.kits],
        auth: spec.requiresConnection ? 'connection' : 'none',
        status,
        connected,
      };
    });
    return {
      kits: SCENARIO_KITS.map((k) => ({ id: k.id, useCases: [...k.useCases], items: [...k.items] })),
      items,
      disabled: [...disabledSet],
    };
  }

  /**
   * Explicitly applies one or more static catalog recommendations into the Tool Library.
   * - Skills are materialized once without overwriting existing user files (no auto-upgrade).
   * - Official HTTPS MCP servers are added (never overwriting user OAuth/headers); OAuth ones still require sign-in.
   * - Built-in Relay tool groups are granted only when already connected/available.
   */
  applyRecommendations(
    req: RecommendationApplyRequest,
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
    cliProbe?: (slug: string, binary: string) => RecommendedCliProbe,
  ): RecommendationApplyResult {
    const ids = [...new Set(req.itemIds)];
    if (!ids.length) throw new HttpError(400, t().invalidField('itemIds'));
    const specs = ids.map((id) => {
      const spec = recommendedToolById(id);
      if (!spec) throw new HttpError(400, t().invalidField('itemIds'));
      return spec;
    });
    const mode = req.mode === 'always' ? 'always' : 'on-demand';
    const targetProviders = mode === 'always' ? (req.providers?.length ? this.filterProviders(req.providers) : this.knownProviders()) : [];
    const disabled = new Set(this.data.disabledRecommendations ?? []);
    const applied: string[] = [];
    const needsSignIn: string[] = [];
    const needsConnection: string[] = [];
    let dirty = false;

    // Pre-validate batch skill and MCP server ceilings before mutating disk or SQLite so a limit
    // error never leaves earlier items half-applied.
    let newSkills = 0;
    let newMcps = 0;
    for (const spec of specs) {
      if (spec.kind === 'skill') {
        const dir = recommendedSkillDir(spec.slug, this.dataDir);
        if (dir && !this.data.skills.some((s) => s.path === dir)) newSkills++;
      } else if (spec.kind === 'mcp') {
        if (!this.findRecommendedMcp(spec)) newMcps++;
      }
    }
    if (this.data.skills.length + newSkills > TOOL_LIMITS.maxSkills) {
      throw new HttpError(400, t().tooManySkills(TOOL_LIMITS.maxSkills));
    }
    if (this.data.mcpServers.length + newMcps > TOOL_LIMITS.maxMcpServers) {
      throw new HttpError(400, t().tooManyMcp(TOOL_LIMITS.maxMcpServers));
    }

    for (const spec of specs) {
      if (disabled.delete(spec.id)) dirty = true;
      if (spec.kind === 'skill') {
        const { dir } = materializeRecommendedSkill(spec.slug, this.dataDir);
        const idx = this.data.skills.findIndex((s) => s.path === dir);
        const entry = { path: dir, providers: [...targetProviders], ...(mode === 'on-demand' ? { onDemand: true } : {}) };
        if (idx >= 0) {
          this.data.skills[idx] = entry;
        } else {
          if (this.data.skills.length >= TOOL_LIMITS.maxSkills) throw new HttpError(400, t().tooManySkills(TOOL_LIMITS.maxSkills));
          this.data.skills.push(entry);
        }
        applied.push(spec.id);
        dirty = true;
      } else if (spec.kind === 'mcp') {
        let server = this.findRecommendedMcp(spec);
        if (server) {
          server.providers = [...targetProviders];
          if (mode === 'on-demand') server.onDemand = true;
          else delete server.onDemand;
          if (spec.app && !server.app) server.app = spec.app;
          dirty = true;
        } else {
          let name = spec.slug;
          for (let n = 2; this.data.mcpServers.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) name = `${spec.slug}-${n}`;
          this.saveServer(
            name,
            {
              transport: 'http',
              url: spec.url,
              providers: [...targetProviders],
              ...(mode === 'on-demand' ? { onDemand: true } : {}),
            },
            spec.app,
          );
          server = this.mcpServer(name) as StoredServer | undefined;
        }
        applied.push(spec.id);
        if (spec.auth === 'oauth' && server?.oauth?.status !== 'signed-in') needsSignIn.push(spec.id);
      } else if (spec.kind === 'cli') {
        // Official CLIs are detected read-only via findOnPath() and NEVER auto-installed or auto-upgraded.
        if (!canAutoInstallCli(true)) continue;
      } else {
        const connected = this.relayConnected(spec.group, connectionReady);
        if (!connected) {
          needsConnection.push(spec.id);
          continue;
        }
        const nextRelay = { ...(this.data.relayTools ?? {}) };
        const onDemandSet = new Set(this.data.onDemandRelay ?? []);
        if (mode === 'always') {
          nextRelay[spec.group] = [...targetProviders];
          onDemandSet.delete(spec.group);
        } else {
          nextRelay[spec.group] = [];
          onDemandSet.add(spec.group);
        }
        this.data.relayTools = nextRelay;
        this.data.onDemandRelay = [...onDemandSet];
        applied.push(spec.id);
        dirty = true;
      }
    }

    this.data.disabledRecommendations = [...disabled];
    if (dirty) this.save();
    return {
      library: this.view(),
      recommendations: this.recommendationsView(connectionReady, undefined, cliProbe),
      applied,
      needsSignIn,
      needsConnection,
    };
  }

  /** Disables or re-enables a catalog recommendation. Disabling hides it from Auto Team proposals and turns off its on-demand grant. */
  setRecommendationDisabled(itemId: string, disabled: boolean): ToolLibraryView {
    const spec = recommendedToolById(itemId);
    if (!spec) throw new HttpError(400, t().invalidField('itemId'));
    const set = new Set(this.data.disabledRecommendations ?? []);
    if (disabled) {
      set.add(spec.id);
      this.deactivateRecommendedItem(spec.id);
    } else {
      set.delete(spec.id);
    }
    this.data.disabledRecommendations = [...set];
    this.save();
    return this.view();
  }

  /** Removes one or more recommended items from the Tool Library without deleting user-edited SKILL.md files or signed-in OAuth accounts. */
  removeRecommendations(itemIds: string[]): ToolLibraryView {
    const ids = [...new Set(itemIds)];
    if (!ids.length) throw new HttpError(400, t().invalidField('itemIds'));
    const specs = ids.map((id) => {
      const spec = recommendedToolById(id);
      if (!spec) throw new HttpError(400, t().invalidField('itemIds'));
      return spec;
    });
    for (const spec of specs) this.deactivateRecommendedItem(spec.id);
    this.save();
    return this.view();
  }

  /** Removes a recommended item from the Tool Library without deleting user-edited SKILL.md files or signed-in OAuth accounts. */
  removeRecommendation(itemId: string): ToolLibraryView {
    return this.removeRecommendations([itemId]);
  }

  private deactivateRecommendedItem(itemId: string): void {
    const spec = recommendedToolById(itemId);
    if (!spec) return;
    if (spec.kind === 'skill') {
      const dir = recommendedSkillDir(spec.slug, this.dataDir);
      if (dir) this.data.skills = this.data.skills.filter((s) => s.path !== dir);
    } else if (spec.kind === 'mcp') {
      const server = this.findRecommendedMcp(spec);
      if (!server) return;
      const secrets = this.secrets.get(server.id);
      const hasHeaders = Boolean(secrets && Object.keys(secrets.headers).length);
      if (!server.oauth && !hasHeaders) {
        this.deleteServer(server.name);
      } else {
        server.providers = [];
        delete server.onDemand;
      }
    } else if (spec.kind === 'cli') {
      return;
    } else {
      const nextRelay = { ...(this.data.relayTools ?? {}) };
      nextRelay[spec.group] = [];
      this.data.relayTools = nextRelay;
      this.data.onDemandRelay = (this.data.onDemandRelay ?? []).filter((g) => g !== spec.group);
    }
  }

  /** Resolves an applied catalog item to its `AgentConfig.tools` key and whether an agent can use it right now. */
  resolveRecommendedToolKey(
    itemId: string,
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
  ): { key: string; name: string; usable: boolean } | undefined {
    const spec = recommendedToolById(itemId);
    if (!spec) return undefined;
    if (spec.kind === 'skill') {
      const dir = recommendedSkillDir(spec.slug, this.dataDir)!;
      const skill = this.skills().find((s) => s.dir === dir);
      if (!skill) return undefined;
      return { key: toolKey('skill', dir), name: `skill:${skill.name}`, usable: !skill.problem };
    }
    if (spec.kind === 'mcp') {
      const server = this.findRecommendedMcp(spec);
      if (!server) return undefined;
      const usable = canHandCatalogMcpToAgent(Boolean(server.app), server.oauth?.status === 'signed-in', this.unreadable.has(server.id));
      return { key: toolKey('mcp', server.id), name: `mcp:${server.name}`, usable };
    }
    if (spec.kind === 'cli') return undefined;
    const connected = this.relayConnected(spec.group, connectionReady);
    const active = Boolean(this.relayProviders(spec.group).length > 0 || this.data.onDemandRelay?.includes(spec.group));
    if (!active) return undefined;
    return { key: toolKey('relay', spec.group), name: `relay:${spec.group}`, usable: connected };
  }

  /**
   * Returns a preview of a curated catalog skill's SKILL.md (the materialized local file when
   * already on disk, flagging local edits; otherwise the bundled offline content). Inline editing
   * is offered only when the skill is registered in the user's Tool Library and writable safely.
   */
  previewRecommendedSkill(itemId: string): SkillPreview {
    const spec = recommendedToolById(itemId);
    if (!spec || spec.kind !== 'skill') throw new HttpError(400, t().invalidField('itemId'));
    const bundled = RECOMMENDED_SKILL_CONTENTS[spec.slug];
    if (!bundled) throw new HttpError(404, t().skillMissing);
    const dir = recommendedSkillDir(spec.slug, this.dataDir);
    const expectedParent = join(this.dataDir, 'skills');
    const diskPresent = dir ? hasPathEntry(dir) && hasPathEntry(join(dir, SKILL_FILE)) : false;
    const disk = dir ? readSkillRawText(dir, expectedParent) : undefined;
    if (diskPresent && disk === undefined) {
      throw new HttpError(403, t().invalidField('path'));
    }
    const registered = Boolean(dir && this.data.skills.some((s) => s.path === dir));
    const safe = dir ? isSafeSkillTarget(dir, expectedParent) : { dirOk: false, fileOk: false };
    const editable = canEditLibrarySkill(registered, safe.dirOk, safe.fileOk, true);
    const customized = disk !== undefined ? disk !== bundled : false;
    const bundledScript = spec.commandTemplate ? RECOMMENDED_SCRIPT_CONTENTS[spec.commandTemplate.fileName] : undefined;
    return {
      name: spec.slug,
      content: disk ?? bundled,
      itemId: spec.id,
      ...(disk !== undefined && dir ? { path: dir, customized } : {}),
      ...(editable ? { editable: true } : {}),
      ...(editable && customized ? { canReset: true } : {}),
      ...(spec.source ? { source: { ...spec.source } } : {}),
      ...(spec.commandTemplate && bundledScript
        ? {
            commandTemplate: {
              ...spec.commandTemplate,
              hosts: [...spec.commandTemplate.hosts],
              secrets: [...spec.commandTemplate.secrets],
              description: bundledScript.description,
              content: bundledScript.content,
            },
          }
        : {}),
    };
  }

  /**
   * Returns a preview of a skill registered in the user's Tool Library.
   * Only paths explicitly registered in `this.data.skills` are readable (never arbitrary paths).
   */
  previewLibrarySkill(skillPath: string): SkillPreview {
    if (!skillPath || typeof skillPath !== 'string') throw new HttpError(400, t().invalidField('path'));
    const entry = this.data.skills.find((s) => s.path === skillPath);
    if (!entry) throw new HttpError(404, t().skillMissing);
    const matchedRec = RECOMMENDED_TOOLS.find((r) => r.kind === 'skill' && recommendedSkillDir(r.slug, this.dataDir) === entry.path);
    const expectedParent = matchedRec ? join(this.dataDir, 'skills') : undefined;
    const safe = isSafeSkillTarget(entry.path, expectedParent);
    if (!safe.dirOk || !safe.fileOk) throw new HttpError(403, t().invalidField('path'));
    const content = readSkillRawText(entry.path, expectedParent);
    if (content === undefined) throw new HttpError(404, t().skillMissing);
    const fm = parseFrontMatter(content);
    const bundled = matchedRec?.kind === 'skill' ? RECOMMENDED_SKILL_CONTENTS[matchedRec.slug] : undefined;
    const editable = canEditLibrarySkill(true, safe.dirOk, safe.fileOk, true);
    const customized = bundled !== undefined ? content !== bundled : undefined;
    const tpl = matchedRec?.kind === 'skill' ? matchedRec.commandTemplate : undefined;
    const bundledScript = tpl ? RECOMMENDED_SCRIPT_CONTENTS[tpl.fileName] : undefined;
    return {
      name: fm.name || basename(entry.path),
      content,
      path: entry.path,
      ...(matchedRec ? { itemId: matchedRec.id } : {}),
      ...(customized !== undefined ? { customized } : {}),
      ...(editable ? { editable: true } : {}),
      ...(editable && customized ? { canReset: true } : {}),
      ...(matchedRec?.kind === 'skill' && matchedRec.source ? { source: { ...matchedRec.source } } : {}),
      ...(tpl && bundledScript
        ? {
            commandTemplate: {
              ...tpl,
              hosts: [...tpl.hosts],
              secrets: [...tpl.secrets],
              description: bundledScript.description,
              content: bundledScript.content,
            },
          }
        : {}),
    };
  }

  /**
   * Saves user-edited SKILL.md content for a skill explicitly registered in the Tool Library.
   * Refuses unregistered paths, symlinks (on parent dir, skill dir, or SKILL.md), NUL bytes, empty
   * text, and oversized payloads; replaces the file atomically in place.
   */
  updateLibrarySkillContent(skillPath: string, content: string): SkillContentUpdateResult {
    if (!skillPath || typeof skillPath !== 'string') throw new HttpError(400, t().invalidField('path'));
    const entry = this.data.skills.find((s) => s.path === skillPath);
    if (!entry) throw new HttpError(404, t().skillMissing);
    const matchedRec = RECOMMENDED_TOOLS.find((r) => r.kind === 'skill' && recommendedSkillDir(r.slug, this.dataDir) === entry.path);
    const expectedParent = matchedRec ? join(this.dataDir, 'skills') : undefined;
    const safe = isSafeSkillTarget(entry.path, expectedParent);
    if (!safe.dirOk || !safe.fileOk) {
      throw new HttpError(403, t().invalidField('path'));
    }
    const valid = isValidSkillContent(content);
    if (!valid) throw new HttpError(400, t().invalidField('content'));
    if (!canEditLibrarySkill(true, safe.dirOk, safe.fileOk, valid)) {
      throw new HttpError(403, t().invalidField('path'));
    }
    writeSkillFileAtomic(entry.path, content, expectedParent);
    return {
      preview: this.previewLibrarySkill(entry.path),
      library: this.view(),
    };
  }

  /**
   * Explicitly resets a registered recommended skill's SKILL.md back to its bundled offline snapshot.
   * Only runs on explicit user action (never automatically on apply); refuses non-recommended skills
   * and symlinks.
   */
  resetLibrarySkillContent(skillPath: string): SkillContentUpdateResult {
    if (!skillPath || typeof skillPath !== 'string') throw new HttpError(400, t().invalidField('path'));
    const entry = this.data.skills.find((s) => s.path === skillPath);
    if (!entry) throw new HttpError(404, t().skillMissing);
    const matchedRec = RECOMMENDED_TOOLS.find((r) => r.kind === 'skill' && recommendedSkillDir(r.slug, this.dataDir) === entry.path);
    if (!matchedRec || matchedRec.kind !== 'skill') throw new HttpError(400, t().invalidField('path'));
    const bundled = RECOMMENDED_SKILL_CONTENTS[matchedRec.slug];
    if (!bundled) throw new HttpError(404, t().skillMissing);
    const expectedParent = join(this.dataDir, 'skills');
    const safe = isSafeSkillTarget(entry.path, expectedParent);
    if (!canEditLibrarySkill(true, safe.dirOk, safe.fileOk, isValidSkillContent(bundled))) {
      throw new HttpError(403, t().invalidField('path'));
    }
    writeSkillFileAtomic(entry.path, bundled, expectedParent);
    return {
      preview: this.previewLibrarySkill(entry.path),
      library: this.view(),
    };
  }
}

export const MAX_SKILL_PREVIEW_BYTES = 256 * 1024;

function isValidSkillContent(content: unknown): content is string {
  return (
    typeof content === 'string' &&
    content.trim().length > 0 &&
    !content.includes('\0') &&
    Buffer.byteLength(content, 'utf8') <= MAX_SKILL_PREVIEW_BYTES &&
    validateSkillFormat(content) === null
  );
}

function hasPathEntry(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifies the skill's immediate parent directory, the skill directory itself, and its SKILL.md
 * are real (non-symlink) entries, and when `expectedParent` is given (recommended skills) that
 * the resolved real path stays strictly inside `realpathSync(expectedParent)`.
 */
function isSafeSkillTarget(dir: string, expectedParent?: string): { dirOk: boolean; fileOk: boolean } {
  try {
    const parent = dirname(dir);
    if (parent && parent !== dir) {
      const parentSt = lstatSync(parent);
      if (!parentSt.isDirectory() || parentSt.isSymbolicLink()) return { dirOk: false, fileOk: false };
    }
    const dirSt = lstatSync(dir);
    if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return { dirOk: false, fileOk: false };
    const realDir = realpathSync(dir);
    if (expectedParent) {
      const expSt = lstatSync(expectedParent);
      if (!expSt.isDirectory() || expSt.isSymbolicLink()) return { dirOk: false, fileOk: false };
      if (realDir !== join(realpathSync(expectedParent), basename(dir))) return { dirOk: false, fileOk: false };
    }
    const file = join(dir, SKILL_FILE);
    const fileSt = lstatSync(file);
    if (!fileSt.isFile() || fileSt.isSymbolicLink()) return { dirOk: true, fileOk: false };
    if (realpathSync(file) !== join(realDir, SKILL_FILE)) return { dirOk: true, fileOk: false };
    return { dirOk: true, fileOk: true };
  } catch {
    return { dirOk: false, fileOk: false };
  }
}

/** Atomically replaces `<dir>/SKILL.md` without following symlinks and preserving file permissions. */
function writeSkillFileAtomic(dir: string, content: string, expectedParent?: string): void {
  const target = join(dir, SKILL_FILE);
  const safe = isSafeSkillTarget(dir, expectedParent);
  if (!safe.dirOk || !safe.fileOk) throw new HttpError(403, t().invalidField('path'));
  const existingMode = lstatSync(target).mode & 0o777;
  const tmp = join(dir, `.${SKILL_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, flags, 0o600);
    writeFileSync(fd, Buffer.from(content, 'utf8'));
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    if (process.platform !== 'win32' && existingMode) {
      try {
        chmodSync(tmp, existingMode);
      } catch {
        /* ignore permission preserve errors on restricted FS */
      }
    }
    const recheck = isSafeSkillTarget(dir, expectedParent);
    if (!recheck.dirOk || !recheck.fileOk) throw new HttpError(403, t().invalidField('path'));
    renameSync(tmp, target);
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EACCES' || code === 'EROFS' || code === 'EPERM') {
      throw new HttpError(403, (err as Error).message);
    }
    throw err;
  }
}

/** Reads `<dir>/SKILL.md` via O_NOFOLLOW + fstat (zero TOCTOU), never following symlinks, within size limits. */
function readSkillRawText(dir: string, expectedParent?: string): string | undefined {
  const safe = isSafeSkillTarget(dir, expectedParent);
  if (!safe.dirOk || !safe.fileOk) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(join(dir, SKILL_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_SKILL_PREVIEW_BYTES) return undefined;
    return readFileSync(fd, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** The tool groups' CLIs as stored, leaving out what cannot be read. */
function storedRelayTools(v: unknown, custom: readonly CustomAcpProvider[]): Partial<Record<RelayToolGroup, Provider[]>> {
  if (!v || typeof v !== 'object') return {};
  const out: Partial<Record<RelayToolGroup, Provider[]>> = {};
  for (const group of RELAY_TOOL_GROUPS) {
    const list = (v as Record<string, unknown>)[group];
    if (Array.isArray(list)) out[group] = filterKnownToolProviders(list, custom);
  }
  return out;
}

function storedOnDemandRelay(v: unknown, granted: Partial<Record<RelayToolGroup, Provider[]>>): RelayToolGroup[] {
  if (!Array.isArray(v)) return [];
  return RELAY_TOOL_GROUPS.filter((g) => v.includes(g) && !(granted[g]?.length ?? 0));
}

function storedDisabledRecommendations(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((id): id is string => typeof id === 'string' && Boolean(recommendedToolById(id))))];
}

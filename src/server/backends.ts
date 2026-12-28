import {
  API_BACKENDS,
  API_BACKEND_LABEL,
  BACKEND_LIMITS,
  ENDPOINT_ID_RE,
  isApiBackend,
  parseBackendModel,
  type ApiBackend,
  type KeyStorage,
  type ModelBackendsView,
  type ModelEndpointUpdate,
} from '../shared/types';
import type { ModelLimits, TokenLimits } from '../shared/types';
import { effectiveLimits, validContext, validOutput } from '../shared/modelLimits';
import { AgentRunError, type RunBackends, type RunEndpoint } from './agents/types';
import { transaction, type Database } from './db';
import { HttpError } from './errors';
import { t } from './i18n';
import { maskSecret, type SecretStore } from './secrets';

/*
 * Model backends: what the open agents (OpenCode, Goose, Cline, OpenHands, Pi) run their models on.
 * An API key for OpenAI, Anthropic and xAI each, and the user's own OpenAI-compatible endpoints, which
 * Claude Code, Codex and Grok can run on too (`endpointModel`).
 * Keys live in the OS credential store (`backend-<id>-api-key`, `endpoint-<id>-api-key`, service
 * `harness-relay`), with the same fallback and migration as the CLIs' API keys (settings.ts): without
 * a credential store they are kept encrypted in the database under the same names (secrets.ts); one
 * found in `model_backends.api_key` is moved out of it. Settings can list a custom endpoint's models;
 * the CLIs make every inference request but RLM mode's sub-model questions (`RELAY_RLM`), which the
 * server asks itself on one of these connections (`llmQuery.ts`).
 */

/** The variable each CLI reads an API backend's key from. */
export const API_BACKEND_ENV: Record<ApiBackend, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  xai: 'XAI_API_KEY',
};

/** The host each API backend is reached at (what the relay sandbox lets a run reach). */
export const API_BACKEND_HOST: Record<ApiBackend, string> = {
  openai: 'api.openai.com',
  anthropic: 'api.anthropic.com',
  xai: 'api.x.ai',
};

/**
 * Canonical upstream base URLs for API backends when routed through the loopback cost proxy.
 * Uses `/v1` on Anthropic too so both `/messages` (OpenCode/Cline) and `/v1/messages` (Goose/Pi/OpenHands,
 * deduplicated by `resolveProxyTargetUrl`) reach `https://api.anthropic.com/v1/messages`.
 */
export const API_BACKEND_UPSTREAM: Record<ApiBackend, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  xai: 'https://api.x.ai/v1',
};

/**
 * Variables the server may have inherited from the user's shell that would hand an open agent another
 * model provider's key, a sign-in, or another address for one: taken out of the open agents'
 * environment, which gets only the run's own backend (`BackendRun.env`). The well-known model APIs'
 * keys and base URLs; what else the shell holds (`PATH`, `HOME`, `GITHUB_TOKEN`, the cloud's: `AWS_*`,
 * Google Cloud's project and location, `CLOUDFLARE_API_KEY`; an SSH agent) still reaches the agent, as
 * it does the other CLIs. Those CLIs lose the keys among these that are
 * not their own (`MODEL_KEY_VARS` in `agentEnv.ts`), but not the addresses.
 */
export const INHERITED_BACKEND_VARS = [
  // The three backends of Settings (and Codex's own key for OpenAI's).
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'OPENAI_ORG_ID',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'XAI_API_KEY',
  'XAI_BASE_URL',
  'XAI_API_BASE',
  // Other model APIs the CLIs know.
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'VERTEX_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL',
  'TOGETHER_API_KEY',
  'TOGETHERAI_API_KEY',
  'FIREWORKS_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'AZURE_OPENAI_ENDPOINT',
  'AZURE_API_KEY',
  'AZURE_API_BASE',
  'COHERE_API_KEY',
  'CO_API_KEY',
  'HF_TOKEN',
  'HUGGINGFACE_API_KEY',
  'HUGGING_FACE_HUB_TOKEN',
  'PERPLEXITY_API_KEY',
  'CEREBRAS_API_KEY',
  'NVIDIA_API_KEY',
  'REPLICATE_API_TOKEN',
  'VOYAGE_API_KEY',
  'MOONSHOT_API_KEY',
  'DASHSCOPE_API_KEY',
  'ZAI_API_KEY',
  'LITELLM_API_KEY',
  'OLLAMA_HOST',
  'OLLAMA_API_KEY',
  // The other model APIs Pi reads a key from (its package's `env-api-keys.js`, Pi 1.11.0; checked against
  // it by `scripts/cli-check.ts`), its Anthropic sign-in by token among them.
  'ANTHROPIC_OAUTH_TOKEN',
  'AI_GATEWAY_API_KEY',
  'ANT_LING_API_KEY',
  'BASETEN_API_KEY',
  'GOOGLE_CLOUD_API_KEY',
  'KIMI_API_KEY',
  'MINIMAX_API_KEY',
  'MINIMAX_CN_API_KEY',
  'OPENCODE_API_KEY',
  'RADIUS_API_KEY',
  'TYPESAFE_API_KEY',
  'XIAOMI_API_KEY',
  'XIAOMI_TOKEN_PLAN_AMS_API_KEY',
  'XIAOMI_TOKEN_PLAN_CN_API_KEY',
  'XIAOMI_TOKEN_PLAN_SGP_API_KEY',
  'ZAI_CODING_CN_API_KEY',
  'QWEN_TOKEN_PLAN_API_KEY',
  'QWEN_TOKEN_PLAN_CN_API_KEY',
  'QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY',
  'QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY',
  'QWEN_TOKEN_PLAN_TEAM_API_KEY',
  'QWEN_TOKEN_PLAN_TEAM_CN_API_KEY',
  // Claude Code's keys for Microsoft Foundry and Anthropic on AWS, and its OAuth refresh token.
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  // Anthropic's workload identity federation: its identity token (Claude Code reads it), and a token
  // file's path and the identities it signs in as; and the profile of Anthropic's to sign in with.
  'ANTHROPIC_IDENTITY_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN_FILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_SERVICE_ACCOUNT_ID',
  'ANTHROPIC_WORKSPACE_ID',
  'ANTHROPIC_PROFILE',
  // Amazon Bedrock's API key (other `AWS_*` variables stay, as for the other CLIs).
  'AWS_BEARER_TOKEN_BEDROCK',
  // Cursor's sign-in by key.
  'CURSOR_API_KEY',
  'CURSOR_AUTH_TOKEN',
  // Antigravity's sign-in with Application Default Credentials (its Gemini API key is above).
  'AGY_ADC_AUTH',
  // Copilot's sign-in by token, and its own model provider's address and key (BYOK). GH_TOKEN and
  // GITHUB_TOKEN, which it takes too, stay: they are the shell's GitHub token, as for the other CLIs.
  'COPILOT_GITHUB_TOKEN',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_PROVIDER_BEARER_TOKEN',
  // Muse Code's sign-in by key (Meta's Model API).
  'META_API_KEY',
];

/** The keyring account of a backend's key. */
export function backendKeyName(id: string): string {
  return isApiBackend(id) ? `backend-${id}-api-key` : `endpoint-${id}-api-key`;
}

interface Row {
  id: string;
  name: string;
  base_url: string;
  models: string;
  api_key: string;
  model_limits: string;
  created_at: number;
}

function parseModels(text: string): string[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string' && m.length > 0) : [];
  } catch {
    return [];
  }
}

/**
 * `model_backends.model_limits` as kept: each model's limits the user set and the server reported, only
 * figures Settings takes (anything else in the column is left out, never given to a run).
 */
export function parseModelLimits(text: string): Record<string, ModelLimits> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return {};
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const tokens = (o: unknown): TokenLimits => {
    const l = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
    return { ...(validContext(l.context) ? { context: l.context } : {}), ...(validOutput(l.output) ? { output: l.output } : {}) };
  };
  const out: [string, ModelLimits][] = [];
  for (const [model, value] of Object.entries(v as Record<string, unknown>)) {
    const reported = tokens((value as { reported?: unknown } | null)?.reported);
    const entry: ModelLimits = { ...tokens(value), ...(reported.context || reported.output ? { reported } : {}) };
    if (entry.context || entry.output || entry.reported) out.push([model, entry]);
  }
  return Object.fromEntries(out);
}

/** A copy of an endpoint's limits, of `models` only (in their order). */
function limitsOf(limits: Record<string, ModelLimits>, models: readonly string[]): Record<string, ModelLimits> {
  return Object.fromEntries(
    models.flatMap((m) =>
      Object.hasOwn(limits, m) ? [[m, { ...limits[m], ...(limits[m]!.reported ? { reported: { ...limits[m]!.reported } } : {}) }]] : [],
    ),
  );
}

/**
 * An endpoint's limits after a save: the user's (`u.limits`, else those kept), and the server's
 * (`reported`, when the save asked it; else those kept, unless the endpoint moved to another address,
 * where they were of another server), for the models it lists now. Throws when an output limit the user
 * set is not less than the context window the server reports.
 */
export function savedLimits(
  before: Record<string, ModelLimits>,
  u: Pick<ModelEndpointUpdate, 'models' | 'limits'>,
  reported: Record<string, TokenLimits> | undefined,
  moved: boolean,
): Record<string, ModelLimits> {
  const out: [string, ModelLimits][] = [];
  for (const model of u.models) {
    const kept = Object.hasOwn(before, model) ? before[model] : undefined;
    const set = u.limits ? (Object.hasOwn(u.limits, model) ? u.limits[model] : undefined) : kept;
    const server = reported ? (Object.hasOwn(reported, model) ? reported[model] : undefined) : moved ? undefined : kept?.reported;
    const entry: ModelLimits = {
      ...(set?.context ? { context: set.context } : {}),
      ...(set?.output ? { output: set.output } : {}),
      ...(server?.context || server?.output ? { reported: { ...server } } : {}),
    };
    const context = entry.context ?? entry.reported?.context;
    if (entry.output && context && entry.output >= context)
      throw new HttpError(400, t().endpointOutputTooLarge(model, entry.output, context));
    if (entry.context || entry.output || entry.reported) out.push([model, entry]);
  }
  return Object.fromEntries(out);
}

/** What a run uses of an endpoint's limits (`effectiveLimits()`), for the models that have any. */
function runLimitsOf(limits: Record<string, ModelLimits>, models: readonly string[]): Record<string, TokenLimits> {
  return Object.fromEntries(
    models.flatMap((m) => {
      const l = effectiveLimits(Object.hasOwn(limits, m) ? limits[m] : undefined);
      return l.context || l.output ? [[m, l]] : [];
    }),
  );
}

interface Endpoint extends RunEndpoint {
  createdAt: number;
  /** Its models' limits as kept (`model_backends.model_limits`). */
  modelLimits: Record<string, ModelLimits>;
}

/**
 * The model backends, stored in SQLite (`model_backends`, schema version 22) and cached in memory,
 * their keys in `keyring` when there is one. A row holds an endpoint (always), or an API backend's key
 * only while that key is kept in the database.
 */
export class ModelBackendStore {
  private apis: Partial<Record<ApiBackend, string>> = {};
  private endpoints: Endpoint[] = [];
  /** Includes deleted IDs so an in-flight verified edit detects a deletion and recreation, too. */
  private endpointRevisions = new Map<string, number>();
  /** With a keyring: backends whose key is still in the database because moving it failed. */
  private keysLeftInDb = new Set<string>();
  /** With a keyring: backends whose key could not be read at startup. */
  private unreadable = new Set<string>();
  /** The endpoints deleted in Settings and not added again (`deleted_endpoints`). */
  private deleted = new Set<string>();

  constructor(
    private db: Database,
    private keyring?: SecretStore,
  ) {
    const rows = db
      .prepare('SELECT id, name, base_url, models, api_key, model_limits, created_at FROM model_backends ORDER BY created_at, id')
      .all() as unknown as Row[];
    for (const r of rows) {
      if (isApiBackend(r.id)) {
        if (r.api_key) this.apis[r.id] = r.api_key;
        continue;
      }
      if (!ENDPOINT_ID_RE.test(r.id)) continue;
      this.endpoints.push({
        id: r.id,
        name: r.name,
        baseUrl: r.base_url,
        models: parseModels(r.models),
        ...(r.api_key ? { apiKey: r.api_key } : {}),
        createdAt: r.created_at,
        modelLimits: parseModelLimits(r.model_limits),
      });
    }
    for (const r of db.prepare('SELECT id FROM deleted_endpoints').all() as { id: string }[]) {
      if (!this.endpoints.some((e) => e.id === r.id)) this.deleted.add(r.id);
    }
    if (keyring) this.loadKeys(keyring);
  }

  private ids(): string[] {
    return [...API_BACKENDS, ...this.endpoints.map((e) => e.id)];
  }

  private key(id: string): string {
    return (isApiBackend(id) ? this.apis[id] : this.endpoints.find((e) => e.id === id)?.apiKey) ?? '';
  }

  private setKey(id: string, key: string): void {
    if (isApiBackend(id)) {
      if (key) this.apis[id] = key;
      else delete this.apis[id];
      return;
    }
    const e = this.endpoints.find((x) => x.id === id);
    if (!e) return;
    if (key) e.apiKey = key;
    else delete e.apiKey;
  }

  /** Reads the keys from the keyring, moving any still in the database (saved before) into it. */
  private loadKeys(keyring: SecretStore): void {
    let moved = false;
    for (const id of this.ids()) {
      const name = backendKeyName(id);
      const inDb = this.key(id);
      if (inDb) {
        try {
          keyring.set(name, inDb);
          if (keyring.get(name) !== inDb) throw new Error('the stored key reads back differently');
          this.save(id); // clears the database copy
          moved = true;
        } catch (err) {
          this.keysLeftInDb.add(id);
          console.warn(`[backends] could not move the ${id} API key to the credential store: ${(err as Error).message}`);
        }
        continue;
      }
      try {
        const key = keyring.get(name);
        if (key) this.setKey(id, key);
      } catch (err) {
        this.unreadable.add(id);
        console.warn(`[backends] could not read the ${id} API key from the credential store: ${(err as Error).message}`);
      }
    }
    // Write the scrubbed page into the database file now; until a checkpoint the old plaintext stays there.
    if (moved) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  /** The backend's key lives in the database rather than the keyring. */
  private keyInDb(id: string): boolean {
    return !this.keyring || this.keysLeftInDb.has(id);
  }

  private storage(id: string): KeyStorage {
    return this.keyInDb(id) ? 'database' : this.keyring!.storage;
  }

  /** Writes one backend's row: an endpoint always, an API backend only while its key is in the database. */
  private save(id: string): void {
    const key = this.keyInDb(id) ? this.key(id) : '';
    if (isApiBackend(id)) {
      if (key) {
        this.db
          .prepare(
            `INSERT INTO model_backends (id, api_key, created_at) VALUES (?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET api_key = excluded.api_key`,
          )
          .run(id, key, Date.now());
      } else {
        this.db.prepare('DELETE FROM model_backends WHERE id = ?').run(id);
      }
      return;
    }
    const e = this.endpoints.find((x) => x.id === id);
    if (!e) return;
    this.db
      .prepare(
        `INSERT INTO model_backends (id, name, base_url, models, api_key, model_limits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, base_url = excluded.base_url,
           models = excluded.models, api_key = excluded.api_key, model_limits = excluded.model_limits`,
      )
      .run(e.id, e.name, e.baseUrl, JSON.stringify(e.models), key, JSON.stringify(e.modelLimits), e.createdAt);
  }

  private clearStoredKey(id: string): void {
    const name = backendKeyName(id);
    // The native keyring may be temporarily offline. Keep an encrypted empty value so its
    // older key is cleared by openSecretStore's migration when the native keyring returns.
    if (this.keyring?.storage === 'encrypted' && !isApiBackend(id)) this.keyring.set(name, '');
    else this.keyring?.delete(name);
  }

  /** Stores or removes a key in the keyring; never falls back to the database silently. */
  private storeKey(id: string, key: string): void {
    if (this.keyring) {
      try {
        if (key) this.keyring.set(backendKeyName(id), key);
        else this.clearStoredKey(id);
      } catch (err) {
        throw new Error(t().keyringFailed((err as Error).message));
      }
      this.keysLeftInDb.delete(id);
    }
    this.unreadable.delete(id);
    this.setKey(id, key);
  }

  /** Sets (or with an empty / null key, removes) an API backend's key. */
  setApiKey(id: ApiBackend, key: string | null): void {
    this.storeKey(id, (key ?? '').trim());
    this.save(id);
  }

  /** An omitted key can be reused only for the saved endpoint and its exact normalized base URL. */
  endpointCatalogKey(id: string | undefined, baseUrl: string): string | undefined {
    const endpoint = this.endpoints.find((e) => e.id === id && e.baseUrl === baseUrl);
    if (!endpoint) return undefined;
    if (this.unreadable.has(endpoint.id)) throw new HttpError(409, t().endpointCatalogKeyUnreadable);
    return endpoint.apiKey;
  }

  /** Changing only the display name does not change the connection, even for older chat-only servers. */
  isEndpointRename(id: string, update: ModelEndpointUpdate): boolean {
    const current = this.endpoints.find((e) => e.id === id);
    return Boolean(
      current &&
      current.name !== update.name &&
      current.baseUrl === update.baseUrl &&
      update.apiKey === undefined &&
      current.models.length === update.models.length &&
      current.models.every((model, i) => model === update.models[i]),
    );
  }

  endpointRevision(id: string): number {
    return this.endpointRevisions.get(id) ?? 0;
  }

  /**
   * Adds or replaces an endpoint. A saved key belongs to the base URL it was given for. `reported`: what
   * the server reported of its models' limits when this save asked it (`verifyEndpointModels()`);
   * absent, those kept stay (`savedLimits()`).
   */
  putEndpoint(id: string, u: ModelEndpointUpdate, reported?: Record<string, TokenLimits>): void {
    let e = this.endpoints.find((x) => x.id === id);
    // Added again: its models run on it again, once it is saved (in the same write, so that a failed
    // save leaves it deleted, not neither).
    const readded = this.deleted.has(id);
    const added = !e;
    const moved = !!e && e.baseUrl !== u.baseUrl;
    // Checked before anything changes: an output limit that does not fit refuses the whole save.
    const modelLimits = savedLimits(e?.modelLimits ?? {}, u, reported, moved);
    // The keyring and SQLite commit independently. Clear the keyring before publishing a
    // different URL and install its replacement only after the new URL is durable.
    // A new ID may also have a credential left behind by an interrupted add from an earlier version.
    const bindKeyAfterSave = (moved || added) && !!this.keyring;
    const key = (u.apiKey ?? '').trim();
    if (!e && this.endpoints.length >= BACKEND_LIMITS.maxEndpoints)
      throw new HttpError(400, t().tooManyEndpoints(BACKEND_LIMITS.maxEndpoints));
    this.endpointRevisions.set(id, this.endpointRevision(id) + 1);
    // What to put back when the save fails: nothing of the change is kept, in memory or in the
    // keyring (a key left there would come back for this id at the next start, `loadKeys`).
    const before = e
      ? { name: e.name, baseUrl: e.baseUrl, models: [...e.models], apiKey: e.apiKey, modelLimits: e.modelLimits }
      : undefined;
    const flags = { leftInDb: this.keysLeftInDb.has(id), unreadable: this.unreadable.has(id) };
    if (!e) {
      e = { id, name: u.name, baseUrl: u.baseUrl, models: [...u.models], createdAt: Date.now(), modelLimits };
      this.endpoints.push(e);
    } else {
      Object.assign(e, { name: u.name, baseUrl: u.baseUrl, models: [...u.models], modelLimits });
    }
    const endpoint = e;
    let keyStored = false;
    const undo = () => {
      if (added) this.endpoints.splice(this.endpoints.indexOf(endpoint), 1);
      else {
        Object.assign(endpoint, {
          name: before!.name,
          baseUrl: before!.baseUrl,
          models: before!.models,
          modelLimits: before!.modelLimits,
        });
        if (before!.apiKey) endpoint.apiKey = before!.apiKey;
        else delete endpoint.apiKey;
      }
      if (keyStored && this.keyring) {
        const name = backendKeyName(id);
        let putBack = true;
        try {
          // The key there was comes back to the keyring (one kept in the database is still there); else none.
          if (before?.apiKey && !flags.leftInDb) this.keyring.set(name, before.apiKey);
          else this.clearStoredKey(id);
        } catch (err) {
          putBack = false;
          console.warn(`[backends] could not put back the ${id} API key in the credential store: ${(err as Error).message}`);
        }
        // One that could not be read at startup was replaced, so it cannot come back: there is none now,
        // or (when the new one could not be taken out) the keyring holds the key of the change not saved.
        if (flags.unreadable) {
          console.warn(
            putBack
              ? `[backends] the ${id} API key the credential store could not give is gone: set it again`
              : `[backends] the ${id} API key the credential store could not give was replaced, and the credential store still holds the key of the change that was not saved: set the key again`,
          );
        }
      }
      if (flags.leftInDb) this.keysLeftInDb.add(id);
      else this.keysLeftInDb.delete(id);
      if (flags.unreadable && !keyStored) this.unreadable.add(id);
      else this.unreadable.delete(id);
    };
    const persist = () => {
      try {
        transaction(this.db, () => {
          this.save(id);
          if (readded) this.db.prepare('DELETE FROM deleted_endpoints WHERE id = ?').run(id);
        });
      } catch (err) {
        // Not saved: the change is not kept in memory either, so runs do not use it.
        undo();
        throw err;
      }
      if (readded) this.deleted.delete(id);
    };
    if (u.apiKey !== undefined || moved || bindKeyAfterSave) {
      try {
        this.storeKey(id, bindKeyAfterSave ? '' : key);
        keyStored = true;
      } catch (err) {
        // A failed key change must never pair the previous key with the new URL.
        if (bindKeyAfterSave) undo();
        else persist(); // the endpoint itself is saved; only its key was refused
        throw err;
      }
    }
    persist();
    if (bindKeyAfterSave && key) {
      try {
        this.storeKey(id, key);
      } catch (err) {
        // The Settings form can retry a failed creation with the same ID and draft.
        // Remove this request's new row before clearing any partially written key.
        if (added && u.verifyModels) {
          transaction(this.db, () => {
            this.db.prepare('DELETE FROM model_backends WHERE id = ?').run(id);
            if (readded) this.db.prepare('INSERT INTO deleted_endpoints (id, deleted_at) VALUES (?, ?)').run(id, Date.now());
          });
          if (readded) this.deleted.add(id);
          undo();
        }
        throw err;
      }
    }
  }

  /**
   * Forgets that an endpoint of this id was deleted: a model `<id>/…` goes to its CLI as it is again
   * (a model of the user's own Codex config that starts with the same name, say).
   */
  forgetDeletedEndpoint(id: string): void {
    if (!this.deleted.has(id)) throw new HttpError(404, t().deletedEndpointNotFound(id));
    this.db.prepare('DELETE FROM deleted_endpoints WHERE id = ?').run(id);
    this.deleted.delete(id);
    this.endpointRevisions.set(id, this.endpointRevision(id) + 1);
  }

  deleteEndpoint(id: string): void {
    const at = this.endpoints.findIndex((x) => x.id === id);
    if (at < 0) throw new HttpError(404, t().endpointNotFound(id));
    this.endpointRevisions.set(id, this.endpointRevision(id) + 1);
    // Its key goes first: one left behind would come back for a later endpoint of the same id.
    if (this.keyring) {
      try {
        this.clearStoredKey(id);
      } catch (err) {
        throw new Error(t().keyringFailed((err as Error).message));
      }
    }
    this.endpoints.splice(at, 1);
    this.keysLeftInDb.delete(id);
    this.unreadable.delete(id);
    // Remembered, so that a member still naming one of its models fails instead of reaching its CLI's
    // own service with that id (`endpointRunModel`).
    this.deleted.add(id);
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM model_backends WHERE id = ?').run(id);
      this.db
        .prepare(
          'INSERT INTO deleted_endpoints (id, deleted_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at',
        )
        .run(id, Date.now());
    });
  }

  /** What the UI sees: keys masked. */
  view(): ModelBackendsView {
    const flags = (id: string) => (this.unreadable.has(id) ? { keyUnreadable: true } : {});
    return {
      apis: API_BACKENDS.map((id) => ({ id, keyMasked: maskSecret(this.apis[id] ?? ''), keyStorage: this.storage(id), ...flags(id) })),
      endpoints: this.endpoints.map((e) => {
        const limits = limitsOf(e.modelLimits, e.models);
        return {
          id: e.id,
          name: e.name,
          baseUrl: e.baseUrl,
          models: [...e.models],
          keyMasked: maskSecret(e.apiKey ?? ''),
          keyStorage: this.storage(e.id),
          ...flags(e.id),
          ...(Object.keys(limits).length ? { limits } : {}),
        };
      }),
      deletedEndpoints: [...this.deleted].sort(),
    };
  }

  /** The backends an open agent can use now: the API backends with a key, and every endpoint. */
  configured(): string[] {
    return [...API_BACKENDS.filter((id) => this.apis[id]), ...this.endpoints.map((e) => e.id)];
  }

  /** The backends with their keys, for one run (a copy: later changes do not reach a run under way). */
  forRun(): RunBackends {
    return {
      apis: { ...this.apis },
      endpoints: this.endpoints.map(({ createdAt: _, modelLimits, ...e }) => {
        const limits = runLimitsOf(modelLimits, e.models);
        return { ...e, models: [...e.models], ...(Object.keys(limits).length ? { limits } : {}) };
      }),
      ...(this.deleted.size ? { deletedEndpoints: [...this.deleted] } : {}),
    };
  }
}

/** Each API backend's key under the variable the CLIs read it from (`OPENAI_API_KEY`…), for those that have one. */
export function backendEnv(b: RunBackends): Record<string, string> {
  const env: Record<string, string> = {};
  for (const id of API_BACKENDS) {
    const key = b.apis[id];
    if (key) env[API_BACKEND_ENV[id]] = key;
  }
  return env;
}

/** A URL's `host` or `host:port` (its port only when it has one other than the scheme's), or undefined. */
export function urlHost(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname || undefined;
  } catch {
    return undefined;
  }
}

/** A configured backend's name for people: OpenAI, Anthropic, xAI, or the endpoint's name. */
export function backendLabel(b: RunBackends | ModelBackendsView, id: string): string {
  if (isApiBackend(id)) return API_BACKEND_LABEL[id];
  return b.endpoints.find((e) => e.id === id)?.name || id;
}

/**
 * The variable a run of Claude Code, Codex or Grok on an endpoint gets the endpoint's key in, when it
 * has one (Codex's `env_key`, Grok's): never a config file. Claude Code takes it as
 * `ANTHROPIC_AUTH_TOKEN` instead.
 */
export const ENDPOINT_KEY_ENV = 'HARNESS_RELAY_ENDPOINT_API_KEY';

/** A run of Claude Code, Codex or Grok on one of the user's own endpoints. */
export interface EndpointModel {
  /** The member's model id: `<endpoint id>/<model>`. */
  id: string;
  /** The model's own name, as the endpoint serves it. */
  model: string;
  /** The endpoint, with its key when it has one. */
  endpoint: RunEndpoint;
}

/**
 * Whether a model of Claude Code, Codex or Grok is on one of the user's own endpoints: an id
 * `<endpoint id>/<model>` whose endpoint is set up in Settings (`RunOptions.backends`). Undefined for
 * any other model: the CLI's own, or an id of its own that holds a `/` (a provider of the user's Codex
 * config, say), which goes to the CLI as it is.
 */
export function endpointModel(backends: RunBackends | undefined, model: string | undefined): EndpointModel | undefined {
  const parsed = model ? parseBackendModel(model) : undefined;
  const endpoint = parsed && backends?.endpoints.find((e) => e.id === parsed.backend);
  if (!parsed || !endpoint) return undefined;
  return { id: model!.trim(), model: parsed.model, endpoint: { ...endpoint, models: [...endpoint.models] } };
}

/**
 * `endpointModel()` for a run of Claude Code, Codex or Grok (`cli`, its name), which fails with an
 * AgentRunError the user can act on when the model is on an endpoint deleted in Settings
 * (`RunBackends.deletedEndpoints`): its id would otherwise go to the CLI's own service, and the prompt
 * with it, though the user chose an endpoint of their own for it.
 */
export function endpointRunModel(backends: RunBackends | undefined, model: string | undefined, cli: string): EndpointModel | undefined {
  const run = endpointModel(backends, model);
  if (run) return run;
  const parsed = model ? parseBackendModel(model) : undefined;
  if (parsed && backends?.deletedEndpoints?.includes(parsed.backend)) {
    throw new AgentRunError(t().endpointDeleted(cli, parsed.backend, model!.trim()));
  }
  return undefined;
}

/** A run's environment with its endpoint's key in `ENDPOINT_KEY_ENV`, or without that variable when the endpoint has none. */
export function endpointKeyEnv(env: NodeJS.ProcessEnv, run: EndpointModel): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  if (run.endpoint.apiKey) out[ENDPOINT_KEY_ENV] = run.endpoint.apiKey;
  else delete out[ENDPOINT_KEY_ENV];
  return out;
}

/** What one open-agent run uses: its model's backend, with what the adapter needs to point the CLI at it. */
export interface BackendRun {
  /** The model id as the agent was given it: `<backend>/<model>`. */
  id: string;
  /** One of API_BACKENDS, or the endpoint's id. */
  backend: string;
  kind: ApiBackend | 'endpoint';
  /** The model's own name, without the backend. */
  model: string;
  /**
   * The key of the run's own API backend under its usual variable (`OPENAI_API_KEY`,
   * `ANTHROPIC_API_KEY` or `XAI_API_KEY`), and no other: the agent's commands inherit this environment.
   * Every configured API backend's key only for an adapter that asks for them all
   * (`OpenAgentProcess.allBackendKeys`). An endpoint's key is in `endpoint.apiKey`: the adapter puts it
   * under whatever variable its CLI reads (never in a config file).
   */
  env: Record<string, string>;
  /** The endpoint, when the model is on one: its base URL and key. */
  endpoint?: RunEndpoint;
  /** Optional loopback proxy base URL overriding the canonical API host for an API backend. */
  apiBaseUrl?: string;
  /** The hosts this run must reach ("host" or "host:port"): its model's backend. */
  hosts: string[];
  /**
   * Every configured backend, for a CLI whose config lists them all: the endpoints' names and
   * addresses, with keys only for what `env` holds (the run's own backend, or all with `allBackendKeys`).
   */
  backends: RunBackends;
}

/**
 * The backend and model of one open-agent run, from its model id (`RunOptions.model`) and the backends
 * set up in Settings (`RunOptions.backends`). `fallback`: the model to use when none is given (an
 * adapter may know its CLI's default for a configured backend). Throws an AgentRunError the user can
 * act on when there is no model, it is not `<backend>/<model>`, or its backend is not set up.
 */
export function backendRun(
  backends: RunBackends | undefined,
  model: string | undefined,
  cli: string,
  fallback?: string,
  allKeys = false,
): BackendRun {
  const b: RunBackends = backends ?? { apis: {}, endpoints: [] };
  const id = (model?.trim() || fallback?.trim()) ?? '';
  if (!id) throw new AgentRunError(t().openNoModel(cli));
  const parsed = parseBackendModel(id);
  if (!parsed) throw new AgentRunError(t().openBadModel(cli, id));
  /** The backends with the keys this run may hold: its own, or (`allKeys`) every one. */
  const own = (backend: string): RunBackends => ({
    apis: allKeys ? { ...b.apis } : isApiBackend(backend) && b.apis[backend] ? { [backend]: b.apis[backend] } : {},
    endpoints: b.endpoints.map(({ apiKey, ...e }) => ({
      ...e,
      models: [...e.models],
      ...(apiKey && (allKeys || e.id === backend) ? { apiKey } : {}),
    })),
  });
  if (isApiBackend(parsed.backend)) {
    if (!b.apis[parsed.backend]) throw new AgentRunError(t().openBackendMissing(cli, API_BACKEND_LABEL[parsed.backend], id));
    const keys = own(parsed.backend);
    const apiBaseUrl = b.apiBaseUrls?.[parsed.backend]?.trim() || undefined;
    const host = apiBaseUrl ? urlHost(apiBaseUrl) : API_BACKEND_HOST[parsed.backend];
    return {
      id,
      backend: parsed.backend,
      kind: parsed.backend,
      model: parsed.model,
      env: backendEnv(keys),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      hosts: host ? [host] : [],
      backends: keys,
    };
  }
  const endpoint = b.endpoints.find((e) => e.id === parsed.backend);
  if (!endpoint) throw new AgentRunError(t().openEndpointMissing(cli, parsed.backend, id));
  const host = urlHost(endpoint.baseUrl);
  const keys = own(endpoint.id);
  return {
    id,
    backend: endpoint.id,
    kind: 'endpoint',
    model: parsed.model,
    env: backendEnv(keys),
    endpoint: { ...endpoint, models: [...endpoint.models] },
    hosts: host ? [host] : [],
    backends: keys,
  };
}

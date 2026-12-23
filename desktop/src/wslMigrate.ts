/**
 * Native Windows → WSL2 data and secrets migration for the desktop app (pure Node, no Electron
 * or `src/server/*` imports, so Vitest tests it directly and Electron's `main.cjs` never drags in
 * server modules like `src/server/db.ts`).
 *
 * Guarantees:
 * - Source data (`%APPDATA%\Harness Relay\data`) is read-only and never mutated or deleted.
 * - Never runs when WSL2 already has a `relay.db` (`migrationGate` + atomic check in `MIGRATE_DATA_SCRIPT`).
 * - Windows paths in SQLite (`conversations`, `conversation_groups`, `memories`, `suggestions`,
 *   `conversation_agents.tools`, `preset_agents.tools`, `app_settings`) are converted via `wslPathOf()`
 *   to `/mnt/<drive>/...` without bumping `conversation_groups.task_updated_at`.
 * - Secrets in Windows Credential Manager (and any already-encrypted `secrets` rows) are sealed
 *   into the staged `relay.db` under a freshly generated 32-byte `secrets.key` (AES-256-GCM, matching
 *   `src/server/secrets.ts`), never written in plaintext to disk, logs, env vars, or command arguments.
 * - OS-specific Windows binaries, CLI homes, sessions, and git worktrees are excluded or reset so
 *   WSL2 starts cleanly without broken Windows paths.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { API_BACKENDS, OAUTH_PROVIDERS, PROVIDERS } from '../../src/shared/types';
import {
  MIGRATE_DATA_SCRIPT,
  migrationGate,
  WSL_DATA_DIR,
  WSL_DISTRO,
  WSL_USER,
  wslPathOf,
  wslText,
  type MigrationGateOutcome,
  type WslHost,
} from './wsl';

/** Portable OS-independent subdirectories inside `data/` copied alongside `relay.db`. */
export const PORTABLE_DATA_DIRS = ['drafts', 'project-inputs'] as const;

/** Fixed `app_settings` keys that hold Windows-only CLI paths and must be cleared for WSL2. */
const WINDOWS_ONLY_SETTINGS = ['agent_home', 'open_agent_roots', 'account_folders'] as const;

/** Default OS credential store service name (`KEYRING_SERVICE` in `src/server/secrets.ts`). */
export const DEFAULT_KEYRING_SERVICE = 'harness-relay';
/** Encrypted DB key filename (`SECRETS_KEY_NAME` in `src/server/secrets.ts`). */
const SECRETS_KEY_NAME = 'secrets.key';
/** Decision-model secret slot name in `src/server/settings.ts`. */
const DECISION_KEY_SLOT = 'labs:decision:apiKey';
/** Slack posting secret slot name in `src/server/connectors/slack.ts`. */
const SLACK_SECRET_SLOT = 'slack.posting';
/** Publish secret slot names in `src/server/publish/store.ts`. */
const RENDER_SECRET = 'publish.render';
const NEON_SECRET = 'publish.neon';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SEALED_PREFIX = 'v1:';
const API_BACKEND_SET = new Set<string>(API_BACKENDS);

/** Minimal read-only credential store interface for migration (avoids importing `src/server/secrets.ts`). */
export interface KeyringReader {
  get(name: string): string | null;
}

/** Matches `backendKeyName()` in `src/server/backends.ts`. */
function backendKeyName(id: string): string {
  return API_BACKEND_SET.has(id) ? `backend-${id}-api-key` : `endpoint-${id}-api-key`;
}

/** Matches `secretEntry()` in `src/server/handoffs.ts`. */
function handoffSecretEntry(folder: string, name: string): string {
  return `handoffs.${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.${name}`;
}

/** Matches `parseSecretsKey()` in `src/server/secrets.ts`. */
function parseSecretsKey(text: string): Buffer | undefined {
  const s = text.trim();
  if (/^[A-Za-z0-9+/]{43}=$/.test(s)) return Buffer.from(s, 'base64');
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  return undefined;
}

const secretAad = (name: string) => Buffer.from(`harness-relay secret ${name}`, 'utf8');

/** Matches `sealSecret()` in `src/server/secrets.ts`. */
function sealSecret(key: Buffer, name: string, value: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(secretAad(name));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return SEALED_PREFIX + Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
}

/** Matches `openSealed()` in `src/server/secrets.ts`. */
function openSealed(key: Buffer, name: string, sealed: string): string {
  const raw = sealed.startsWith(SEALED_PREFIX) ? Buffer.from(sealed.slice(SEALED_PREFIX.length), 'base64') : undefined;
  if (!raw || raw.length < IV_BYTES + TAG_BYTES) throw new Error(`the secret ${name} is not one Harness Relay encrypted`);
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(secretAad(name));
  decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString('utf8');
}

export interface NativeDataInspection {
  hasNativeData: boolean;
  /** Active git worktrees recorded in native `relay.db` (warned before copying, since worktrees are not copied). */
  nativeWorktrees: number;
}

/** Checks whether `nativeDataDir` contains a `relay.db` and counts active worktree records without modifying it. */
export function inspectNativeData(nativeDataDir: string): NativeDataInspection {
  const dbPath = join(nativeDataDir, 'relay.db');
  if (!existsSync(dbPath)) return { hasNativeData: false, nativeWorktrees: 0 };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    if (!hasTable(db, 'agent_worktrees')) return { hasNativeData: true, nativeWorktrees: 0 };
    const row = db.prepare('SELECT COUNT(*) AS count FROM agent_worktrees').get() as { count?: number } | undefined;
    return { hasNativeData: true, nativeWorktrees: Number(row?.count ?? 0) };
  } catch {
    // Database exists even if read-only inspection failed (e.g. lock or older schema): still report it present.
    return { hasNativeData: true, nativeWorktrees: 0 };
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore close errors */
    }
  }
}

/** Converts a Windows path to a WSL2 path when reachable, leaving already-POSIX or unreachable paths intact. */
export function mapWindowsPathToWsl(path: string, distro = WSL_DISTRO): { value: string; changed: boolean; unreachable: boolean } {
  const trimmed = path.trim();
  if (!trimmed) return { value: path, changed: false, unreachable: false };
  if (trimmed.startsWith('/')) return { value: trimmed, changed: false, unreachable: false };
  const mapped = wslPathOf(trimmed, distro);
  if (mapped) return { value: mapped, changed: mapped !== path, unreachable: false };
  // Looks like a Windows drive or UNC path that WSL cannot reach (e.g. \\server\share or another distro).
  const looksWindows = /^[A-Za-z]:|^\\\\/.test(trimmed);
  return { value: path, changed: false, unreachable: looksWindows };
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  if (!hasTable(db, table)) return false;
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[];
  return rows.some((r) => r.name === column);
}

interface HandoffsSavedShape {
  folders?: Record<string, { secrets?: Record<string, unknown>; commands?: unknown[] }>;
  pins?: Record<string, { manifest?: unknown; root?: string; commit?: string }>;
}

interface ToolLibraryShape {
  mcpServers?: { id?: string }[];
  obsidianVaults?: { path?: string; [k: string]: unknown }[];
  skills?: { path?: string; [k: string]: unknown }[];
  browser?: string;
  [k: string]: unknown;
}

/** Secret slot migration pair: read from `sourceName`, write to `targetName`. */
interface SecretSlotMapping {
  sourceName: string;
  targetName: string;
}

/** Collects every secret slot referenced by `db`, plus re-keyed handoffs slots from `handoffRenames`. */
export function collectSecretSlots(db: DatabaseSync, handoffRenames: readonly SecretSlotMapping[]): SecretSlotMapping[] {
  const seen = new Set<string>();
  const out: SecretSlotMapping[] = [];
  const add = (sourceName: string, targetName = sourceName) => {
    const key = `${sourceName}\0${targetName}`;
    if (!sourceName || !targetName || seen.has(key)) return;
    seen.add(key);
    out.push({ sourceName, targetName });
  };

  // 1. Provider default & extra account API keys + Labs decision model key
  for (const p of PROVIDERS) add(`${p}-api-key`);
  if (hasTable(db, 'provider_accounts')) {
    const accounts = db.prepare('SELECT provider, id FROM provider_accounts').all() as { provider: string; id: string }[];
    for (const a of accounts) add(`${a.provider}-api-key-${a.id}`);
  }
  add(DECISION_KEY_SLOT);

  // 2. Model backends (built-in API backends + custom endpoints)
  for (const id of API_BACKENDS) add(backendKeyName(id));
  if (hasTable(db, 'model_backends')) {
    const rows = db.prepare('SELECT id FROM model_backends').all() as { id: string }[];
    for (const r of rows) add(backendKeyName(r.id));
  }

  // 3. Tool library MCP servers (env/header secrets + OAuth sign-in secrets)
  if (hasTable(db, 'app_settings')) {
    const getSetting = (k: string): unknown => {
      const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(k) as { value?: string } | undefined;
      if (!row?.value) return undefined;
      try {
        return JSON.parse(row.value);
      } catch {
        return undefined;
      }
    };

    const toolLib = getSetting('tool_library') as ToolLibraryShape | undefined;
    for (const s of toolLib?.mcpServers ?? []) {
      if (typeof s?.id === 'string' && s.id) {
        add(`mcp-${s.id}`);
        add(`mcp-oauth.${s.id}`);
      }
    }

    // 4. OAuth accounts & client secrets
    const oauth = getSetting('oauth') as { accounts?: { id?: string }[]; clients?: Record<string, unknown> } | undefined;
    for (const a of oauth?.accounts ?? []) {
      if (typeof a?.id === 'string' && a.id) add(`oauth-${a.id}`);
    }
    for (const p of OAUTH_PROVIDERS) add(`oauth-client-${p}`);
    for (const p of Object.keys(oauth?.clients ?? {})) add(`oauth-client-${p}`);

    // 5. Connector accounts (mail + calendar)
    const connectors = getSetting('connectors') as { mail?: { id?: string }[]; calendar?: { id?: string }[] } | undefined;
    for (const m of connectors?.mail ?? []) {
      if (typeof m?.id === 'string' && m.id) add(`mail-${m.id}`);
    }
    for (const c of connectors?.calendar ?? []) {
      if (typeof c?.id === 'string' && c.id) add(`calendar-${c.id}`);
    }
  }

  // 6. Slack posting + Publish credentials
  add(SLACK_SECRET_SLOT);
  add(RENDER_SECRET);
  add(NEON_SECRET);

  // 7. Handoffs folder secrets (re-keyed to converted WSL folder paths)
  for (const pair of handoffRenames) add(pair.sourceName, pair.targetName);

  return out;
}

/** Recursively copies regular files and directories from `src` to `dest`, skipping symlinks and special files. */
function copyRegularTree(src: string, dest: string): void {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) return;
  if (stat.isFile()) {
    copyFileSync(src, dest);
    return;
  }
  if (!stat.isDirectory()) return;
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    copyRegularTree(join(src, name), join(dest, name));
  }
}

export interface StagedMigrationSummary {
  migratedSecrets: number;
  rewrittenPaths: number;
  unreachablePaths: number;
  copiedDirs: string[];
}

/**
 * Stages a WSL2-ready copy of `nativeDataDir` inside `stagingDir` without ever modifying `nativeDataDir`:
 * - Copies & checkpoints `relay.db`
 * - Converts Windows paths to `/mnt/...` (preserving `conversation_groups.task_updated_at`)
 * - Clears Windows-only binary paths, sessions, and git worktree records
 * - Encrypts all migrated secrets (from `sourceKeyring` and/or `sourceKeyFile`) into `secrets`
 *   using a newly generated 32-byte `secrets.key` in `stagingDir`
 * - Copies allowlisted portable subdirectories (`drafts`, `project-inputs`)
 */
export function stageNativeMigration(o: {
  nativeDataDir: string;
  stagingDir: string;
  sourceKeyring?: KeyringReader;
  sourceKeyFile?: string;
  distro?: string;
}): StagedMigrationSummary {
  const distro = o.distro ?? WSL_DISTRO;
  const sourceDb = join(o.nativeDataDir, 'relay.db');
  if (!existsSync(sourceDb)) throw new Error(`Native database not found at ${sourceDb}`);

  mkdirSync(o.stagingDir, { recursive: true, mode: 0o700 });
  const stagedDb = join(o.stagingDir, 'relay.db');
  copyFileSync(sourceDb, stagedDb);
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${sourceDb}${suffix}`;
    if (existsSync(sidecar)) copyFileSync(sidecar, `${stagedDb}${suffix}`);
  }

  // Read optional existing source secrets.key (honouring RELAY_SECRETS_KEY_FILE when supplied).
  let sourceKey: Buffer | undefined;
  const sourceKeyPath = o.sourceKeyFile?.trim() || join(o.nativeDataDir, SECRETS_KEY_NAME);
  if (existsSync(sourceKeyPath)) {
    try {
      sourceKey = parseSecretsKey(readFileSync(sourceKeyPath, 'utf8'));
    } catch {
      sourceKey = undefined;
    }
  }

  let rewrittenPaths = 0;
  let unreachablePaths = 0;
  let migratedSecrets = 0;

  const mapPath = (p: string): string => {
    const res = mapWindowsPathToWsl(p, distro);
    if (res.changed) rewrittenPaths++;
    if (res.unreachable) unreachablePaths++;
    return res.value;
  };

  const db = new DatabaseSync(stagedDb);
  try {
    // Fold any WAL frames into the main DB file before transforming.
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec('PRAGMA journal_mode = DELETE');
    } catch {
      /* continue with current journal mode */
    }

    // Snapshot any existing encrypted rows in `secrets` table BEFORE replacing them under the new key.
    const existingEncrypted = new Map<string, string>();
    if (hasTable(db, 'secrets') && sourceKey) {
      const rows = db.prepare('SELECT name, value FROM secrets').all() as { name: string; value: string }[];
      for (const r of rows) {
        try {
          existingEncrypted.set(r.name, openSealed(sourceKey, r.name, r.value));
        } catch {
          /* unreadable row under old key: skip rather than aborting entire migration */
        }
      }
    }

    const handoffRenames: SecretSlotMapping[] = [];
    const handoffOldNames = new Set<string>();

    db.exec('BEGIN IMMEDIATE');
    try {
      // Snapshot project activity timestamps so path-rewrite UPDATE triggers do not scramble recency.
      const savedTaskUpdatedAt: { id: string; task_updated_at: number }[] = hasColumn(db, 'conversation_groups', 'task_updated_at')
        ? (db.prepare('SELECT id, task_updated_at FROM conversation_groups WHERE task_updated_at IS NOT NULL').all() as {
            id: string;
            task_updated_at: number;
          }[])
        : [];

      // 1. Rewrite `conversations.cwd` and `conversations.extra_cwds`
      if (hasTable(db, 'conversations')) {
        const hasExtra = hasColumn(db, 'conversations', 'extra_cwds');
        const rows = db.prepare(`SELECT id, cwd${hasExtra ? ', extra_cwds' : ''} FROM conversations`).all() as {
          id: string;
          cwd: string;
          extra_cwds?: string | null;
        }[];
        const updateCwd = db.prepare('UPDATE conversations SET cwd = ? WHERE id = ?');
        const updateExtra = hasExtra ? db.prepare('UPDATE conversations SET extra_cwds = ? WHERE id = ?') : undefined;
        for (const r of rows) {
          const nextCwd = mapPath(r.cwd);
          if (nextCwd !== r.cwd) updateCwd.run(nextCwd, r.id);
          if (updateExtra && r.extra_cwds) {
            try {
              const parsed = JSON.parse(r.extra_cwds);
              if (Array.isArray(parsed)) {
                const next = parsed.map((item) => (typeof item === 'string' ? mapPath(item) : item));
                updateExtra.run(JSON.stringify(next), r.id);
              }
            } catch {
              /* keep malformed JSON unchanged */
            }
          }
        }
      }

      // 2. Rewrite `conversation_groups.task_root`
      if (hasColumn(db, 'conversation_groups', 'task_root')) {
        const rows = db.prepare('SELECT id, task_root FROM conversation_groups WHERE task_root IS NOT NULL').all() as {
          id: string;
          task_root: string;
        }[];
        const update = db.prepare('UPDATE conversation_groups SET task_root = ? WHERE id = ?');
        for (const r of rows) {
          const next = mapPath(r.task_root);
          if (next !== r.task_root) update.run(next, r.id);
        }
      }

      // 3. Rewrite `memories.cwd` and `suggestions.cwd`
      for (const table of ['memories', 'suggestions'] as const) {
        if (hasColumn(db, table, 'cwd')) {
          const rows = db.prepare(`SELECT id, cwd FROM ${table} WHERE cwd IS NOT NULL`).all() as { id: string; cwd: string }[];
          const update = db.prepare(`UPDATE ${table} SET cwd = ? WHERE id = ?`);
          for (const r of rows) {
            const next = mapPath(r.cwd);
            if (next !== r.cwd) update.run(next, r.id);
          }
        }
      }

      // 4. Rewrite `skill:<windowsPath>` references in `conversation_agents.tools` and `preset_agents.tools`
      for (const [table, keyCol] of [
        ['conversation_agents', 'conversation_id'],
        ['preset_agents', 'preset_id'],
      ] as const) {
        if (hasColumn(db, table, 'tools') && hasColumn(db, table, 'agent_id')) {
          const rows = db.prepare(`SELECT ${keyCol} AS parent_id, agent_id, tools FROM ${table} WHERE tools IS NOT NULL`).all() as {
            parent_id: string;
            agent_id: string;
            tools: string;
          }[];
          const update = db.prepare(`UPDATE ${table} SET tools = ? WHERE ${keyCol} = ? AND agent_id = ?`);
          for (const r of rows) {
            try {
              const parsed = JSON.parse(r.tools);
              if (Array.isArray(parsed)) {
                let changed = false;
                const next = parsed.map((item) => {
                  if (typeof item === 'string' && item.startsWith('skill:')) {
                    const mapped = mapPath(item.slice('skill:'.length));
                    const nextKey = `skill:${mapped}`;
                    if (nextKey !== item) changed = true;
                    return nextKey;
                  }
                  return item;
                });
                if (changed) update.run(JSON.stringify(next), r.parent_id, r.agent_id);
              }
            } catch {
              /* keep malformed JSON unchanged */
            }
          }
        }
      }

      // 5. Rewrite `app_settings` path entries & clear Windows-only keys
      if (hasTable(db, 'app_settings')) {
        const getVal = (key: string) =>
          (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value?: string } | undefined)?.value;
        const setVal = db.prepare(
          'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        );
        const delVal = db.prepare('DELETE FROM app_settings WHERE key = ?');

        const defaultCwd = getVal('default_cwd');
        if (defaultCwd) {
          const next = mapPath(defaultCwd);
          if (next !== defaultCwd) setVal.run('default_cwd', next);
        }

        const extraCwds = getVal('default_extra_cwds');
        if (extraCwds) {
          try {
            const parsed = JSON.parse(extraCwds);
            if (Array.isArray(parsed)) {
              const next = parsed.map((item) => (typeof item === 'string' ? mapPath(item) : item));
              setVal.run('default_extra_cwds', JSON.stringify(next));
            }
          } catch {
            /* keep malformed JSON unchanged */
          }
        }

        const toolLibRaw = getVal('tool_library');
        if (toolLibRaw) {
          try {
            const parsed = JSON.parse(toolLibRaw) as ToolLibraryShape;
            let changed = false;
            const next: ToolLibraryShape = { ...parsed };
            if (Array.isArray(parsed.obsidianVaults)) {
              next.obsidianVaults = parsed.obsidianVaults.map((v) => {
                if (typeof v?.path === 'string') {
                  const mapped = mapPath(v.path);
                  if (mapped !== v.path) changed = true;
                  return { ...v, path: mapped };
                }
                return v;
              });
            }
            if (Array.isArray(parsed.skills)) {
              next.skills = parsed.skills.map((s) => {
                if (typeof s?.path === 'string') {
                  const mapped = mapPath(s.path);
                  if (mapped !== s.path) changed = true;
                  return { ...s, path: mapped };
                }
                return s;
              });
            }
            if ('browser' in next && next.browser !== undefined) {
              delete next.browser;
              changed = true;
            }
            if (changed) setVal.run('tool_library', JSON.stringify(next));
          } catch {
            /* keep malformed JSON unchanged */
          }
        }

        const voiceRaw = getVal('voice');
        if (voiceRaw) {
          try {
            const parsed = JSON.parse(voiceRaw) as { bin?: string; [k: string]: unknown };
            if ('bin' in parsed && parsed.bin !== undefined) {
              const next = { ...parsed };
              delete next.bin;
              setVal.run('voice', JSON.stringify(next));
            }
          } catch {
            /* keep malformed JSON unchanged */
          }
        }

        const handoffsRaw = getVal('handoffs');
        if (handoffsRaw) {
          try {
            const parsed = JSON.parse(handoffsRaw) as HandoffsSavedShape;
            const nextFolders: NonNullable<HandoffsSavedShape['folders']> = {};
            for (const [oldFolder, saved] of Object.entries(parsed.folders ?? {})) {
              const newFolder = mapPath(oldFolder);
              nextFolders[newFolder] = saved;
              for (const secretName of Object.keys(saved?.secrets ?? {})) {
                const oldEntry = handoffSecretEntry(oldFolder, secretName);
                const newEntry = handoffSecretEntry(newFolder, secretName);
                handoffRenames.push({ sourceName: oldEntry, targetName: newEntry });
                handoffOldNames.add(oldEntry);
              }
            }
            const nextPins: NonNullable<HandoffsSavedShape['pins']> = {};
            for (const [id, pin] of Object.entries(parsed.pins ?? {})) {
              nextPins[id] = pin?.root ? { ...pin, root: mapPath(pin.root) } : pin;
            }
            setVal.run('handoffs', JSON.stringify({ ...parsed, folders: nextFolders, pins: nextPins }));
          } catch {
            /* keep malformed JSON unchanged */
          }
        }

        const publishRaw = getVal('publish');
        if (publishRaw) {
          try {
            const parsed = JSON.parse(publishRaw) as { apps?: { folder?: string }[] };
            if (Array.isArray(parsed.apps)) {
              const nextApps = parsed.apps.map((a) => (typeof a?.folder === 'string' ? { ...a, folder: mapPath(a.folder) } : a));
              setVal.run('publish', JSON.stringify({ ...parsed, apps: nextApps }));
            }
          } catch {
            /* keep malformed JSON unchanged */
          }
        }

        for (const key of WINDOWS_ONLY_SETTINGS) delVal.run(key);
      }

      // 6. Clear Windows-specific CLI binary paths, sessions, and git worktree rows
      if (hasColumn(db, 'provider_settings', 'bin')) {
        db.exec("UPDATE provider_settings SET bin = ''");
      }
      if (hasTable(db, 'agent_sessions')) {
        db.exec('DELETE FROM agent_sessions');
      }
      if (hasTable(db, 'agent_seen')) {
        db.exec('DELETE FROM agent_seen');
      }
      if (hasTable(db, 'cli_sessions')) {
        db.exec('DELETE FROM cli_sessions');
      }
      if (hasTable(db, 'cli_session_grants')) {
        db.exec('DELETE FROM cli_session_grants');
      }
      if (hasTable(db, 'agent_worktrees')) {
        db.exec('DELETE FROM agent_worktrees');
      }
      if (hasColumn(db, 'side_follow_up_threads', 'session_id')) {
        db.exec('UPDATE side_follow_up_threads SET session_id = NULL');
      }

      // Restore original project recency timestamps after trigger-firing path UPDATEs.
      if (savedTaskUpdatedAt.length > 0) {
        const restoreTs = db.prepare('UPDATE conversation_groups SET task_updated_at = ? WHERE id = ?');
        for (const row of savedTaskUpdatedAt) restoreTs.run(row.task_updated_at, row.id);
      }

      // 7. Migrate all secrets into `secrets` table encrypted under a fresh 32-byte `secrets.key`
      db.exec('CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
      db.exec('DELETE FROM secrets');

      const targetKey = randomBytes(KEY_BYTES);
      const targetKeyPath = join(o.stagingDir, SECRETS_KEY_NAME);
      const upsertSecret = db.prepare(
        'INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
      );

      const slots = collectSecretSlots(db, handoffRenames);
      const writtenTargets = new Set<string>();

      const readSourceSecret = (name: string): string | null => {
        // Prefer OS credential store (Windows Credential Manager) over legacy encrypted rows.
        if (o.sourceKeyring) {
          try {
            const v = o.sourceKeyring.get(name);
            if (v !== null && v !== '') return v;
          } catch {
            /* fall back to existing encrypted row if any */
          }
        }
        return existingEncrypted.get(name) ?? null;
      };

      for (const { sourceName, targetName } of slots) {
        const value = readSourceSecret(sourceName);
        if (value !== null && value !== '') {
          upsertSecret.run(targetName, sealSecret(targetKey, targetName, value));
          writtenTargets.add(targetName);
          migratedSecrets++;
        }
      }

      // Preserve any other encrypted rows from source DB not already covered by explicit slots
      // (skip old un-rekeyed handoffs entries since they were mapped to newFolder above).
      for (const [name, value] of existingEncrypted.entries()) {
        if (handoffOldNames.has(name) || writtenTargets.has(name)) continue;
        if (value !== '') {
          upsertSecret.run(name, sealSecret(targetKey, name, value));
          writtenTargets.add(name);
          migratedSecrets++;
        }
      }

      if (migratedSecrets > 0) {
        writeFileSync(targetKeyPath, `${targetKey.toString('base64')}\n`, { mode: 0o600 });
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }

  // Clean up any leftover SQLite sidecars in staging after checkpointing.
  for (const suffix of ['-wal', '-shm']) {
    rmSync(`${stagedDb}${suffix}`, { force: true });
  }

  // 8. Copy allowlisted OS-independent subdirectories (skipping symlinks & Windows binary folders).
  const copiedDirs: string[] = [];
  for (const dir of PORTABLE_DATA_DIRS) {
    const src = join(o.nativeDataDir, dir);
    if (!existsSync(src)) continue;
    copyRegularTree(src, join(o.stagingDir, dir));
    copiedDirs.push(dir);
  }

  return { migratedSecrets, rewrittenPaths, unreachablePaths, copiedDirs };
}

export type WslMigrateResult =
  | { ok: true; status: 'migrated'; summary: StagedMigrationSummary }
  | { ok: true; status: 'skipped'; reason: Exclude<MigrationGateOutcome, 'allow'> | 'target-exists' }
  | { ok: false; error: string };

/**
 * End-to-end native Windows → WSL2 data migration:
 * 1. Enforces `migrationGate()` (never overwrites existing WSL2 DB, never reads while native server runs).
 * 2. Stages transformed DB + encrypted secrets in a temporary directory.
 * 3. Runs `MIGRATE_DATA_SCRIPT` in WSL2 (`HarnessRelay`) to atomically place the staged data.
 * 4. Always removes the temporary staging directory (including `secrets.key`) in `finally`.
 */
export async function migrateNativeDataToWsl(o: {
  host: WslHost;
  nativeDataDir: string;
  requested: boolean;
  targetHasDb: boolean;
  nativeServerRunning: boolean;
  sourceKeyring?: KeyringReader;
  sourceKeyFile?: string;
  distro?: string;
  tempRoot?: string;
  log?: (line: string) => void;
}): Promise<WslMigrateResult> {
  const distro = o.distro ?? WSL_DISTRO;
  const log = o.log ?? (() => {});
  const sourceHasDb = existsSync(join(o.nativeDataDir, 'relay.db'));
  const gate = migrationGate({
    requested: o.requested,
    sourceHasDb,
    targetHasDb: o.targetHasDb,
    nativeServerRunning: o.nativeServerRunning,
  });
  if (gate !== 'allow') {
    log(`[app] WSL2 migration skipped (${gate})`);
    return { ok: true, status: 'skipped', reason: gate };
  }

  const stagingDir = mkdtempSync(join(o.tempRoot ?? tmpdir(), 'harness-relay-wsl-migrate-'));
  try {
    const summary = stageNativeMigration({
      nativeDataDir: o.nativeDataDir,
      stagingDir,
      sourceKeyring: o.sourceKeyring,
      sourceKeyFile: o.sourceKeyFile,
      distro,
    });
    const wslSrc = wslPathOf(stagingDir, distro);
    if (!wslSrc) {
      return { ok: false, error: `Staging folder (${stagingDir}) is not on a drive WSL2 can reach.` };
    }
    const placed = await o.host.run(['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', MIGRATE_DATA_SCRIPT], {
      vars: { RELAY_MIGRATE_SRC: wslSrc, RELAY_MIGRATE_DEST: WSL_DATA_DIR },
      timeoutMs: 10 * 60_000,
    });
    if (placed.code !== 0) {
      const detail = wslText(`${placed.stdout}\n${placed.stderr}`).trim();
      return { ok: false, error: detail || `WSL2 data copy exited with code ${placed.code ?? -1}` };
    }
    const out = wslText(placed.stdout).trim();
    if (out.split('\n').at(-1)?.trim() === 'exists') {
      log('[app] WSL2 migration skipped (WSL2 already has relay.db)');
      return { ok: true, status: 'skipped', reason: 'target-exists' };
    }
    log(
      `[app] WSL2 migration complete: ${summary.rewrittenPaths} paths rewritten, ${summary.migratedSecrets} secrets encrypted, dirs=${summary.copiedDirs.join(',') || 'none'}`,
    );
    return { ok: true, status: 'migrated', summary };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

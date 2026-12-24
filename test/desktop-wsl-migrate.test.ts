import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import { backendKeyName } from '../src/server/backends';
import { secretEntry } from '../src/server/handoffs';
import { NEON_SECRET, RENDER_SECRET } from '../src/server/publish/store';
import { openEncryptedStore, parseSecretsKey, SECRETS_KEY_NAME, sealSecret, type SecretStore } from '../src/server/secrets';
import { WSL_DATA_DIR, WSL_DISTRO, WSL_USER, type WslHost } from '../desktop/src/wsl';
import { inspectNativeData, mapWindowsPathToWsl, migrateNativeDataToWsl, stageNativeMigration } from '../desktop/src/wslMigrate';

const tempDirs: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function fakeKeyring(initial: Record<string, string>): SecretStore {
  const map = new Map(Object.entries(initial));
  return {
    storage: 'credential-manager',
    get: (name) => map.get(name) ?? null,
    set: (name, value) => void map.set(name, value),
    delete: (name) => void map.delete(name),
  };
}

describe('mapWindowsPathToWsl', () => {
  it('rewrites reachable Windows drive paths and preserves POSIX or unreachable paths', () => {
    expect(mapWindowsPathToWsl('C:\\Users\\Ann\\project')).toEqual({
      value: '/mnt/c/Users/Ann/project',
      changed: true,
      unreachable: false,
    });
    expect(mapWindowsPathToWsl('/home/relay/project')).toEqual({
      value: '/home/relay/project',
      changed: false,
      unreachable: false,
    });
    expect(mapWindowsPathToWsl('\\\\fileserver\\share\\repo')).toEqual({
      value: '\\\\fileserver\\share\\repo',
      changed: false,
      unreachable: true,
    });
  });
});

describe('inspectNativeData', () => {
  it('reports missing DB and counts active agent_worktrees without mutating the source', () => {
    const dir = makeTemp('relay-inspect-');
    expect(inspectNativeData(dir)).toEqual({ hasNativeData: false, nativeWorktrees: 0 });

    const db = openDatabase(join(dir, 'relay.db'));
    db.prepare(
      "INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, permission, cwd) VALUES ('c1', 'T', 1, 1, 'round-robin', 1, 3, 'read-only', 'C:\\\\Users\\\\Ann\\\\work')",
    ).run();
    db.prepare(
      "INSERT INTO agent_worktrees (conversation_id, agent_id, repo_root, path, branch, base_commit, needs_reset) VALUES ('c1', 'a1', 'C:\\\\Users\\\\Ann\\\\work', 'C:\\\\data\\\\wt', 'relay/b1', 'abc', 0)",
    ).run();
    db.close();

    expect(inspectNativeData(dir)).toEqual({ hasNativeData: true, nativeWorktrees: 1 });
  });
});

describe('stageNativeMigration', () => {
  it('rewrites Windows paths, clears Windows-only state, encrypts all Credential Manager secrets, and copies only portable dirs', () => {
    const nativeDir = makeTemp('relay-native-');
    const stagingDir = makeTemp('relay-stage-');
    const dbPath = join(nativeDir, 'relay.db');
    const db = openDatabase(dbPath);

    const oldFolder = 'C:\\Users\\Ann\\work';
    const newFolder = '/mnt/c/Users/Ann/work';

    db.prepare(
      "INSERT INTO conversation_groups (id, name, position, created_at, task_since, task_updated_at, task_root) VALUES ('g1', 'Proj', 0, 1, 100, 123456, ?)",
    ).run('C:\\Users\\Ann\\monorepo');
    db.prepare(
      "INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, permission, cwd, extra_cwds, group_id) VALUES ('c1', 'Chat', 1, 1, 'round-robin', 1, 3, 'edit', ?, ?, 'g1')",
    ).run(oldFolder, JSON.stringify(['D:\\shared\\docs', '\\\\server\\share\\x']));
    db.prepare(
      "INSERT INTO conversation_agents (conversation_id, agent_id, name, provider, role, position, tools) VALUES ('c1', 'a1', 'Claude', 'claude', 'assistant', 0, ?)",
    ).run(JSON.stringify(['mcp:github', 'skill:C:\\Users\\Ann\\skills\\review']));
    db.prepare(
      "INSERT INTO presets (id, name, mode, rounds, max_hops, permission, created_at) VALUES ('p1', 'Preset', 'round-robin', 1, 3, 'edit', 1)",
    ).run();
    db.prepare(
      "INSERT INTO preset_agents (preset_id, agent_id, name, provider, role, position, tools) VALUES ('p1', 'pa1', 'Claude', 'claude', 'assistant', 0, ?)",
    ).run(JSON.stringify(['skill:D:\\team-skills\\audit']));
    db.prepare(
      "INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, status, created_at) VALUES ('msg1', 'c1', 1, 'agent', 'a1', 'Claude', 'claude', 'done', 1)",
    ).run();
    db.prepare(
      "INSERT INTO side_follow_up_threads (id, conversation_id, message_id, agent_id, agent_name, provider, kind, session_id, created_at, updated_at) VALUES ('sf1', 'c1', 'msg1', 'a1', 'Claude', 'claude', 'message', 'win-side-sess', 1, 1)",
    ).run();
    db.prepare(
      "INSERT INTO memories (id, text, cwd, basis, state, author, created_at, updated_at) VALUES ('m1', 'fact', ?, 'user', 'active', 'user', 1, 1)",
    ).run(oldFolder);
    db.prepare(
      "INSERT INTO suggestions (id, topic, why, prompt, sources, state, cwd, created_at) VALUES ('s1', 't', 'w', 'p', '[]', 'pending', ?, 1)",
    ).run(oldFolder);

    const setSetting = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)');
    setSetting.run('default_cwd', oldFolder);
    setSetting.run('default_extra_cwds', JSON.stringify(['E:\\extra']));
    setSetting.run('agent_home', 'C:\\Users\\Ann\\.relay-agents');
    setSetting.run('open_agent_roots', JSON.stringify(['C:\\Users\\Ann\\.relay-agents']));
    setSetting.run('account_folders', JSON.stringify(['claude-acc1']));
    setSetting.run(
      'handoffs',
      JSON.stringify({
        folders: { [oldFolder]: { secrets: { API_TOKEN: { setAt: 100 } }, commands: [] } },
        pins: { cmd1: { manifest: {}, root: oldFolder, commit: 'deadbeef' } },
      }),
    );
    setSetting.run(
      'publish',
      JSON.stringify({ render: { owners: [], region: 'oregon' }, neon: { orgs: [] }, apps: [{ id: 'a1', folder: oldFolder }] }),
    );
    setSetting.run(
      'tool_library',
      JSON.stringify({
        mcpServers: [{ id: 'github', name: 'github' }],
        obsidianVaults: [{ id: 'v1', name: 'Notes', path: 'C:\\Users\\Ann\\Obsidian' }],
        skills: [{ path: 'C:\\Users\\Ann\\skills\\review', providers: ['claude'] }],
        browser: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      }),
    );
    setSetting.run('voice', JSON.stringify({ engine: 'local', bin: 'C:\\Users\\Ann\\whisper\\whisper-cli.exe', model: 'base' }));
    setSetting.run('oauth', JSON.stringify({ clients: { google: { clientId: 'cid' } }, accounts: [{ id: 'oa1' }] }));
    setSetting.run('connectors', JSON.stringify({ mail: [{ id: 'mail1' }], calendar: [{ id: 'cal1' }] }));

    db.prepare(
      "INSERT INTO provider_settings (provider, bin, api_key, default_model, default_effort) VALUES ('claude', 'C:\\\\bin\\\\claude.exe', '', '', '')",
    ).run();
    db.prepare("INSERT INTO provider_accounts (provider, id, label, position, created_at) VALUES ('claude', 'work', 'Work', 0, 1)").run();
    db.prepare(
      "INSERT INTO model_backends (id, name, base_url, models, api_key, created_at) VALUES ('homelab', 'Homelab', 'http://localhost:11434/v1', '[]', '', 1)",
    ).run();
    db.prepare(
      "INSERT INTO agent_sessions (conversation_id, agent_id, provider, session_id) VALUES ('c1', 'a1', 'claude', 'sess-win-1')",
    ).run();
    db.prepare(
      "INSERT INTO agent_worktrees (conversation_id, agent_id, repo_root, path, branch, base_commit, needs_reset) VALUES ('c1', 'a1', ?, 'C:\\\\wt', 'relay/b', 'abc', 0)",
    ).run(oldFolder);

    // Also include a legacy encrypted row under a custom sourceKeyFile (RELAY_SECRETS_KEY_FILE) to verify re-encryption.
    const legacyKey = Buffer.alloc(32, 7);
    const customKeyFile = join(makeTemp('relay-custom-key-'), 'custom.key');
    writeFileSync(customKeyFile, `${legacyKey.toString('base64')}\n`);
    db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?)').run(
      'custom-extra-slot',
      sealSecret(legacyKey, 'custom-extra-slot', 'legacy-val'),
    );
    db.close();

    // Portable dirs + Windows-only dirs + symlink inside portable dir
    mkdirSync(join(nativeDir, 'drafts'), { recursive: true });
    writeFileSync(join(nativeDir, 'drafts', 'd1.md'), 'hello draft');
    symlinkSync(join(nativeDir, 'relay.db'), join(nativeDir, 'drafts', 'evil-link'));
    mkdirSync(join(nativeDir, 'project-inputs', 'g1'), { recursive: true });
    writeFileSync(join(nativeDir, 'project-inputs', 'g1', 'spec.txt'), 'spec');
    mkdirSync(join(nativeDir, 'cli'), { recursive: true });
    writeFileSync(join(nativeDir, 'cli', 'tool.exe'), 'MZ');
    mkdirSync(join(nativeDir, 'worktrees'), { recursive: true });
    writeFileSync(join(nativeDir, 'worktrees', 'wt.txt'), 'wt');

    const keyring = fakeKeyring({
      'claude-api-key': 'sk-ant-default',
      'claude-api-key-work': 'sk-ant-work',
      'labs:decision:apiKey': 'sk-decision',
      [backendKeyName('openai')]: 'sk-openai-api',
      [backendKeyName('homelab')]: 'sk-homelab-ep',
      'mcp-github': JSON.stringify({ env: { GITHUB_TOKEN: 'ghp_123' }, headers: {} }),
      'mcp-oauth.github': JSON.stringify({ refreshToken: 'rt_mcp' }),
      'oauth-oa1': 'rt_google',
      'oauth-client-google': 'cs_google',
      'mail-mail1': 'pw_mail',
      'calendar-cal1': 'pw_cal',
      'slack.posting': JSON.stringify({ token: 'xoxb-slack' }),
      [RENDER_SECRET]: 'rnd_key',
      [NEON_SECRET]: 'neon_key',
      [secretEntry(oldFolder, 'API_TOKEN')]: 'folder-secret-42',
    });

    const summary = stageNativeMigration({
      nativeDataDir: nativeDir,
      stagingDir,
      sourceKeyring: keyring,
      sourceKeyFile: customKeyFile,
    });

    expect(summary.migratedSecrets).toBe(16);
    expect(summary.rewrittenPaths).toBeGreaterThanOrEqual(12);
    expect(summary.unreachablePaths).toBe(1);
    expect(summary.copiedDirs).toEqual(['drafts', 'project-inputs']);

    // Source DB must stay completely untouched.
    const srcCheck = new DatabaseSync(dbPath, { readOnly: true });
    expect((srcCheck.prepare("SELECT cwd FROM conversations WHERE id = 'c1'").get() as { cwd: string }).cwd).toBe(oldFolder);
    expect((srcCheck.prepare('SELECT COUNT(*) AS c FROM agent_worktrees').get() as { c: number }).c).toBe(1);
    srcCheck.close();

    // Verify staged DB transforms.
    const outDb = new DatabaseSync(join(stagingDir, 'relay.db'), { readOnly: true });
    const conv = outDb.prepare("SELECT cwd, extra_cwds FROM conversations WHERE id = 'c1'").get() as { cwd: string; extra_cwds: string };
    expect(conv.cwd).toBe(newFolder);
    expect(JSON.parse(conv.extra_cwds)).toEqual(['/mnt/d/shared/docs', '\\\\server\\share\\x']);
    const groupRow = outDb.prepare("SELECT task_root, task_updated_at FROM conversation_groups WHERE id = 'g1'").get() as {
      task_root: string;
      task_updated_at: number;
    };
    expect(groupRow.task_root).toBe('/mnt/c/Users/Ann/monorepo');
    // Trigger-fired path rewrites must preserve original project recency timestamps.
    expect(groupRow.task_updated_at).toBe(123456);
    expect((outDb.prepare("SELECT cwd FROM memories WHERE id = 'm1'").get() as { cwd: string }).cwd).toBe(newFolder);
    expect((outDb.prepare("SELECT cwd FROM suggestions WHERE id = 's1'").get() as { cwd: string }).cwd).toBe(newFolder);
    expect(
      JSON.parse(
        (outDb.prepare("SELECT tools FROM conversation_agents WHERE conversation_id = 'c1' AND agent_id = 'a1'").get() as { tools: string })
          .tools,
      ),
    ).toEqual(['mcp:github', 'skill:/mnt/c/Users/Ann/skills/review']);
    expect(
      JSON.parse(
        (outDb.prepare("SELECT tools FROM preset_agents WHERE preset_id = 'p1' AND agent_id = 'pa1'").get() as { tools: string }).tools,
      ),
    ).toEqual(['skill:/mnt/d/team-skills/audit']);
    expect(
      (outDb.prepare("SELECT session_id FROM side_follow_up_threads WHERE id = 'sf1'").get() as { session_id: string | null }).session_id,
    ).toBeNull();

    const getSetting = (k: string) =>
      (outDb.prepare('SELECT value FROM app_settings WHERE key = ?').get(k) as { value?: string } | undefined)?.value;
    expect(getSetting('default_cwd')).toBe(newFolder);
    expect(JSON.parse(getSetting('default_extra_cwds')!)).toEqual(['/mnt/e/extra']);
    expect(getSetting('agent_home')).toBeUndefined();
    expect(getSetting('open_agent_roots')).toBeUndefined();
    expect(getSetting('account_folders')).toBeUndefined();

    const toolLib = JSON.parse(getSetting('tool_library')!) as {
      obsidianVaults: { path: string }[];
      skills: { path: string }[];
      browser?: string;
    };
    expect(toolLib.obsidianVaults[0]?.path).toBe('/mnt/c/Users/Ann/Obsidian');
    expect(toolLib.skills[0]?.path).toBe('/mnt/c/Users/Ann/skills/review');
    expect(toolLib.browser).toBeUndefined();

    const voice = JSON.parse(getSetting('voice')!) as { engine: string; bin?: string; model: string };
    expect(voice.engine).toBe('local');
    expect(voice.model).toBe('base');
    expect(voice.bin).toBeUndefined();

    const handoffs = JSON.parse(getSetting('handoffs')!) as { folders: Record<string, unknown>; pins: Record<string, { root?: string }> };
    expect(handoffs.folders[newFolder]).toBeDefined();
    expect(handoffs.folders[oldFolder]).toBeUndefined();
    expect(handoffs.pins.cmd1?.root).toBe(newFolder);

    const publish = JSON.parse(getSetting('publish')!) as { apps: { folder: string }[] };
    expect(publish.apps[0]?.folder).toBe(newFolder);

    expect((outDb.prepare("SELECT bin FROM provider_settings WHERE provider = 'claude'").get() as { bin: string }).bin).toBe('');
    expect((outDb.prepare('SELECT COUNT(*) AS c FROM agent_sessions').get() as { c: number }).c).toBe(0);
    expect((outDb.prepare('SELECT COUNT(*) AS c FROM agent_worktrees').get() as { c: number }).c).toBe(0);

    // Verify all secrets decrypt with the freshly generated secrets.key.
    const keyFile = join(stagingDir, SECRETS_KEY_NAME);
    const key = parseSecretsKey(readFileSync(keyFile, 'utf8'));
    expect(key).toBeDefined();
    expect(key!.equals(legacyKey)).toBe(false);
    const store = openEncryptedStore(outDb, key!, keyFile);
    expect(store.get('claude-api-key')).toBe('sk-ant-default');
    expect(store.get('claude-api-key-work')).toBe('sk-ant-work');
    expect(store.get('labs:decision:apiKey')).toBe('sk-decision');
    expect(store.get(backendKeyName('openai'))).toBe('sk-openai-api');
    expect(store.get(backendKeyName('homelab'))).toBe('sk-homelab-ep');
    expect(store.get('mcp-github')).toContain('ghp_123');
    expect(store.get('mcp-oauth.github')).toContain('rt_mcp');
    expect(store.get('oauth-oa1')).toBe('rt_google');
    expect(store.get('oauth-client-google')).toBe('cs_google');
    expect(store.get('mail-mail1')).toBe('pw_mail');
    expect(store.get('calendar-cal1')).toBe('pw_cal');
    expect(store.get('slack.posting')).toContain('xoxb-slack');
    expect(store.get(RENDER_SECRET)).toBe('rnd_key');
    expect(store.get(NEON_SECRET)).toBe('neon_key');
    expect(store.get(secretEntry(newFolder, 'API_TOKEN'))).toBe('folder-secret-42');
    expect(store.get(secretEntry(oldFolder, 'API_TOKEN'))).toBeNull();
    expect(store.get('custom-extra-slot')).toBe('legacy-val');
    outDb.close();

    // Verify portable files copied, symlinks and Windows binary folders excluded.
    expect(readFileSync(join(stagingDir, 'drafts', 'd1.md'), 'utf8')).toBe('hello draft');
    expect(existsSync(join(stagingDir, 'drafts', 'evil-link'))).toBe(false);
    expect(readFileSync(join(stagingDir, 'project-inputs', 'g1', 'spec.txt'), 'utf8')).toBe('spec');
    expect(existsSync(join(stagingDir, 'cli'))).toBe(false);
    expect(existsSync(join(stagingDir, 'worktrees'))).toBe(false);
  });

  it('repairs missing custom_acp_harnesses when opening a WSL2-staged schema-88+ database', () => {
    const nativeDir = makeTemp('relay-native-acp88-');
    const stagingDir = makeTemp('relay-stage-acp88-');

    let latestVersion: number;
    const srcDb = openDatabase(join(nativeDir, 'relay.db'));
    try {
      latestVersion = Number((srcDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
      srcDb.exec('DROP TABLE custom_acp_harnesses;');
    } finally {
      srcDb.close();
    }

    stageNativeMigration({ nativeDataDir: nativeDir, stagingDir });

    const wslDb = openDatabase(join(stagingDir, 'relay.db'));
    try {
      const settings = new SettingsStore(wslDb);
      expect(settings.customAcp.list()).toEqual([]);
      expect(Number((wslDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(latestVersion);
    } finally {
      wslDb.close();
    }
  });
});

describe('migrateNativeDataToWsl', () => {
  it('enforces migrationGate before staging or invoking wsl.exe', async () => {
    const dir = makeTemp('relay-gate-');
    const calls: string[][] = [];
    const host: WslHost = {
      async run(args) {
        calls.push(args);
        return { code: 0, stdout: 'migrated\n', stderr: '' };
      },
    };

    expect(
      await migrateNativeDataToWsl({ host, nativeDataDir: dir, requested: false, targetHasDb: false, nativeServerRunning: false }),
    ).toEqual({ ok: true, status: 'skipped', reason: 'skip-not-requested' });

    expect(
      await migrateNativeDataToWsl({ host, nativeDataDir: dir, requested: true, targetHasDb: false, nativeServerRunning: false }),
    ).toEqual({ ok: true, status: 'skipped', reason: 'skip-no-source' });

    const db = openDatabase(join(dir, 'relay.db'));
    db.close();

    expect(
      await migrateNativeDataToWsl({ host, nativeDataDir: dir, requested: true, targetHasDb: true, nativeServerRunning: false }),
    ).toEqual({ ok: true, status: 'skipped', reason: 'refuse-target-exists' });

    expect(
      await migrateNativeDataToWsl({ host, nativeDataDir: dir, requested: true, targetHasDb: false, nativeServerRunning: true }),
    ).toEqual({ ok: true, status: 'skipped', reason: 'refuse-source-busy' });

    expect(calls).toEqual([]);
  });

  it('places staged data inside WSL2 via MIGRATE_DATA_SCRIPT and always cleans up staging dir', async () => {
    const dir = makeTemp('relay-e2e-mig-');
    const db = openDatabase(join(dir, 'relay.db'));
    db.close();

    // On Linux temp paths don't have a drive letter, so verify error + staging cleanup when wslPathOf returns undefined,
    // and verify success when wslPathOf accepts a UNC WSL path via custom tempRoot or mockable path.
    const tmpBase = makeTemp('relay-tmpbase-');
    const calls: { args: string[]; vars?: Record<string, string> }[] = [];
    const host: WslHost = {
      async run(args, o) {
        calls.push({ args, vars: o.vars });
        return { code: 0, stdout: 'migrated\n', stderr: '' };
      },
    };
    const res = await migrateNativeDataToWsl({
      host,
      nativeDataDir: dir,
      requested: true,
      targetHasDb: false,
      nativeServerRunning: false,
      tempRoot: tmpBase,
    });
    if (process.platform === 'win32') {
      expect(res.ok).toBe(true);
      expect(calls[0]?.args.slice(0, 4)).toEqual(['-d', WSL_DISTRO, '-u', WSL_USER]);
      expect(calls[0]?.vars?.RELAY_MIGRATE_DEST).toBe(WSL_DATA_DIR);
    } else {
      // On Linux, stagingDir is POSIX `/tmp/...`, which wslPathOf intentionally rejects (not a Windows drive).
      expect(res.ok).toBe(false);
    }
    // In both cases, staging folder must be completely deleted.
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(tmpBase)).toEqual([]);
  });

  it('keeps desktop/src/wslMigrate.ts and desktop/src/main.ts free of src/server/db and src/server/secrets imports (CJS bundle safety)', () => {
    const migrateSrc = readFileSync(join(process.cwd(), 'desktop/src/wslMigrate.ts'), 'utf8');
    const mainSrc = readFileSync(join(process.cwd(), 'desktop/src/main.ts'), 'utf8');
    expect(migrateSrc).not.toMatch(/from\s+['"]\.\.\/\.\.\/src\/server\//);
    expect(mainSrc).not.toMatch(/from\s+['"]\.\.\/\.\.\/src\/server\/(db|secrets)['"]/);
  });
});

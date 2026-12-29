import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/server/db';
import { withLang } from '../src/server/i18n';
import type { SecretStore } from '../src/server/secrets';
import { ToolLibrary, findSkills, parseFrontMatter, scanSkills } from '../src/server/tools';
import { PROVIDERS, type AgentConfig } from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-tools-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function skill(dir: string, frontMatter: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\n${frontMatter}\n---\n\n# Steps\n`);
  return dir;
}

function fakeKeyring(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    storage: 'keychain',
    data,
    get: (name) => data.get(name) ?? null,
    set: (name, value) => void data.set(name, value),
    delete: (name) => void data.delete(name),
  };
}

/** Runs `fn` with server messages in English. */
const en = (fn: () => unknown) => () => withLang('en', fn);
const agent = (provider: AgentConfig['provider'], tools?: AgentConfig['tools']) => ({ provider, tools });
const stored = (db: Database) =>
  JSON.parse((db.prepare("SELECT value FROM app_settings WHERE key = 'tool_library'").get() as { value: string }).value);
/** A server's id, from the library's view. */
const idOf = (lib: ToolLibrary, name: string) => lib.view().mcpServers.find((s) => s.name === name)!.id;
/** A server's entry in the credential store: named after its id, so a rename keeps it. */
const entry = (lib: ToolLibrary, name: string) => `mcp-${idOf(lib, name)}`;

describe('parseFrontMatter', () => {
  it('reads plain, quoted and block values', () => {
    expect(
      parseFrontMatter(`---
name: commit
description: "Write a commit: \\"why\\" first"
other: 'it''s'
---
body`),
    ).toEqual({ name: 'commit', description: 'Write a commit: "why" first', other: "it's" });
    expect(parseFrontMatter('---\nname: review\ndescription: >\n  Review a diff\n  for bugs.\n---\n').description).toBe(
      'Review a diff for bugs.',
    );
    expect(parseFrontMatter('---\ndescription: |\n  line one\n  line two\n---\n').description).toBe('line one\nline two');
    expect(parseFrontMatter('---\ndescription: starts here\n  and goes on\nname: x\n---\n')).toEqual({
      description: 'starts here and goes on',
      name: 'x',
    });
  });

  it('is empty without front matter', () => {
    expect(parseFrontMatter('# Just a heading\nname: x')).toEqual({});
  });
});

describe('finding skills', () => {
  const dir = join(root, 'find');
  const a = skill(join(dir, 'a'), 'name: a');
  const b = skill(join(dir, 'b'), 'name: b');
  const nested = skill(join(dir, 'pack', 'c'), 'name: c');
  skill(join(dir, 'pack', 'deeper', 'too-deep'), 'name: too-deep');
  skill(join(a, 'inside-a'), 'name: inside');
  mkdirSync(join(dir, 'not-a-skill'));
  skill(join(dir, '.hidden'), 'name: hidden');
  skill(join(dir, 'node_modules', 'x'), 'name: x');

  it('finds the skills under a folder: two levels down, not inside a skill or hidden folders', () => {
    expect(scanSkills(dir)).toEqual([a, b, nested]);
    expect(scanSkills(join(dir, 'not-a-skill'))).toEqual([]);
    expect(scanSkills(join(dir, 'missing'))).toEqual([]);
  });

  it('lists a folder that is a skill itself together with the skills in it', () => {
    // Like ~/.claude/skills with a stray SKILL.md at its top.
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: top\n---\n');
    try {
      expect(scanSkills(dir)).toEqual([dir, a, b, nested]);
      expect(scanSkills(join(dir, 'SKILL.md'))).toEqual([dir]);
      // Adding a path directly adds the skill it names, or everything under a folder that is none.
      expect(findSkills(dir)).toEqual([dir]);
    } finally {
      rmSync(join(dir, 'SKILL.md'));
    }
    expect(findSkills(dir)).toEqual([a, b, nested]);
    expect(findSkills(join(a, 'SKILL.md'))).toEqual([a]);
  });
});

describe('ToolLibrary', () => {
  let db: Database;
  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  it('keeps MCP secrets in the credential store and shows them masked', () => {
    const keyring = fakeKeyring();
    const lib = new ToolLibrary(db, keyring);
    const view = lib.saveServer('github', {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'server-github'],
      env: [{ name: 'GITHUB_TOKEN', value: 'ghp_1234567890abcdef' }],
    });
    expect(view.mcpServers[0]).toMatchObject({
      name: 'github',
      env: [{ name: 'GITHUB_TOKEN', masked: 'ghp…def' }],
      providers: PROVIDERS,
    });
    expect(view.secretStorage).toBe('keychain');
    expect(JSON.stringify(stored(db))).not.toContain('ghp_1234567890abcdef');
    expect([...keyring.data.keys()]).toEqual([entry(lib, 'github')]);
    expect(JSON.parse(keyring.data.get(entry(lib, 'github'))!)).toEqual({ env: { GITHUB_TOKEN: 'ghp_1234567890abcdef' }, headers: {} });
    // A restart reads the values back.
    expect(new ToolLibrary(db, keyring).forAgent(agent('claude')).mcpServers[0]!.env).toEqual({ GITHUB_TOKEN: 'ghp_1234567890abcdef' });
  });

  it('keeps a value that is not sent again, and carries values over a rename', () => {
    const keyring = fakeKeyring();
    const lib = new ToolLibrary(db, keyring);
    lib.saveServer('api', { transport: 'http', url: 'https://x.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer abc' }] });
    const before = entry(lib, 'api');
    lib.saveServer('docs', {
      transport: 'http',
      url: 'https://x.test/mcp2',
      headers: [{ name: 'Authorization' }, { name: 'X-Extra', value: '1' }],
      previousName: 'api',
    });
    // The same entry: a rename does not touch the credential store's names.
    expect([...keyring.data.keys()]).toEqual([before]);
    expect(entry(lib, 'docs')).toBe(before);
    expect(lib.forAgent(agent('codex')).mcpServers).toEqual([
      {
        name: 'docs',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://x.test/mcp2',
        env: {},
        headers: { Authorization: 'Bearer abc', 'X-Extra': '1' },
      },
    ]);
  });

  it('keeps the values over a rename in letter case only, on a store whose names ignore case', () => {
    // Like Windows Credential Manager: `mcp-github` and `mcp-GitHub` are one entry.
    const data = new Map<string, string>();
    const caseless: SecretStore = {
      storage: 'keychain',
      get: (name) => data.get(name.toLowerCase()) ?? null,
      set: (name, value) => void data.set(name.toLowerCase(), value),
      delete: (name) => void data.delete(name.toLowerCase()),
    };
    const lib = new ToolLibrary(db, caseless);
    lib.saveServer('github', { transport: 'stdio', command: 'x', env: [{ name: 'TOKEN', value: 'ghp_secret' }] });
    lib.saveServer('GitHub', { transport: 'stdio', command: 'x', env: [{ name: 'TOKEN' }], previousName: 'github' });
    // After a restart, the values are read back from the store.
    expect(new ToolLibrary(db, caseless).forAgent(agent('claude')).mcpServers).toMatchObject([
      { name: 'GitHub', env: { TOKEN: 'ghp_secret' } },
    ]);
  });

  it("keeps agents' exceptions when a server or a skill is renamed", () => {
    const dir = skill(join(root, 'renamed'), 'name: before');
    const lib = new ToolLibrary(db);
    lib.saveServer('old', { transport: 'stdio', command: 'x' });
    lib.update({ skills: [{ path: dir }] });
    const { id } = lib.view().mcpServers[0]!;
    const off = agent('claude', { [`mcp:${id}`]: false, [`skill:${dir}`]: false });
    lib.saveServer('new', { transport: 'stdio', command: 'x', previousName: 'old' });
    skill(dir, 'name: after');
    expect(lib.view().mcpServers[0]).toMatchObject({ id, name: 'new' });
    expect(lib.forAgent(off)).toMatchObject({ mcpServers: [], skills: [] });
    expect(lib.forAgent(agent('claude')).skills.map((s) => s.name)).toEqual(['after']);
    // A new server with an old name is a different server.
    lib.deleteServer('new');
    lib.saveServer('new', { transport: 'stdio', command: 'x' });
    expect(lib.forAgent(off).mcpServers.map((s) => s.name)).toEqual(['new']);
  });

  it('refuses duplicate names, unknown servers and a failing credential store', () => {
    const lib = new ToolLibrary(db, fakeKeyring());
    lib.saveServer('one', { transport: 'stdio', command: 'x' });
    expect(en(() => lib.saveServer('One', { transport: 'stdio', command: 'y' }))).toThrow(/already/);
    expect(en(() => lib.saveServer('two', { transport: 'stdio', command: 'y', previousName: 'nope' }))).toThrow(/No MCP server/);
    expect(en(() => lib.deleteServer('nope'))).toThrow(/No MCP server/);

    const broken: SecretStore = {
      ...fakeKeyring(),
      set: () => {
        throw new Error('locked');
      },
    };
    const failing = new ToolLibrary(openDatabase(':memory:'), broken);
    expect(() => failing.saveServer('s', { transport: 'stdio', command: 'x', env: [{ name: 'K', value: 'v' }] })).toThrow(/locked/);
    expect(failing.view().mcpServers).toEqual([]);
  });

  it('keeps secrets in the database without a credential store, and moves them once there is one', () => {
    const plain = new ToolLibrary(db);
    plain.saveServer('s', { transport: 'stdio', command: 'x', env: [{ name: 'K', value: 'secret-value' }] });
    const id = idOf(plain, 's');
    expect(stored(db).secrets).toEqual({ [id]: { env: { K: 'secret-value' }, headers: {} } });
    const keyring = fakeKeyring();
    const lib = new ToolLibrary(db, keyring);
    expect(stored(db).secrets).toBeUndefined();
    expect(keyring.data.get(`mcp-${id}`)).toContain('secret-value');
    expect(lib.forAgent(agent('grok')).mcpServers[0]!.env).toEqual({ K: 'secret-value' });
    lib.deleteServer('s');
    expect(keyring.data.size).toBe(0);
  });

  it('keeps values in the database when moving them to the credential store fails', () => {
    const plain = new ToolLibrary(db);
    plain.saveServer('a', { transport: 'stdio', command: 'x', env: [{ name: 'A', value: 'value-a' }] });
    plain.saveServer('b', { transport: 'stdio', command: 'x', env: [{ name: 'B', value: 'value-b' }] });
    const [a, b] = [entry(plain, 'a'), idOf(plain, 'b')];
    const keyring = fakeKeyring();
    const refusing: SecretStore = {
      ...keyring,
      set: (name, value) => {
        if (name === `mcp-${b}`) throw new Error('locked');
        keyring.set(name, value);
      },
    };
    const lib = new ToolLibrary(db, refusing);
    lib.update({ memory: { all: 'any later save' } });
    expect(stored(db).secrets).toEqual({ [b]: { env: { B: 'value-b' }, headers: {} } });
    expect(keyring.data.get(a)).toContain('value-a');
    // The next start tries again and finds both.
    const again = new ToolLibrary(db, keyring);
    expect(again.forAgent(agent('claude')).mcpServers.map((s) => s.env)).toEqual([{ A: 'value-a' }, { B: 'value-b' }]);
    expect(stored(db).secrets).toBeUndefined();
  });

  it('never saves values it could not read over the real ones', () => {
    const keyring = fakeKeyring();
    const first = new ToolLibrary(db, keyring);
    first.saveServer('s', { transport: 'stdio', command: 'x', env: [{ name: 'K', value: 'real' }] });
    const name = entry(first, 's');
    const locked: SecretStore = {
      ...keyring,
      get: () => {
        throw new Error('locked');
      },
    };
    const lib = new ToolLibrary(db, locked);
    expect(en(() => lib.saveServer('s', { transport: 'stdio', command: 'y', env: [{ name: 'K' }], previousName: 's' }))).toThrow(
      /could not be read/,
    );
    expect(keyring.data.get(name)).toContain('real');
    // Agents do not get a server started without its token.
    expect(lib.forAgent(agent('claude')).mcpServers).toEqual([]);
    lib.saveServer('s', { transport: 'stdio', command: 'y', env: [{ name: 'K', value: 'typed again' }], previousName: 's' });
    expect(keyring.data.get(name)).toContain('typed again');
  });

  it('reads values again once the credential store opens', () => {
    const keyring = fakeKeyring();
    new ToolLibrary(db, keyring).saveServer('s', { transport: 'stdio', command: 'x', env: [{ name: 'K', value: 'real' }] });
    let locked = true;
    const store: SecretStore = {
      ...keyring,
      get: (name) => {
        if (locked) throw new Error('locked');
        return keyring.get(name);
      },
    };
    const lib = new ToolLibrary(db, store);
    expect(lib.forAgent(agent('claude')).mcpServers).toEqual([]);
    locked = false;
    expect(lib.forAgent(agent('claude')).mcpServers.map((s) => s.env)).toEqual([{ K: 'real' }]);
  });

  it('gives items to the agents of their CLIs, with per-agent exceptions', () => {
    const skills = join(root, 'scoped');
    skill(join(skills, 'commit'), 'name: commit\ndescription: Commit well.');
    skill(join(skills, 'review'), 'name: review');
    const lib = new ToolLibrary(db);
    lib.saveServer('github', { transport: 'stdio', command: 'gh-mcp', providers: ['claude'] });
    lib.saveServer('off', { transport: 'stdio', command: 'off-mcp', providers: [] });
    lib.update({
      skills: [{ path: skills, providers: ['codex', 'grok'] }],
      memory: { all: 'Lead with the answer.', codex: 'Run npm test after edits.' },
    });

    const claude = lib.forAgent(agent('claude'));
    expect(claude.mcpServers.map((s) => s.name)).toEqual(['github']);
    expect(claude.skills).toEqual([]);
    expect(claude.memory).toBe('Lead with the answer.');

    const codex = lib.forAgent(agent('codex'));
    expect(codex.mcpServers).toEqual([]);
    expect(codex.skills.map((s) => [s.name, s.description, s.file])).toEqual([
      ['commit', 'Commit well.', join(skills, 'commit', 'SKILL.md')],
      ['review', '', join(skills, 'review', 'SKILL.md')],
    ]);
    expect(codex.memory).toBe('Lead with the answer.\n\nRun npm test after edits.');

    const id = (name: string) => lib.view().mcpServers.find((s) => s.name === name)!.id;
    const custom = lib.forAgent(
      agent('codex', {
        [`mcp:${id('off')}`]: true,
        [`mcp:${id('github')}`]: true,
        [`skill:${join(skills, 'review')}`]: false,
        memory: false,
        'memory:codex': true,
      }),
    );
    expect(custom.mcpServers.map((s) => s.name)).toEqual(['github', 'off']);
    expect(custom.skills.map((s) => s.name)).toEqual(['commit']);
    expect(custom.memory).toBe('Run npm test after edits.');
    expect(lib.forAgent(agent('grok', { memory: false })).memory).toBeUndefined();
  });

  it("gives Harness Relay's own tool groups to the CLIs chosen, with browser on for all members by default, per-agent exceptions, and persistence", () => {
    const lib = new ToolLibrary(db);
    expect(lib.view().relayTools).toEqual([
      { group: 'browser', providers: [...PROVIDERS] },
      { group: 'computer', providers: [] },
      { group: 'mail', providers: [] },
      { group: 'calendar', providers: [] },
      ...['drive', 'obsidian', 'github', 'teams', 'slack'].map((group) => ({ group, providers: [] })),
    ]);
    expect(lib.view().gateway).toEqual({ available: false, reason: 'not-started' });
    expect(lib.forAgent(agent('claude')).relayGroups).toEqual(['browser']);
    expect(lib.forAgent(agent('codex', { 'relay:browser': false })).relayGroups).toEqual([]);

    lib.update({ relayTools: { browser: ['codex', 'claude'], mail: ['claude'] } });
    expect(lib.view().relayTools[0]).toEqual({ group: 'browser', providers: ['claude', 'codex'] });
    expect(lib.forAgent(agent('claude')).relayGroups).toEqual(['browser', 'mail']);
    expect(lib.forAgent(agent('codex')).relayGroups).toEqual(['browser']);
    expect(lib.forAgent(agent('codex', { 'relay:calendar': true, 'relay:browser': false })).relayGroups).toEqual(['calendar']);
    // Changing one group leaves the others.
    lib.update({ relayTools: { mail: [] } });
    expect(new ToolLibrary(db).view().relayTools.filter((g) => g.providers.length)).toEqual([
      { group: 'browser', providers: ['claude', 'codex'] },
    ]);
    // Explicitly disabling browser or switching it to on-demand persists across reload.
    lib.update({ relayTools: { browser: [] } });
    expect(new ToolLibrary(db).relayProviders('browser')).toEqual([]);
    lib.update({ relayToolsOnDemand: { browser: true } });
    expect(new ToolLibrary(db).view().relayTools[0]).toEqual({ group: 'browser', providers: [], onDemand: true });
    lib.update({ relayToolsOnDemand: { browser: false } });
    expect(new ToolLibrary(db).view().relayTools[0]).toEqual({ group: 'browser', providers: [] });
    lib.gatewayStatus = () => ({ available: true });
    expect(lib.view().gateway).toEqual({ available: true });
  });

  it('keeps one entry per app across retries and renames without replacing a custom server or granting a signed-out app', () => {
    const lib = new ToolLibrary(db);
    lib.saveServer('notion', { transport: 'http', url: 'https://example.org/own' });
    const name = lib.ensureApp('notion');
    expect(name).toBe('notion-2');
    expect(lib.ensureApp('notion')).toBe(name);
    expect(lib.mcpServer('notion')?.url).toBe('https://example.org/own');
    const { id, url } = lib.mcpServer(name)!;
    expect(lib.forAgent(agent('codex', { [`mcp:${id}`]: true })).mcpServers.map((s) => s.name)).not.toContain(name);
    lib.saveServer('workspace', { previousName: name, transport: 'http', url });
    expect(new ToolLibrary(db).ensureApp('notion')).toBe('workspace');
    lib.saveServer('workspace', { previousName: 'workspace', transport: 'http', url: 'https://example.org/new' });
    expect(lib.mcpServer('workspace')?.app).toBeUndefined();
    expect(lib.ensureApp('notion')).toBe(name);
  });

  it('keeps the browser set in Settings, shows it beside RELAY_BROWSER and the one in use, and forgets it when emptied', () => {
    const lib = new ToolLibrary(db);
    const defaultLocal = {
      enabled: false,
      mode: 'auto' as const,
      desktopAvailable: false,
      npxAvailable: false,
      chromeAvailable: false,
    };
    expect(lib.view().browser).toEqual({ localChrome: defaultLocal });
    expect(lib.browserPath()).toBeUndefined();
    lib.browserStatus = () => ({ env: '/opt/env-chrome', using: '/opt/my-chrome' });
    lib.update({ browser: '/opt/my-chrome' });
    expect(lib.browserPath()).toBe('/opt/my-chrome');
    expect(lib.view().browser).toEqual({
      path: '/opt/my-chrome',
      env: '/opt/env-chrome',
      using: '/opt/my-chrome',
      localChrome: defaultLocal,
    });
    expect(new ToolLibrary(db).browserPath()).toBe('/opt/my-chrome');
    // Other changes keep it; an empty one forgets it.
    lib.update({ memory: { all: 'notes' } });
    expect(new ToolLibrary(db).browserPath()).toBe('/opt/my-chrome');
    lib.update({ browser: '' });
    expect(new ToolLibrary(db).browserPath()).toBeUndefined();
    expect(new ToolLibrary(db).view().browser).toEqual({ localChrome: defaultLocal });
  });

  it('persists opt-in local browser mode (auto + loopback CDP), refuses remote or Relay-port URLs, and gates localChromeForTurn()', () => {
    const lib = new ToolLibrary(db);
    lib.localChromeProbe = () => ({ desktopAvailable: true, npxAvailable: true, chromeAvailable: true });
    lib.localChromeNpx = () => '/usr/bin/npx';
    lib.localChromeRelayPorts = () => [8787, 8789];

    // Off by default.
    expect(
      lib.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'edit',
        existingMcpNames: [],
      }),
    ).toBeUndefined();

    // Auto mode (Chrome 144+) attaches --autoConnect on interactive desktop turns, never unattended, never Copilot, and requires Full access for sandboxed CLIs.
    lib.update({ localChrome: true, localChromeMode: 'auto' });
    const autoSpec = lib.localChromeForTurn({
      provider: 'claude',
      hasBrowserAccess: true,
      unattended: false,
      permission: 'edit',
      existingMcpNames: [],
    });
    expect(autoSpec?.command).toBe('/usr/bin/npx');
    expect(autoSpec?.args).toEqual(['-y', 'chrome-devtools-mcp@latest', '--autoConnect', '--no-usage-statistics', '--no-performance-crux']);
    expect(
      lib.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: true,
        unattended: true,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();
    expect(
      lib.localChromeForTurn({
        provider: 'copilot',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();
    expect(
      lib.localChromeForTurn({
        provider: 'grok',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'edit',
        existingMcpNames: [],
      }),
    ).toBeUndefined();
    expect(
      lib.localChromeForTurn({
        provider: 'grok',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      })?.name,
    ).toBe('local_chrome');

    // CDP mode (Edge, Brave, Arc, Vivaldi, Chromium) rejects remote hosts, https, credentials, paths, and Harness Relay ports without mutating any field in memory.
    for (const bad of [
      'http://192.168.1.5:9222',
      'https://127.0.0.1:9222',
      'http://user:pass@127.0.0.1:9222',
      'http://127.0.0.1:9222/json',
      'http://127.0.0.1:8787',
    ]) {
      expect(() => lib.update({ memory: { all: 'should-not-stick' }, localChromeMode: 'cdp', localChromeCdpUrl: bad })).toThrow();
      expect(lib.localChromeMode()).toBe('auto');
      expect(lib.view().memory.all).toBe('');
    }

    // Valid loopback CDP URL persists across reload and passes --browserUrl to chrome-devtools-mcp.
    lib.update({ localChromeMode: 'cdp', localChromeCdpUrl: 'http://localhost:9333/' });
    expect(lib.view().browser.localChrome?.mode).toBe('cdp');
    expect(lib.view().browser.localChrome?.cdpUrl).toBe('http://localhost:9333');
    const reloaded = new ToolLibrary(db);
    reloaded.localChromeProbe = () => ({ desktopAvailable: true, npxAvailable: true, chromeAvailable: true });
    reloaded.localChromeNpx = () => '/usr/bin/npx';
    reloaded.localChromeRelayPorts = () => [8787];
    const cdpSpec = reloaded.localChromeForTurn({
      provider: 'codex',
      hasBrowserAccess: true,
      unattended: false,
      permission: 'edit',
      existingMcpNames: [],
    });
    expect(cdpSpec?.args).toEqual([
      '-y',
      'chrome-devtools-mcp@latest',
      '--browserUrl',
      'http://localhost:9333',
      '--no-usage-statistics',
      '--no-performance-crux',
    ]);

    // If Relay later binds the saved CDP port, localChromeForTurn() fails closed.
    reloaded.localChromeRelayPorts = () => [9333];
    expect(
      reloaded.localChromeForTurn({
        provider: 'codex',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();
  });

  it('checks new skill paths only, and marks skills it cannot use', () => {
    const dir = join(root, 'marks');
    const a = skill(join(dir, 'a'), 'name: same');
    const b = skill(join(dir, 'b'), 'name: same');
    const lib = new ToolLibrary(db);
    expect(en(() => lib.update({ skills: [{ path: join(dir, 'missing') }] }))).toThrow(/No skills/);
    lib.update({ skills: [{ path: a }, { path: b }, { path: a }] });
    rmSync(join(a, 'SKILL.md'));
    const view = lib.view().skills;
    expect(view.map((s) => [s.name, Boolean(s.problem)])).toEqual([
      ['a', true],
      ['same', false],
    ]);
    // A known path stays even though its SKILL.md is gone; agents just do not get it.
    lib.update({ skills: view.map((s) => ({ path: s.path, providers: s.providers })) });
    expect(lib.forAgent(agent('claude')).skills.map((s) => s.dir)).toEqual([b]);
  });

  it('offers the skills under a folder with their names, marking the ones already added', () => {
    const dir = join(root, 'offer');
    const one = skill(join(dir, 'one'), 'name: first\ndescription: >-\n  Does the\n  first thing.');
    const two = skill(join(dir, 'two'), 'description: no name');
    const lib = new ToolLibrary(db);
    lib.update({ skills: [{ path: one }] });
    expect(lib.scanSkills(dir)).toEqual([
      { path: one, name: 'first', description: 'Does the first thing.', added: true },
      { path: two, name: 'two', description: 'no name', added: false },
    ]);
    expect(lib.view().skills).toHaveLength(1);
  });

  it('reads data saved before items had CLIs', () => {
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('tool_library', ?)").run(
      JSON.stringify({
        mcpServers: [{ name: 'x', transport: 'stdio', command: 'x', args: [], url: '', env: [], headers: [], enabled: false }],
        skills: [{ path: '/nowhere', enabled: true }],
        memory: 'old notes',
      }),
    );
    const view = new ToolLibrary(db).view();
    expect(view.mcpServers[0]!.providers).toEqual([]);
    expect(view.skills[0]!.providers).toEqual(PROVIDERS);
    expect(view.memory).toEqual({
      all: 'old notes',
      claude: '',
      codex: '',
      grok: '',
      antigravity: '',
      copilot: '',
      muse: '',
      opencode: '',
      goose: '',
      cline: '',
      openhands: '',
      pi: '',
    });
  });

  it('grants MCP servers, skills, relay tools, shared/per-CLI memory, and scenario recommendations to configured custom ACP CLIs and prunes them on deletion', () => {
    const dir = join(root, 'custom-acp-tools');
    const s = skill(join(dir, 'deploy'), 'name: deploy\ndescription: Ship builds');
    let customList: Array<`acp:${string}`> = ['acp:qwen-code', 'acp:minimax'];
    const lib = new ToolLibrary(db, undefined, join(root, 'data'), () => customList);
    lib.browserStatus = () => ({ using: '/usr/bin/chromium' });

    // Default saveServer / update skills include configured custom ACP CLIs, and unknown custom ACPs are dropped.
    lib.saveServer('docs', { transport: 'http', url: 'https://docs.example.test/mcp' });
    expect(lib.view().mcpServers[0]!.providers).toEqual([...PROVIDERS, 'acp:qwen-code', 'acp:minimax']);

    lib.saveServer('acp-only', {
      transport: 'http',
      url: 'https://acp.example.test/mcp',
      providers: ['acp:qwen-code', 'acp:ghost' as `acp:${string}`],
    });
    expect(lib.view().mcpServers.find((m) => m.name === 'acp-only')!.providers).toEqual(['acp:qwen-code']);

    lib.update({
      skills: [{ path: s, providers: ['acp:qwen-code'] }],
      relayTools: { browser: ['acp:qwen-code'], mail: ['claude', 'acp:minimax'] },
      memory: { all: 'Global rule.', 'acp:qwen-code': 'Use Qwen style.', 'acp:ghost': 'Must be ignored.' },
    });

    // Reload from SQLite: configured custom ACP grants and memory persist; onDemandRelay stays clear when only custom ACP holds grant.
    const reloaded = new ToolLibrary(db, undefined, join(root, 'data'), () => customList);
    reloaded.browserStatus = () => ({ using: '/usr/bin/chromium' });
    const view = reloaded.view();
    expect(view.skills[0]!.providers).toEqual(['acp:qwen-code']);
    expect(view.relayTools.find((g) => g.group === 'browser')!.providers).toEqual(['acp:qwen-code']);
    expect(view.relayTools.find((g) => g.group === 'mail')!.providers).toEqual(['claude', 'acp:minimax']);
    expect(view.memory['acp:qwen-code']).toBe('Use Qwen style.');
    expect(view.memory['acp:minimax']).toBe('');
    expect('acp:ghost' in view.memory).toBe(false);

    // forAgent delivers MCP servers, skills, relay groups, and both global + per-CLI memory to custom ACP agents.
    const qwenTools = reloaded.forAgent(agent('acp:qwen-code'));
    expect(qwenTools.mcpServers.map((m) => m.name)).toEqual(['docs', 'acp-only']);
    expect(qwenTools.skills.map((sk) => sk.name)).toEqual(['deploy']);
    expect(qwenTools.relayGroups).toEqual(['browser']);
    expect(qwenTools.memory).toBe('Global rule.\n\nUse Qwen style.');

    // Per-member override can turn off per-CLI memory while keeping global memory.
    const qwenNoOwnMem = reloaded.forAgent(agent('acp:qwen-code', { 'memory:acp:qwen-code': false }));
    expect(qwenNoOwnMem.memory).toBe('Global rule.');

    // Applying a scenario recommendation with mode='always' includes all configured custom ACP CLIs by default.
    const applied = reloaded.applyRecommendations({ itemIds: ['skill:code-review', 'relay:browser'], mode: 'always' }, { browser: true });
    expect(applied.library.skills.find((sk) => sk.name === 'code-review')!.providers).toEqual([
      ...PROVIDERS,
      'acp:qwen-code',
      'acp:minimax',
    ]);
    expect(applied.library.relayTools.find((g) => g.group === 'browser')!.providers).toEqual([
      ...PROVIDERS,
      'acp:qwen-code',
      'acp:minimax',
    ]);

    // Applying a recommendation specifically to a single custom ACP CLI marks it 'always' in recommendationsView.
    const acpOnlyRec = reloaded.applyRecommendations(
      { itemIds: ['skill:code-review'], mode: 'always', providers: ['acp:qwen-code'] },
      { browser: true },
    );
    expect(acpOnlyRec.recommendations.items.find((i) => i.id === 'skill:code-review')!.status).toBe('always');

    // Pruning on deletion revokes all grants & per-CLI memory so re-adding the same slug never inherits stale permissions.
    expect(reloaded.pruneProvider('acp:qwen-code')).toBe(true);
    expect(reloaded.pruneProvider('acp:qwen-code')).toBe(false);
    customList = ['acp:minimax'];
    const afterPrune = new ToolLibrary(db, undefined, join(root, 'data'), () => customList);
    expect(afterPrune.view().mcpServers.find((m) => m.name === 'acp-only')!.providers).toEqual([]);
    expect(afterPrune.view().skills.find((sk) => sk.name === 'deploy')!.providers).toEqual([]);
    expect(afterPrune.view().relayTools.find((g) => g.group === 'browser')!.providers).not.toContain('acp:qwen-code');
    expect('acp:qwen-code' in afterPrune.view().memory).toBe(false);

    // Re-adding the same slug starts clean with zero inherited grants or memory.
    customList = ['acp:qwen-code', 'acp:minimax'];
    const readded = new ToolLibrary(db, undefined, join(root, 'data'), () => customList);
    const cleanTools = readded.forAgent(agent('acp:qwen-code'));
    expect(cleanTools.mcpServers).toEqual([]);
    expect(cleanTools.skills).toEqual([]);
    expect(cleanTools.relayGroups).toEqual([]);
    expect(cleanTools.memory).toBe('Global rule.');
  });

  it('keeps opt-in local Chrome disabled by default, persists toggles, and enforces interactive desktop & CLI rules', () => {
    const lib = new ToolLibrary(db);
    // Default off, probe defaults fail-closed.
    expect(lib.localChromeEnabled()).toBe(false);
    expect(lib.view().browser.localChrome).toEqual({
      enabled: false,
      mode: 'auto',
      desktopAvailable: false,
      npxAvailable: false,
      chromeAvailable: false,
    });

    // Enable and reload from SQLite to confirm persistence.
    const updated = lib.update({ localChrome: true });
    expect(updated.browser.localChrome?.enabled).toBe(true);
    const reloaded = new ToolLibrary(db);
    expect(reloaded.localChromeEnabled()).toBe(true);

    reloaded.localChromeProbe = () => ({ desktopAvailable: true, npxAvailable: true, chromeAvailable: true });
    reloaded.localChromeNpx = () => '/usr/bin/npx';

    // Interactive desktop turn with Browser access on Claude Code attaches local_chrome with telemetry disabled.
    const spec = reloaded.localChromeForTurn({
      provider: 'claude',
      hasBrowserAccess: true,
      unattended: false,
      permission: 'edit',
      existingMcpNames: [],
    });
    expect(spec).toEqual({
      name: 'local_chrome',
      transport: 'stdio',
      command: '/usr/bin/npx',
      args: ['-y', 'chrome-devtools-mcp@latest', '--autoConnect', '--no-usage-statistics', '--no-performance-crux'],
      url: '',
      env: {},
      headers: {},
    });

    // Never attached on unattended / scheduled runs.
    expect(
      reloaded.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: true,
        unattended: true,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();

    // Never attached when Browser tool group is not granted on the turn.
    expect(
      reloaded.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: false,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();

    // Copilot ACP does not accept stdio MCP servers.
    expect(
      reloaded.localChromeForTurn({
        provider: 'copilot',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();

    // Sandboxed stdio MCP CLIs (e.g. grok) require Full Access.
    expect(
      reloaded.localChromeForTurn({
        provider: 'grok',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'edit',
        existingMcpNames: [],
      }),
    ).toBeUndefined();
    expect(
      reloaded.localChromeForTurn({
        provider: 'grok',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      })?.name,
    ).toBe('local_chrome');

    // Never collides with a user-configured MCP server already named local_chrome.
    expect(
      reloaded.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: ['local_chrome'],
      }),
    ).toBeUndefined();

    // Headless server or missing npx refuses attachment.
    reloaded.localChromeProbe = () => ({ desktopAvailable: false, npxAvailable: true, chromeAvailable: true });
    expect(
      reloaded.localChromeForTurn({
        provider: 'claude',
        hasBrowserAccess: true,
        unattended: false,
        permission: 'full',
        existingMcpNames: [],
      }),
    ).toBeUndefined();

    // Turning it off disables immediately and persists.
    expect(reloaded.update({ localChrome: false }).browser.localChrome?.enabled).toBe(false);
    expect(new ToolLibrary(db).localChromeEnabled()).toBe(false);
  });
});

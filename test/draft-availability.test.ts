import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRAFT_APPS } from '../src/shared/apps';
import type { GithubConnection, HostedAppStatus, Provider, ProviderStatus, TeamsConnection } from '../src/shared/types';
import { draftAvailability } from '../src/server/connectors/draftAvailability';
import { openDatabase } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import type { HostedAppChecks } from '../src/server/connectors/hostedApps';

describe('apps that can be selected in a new draft', () => {
  const db = () => openDatabase(':memory:');
  let database: ReturnType<typeof db>, settings: SettingsStore, read: ReturnType<typeof draftAvailability>;
  let loggedIn: boolean | null, installed: boolean, usingStoredApiKey: boolean;
  const status = vi.fn<(provider: Provider) => Promise<ProviderStatus>>();
  const github = vi.fn<() => Promise<GithubConnection>>();
  const teams = vi.fn<() => Promise<TeamsConnection>>();
  const hosted = vi.fn<HostedAppChecks['check']>();
  beforeEach(() => {
    vi.resetAllMocks();
    status.mockImplementation(async (provider) => {
      const auth = { loggedIn };
      return {
        provider,
        bin: provider,
        auth,
        installed,
        usingStoredApiKey,
        accounts: [{ auth, id: '', label: '', usingStoredApiKey }],
      };
    });
    installed = true;
    loggedIn = true;
    usingStoredApiKey = false;
    database = db();
    settings = new SettingsStore(database);
    settings.tools.gatewayStatus = () => ({ available: true });
    teams.mockResolvedValue({ status: 'signed-out' });
    github.mockResolvedValue({ status: 'signed-out' });
    hosted.mockResolvedValue('not-found');
    read = draftAvailability(settings, settings.oauth, { status }, { status: teams }, { check: hosted }, github);
  });
  afterEach(() => database.close());
  it('returns only availability, and local checks never contact Slack, Teams or GitHub', async () => {
    const state = await read('read-only', 'local');
    expect(Object.keys(state).sort()).toEqual([...DRAFT_APPS].sort());
    expect(state).toEqual({
      mail: 'needs-connection',
      calendar: 'needs-connection',
      drive: 'needs-connection',
      notion: 'needs-connection',
      heptabase: 'needs-connection',
      obsidian: 'needs-connection',
      browser: 'needs-install',
      teams: 'unavailable',
      github: 'unavailable',
      slack: 'unavailable',
    });
    for (const probe of [github, teams, hosted, status]) expect(probe).not.toHaveBeenCalled();
  });
  it('requires a usable assistant, the team permission, an installed browser and a usable gateway transport', async () => {
    settings.tools.browserStatus = () => ({ using: 'fixture-browser' });
    const check = async () => (await read('read-only', 'browser')).browser;
    // Browser defaults to all members once installed, and requires an assistant when explicitly cleared.
    expect(await check()).toBe('ready');
    settings.tools.update({ relayTools: { browser: [] } });
    expect(await check()).toBe('needs-assistant');
    settings.tools.update({ relayTools: { browser: ['pi'] } });
    expect(await check()).toBe('needs-assistant');
    expect((await read('full', 'browser')).browser).toBe('ready');
    settings.tools.update({ relayTools: { browser: ['claude'] } });
    expect(await check()).toBe('ready');
    loggedIn = null;
    expect(await check()).not.toBe('ready');
    loggedIn = true;
    installed = false;
    expect(await check()).not.toBe('ready');
    installed = true;
    settings.tools.gatewayStatus = () => ({ available: true, reason: 'no-node' });
    expect(await check()).not.toBe('ready');
    settings.tools.update({ relayTools: { browser: ['codex'] } });
    expect(await check()).toBe('ready');
    settings.tools.gatewayStatus = () => ({ available: false, reason: 'not-started' });
    expect(await check()).toBe('unavailable');
  });
  it('accepts an assistant using its own model endpoint for Relay tools and still requires an official account for hosted Slack', async () => {
    loggedIn = false;
    settings.tools.browserStatus = () => ({ using: 'test-browser' });
    settings.tools.update({ relayTools: { browser: ['codex'] } });
    settings.backends.putEndpoint('local', { name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', models: ['demo'] });
    settings.updateAccount('codex', '', { defaultModel: 'local/demo' });
    expect((await read('read-only', 'browser')).browser).toBe('ready');
    expect((await read('read-only', 'slack')).slack).toBe('needs-connection');
    expect(hosted).not.toHaveBeenCalled();
    settings.backends.deleteEndpoint('local');
    loggedIn = true;
    expect((await read('read-only', 'browser')).browser).not.toBe('ready');
  });

  it('requires Grok sign-in or its own API key even with an available custom endpoint', async () => {
    settings.tools.browserStatus = () => ({ using: 'test-browser' });
    settings.tools.update({ relayTools: { browser: ['grok'] } });
    settings.backends.putEndpoint('local', { name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', models: ['demo'] });
    settings.updateAccount('grok', '', { defaultModel: 'local/demo' });
    const check = async () => (await read('full', 'browser')).browser;
    loggedIn = false;
    expect(await check()).toBe('needs-assistant');
    loggedIn = true;
    expect(await check()).toBe('ready');
    loggedIn = false;
    usingStoredApiKey = true;
    expect(await check()).toBe('ready');
    settings.backends.deleteEndpoint('local');
    expect(await check()).toBe('needs-assistant');
  });

  it.each(['linux', 'win32'] as const)('respects open-agent sandbox support on %s for both gateway and MCP apps', async (platform) => {
    read = draftAvailability(settings, settings.oauth, { status }, { status: teams }, { check: hosted }, github, platform);
    settings.tools.browserStatus = () => ({ using: 'browser' });
    settings.tools.update({ relayTools: { browser: ['opencode'] } });
    vi.spyOn(settings.tools, 'signedInAppServers').mockReturnValue([['opencode']]);
    expect(await read('read-only', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'needs-assistant' });
    expect(await read('full', 'local')).toMatchObject({ browser: 'ready', notion: 'ready' });
  });
  it('requires the macOS terminal switch and functioning sandbox for a restricted OpenHands assistant', async () => {
    const sandbox = vi.fn(async () => ({ ok: true }) as const);
    read = draftAvailability(settings, settings.oauth, { status }, { status: teams }, { check: hosted }, github, 'darwin', sandbox);
    vi.spyOn(settings.tools, 'signedInAppServers').mockReturnValue([['openhands']]);
    expect((await read('edit', 'notion')).notion).toBe('needs-assistant');
    expect(sandbox).not.toHaveBeenCalled();
    settings.update('openhands', { sandboxTerminal: true });
    expect((await read('edit', 'notion')).notion).toBe('ready');
  });

  it('requires each OAuth use and a selected calendar, respects revocation and leaves a separately connected CalDAV calendar usable', async () => {
    settings.tools.update({ relayTools: { mail: ['codex'], calendar: ['codex'], drive: ['codex'] } });
    const oauth = settings.oauth.store;
    oauth.saveClient('google', { clientId: 'test', secret: 'test' });
    const docScope = 'https://www.googleapis.com/auth/documents';
    const identity = { subject: 'sub', email: 'test@example.org' };
    const id = oauth.signedIn('google', identity, ['mail', 'documents', 'calendar'], [docScope], 'fixture', 1).id;
    expect(await read('edit', 'local')).toMatchObject({ mail: 'needs-connection', calendar: 'needs-connection', drive: 'ready' });
    settings.connectors.saveOAuthCalendar('calendar', {
      name: 'Calendar',
      url: 'https://calendar.example.test',
      oauth: id,
      email: identity.email,
    });
    const server = { host: 'example.test', port: 993, security: 'tls' } as const;
    settings.connectors.saveOAuthMail('mail', { name: 'Mail', imap: server, smtp: server, oauth: id, email: identity.email });
    expect(await read('edit', 'local')).toMatchObject({ mail: 'ready', calendar: 'ready', drive: 'ready' });
    oauth.setClientDisabled('google', true);
    expect(await read('edit', 'local')).toMatchObject({
      mail: 'needs-connection',
      calendar: 'needs-connection',
      drive: 'needs-connection',
    });
    oauth.setClientDisabled('google', false);
    oauth.needsSignIn(id, 'revoked');
    expect(await read('read-only', 'local')).toMatchObject({
      mail: 'needs-connection',
      calendar: 'needs-connection',
      drive: 'needs-connection',
    });
    settings.connectors.saveCalendar('other', {
      url: 'https://other.example.test',
      name: 'CalDAV',
      username: 'test',
      password: 'password',
    });
    expect((await read('read-only', 'calendar')).calendar).toBe('ready');
  });
  it('rechecks on-disk vaults and the assistants granted an official MCP connection', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-picker-')));
    try {
      mkdirSync(join(root, '.obsidian'));
      settings.tools.addObsidianVaults([root]);
      settings.tools.update({ relayTools: { obsidian: ['claude'] } });
      expect((await read('edit', 'obsidian')).obsidian).toBe('ready');
      rmSync(join(root, '.obsidian'), { recursive: true });
      expect((await read('edit', 'obsidian')).obsidian).toBe('needs-connection');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    settings.tools.ensureApp('notion');
    expect((await read('read-only', 'notion')).notion).toBe('needs-connection');
    vi.spyOn(settings.tools, 'signedInAppServers').mockReturnValue([[]]);
    expect((await read('edit', 'notion')).notion).toBe('needs-assistant');
    vi.mocked(settings.tools.signedInAppServers).mockReturnValue([['antigravity']]);
    expect((await read('edit', 'notion')).notion).toBe('ready');
    vi.mocked(settings.tools.signedInAppServers).mockReturnValue([['codex']]);
    expect((await read('edit', 'notion')).notion).toBe('ready');
  });
  it('separates missing, signed out, connected and failed probes, and prevents remote failure from hiding local results', async () => {
    settings.tools.update({ relayTools: { github: ['codex'], teams: ['codex'] } });
    github.mockResolvedValueOnce({ status: 'missing' });
    teams.mockResolvedValueOnce({ status: 'missing-module' });
    expect(await read('read-only')).toMatchObject({ github: 'needs-install', teams: 'needs-install' });
    github.mockRejectedValueOnce(Error('private hostname'));
    expect(await read('read-only')).toMatchObject({ github: 'unavailable', teams: 'needs-connection', mail: 'needs-connection' });
    github.mockResolvedValueOnce({ status: 'connected', login: 'private' });
    teams.mockResolvedValueOnce({ status: 'connected', account: 'private' });
    expect(await read('read-only')).toMatchObject({ github: 'ready', teams: 'ready' });
  });
  it('never reads a Slack profile on open and isolates failed providers from working ones', async () => {
    hosted.mockImplementation(async (_app, p, _account, mode): Promise<HostedAppStatus> => {
      if (p === 'claude') throw Error('offline');
      return mode === true ? 'connected' : 'available';
    });
    expect((await read('edit', 'slack')).slack).toBe('needs-verification');
    expect(hosted.mock.calls.every(([, , , mode]) => mode === 'draft')).toBe(true);
    expect((await read('edit', 'slack', true)).slack).toBe('ready');
    hosted.mockClear();
    vi.spyOn(settings.slackPosting, 'view').mockReturnValue({ status: 'connected', sender: 'private', workspace: 'private' });
    settings.tools.update({ relayTools: { slack: ['codex'] } });
    expect((await read('edit', 'slack')).slack).toBe('ready');
    expect(hosted).not.toHaveBeenCalled();
  });

  it('treats custom ACP harnesses as full-access-only for Relay gateway tools and sandbox-gated for remote MCP apps', async () => {
    const customProvider = 'acp:qwen-code' as const;
    settings.customAcp.save({
      id: 'qwen-code',
      name: 'Qwen Code',
      bin: process.execPath,
      args: [],
      authMode: 'own',
      probe: {
        verdict: 'pass',
        checkedAt: Date.now(),
        checks: [],
        capabilities: {
          sessionResume: true,
          loadSession: false,
          mcpHttp: true,
          imagePrompt: false,
          sandboxOk: true,
          modes: [],
          models: [],
          efforts: [],
          modelVia: 'none',
        },
      },
      warningsAcknowledged: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    settings.tools.browserStatus = () => ({ using: 'browser' });
    settings.tools.update({ relayTools: { browser: [customProvider] } });
    vi.spyOn(settings.tools, 'signedInAppServers').mockReturnValue([[customProvider]]);

    // Linux with working sandbox: browser (Relay gateway) is full-access-only, while Notion (HTTP MCP) works in edit too.
    const linuxOk = draftAvailability(
      settings,
      settings.oauth,
      { status },
      { status: teams },
      { check: hosted },
      github,
      'linux',
      async () => ({ ok: true }) as const,
    );
    expect(await linuxOk('edit', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'ready' });
    expect(await linuxOk('full', 'local')).toMatchObject({ browser: 'ready', notion: 'ready' });

    // Without sandbox (or on native Windows), even Notion MCP cannot run below full access for custom ACP.
    const linuxNoSandbox = draftAvailability(
      settings,
      settings.oauth,
      { status },
      { status: teams },
      { check: hosted },
      github,
      'linux',
      async () => ({ ok: false, reason: 'no bwrap' }) as const,
    );
    expect(await linuxNoSandbox('edit', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'needs-assistant' });
    expect(await linuxNoSandbox('full', 'local')).toMatchObject({ browser: 'ready', notion: 'ready' });

    const winRead = draftAvailability(
      settings,
      settings.oauth,
      { status },
      { status: teams },
      { check: hosted },
      github,
      'win32',
      async () => ({ ok: true }) as const,
    );
    expect(await winRead('edit', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'needs-assistant' });
    expect(await winRead('full', 'local')).toMatchObject({ browser: 'ready', notion: 'ready' });

    // A custom ACP harness whose own sandbox probe failed (sandboxOk: false) is refused below full access
    // even when the host OS sandbox itself is available (matching ProviderService.refusedBelowFullAccess).
    const saved = settings.customAcp.get('qwen-code')!;
    settings.customAcp.save({
      ...saved,
      probe: {
        ...saved.probe,
        capabilities: { ...saved.probe.capabilities, sandboxOk: false },
      },
      warningsAcknowledged: true,
    });
    expect(await linuxOk('read-only', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'needs-assistant' });
    expect(await linuxOk('edit', 'local')).toMatchObject({ browser: 'needs-assistant', notion: 'needs-assistant' });
    expect(await linuxOk('full', 'local')).toMatchObject({ browser: 'ready', notion: 'ready' });
  });
});

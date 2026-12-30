import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeTree } from '../src/server/fsRemove';

const root = mkdtempSync(join(tmpdir(), 'relay-providers-'));
process.env.RELAY_DATA_DIR = join(root, 'data');
// An open agent's home keeps its config read-only (the model lookups write one): taken apart as runs leave it.
afterAll(() => removeTree(root, { restore: true }));

const { openDatabase } = await import('../src/server/db');
const { copilotTokenAuth, loginMethodSpecs, orderLoginMethods, ProviderService, USAGE_TTL_MS } = await import('../src/server/providers');
const { t, withLang } = await import('../src/server/i18n');
const { SettingsStore } = await import('../src/server/settings');
const { CLOUD_PROVIDERS, OPEN_PROVIDERS, catalogFor } = await import('../src/shared/types');

describe("a CLI's status when it cannot run", () => {
  const providers = () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    return { settings, service: new ProviderService(settings) };
  };

  it('is "not installed" with no message of its own when the command is not found: Settings words it, with where to install it', async () => {
    const { settings, service } = providers();
    settings.update('grok', { bin: join(root, 'no-such-grok') });
    const status = await service.status('grok', true);
    expect(status).toMatchObject({ provider: 'grok', installed: false, bin: join(root, 'no-such-grok') });
    expect(status.auth.detail).toBeUndefined();
  });

  const posixIt = process.platform === 'win32' ? it.skip : it;
  posixIt('keeps the reason when the file is there but cannot run', async () => {
    const { settings, service } = providers();
    const bin = join(root, 'claude-not-runnable');
    writeFileSync(bin, '#!/bin/sh\necho 1.0.0\n');
    chmodSync(bin, 0o644);
    settings.update('claude', { bin });
    const status = await service.status('claude', true);
    expect(status.installed).toBe(false);
    expect(status.auth.detail).toMatch(/EACCES|permission/i);
  });
});

describe('a CLI older than Harness Relay supports', () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;
  // Codex 0.27 has no `app-server`: without a terminal it takes it for a prompt, opens its terminal
  // UI and fails ("Device not configured (os error 6)"); anything but `--version` fails so here.
  const setup = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'codex');
    const log = join(dir, 'starts');
    writeFileSync(
      bin,
      `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1" in\n  --version) echo "codex-cli 0.27.0" ;;\n  *) echo "Error: Device not configured (os error 6)" >&2; exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('codex', { bin });
    settings.setAgentHome(join(dir, 'homes'));
    const started = () => readFileSync(log, 'utf8').trim().split('\n');
    return { settings, service: new ProviderService(settings), started };
  };

  posixIt('is not installed but says it is too old, with its version and the one it needs, and is asked nothing else', async () => {
    const { service, started } = setup('too-old-status');
    const { MIN_VERSIONS } = await import('../src/shared/cliVersions');
    const status = await service.status('codex', true);
    expect(status).toMatchObject({ installed: false, tooOld: MIN_VERSIONS.codex, version: '0.27.0', auth: { loggedIn: null } });
    expect(status.accounts).toEqual([{ id: '', label: '', auth: { loggedIn: null }, usingStoredApiKey: false }]);
    // Not even `login status`.
    expect(started()).toEqual(['--version']);
  });

  posixIt('reads its version again at each status check, also when the program changed but kept its size and time', async () => {
    const { service, started } = setup('too-old-updated');
    const bin = join(root, 'too-old-updated', 'codex');
    // A time of whole milliseconds, which setting it again keeps exactly.
    const when = new Date('2026-01-01T00:00:00Z');
    utimesSync(bin, when, when);
    expect((await service.status('codex', true)).tooOld).toBeDefined();
    // Updated in place behind a shim that stays the same file (its size and time): as `npm update` leaves `codex.cmd`.
    writeFileSync(bin, readFileSync(bin, 'utf8').replace('codex-cli 0.27.0', 'codex-cli 9.27.0'));
    utimesSync(bin, when, when);
    const status = await service.status('codex', true);
    expect(status).toMatchObject({ installed: true, version: '9.27.0' });
    expect(status.tooOld).toBeUndefined();
    expect(started().filter((s) => s === '--version')).toHaveLength(2);
  });

  posixIt('is not installed, saying why, when it is killed as it starts (Codex 0.47 to 0.130 on macOS)', async () => {
    const dir = join(root, 'killed-at-start');
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'codex');
    writeFileSync(bin, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('codex', { bin });
    const status = await new ProviderService(settings).status('codex', true);
    expect(status).toMatchObject({ installed: false, auth: { loggedIn: null, detail: t().cliKilledAtStart('SIGKILL') } });
    expect(status.tooOld).toBeUndefined();
  });

  posixIt('has no usage, models or sign-in asked of it, and says why', async () => {
    const { service, started } = setup('too-old-asks');
    const usage = await service.usage('codex', '', true);
    expect(usage).toMatchObject({ limits: [], problem: 'cliTooOld' });
    const models = await service.models('codex', true);
    expect(models.source).toBe('builtin');
    expect(models.error).toBe(t().cliTooOld('OpenAI Codex', '0.27.0', (await import('../src/shared/cliVersions')).MIN_VERSIONS.codex!));
    await expect(service.assertNewEnough('codex')).rejects.toMatchObject({ status: 409 });
    await expect(service.logout('codex')).rejects.toMatchObject({ status: 409 });
    await expect(service.codexApiKeyLogin('sk-test')).rejects.toMatchObject({ status: 409 });
    expect(new Set(started())).toEqual(new Set(['--version']));
  });
});

describe('a signed-out account', () => {
  // What each CLI prints when its home has no sign-in (tried with the real ones).
  const SIGNED_OUT: Record<'claude' | 'codex' | 'grok' | 'muse', string> = {
    claude: `case "$1 $2" in
  "--version ") echo "2.1.323 (Claude Code)" ;;
  "auth status") echo '{\n  "loggedIn": false,\n  "authMethod": "none",\n  "apiProvider": "firstParty",\n  "loginExpiresAt": null\n}'; exit 1 ;;
esac`,
    codex: `case "$1 $2" in
  "--version ") echo "codex-cli 0.167.0" ;;
  "login status") echo "Not logged in" >&2; exit 1 ;;
esac`,
    grok: `case "$1" in
  --version) echo "grok 1.2.0" ;;
  models) printf 'You are not authenticated.\\n\\nDefault model: grok-4.6\\n' ;;
esac`,
    muse: `case "$1" in
  --version) echo "Muse Code 1.4.18 (1.4.18-R8587.1)" ;;
  usage) echo 'muse usage: not logged in: run \`muse login\` first' >&2; exit 1 ;;
esac`,
  };
  const posixIt = process.platform === 'win32' ? it.skip : it;

  for (const provider of ['claude', 'codex', 'grok', 'muse'] as const) {
    posixIt(`says only that it is signed out (${provider}), with nothing of the CLI's own words after the pill`, async () => {
      // A Meta API key in the environment would sign Muse Code in without asking it.
      vi.stubEnv('META_API_KEY', '');
      try {
        const dir = join(root, `signed-out-${provider}`);
        mkdirSync(dir, { recursive: true });
        const bin = join(dir, provider);
        writeFileSync(bin, `#!/bin/sh\n${SIGNED_OUT[provider]}\n`, { mode: 0o755 });
        const settings = new SettingsStore(openDatabase(':memory:'));
        settings.update(provider, { bin });
        settings.setAgentHome(join(dir, 'homes'));
        const status = await new ProviderService(settings).status(provider, true);
        expect(status.installed).toBe(true);
        expect(status.accounts).toEqual([{ id: '', label: '', auth: { loggedIn: false }, usingStoredApiKey: false }]);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  }
});

describe("Antigravity's sign-in", () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;

  posixIt(
    'signs the default account in with Google in its home, prints the link rather than open a browser, gives another account its key only, and never another sign-in',
    async () => {
      const { KeyOnlyAccountError } = await import('../src/server/providers');
      const { writeFakeAntigravity } = await import('./fake-antigravity');
      const { t } = await import('../src/server/i18n');
      const dir = join(root, 'antigravity-sign-in');
      mkdirSync(dir, { recursive: true });
      const bin = writeFakeAntigravity(join(dir, 'agy'));
      const logFile = join(dir, 'log.jsonl');
      vi.stubEnv('FAKE_AGY_LOG', logFile);
      vi.stubEnv('FAKE_AGY_CLI', join(__dirname, 'fixtures', 'antigravity', 'cli'));
      vi.stubEnv('FAKE_AGY_MODELS', 'models-signed-out.txt');
      vi.stubEnv('GEMINI_API_KEY', '');
      // Google Cloud's Application Default Credentials and an LLM gateway of agy's own (which could serve
      // any maker's models), which agy would take too: never passed on, in any letter case.
      vi.stubEnv('AGY_ADC_AUTH', '1');
      vi.stubEnv('agy_adc_auth', '1');
      vi.stubEnv('AGY_LLM_GATEWAY_URL', 'https://gateway.example.invalid');
      vi.stubEnv('AGY_LLM_GATEWAY_API_KEY', 'gw-key');
      vi.stubEnv('AGY_ACP_ENABLE_GATEWAY_AUTH', '1');
      // Nor another server for its key, which could serve any model.
      vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://elsewhere.example.invalid');
      // Not a sign-in of agy's: the agent's own commands keep it.
      vi.stubEnv('AGY_CLI_THEME', 'dark');
      try {
        const settings = new SettingsStore(openDatabase(':memory:'));
        settings.update('antigravity', { bin });
        settings.setAgentHome(join(dir, 'homes'));
        const team = settings.addAccount('antigravity', 'Team');
        for (const account of ['', team]) {
          const env = settings.env('antigravity', account);
          expect(
            Object.keys(env).filter((k) => /^agy_(adc_auth|llm_gateway_|acp_enable_gateway_auth)|^google_gemini_base_url$/i.test(k)),
          ).toEqual([]);
          expect(env.AGY_CLI_THEME).toBe('dark');
        }
        const service = new ProviderService(settings);
        const log = () =>
          existsSync(logFile)
            ? readFileSync(logFile, 'utf8')
                .trim()
                .split('\n')
                .map((l) => JSON.parse(l) as Record<string, any>)
            : [];
        const starts = () => log().filter((l) => l.start);

        // `agy models` answers only signed in, asked in the account's home (as HOME: only `agy acp` takes
        // --gemini-dir). The other account runs on its own key only: without one it is signed out, and agy
        // is not asked (the Google sign-in it keeps is the default account's), even when agy is signed in.
        vi.stubEnv('FAKE_AGY_MODELS', 'models.txt');
        const out = await service.status('antigravity', true);
        expect(out.accounts.map((a) => [a.id, a.auth.loggedIn])).toEqual([
          ['', true],
          [team, false],
        ]);
        expect(
          starts()
            .filter((l) => l.argv.includes('models'))
            .map((l) => l.env.HOME),
        ).toEqual([join(dir, 'homes', 'antigravity')]);
        vi.stubEnv('FAKE_AGY_MODELS', 'models-signed-out.txt');
        expect((await service.status('antigravity', true)).accounts[0]!.auth.loggedIn).toBe(false);
        expect(
          starts()
            .filter((l) => l.argv[0] === 'models')
            .every((l) => l.env.SSH_CONNECTION && l.env.HARNESS_RELAY_ANTIGRAVITY_HOME === null),
        ).toBe(true);
        expect(out).toMatchObject({ installed: true, version: '1.5.6' });
        vi.stubEnv('FAKE_AGY_MODELS', 'models.txt');
        expect((await service.status('antigravity', true)).accounts[0]!.auth).toEqual({ loggedIn: true });

        // Its sign-in prints the link and waits for the code the page shows.
        const view = service.startLogin('antigravity');
        expect(view.method).toBe('google');
        await vi.waitFor(() => expect(service.login('antigravity')?.wantsInput).toBe(true));
        expect(service.login('antigravity')?.urls).toEqual([
          'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test',
        ]);
        service.sendLoginInput('antigravity', '4/0Abc-code');
        await vi.waitFor(() => expect(service.login('antigravity')?.state).toBe('success'));
        const login = starts().find((l) => l.argv.includes('--login'))!;
        expect(login.argv).toEqual(['acp', '--login']);
        expect(login.env).toMatchObject({ HOME: join(dir, 'homes', 'antigravity'), SSH_CONNECTION: expect.any(String) });
        expect(log().find((l) => l.code)?.code).toBe('4/0Abc-code');
        // Another account's sign-in could replace the default one's in the keyring: it runs on its key only.
        expect(() => service.startLogin('antigravity', undefined, team)).toThrow(KeyOnlyAccountError);
        expect(() => service.startLogin('antigravity', undefined, team)).toThrow(t().antigravityAccountLogin);
        settings.updateAccount('antigravity', team, { apiKey: 'AIza-team' });
        service.invalidate('antigravity');
        expect((await service.status('antigravity', true)).accounts[1]).toMatchObject({
          auth: { loggedIn: true, method: 'API key' },
          usingStoredApiKey: true,
        });

        // Signing that account out drops nothing (the Google sign-in agy keeps is the default account's);
        // the default account signs out with agy's ACP logout, in its home.
        const before = starts().length;
        await service.logout('antigravity', team);
        expect(starts().length).toBe(before);
        await service.logout('antigravity');
        const logout = starts().at(-1)!;
        expect(logout.argv).toEqual(['acp', '--gemini-dir', join(dir, 'homes', 'antigravity', '.gemini')]);
        expect(log().at(-1)).toMatchObject({ method: 'logout' });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe("Copilot's sign-in", () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;

  posixIt(
    'signs each account in to GitHub with a device code in its own home, tells who it is signed in as, and signs out over ACP',
    async () => {
      const { writeFakeCopilot } = await import('./fake-copilot');
      const dir = join(root, 'copilot-sign-in');
      mkdirSync(dir, { recursive: true });
      const bin = writeFakeCopilot(join(dir, 'copilot'));
      const logFile = join(dir, 'log.jsonl');
      vi.stubEnv('FAKE_COPILOT_LOG', logFile);
      // A GitHub token in the server's environment is the default account's only.
      vi.stubEnv('GH_TOKEN', '');
      vi.stubEnv('GITHUB_TOKEN', '');
      vi.stubEnv('COPILOT_GITHUB_TOKEN', '');
      try {
        const settings = new SettingsStore(openDatabase(':memory:'));
        settings.update('copilot', { bin });
        settings.setAgentHome(join(dir, 'homes'));
        const team = settings.addAccount('copilot', 'Team');
        const service = new ProviderService(settings);
        const log = () =>
          existsSync(logFile)
            ? readFileSync(logFile, 'utf8')
                .trim()
                .split('\n')
                .map((l) => JSON.parse(l) as Record<string, any>)
            : [];
        const starts = () => log().filter((l) => l.start);
        const home = join(dir, 'homes', 'copilot');

        // Nobody signed in yet: a session it opens (in a home of its own, with the account's sign-in state) says so.
        let out = await service.status('copilot', true);
        expect(out).toMatchObject({ installed: true, version: '1.0.109' });
        expect(out.accounts.map((a) => [a.id, a.auth.loggedIn])).toEqual([
          ['', false],
          [team, false],
        ]);

        // Where it cannot keep the token (no credential store), it says so and exits 0: a failed sign-in.
        vi.stubEnv('FAKE_COPILOT_NO_KEYRING', '1');
        service.startLogin('copilot');
        await vi.waitFor(() => expect(service.login('copilot')?.state).toBe('failed'));
        expect(service.login('copilot')?.output).toContain('the token was not saved');
        expect((await service.status('copilot', true)).accounts[0]!.auth.loggedIn).toBe(false);
        vi.stubEnv('FAKE_COPILOT_NO_KEYRING', '');

        // Its device sign-in prints GitHub's link and code, in the account's home.
        const view = service.startLogin('copilot');
        expect(view.method).toBe('device');
        await vi.waitFor(() => expect(service.login('copilot')?.state).toBe('success'));
        expect(service.login('copilot')?.urls).toEqual(['https://github.com/login/device']);
        expect(service.login('copilot')?.codes).toEqual(['ABCD-1234']);
        const login = starts().find((l) => l.argv[0] === 'login')!;
        expect(login.argv).toEqual(['login', '--device-code']);
        expect(login.env.COPILOT_HOME).toBe(home);
        out = await service.status('copilot', true);
        expect(out.accounts[0]!.auth).toEqual({ loggedIn: true, account: 'octocat' });
        expect(out.accounts[1]!.auth.loggedIn).toBe(false);

        // Another account signs in in its own home; with a token of its own it runs on that.
        settings.updateAccount('copilot', team, { apiKey: 'github_pat_team' });
        service.invalidate('copilot');
        expect((await service.status('copilot', true)).accounts[1]).toMatchObject({
          auth: { loggedIn: true, method: 'GitHub token' },
          usingStoredApiKey: true,
        });
        expect(settings.env('copilot', team).COPILOT_GITHUB_TOKEN).toBe('github_pat_team');
        // A token is asked about too: one Copilot does not take (a classic token) is not signed in, though it is set.
        vi.stubEnv('FAKE_COPILOT_SIGNED_OUT', '1');
        service.invalidate('copilot');
        expect((await service.status('copilot', true)).accounts[1]!.auth.loggedIn).toBe(false);
        vi.stubEnv('FAKE_COPILOT_SIGNED_OUT', '');
        service.invalidate('copilot');
        // Any GitHub user's token opens a session, with Copilot or without (a codespace gives every program
        // one): it counts as signed in only once Copilot's headless server reports a plan for it.
        expect(log().some((l) => l.method === 'account.getQuota')).toBe(true);
        const noPlan = 'Request account.getQuota failed with message: not found';
        vi.stubEnv('FAKE_COPILOT_NO_PLAN', noPlan);
        service.invalidate('copilot');
        expect((await service.status('copilot', true)).accounts[1]!.auth).toEqual({
          loggedIn: null,
          method: 'GitHub token',
          detail: t().copilotTokenUnconfirmed(noPlan),
        });
        vi.stubEnv('FAKE_COPILOT_NO_PLAN', '');
        service.invalidate('copilot');

        // The status asked Copilot itself: a session in a home of its own, never the account's, with no prompt.
        const asks = starts().filter((l) => l.argv.join(' ') === '--acp --disable-client-telemetry');
        expect(asks.length).toBeGreaterThan(0);
        expect(asks.every((l) => l.env.COPILOT_HOME !== home)).toBe(true);
        expect(log().some((l) => l.method === 'session/prompt')).toBe(false);

        // The default account signs out with Copilot's ACP logout, in its home.
        await service.logout('copilot');
        const logout = starts()
          .filter((l) => l.env.COPILOT_HOME === home)
          .at(-1)!;
        expect(logout.argv).toEqual(['--acp', '--disable-client-telemetry']);
        expect(log().filter((l) => l.method === 'logout')).toHaveLength(1);
        expect((await service.status('copilot', true)).accounts[0]!.auth.loggedIn).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe('Copilot on a GitHub token from its environment', () => {
  it('counts as signed in only once Copilot reports a plan for the token', () => {
    const method = 'GitHub token';
    expect(copilotTokenAuth({ limits: [{ span: 'month', kind: 'premiumRequests', usedPercent: 10 }] })).toEqual({ loggedIn: true, method });
    expect(copilotTokenAuth({ plan: 'business', limits: [], none: 'noData' })).toEqual({ loggedIn: true, method });
    expect(copilotTokenAuth({ limits: [], none: 'unlimited' })).toEqual({ loggedIn: true, method });
    // Copilot says the token signs nobody in.
    expect(copilotTokenAuth({ limits: [], none: 'signedOut' })).toEqual({ loggedIn: false });
    // No plan, an error, no answer: not known, never signed in.
    expect(copilotTokenAuth({ limits: [], none: 'noData' })).toEqual({
      loggedIn: null,
      method,
      detail: t().copilotTokenUnconfirmed(undefined),
    });
    expect(copilotTokenAuth({ limits: [], error: 'HTTP 404' })).toEqual({
      loggedIn: null,
      method,
      detail: t().copilotTokenUnconfirmed('HTTP 404'),
    });
    expect(copilotTokenAuth({ limits: [], problem: 'timedOut' })).toMatchObject({ loggedIn: null });
  });
});

describe("Muse Code's sign-in", () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;

  posixIt(
    "asks `muse usage` in the account's own folders, signs the default account in with Muse's device code, and gives another account its key only",
    async () => {
      const { KeyOnlyAccountError } = await import('../src/server/providers');
      const { writeFakeMuse } = await import('./fake-muse');
      const { t } = await import('../src/server/i18n');
      const dir = join(root, 'muse-sign-in');
      mkdirSync(dir, { recursive: true });
      const bin = writeFakeMuse(join(dir, 'muse'));
      const logFile = join(dir, 'log.jsonl');
      vi.stubEnv('FAKE_MUSE_LOG', logFile);
      vi.stubEnv('FAKE_MUSE_CLI', join(__dirname, 'fixtures', 'muse', 'cli'));
      vi.stubEnv('FAKE_MUSE_USAGE', 'usage-signed-out.txt');
      vi.stubEnv('FAKE_MUSE_LOGIN_MS', '300');
      vi.stubEnv('META_API_KEY', '');
      try {
        const settings = new SettingsStore(openDatabase(':memory:'));
        settings.update('muse', { bin });
        settings.setAgentHome(join(dir, 'homes'));
        const team = settings.addAccount('muse', 'Team');
        const service = new ProviderService(settings);
        const home = join(dir, 'homes', 'muse');
        const log = () =>
          existsSync(logFile)
            ? readFileSync(logFile, 'utf8')
                .trim()
                .split('\n')
                .map((l) => JSON.parse(l) as Record<string, any>)
            : [];
        const starts = () => log().filter((l) => l.start);
        // Muse's own folders are the account's home's, as its XDG folders; no variable of Harness Relay's reaches it.
        const folders = {
          XDG_CONFIG_HOME: join(home, 'config'),
          XDG_DATA_HOME: join(home, 'data'),
          HARNESS_RELAY_MUSE_HOME: null,
          HARNESS_RELAY_MUSE_KEY_ONLY: null,
        };

        // Signed out, `muse usage` says so. The other account runs on its own key only: without one it is
        // signed out, and muse is not asked (the Meta sign-in it keeps in the keychain is the default account's).
        const out = await service.status('muse', true);
        expect(out).toMatchObject({ installed: true, version: '1.4.18' });
        expect(out.accounts.map((a) => [a.id, a.auth])).toEqual([
          ['', { loggedIn: false }],
          [team, { loggedIn: false }],
        ]);
        expect(
          starts()
            .filter((l) => l.argv[0] === 'usage')
            .map((l) => l.env),
        ).toEqual([{ ...folders, MUSE_DISABLE_APPROVAL_JUDGE: null, META_API_KEY: false }]);
        // Signed in (here with a key it keeps itself), it answers with its allowance.
        vi.stubEnv('FAKE_MUSE_USAGE', 'usage-key.txt');
        expect((await service.status('muse', true)).accounts[0]!.auth).toEqual({
          loggedIn: true,
          detail: 'No subscription allowance (api_key)',
        });
        // With a Meta API key it is signed in without being asked.
        const usage = () => starts().filter((l) => l.argv[0] === 'usage').length;
        const asked = usage();
        vi.stubEnv('META_API_KEY', 'meta-own');
        expect((await service.status('muse', true)).accounts[0]!.auth).toEqual({ loggedIn: true, method: 'API key' });
        expect(usage()).toBe(asked);
        vi.stubEnv('META_API_KEY', '');

        // Its sign-in prints a link and a code to check, and ends once the code is approved.
        const view = service.startLogin('muse');
        expect(view.method).toBe('meta');
        await vi.waitFor(() => expect(service.login('muse')?.urls).toEqual(['https://auth.meta.com/oauth/device/?code=ABCD-EFGH']));
        expect(service.login('muse')).toMatchObject({ codes: ['ABCD-EFGH'], wantsInput: false });
        await vi.waitFor(() => expect(service.login('muse')?.state).toBe('success'));
        const login = starts().find((l) => l.argv[0] === 'login')!;
        expect(login.argv).toEqual(['login']);
        expect(login.env).toMatchObject(folders);
        // Another account's sign-in could replace the default one's in the keychain: it runs on its key only.
        expect(() => service.startLogin('muse', undefined, team)).toThrow(KeyOnlyAccountError);
        expect(() => service.startLogin('muse', undefined, team)).toThrow(t().museAccountLogin);
        settings.updateAccount('muse', team, { apiKey: 'meta-team' });
        service.invalidate('muse');
        expect((await service.status('muse', true)).accounts[1]).toMatchObject({
          auth: { loggedIn: true, method: 'API key' },
          usingStoredApiKey: true,
        });

        // Signing that account out drops nothing (the Meta sign-in muse keeps is the default account's);
        // the default account signs out with `muse logout`, in its folders.
        const count = starts().length;
        expect(await service.logout('muse', team)).toBe('');
        expect(starts().length).toBe(count);
        expect(await service.logout('muse')).toBe('no stored Meta credential to remove');
        const logout = starts().at(-1)!;
        expect(logout.argv).toEqual(['logout']);
        expect(logout.env).toMatchObject(folders);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe('accounts of a CLI', () => {
  // A stand-in for `claude` that keeps its sign-in in its home, as the real one does.
  const FAKE_CLAUDE = `#!/bin/sh
home="$CLAUDE_CONFIG_DIR"
case "$1 $2" in
  "--version ") echo "2.1.323 (Claude Code)" ;;
  "auth status")
    if [ -f "$home/signed-in" ]; then printf '{"loggedIn": true, "email": "%s", "authMethod": "claude.ai"}\\n' "$(cat "$home/signed-in")"
    else echo '{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}'; fi ;;
  "auth login") echo "work@example.com" > "$home/signed-in"; echo "Logged in" ;;
  "auth logout") rm -f "$home/signed-in"; echo "Logged out" ;;
esac
`;
  const posixIt = process.platform === 'win32' ? it.skip : it;

  posixIt('keeps no status that was being asked when an account changed, so the next one has it', async () => {
    const dir = join(root, 'changed-while-asked');
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'claude');
    writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('claude', { bin });
    settings.setAgentHome(join(dir, 'homes'));
    const service = new ProviderService(settings);

    // Asked before the account is added (and the status invalidated, as the route does), answered after.
    const asking = service.status('claude');
    expect(service.status('claude')).toBe(asking);
    const work = settings.addAccount('claude', 'Work');
    service.invalidate('claude');
    const afterChange = service.status('claude');
    expect(afterChange).not.toBe(asking);
    expect(service.status('claude')).toBe(afterChange);
    expect((await asking).accounts.map((a) => a.id)).toEqual(['']);
    // Not kept: the next status, not forced, asks again instead of giving that answer for 20 s.
    const next = await service.status('claude');
    expect(next.accounts.map((a) => a.id)).toEqual(['', work]);
    // A cached answer keeps the time of the check it came from; a forced one is checked anew.
    expect((await service.status('claude')).checkedAt).toBe(next.checkedAt);
    const forced = service.status('claude', true);
    expect(forced).not.toBe(afterChange);
    expect(service.status('claude')).toBe(forced);
    expect((await forced).checkedAt).toBeGreaterThan(next.checkedAt!);
    expect((await asking).checkedAt).toBeLessThanOrEqual(next.checkedAt!);

    // The clock set back: each new check is still dated later, so it still wins in the chat.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 60_000);
    try {
      expect((await service.status('claude', true)).checkedAt).toBeGreaterThan(next.checkedAt!);
    } finally {
      clock.mockRestore();
    }
  });

  posixIt('checks, signs in and signs out each account in its own home', async () => {
    const dir = join(root, 'accounts');
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'claude');
    writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('claude', { bin });
    settings.setAgentHome(join(dir, 'homes'));
    const work = settings.addAccount('claude', 'Work');
    const service = new ProviderService(settings);
    writeFileSync(join(settings.env('claude').CLAUDE_CONFIG_DIR!, 'signed-in'), 'me@example.com');

    const status = await service.status('claude', true);
    expect(status).toMatchObject({ installed: true, version: '2.1.323', auth: { loggedIn: true, account: 'me@example.com' } });
    expect(status.accounts).toEqual([
      { id: '', label: '', auth: { loggedIn: true, method: 'claude.ai', account: 'me@example.com' }, usingStoredApiKey: false },
      { id: work, label: 'Work', auth: { loggedIn: false }, usingStoredApiKey: false },
    ]);

    // Signing the other account in leaves the default one as it was.
    const login = service.startLogin('claude', 'claudeai', work);
    expect(login).toMatchObject({ provider: 'claude', account: work, state: 'running' });
    expect(service.login('claude')).toBeNull();
    await vi.waitFor(() => expect(service.login('claude', work)?.state).toBe('success'));
    const after = await service.status('claude');
    expect(after.accounts.map((a) => [a.id, a.auth.loggedIn, a.auth.account])).toEqual([
      ['', true, 'me@example.com'],
      [work, true, 'work@example.com'],
    ]);

    await service.logout('claude', work);
    expect((await service.status('claude')).accounts.map((a) => a.auth.loggedIn)).toEqual([true, false]);
    service.forgetLogin('claude', work);
    expect(service.login('claude', work)).toBeNull();
  });

  it("asks each account's home for the CLI's own defaults, and layers that account's defaults over them", async () => {
    vi.stubEnv('ANTHROPIC_MODEL', '');
    vi.stubEnv('CLAUDE_CODE_EFFORT_LEVEL', '');
    try {
      const settings = new SettingsStore(openDatabase(':memory:'));
      settings.setAgentHome(join(root, 'model-homes'));
      // Not installed: their models are the built-in lists, and no CLI runs.
      settings.update('codex', { bin: join(root, 'no-such-codex') });
      settings.update('grok', { bin: join(root, 'no-such-grok-models') });
      for (const p of OPEN_PROVIDERS) settings.update(p, { bin: join(root, `no-such-${p}-models`) });
      const work = settings.addAccount('claude', 'Work');
      const team = settings.addAccount('grok', 'Team');
      writeFileSync(
        join(settings.env('claude').CLAUDE_CONFIG_DIR!, 'settings.json'),
        JSON.stringify({ model: 'opus', effortLevel: 'high' }),
      );
      writeFileSync(join(settings.env('claude', work).CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
      settings.updateAccount('claude', work, { defaultEffort: 'low' });
      const service = new ProviderService(settings);

      const own = await service.models('claude');
      expect(own).toMatchObject({ cliDefaultModel: 'opus', cliDefaultEffort: 'high', defaultModel: 'opus', defaultEffort: 'high' });
      expect(own.account).toBeUndefined();
      expect(await service.models('claude', false, work)).toMatchObject({
        account: work,
        cliDefaultModel: 'sonnet',
        defaultModel: 'sonnet',
        defaultEffort: 'low',
      });
      // A change to an account's defaults shows at once, without asking the CLI again.
      settings.updateAccount('claude', work, { defaultModel: 'haiku' });
      expect((await service.models('claude', false, work)).defaultModel).toBe('haiku');
      expect((await service.models('claude')).defaultModel).toBe('opus');
      // An account the CLI does not have is the default account.
      const gone = await service.models('claude', false, 'gone');
      expect([gone.account, gone.cliDefaultModel]).toEqual([undefined, 'opus']);

      const all = await service.modelsAll();
      expect(all.map((m) => [m.provider, m.account ?? ''])).toEqual([
        ['claude', ''],
        ['claude', work],
        ['codex', ''],
        ['grok', ''],
        ['grok', team],
        ['antigravity', ''],
        ['copilot', ''],
        ['muse', ''],
        ...OPEN_PROVIDERS.map((p) => [p, '']),
      ]);
      expect(catalogFor(all, 'claude', work)?.defaultModel).toBe('haiku');
      expect(catalogFor(all, 'claude')?.defaultModel).toBe('opus');
      expect(catalogFor(all, 'claude', 'gone')?.defaultModel).toBe('opus');
      expect(catalogFor(all, 'codex', work)).toMatchObject({ provider: 'codex' });
      expect(catalogFor([], 'claude')).toBeUndefined();

      // Kept for ten minutes, per account, until the CLI's settings change.
      writeFileSync(join(settings.env('claude', work).CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ model: 'fable' }));
      expect((await service.models('claude', false, work)).cliDefaultModel).toBe('sonnet');
      expect((await service.models('claude', true, work)).cliDefaultModel).toBe('fable');
      writeFileSync(join(settings.env('claude').CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
      writeFileSync(join(settings.env('claude', work).CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ model: 'opus' }));
      service.invalidate('claude');
      // Every account of that CLI is asked again.
      expect((await service.models('claude')).cliDefaultModel).toBe('sonnet');
      expect((await service.models('claude', false, work)).cliDefaultModel).toBe('opus');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // A stand-in for `grok models` that counts its runs in its home and names its model after the count.
  // Its version is not a question about models, and not counted.
  const COUNTING_GROK = `#!/bin/sh
[ "$1" = "--version" ] && { echo "grok 99.0.0"; exit 0; }
n=$(cat "$GROK_HOME/runs" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$GROK_HOME/runs"
echo "  - grok-run-$n"
`;

  posixIt("asks every account of a CLI again when that CLI's models are invalidated, and no other CLI's", async () => {
    const dir = join(root, 'invalidate');
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'grok');
    writeFileSync(bin, COUNTING_GROK, { mode: 0o755 });
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.setAgentHome(join(dir, 'homes'));
    settings.update('grok', { bin });
    const team = settings.addAccount('grok', 'Team');
    const service = new ProviderService(settings);
    const ids = async (account = '') => (await service.models('grok', false, account)).models.map((m) => m.id);
    expect([await ids(), await ids(team)]).toEqual([['grok-run-1'], ['grok-run-1']]);
    expect([await ids(), await ids(team)]).toEqual([['grok-run-1'], ['grok-run-1']]); // kept
    service.invalidate('claude');
    expect([await ids(), await ids(team)]).toEqual([['grok-run-1'], ['grok-run-1']]);
    service.invalidate('grok');
    expect([await ids(), await ids(team)]).toEqual([['grok-run-2'], ['grok-run-2']]);
    service.invalidate();
    expect(await ids(team)).toEqual(['grok-run-3']);
  });

  it('lists every account as unknown when the CLI is not installed', async () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('grok', { bin: join(root, 'no-such-grok-either') });
    const team = settings.addAccount('grok', 'Team');
    settings.updateAccount('grok', team, { apiKey: 'xai-team-key' });
    const status = await new ProviderService(settings).status('grok', true);
    expect(status.installed).toBe(false);
    expect(status.accounts).toEqual([
      { id: '', label: '', auth: { loggedIn: null }, usingStoredApiKey: false },
      { id: team, label: 'Team', auth: { loggedIn: null }, usingStoredApiKey: true },
    ]);
  });
});

describe("each account's plan usage", () => {
  type Ask = NonNullable<ConstructorParameters<typeof ProviderService>[1]>;
  const setup = () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.setAgentHome(join(root, 'usage-homes'));
    const envs: NodeJS.ProcessEnv[] = [];
    let n = 0;
    const ask = vi.fn<Ask>(async (_p, _bin, env) => {
      envs.push(env);
      n++;
      return { plan: `plan ${n}`, limits: [{ usedPercent: n }] };
    });
    return { settings, service: new ProviderService(settings, ask), ask, envs };
  };

  it("asks each account's CLI in that account's own home, and keeps each answer a while", async () => {
    const { settings, service, ask, envs } = setup();
    const work = settings.addAccount('claude', 'Work');
    expect(await service.usage('claude')).toMatchObject({ provider: 'claude', account: '', plan: 'plan 1', limits: [{ usedPercent: 1 }] });
    expect(await service.usage('claude', work)).toMatchObject({ provider: 'claude', account: work, plan: 'plan 2' });
    expect(envs[1]!.CLAUDE_CONFIG_DIR).toBe(settings.env('claude', work).CLAUDE_CONFIG_DIR);
    expect(envs[1]!.CLAUDE_CONFIG_DIR).not.toBe(envs[0]!.CLAUDE_CONFIG_DIR);

    // Kept: not asked again, for either account.
    expect((await service.usage('claude')).plan).toBe('plan 1');
    expect((await service.usage('claude', work)).plan).toBe('plan 2');
    expect(ask).toHaveBeenCalledTimes(2);

    // Asked again on request, for that account only; and after a sign-in changed (`invalidate`).
    expect((await service.usage('claude', work, true)).plan).toBe('plan 3');
    expect((await service.usage('claude')).plan).toBe('plan 1');
    service.invalidate('claude');
    expect((await service.usage('claude')).plan).toBe('plan 4');
    // Another CLI's answers are not dropped with it.
    await service.usage('codex');
    service.invalidate('claude');
    await service.usage('codex');
    expect(ask).toHaveBeenCalledTimes(5);
  });

  it('asks once for requests that come while an ask is under way, Check again included', async () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    let release: () => void = () => undefined;
    const ask = vi.fn<Ask>(() => new Promise((resolve) => (release = () => resolve({ limits: [{ usedPercent: 7 }] }))));
    const service = new ProviderService(settings, ask);
    const first = service.usage('grok');
    const second = service.usage('grok', '', true);
    release();
    expect(await first).toEqual(await second);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("gives an account of a CLI that signs in with its key only no plan without its key, without asking (the CLI would answer for the default account's sign-in)", async () => {
    const { settings, service, ask } = setup();
    vi.stubEnv('GEMINI_API_KEY', '');
    try {
      const team = settings.addAccount('antigravity', 'Team');
      expect(await service.usage('antigravity', team)).toMatchObject({ account: team, limits: [], none: 'signedOut' });
      expect(ask).not.toHaveBeenCalled();
      settings.updateAccount('antigravity', team, { apiKey: 'AIza_team' });
      service.invalidate('antigravity');
      await service.usage('antigravity', team);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0]![2].GEMINI_API_KEY).toBe('AIza_team');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gives an open agent no plan, without asking', async () => {
    const { service, ask } = setup();
    expect(await service.usage('opencode')).toMatchObject({ provider: 'opencode', limits: [], none: 'notReported' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('says when the CLI is not there with a code the UI words, no translated text being kept for every browser', async () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('codex', { bin: join(root, 'no-such-codex') });
    const usage = await new ProviderService(settings).usage('codex');
    expect(usage).toMatchObject({ provider: 'codex', limits: [], problem: 'cliMissing' });
    expect(usage.error).toBeUndefined();
  });

  it('asks again once an answer is older than USAGE_TTL_MS', async () => {
    const { service, ask } = setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse('2026-11-13T12:00:00Z'));
      await service.usage('grok');
      vi.setSystemTime(Date.now() + USAGE_TTL_MS - 1);
      await service.usage('grok');
      expect(ask).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 2);
      expect((await service.usage('grok')).plan).toBe('plan 2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops an ask under way when its CLI is invalidated or its account removed, and asks anew after', async () => {
    const settings = new SettingsStore(openDatabase(':memory:'));
    const signals: AbortSignal[] = [];
    const ask = vi.fn<Ask>((_p, _bin, _env, signal) => {
      signals.push(signal!);
      return new Promise((resolve) => signal!.addEventListener('abort', () => resolve({ limits: [] }), { once: true }));
    });
    const service = new ProviderService(settings, ask);
    void service.usage('claude');
    service.invalidate('claude');
    expect(signals[0]!.aborted).toBe(true);
    const work = settings.addAccount('claude', 'Work');
    void service.usage('claude', work);
    expect(ask).toHaveBeenCalledTimes(2);
    service.forgetLogin('claude', work);
    expect(signals[1]!.aborted).toBe(true);
    void service.usage('claude');
    expect(ask).toHaveBeenCalledTimes(3);
    expect(signals[2]!.aborted).toBe(false);
    service.invalidate();
    expect(signals[2]!.aborted).toBe(true);
  });

  // A stand-in `claude` signed in as the address its home's `who` file names.
  const posixIt = process.platform === 'win32' ? it.skip : it;
  posixIt(
    'asks again once a status check finds the account signed in as someone else (in a terminal, say), and not otherwise',
    async () => {
      const dir = join(root, 'usage-sign-in');
      mkdirSync(dir, { recursive: true });
      const who = join(dir, 'who');
      const bin = join(dir, 'claude');
      writeFileSync(
        bin,
        `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('2.1.323 (Claude Code)'); process.exit(0); }
console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: fs.readFileSync(${JSON.stringify(who)}, 'utf8').trim() }));
`,
        { mode: 0o755 },
      );
      writeFileSync(who, 'me@example.com');
      const settings = new SettingsStore(openDatabase(':memory:'));
      settings.update('claude', { bin });
      let n = 0;
      const ask = vi.fn<Ask>(async () => ({ plan: `plan ${++n}`, limits: [] }));
      const service = new ProviderService(settings, ask);

      await service.status('claude', true);
      expect((await service.usage('claude')).plan).toBe('plan 1');
      await service.status('claude', true);
      expect((await service.usage('claude')).plan).toBe('plan 1');
      writeFileSync(who, 'someone-else@example.com');
      await service.status('claude', true);
      expect((await service.usage('claude')).plan).toBe('plan 2');
    },
  );
});

describe('cloud agent login methods ordering', () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;

  it('orders browser sign-in first and device-code sign-in second whenever both exist, leaving single-flow providers unchanged', () => {
    const frozenPair = Object.freeze([
      { id: 'device', kind: 'device' as const },
      { id: 'browser', kind: 'browser' as const },
    ]);
    const orderedPair = orderLoginMethods(frozenPair);
    expect(orderedPair.map((m) => m.id)).toEqual(['browser', 'device']);
    // Does not mutate the input array.
    expect(frozenPair.map((m) => m.id)).toEqual(['device', 'browser']);
    expect(orderedPair).not.toBe(frozenPair);

    expect(
      orderLoginMethods([
        { id: 'extra', kind: 'other' as const },
        { id: 'device', kind: 'device' as const },
        { id: 'browser', kind: 'browser' as const },
      ]).map((m) => m.id),
    ).toEqual(['browser', 'device', 'extra']);

    // Providers without both keep their original order unchanged.
    expect(orderLoginMethods([{ id: 'device', kind: 'device' as const }]).map((m) => m.id)).toEqual(['device']);
    expect(orderLoginMethods([{ id: 'browser', kind: 'browser' as const }]).map((m) => m.id)).toEqual(['browser']);
    expect(
      orderLoginMethods([
        { id: 'claudeai', kind: 'other' as const },
        { id: 'console', kind: 'other' as const },
      ]).map((m) => m.id),
    ).toEqual(['claudeai', 'console']);
    expect(orderLoginMethods([])).toEqual([]);
  });

  it('lists browser sign-in before device code for Codex and Grok in both languages and keeps other providers unchanged', () => {
    const service = new ProviderService(new SettingsStore(openDatabase(':memory:')));

    for (const lang of ['zh-TW', 'en'] as const) {
      withLang(lang, () => {
        expect(service.loginMethods('codex').map((m) => m.id)).toEqual(['browser', 'device']);
        expect(service.loginMethods('grok').map((m) => m.id)).toEqual(['oauth', 'device']);
        expect(service.loginMethods('claude').map((m) => m.id)).toEqual(['claudeai', 'console']);
        expect(service.loginMethods('antigravity').map((m) => m.id)).toEqual(['google']);
        expect(service.loginMethods('copilot').map((m) => m.id)).toEqual(['device']);
        expect(service.loginMethods('muse').map((m) => m.id)).toEqual(['meta']);

        for (const p of OPEN_PROVIDERS) expect(service.loginMethods(p)).toEqual([]);
        expect(service.loginMethods('acp:custom')).toEqual([]);

        if (lang === 'zh-TW') {
          expect(service.loginMethods('codex').map((m) => m.label)).toEqual(['ChatGPT 瀏覽器登入', 'ChatGPT 裝置碼']);
          expect(service.loginMethods('grok').map((m) => m.label)).toEqual(['xAI 瀏覽器登入', 'xAI 裝置碼']);
        } else {
          expect(service.loginMethods('codex').map((m) => m.label)).toEqual(['ChatGPT browser sign-in', 'ChatGPT device code']);
          expect(service.loginMethods('grok').map((m) => m.label)).toEqual(['xAI browser sign-in', 'xAI device code']);
        }
      });
    }

    for (const p of CLOUD_PROVIDERS) {
      const specs = loginMethodSpecs(p);
      const hasBrowser = specs.some((s) => s.kind === 'browser');
      const hasDevice = specs.some((s) => s.kind === 'device');
      if (hasBrowser && hasDevice) {
        expect(specs[0]?.kind, p).toBe('browser');
        expect(specs[1]?.kind, p).toBe('device');
      }
    }
  });

  posixIt('defaults startLogin to browser sign-in for Codex and Grok while still supporting explicit device-code sign-in', async () => {
    const dir = join(root, 'login-order-cli');
    mkdirSync(dir, { recursive: true });
    const log = join(dir, 'invocations.jsonl');
    const makeFake = (name: string) => {
      const bin = join(dir, name);
      writeFileSync(
        bin,
        `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cli: ${JSON.stringify(name)}, argv: process.argv.slice(2) }) + '\\n');
console.log('Signed in');
`,
        { mode: 0o755 },
      );
      return bin;
    };

    const settings = new SettingsStore(openDatabase(':memory:'));
    settings.update('codex', { bin: makeFake('codex') });
    settings.update('grok', { bin: makeFake('grok') });
    const service = new ProviderService(settings);

    const codexDefault = service.startLogin('codex');
    expect(codexDefault.method).toBe('browser');
    await vi.waitFor(() => expect(service.login('codex')?.state).toBe('success'));

    const codexUnknown = service.startLogin('codex', 'nonexistent');
    expect(codexUnknown.method).toBe('browser');
    await vi.waitFor(() => expect(service.login('codex')?.state).toBe('success'));

    const codexDevice = service.startLogin('codex', 'device');
    expect(codexDevice.method).toBe('device');
    await vi.waitFor(() => expect(service.login('codex')?.state).toBe('success'));

    const grokDefault = service.startLogin('grok');
    expect(grokDefault.method).toBe('oauth');
    await vi.waitFor(() => expect(service.login('grok')?.state).toBe('success'));

    const grokUnknown = service.startLogin('grok', 'nonexistent');
    expect(grokUnknown.method).toBe('oauth');
    await vi.waitFor(() => expect(service.login('grok')?.state).toBe('success'));

    const grokDevice = service.startLogin('grok', 'device');
    expect(grokDevice.method).toBe('device');
    await vi.waitFor(() => expect(service.login('grok')?.state).toBe('success'));

    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { cli: string; argv: string[] });
    expect(calls).toEqual([
      { cli: 'codex', argv: ['login'] },
      { cli: 'codex', argv: ['login'] },
      { cli: 'codex', argv: ['login', '--device-auth'] },
      { cli: 'grok', argv: ['login', '--oauth'] },
      { cli: 'grok', argv: ['login', '--oauth'] },
      { cli: 'grok', argv: ['login', '--device-auth'] },
    ]);
  });
});

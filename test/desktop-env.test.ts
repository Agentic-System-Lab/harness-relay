import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  allowedHostsOf,
  DEFAULT_CHATS_FOLDER,
  defaultChatsDir,
  DESKTOP_KEYRING_SERVICE,
  ensureDefaultChatsDir,
  ENV_MARK,
  finalizeDefaultFolder,
  loginShell,
  loginShellEnv,
  mergeShellEnv,
  mergeWindowsEnv,
  parseShellEnv,
  parseWindowsEnv,
  resolveDefaultFolder,
  serverEnv,
  SHELL_ENV_FLAGS,
  shellEnvScript,
  shellQuote,
  withCommonPaths,
} from '../desktop/src/env';

const dir = mkdtempSync(join(tmpdir(), 'relay-desktop-env-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const posixIt = process.platform === 'win32' ? it.skip : it;

describe('the login shell environment', () => {
  it('reads the variables between the marks, values with new lines included', () => {
    const out = `Last login: today\nwelcome!\n${ENV_MARK}PATH=/a:/b\0MULTI=one\ntwo\0EMPTY=\0WITH_EQ=a=b\0${ENV_MARK}bye`;
    expect(parseShellEnv(out)).toEqual({ PATH: '/a:/b', MULTI: 'one\ntwo', EMPTY: '', WITH_EQ: 'a=b' });
  });

  it('gives up on output without the marks or without a PATH', () => {
    expect(parseShellEnv('nothing here')).toBeUndefined();
    expect(parseShellEnv(`${ENV_MARK}only one mark`)).toBeUndefined();
    expect(parseShellEnv(`${ENV_MARK}HOME=/h\0${ENV_MARK}`)).toBeUndefined();
  });

  it('quotes for the shell, single quotes included', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(SHELL_ENV_FLAGS).toEqual(['-i', '-l']);
    expect(shellEnvScript()).toBe(`printf '%s' '${ENV_MARK}'; /usr/bin/env -0; printf '%s' '${ENV_MARK}'`);
  });

  it("puts the shell's variables over the app's, without the shell's own", () => {
    const merged = mergeShellEnv(
      { PATH: '/usr/bin', HOME: '/h', KEEP: '1' },
      { PATH: '/x:/usr/bin', PWD: '/tmp', SHLVL: '2', _: '/usr/bin/env', NEW: 'y' },
    );
    expect(merged).toEqual({ PATH: '/x:/usr/bin', HOME: '/h', KEEP: '1', NEW: 'y' });
  });

  it('picks $SHELL, then the user database, then a default', () => {
    expect(loginShell({ SHELL: '/usr/local/bin/fish' })).toBe('/usr/local/bin/fish');
    expect(loginShell({})).toMatch(/^\//);
  });

  posixIt('asks a real login shell, and leaves out what it set for the shell only', async () => {
    // A shell whose profile prints things and sets a variable, like a real one would.
    const shell = join(dir, 'fake-shell');
    writeFileSync(shell, `#!/bin/sh\necho "profile noise"\nexport FROM_PROFILE=yes\nexec /bin/sh "$@"\n`);
    chmodSync(shell, 0o755);
    const env = await loginShellEnv({ PATH: '/usr/bin:/bin', HOME: dir }, { shell });
    expect(env?.FROM_PROFILE).toBe('yes');
    // A login shell may rewrite PATH (macOS's /etc/profile runs path_helper).
    expect(env?.PATH).toContain('/usr/bin');
    expect(env?.DISABLE_AUTO_UPDATE).toBeUndefined();
  });

  posixIt('reads the shell even from a path with spaces and quotes', async () => {
    const odd = join(dir, "a dir with 'quotes'");
    mkdirSync(odd);
    symlinkSync('/bin/sh', join(odd, 'sh'));
    const env = await loginShellEnv({ PATH: '/usr/bin:/bin', HOME: dir, MINE: 'kept' }, { shell: join(odd, 'sh') });
    expect(env?.MINE).toBe('kept');
  });

  posixIt('gives up on a shell that hangs (a profile waiting for input), so the app falls back', async () => {
    const shell = join(dir, 'hanging-shell');
    writeFileSync(shell, '#!/bin/sh\nsleep 30\n');
    chmodSync(shell, 0o755);
    const started = Date.now();
    expect(await loginShellEnv({ PATH: '/usr/bin:/bin' }, { shell, timeoutMs: 300 })).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('is undefined when the shell is missing', async () => {
    expect(await loginShellEnv({ PATH: '/usr/bin:/bin' }, { shell: join(dir, 'no-such-shell') })).toBeUndefined();
  });

  it('falls back to the usual install folders that exist, after PATH', () => {
    const home = '/home/me';
    const exists = (p: string) => ['/opt/homebrew/bin', '/home/me/.local/bin', '/usr/local/bin'].includes(p);
    expect(withCommonPaths({ PATH: '/usr/bin:/usr/local/bin' }, home, 'darwin', exists).PATH).toBe(
      '/usr/bin:/usr/local/bin:/opt/homebrew/bin:/home/me/.local/bin',
    );
    expect(withCommonPaths({}, home, 'linux', exists).PATH).toBe('/usr/local/bin:/home/me/.local/bin');
  });
});

describe("the server's environment", () => {
  const base = {
    PATH: '/bin',
    HOME: '/home/me',
    PORT: '3000',
    HOST: '0.0.0.0',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_ENABLE_LOGGING: '1',
    ANTHROPIC_API_KEY: 'sk-x',
    NODE_OPTIONS: '--max-old-space-size=4096',
  };
  const o = {
    dataDir: '/data',
    webDir: '/app/web',
    port: 8787,
    home: '/home/me',
    allowedHosts: [] as string[],
    browserDir: '/support/browser',
  };

  it("binds 127.0.0.1 on the app's port, whatever a profile exports for other programs", () => {
    const env = serverEnv({ ...o, base });
    expect(env.PORT).toBe('8787');
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.RELAY_WEB_DIR).toBe('/app/web');
    expect(env.RELAY_DATA_DIR).toBe('/data');
    expect(env.RELAY_DEFAULT_CWD).toBe('/home/me');
    expect(env.RELAY_ALLOWED_HOSTS).toBeUndefined();
    // The window's browser folder, which the agents' sandboxes keep them from reading.
    expect(env.RELAY_APP_BROWSER_DIR).toBe('/support/browser');
  });

  it("keeps the user's variables but not Electron's", () => {
    const env = serverEnv({ ...o, base });
    expect(env.ANTHROPIC_API_KEY).toBe('sk-x');
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=4096');
    expect(Object.keys(env).filter((k) => k.startsWith('ELECTRON_'))).toEqual([]);
  });

  it('keeps a data folder and a working directory the user chose', () => {
    const env = serverEnv({ ...o, base: { ...base, RELAY_DATA_DIR: '/mine/data', RELAY_DEFAULT_CWD: '/code' } });
    expect(env.RELAY_DATA_DIR).toBe('/mine/data');
    expect(env.RELAY_DEFAULT_CWD).toBe('/code');
  });

  it('uses defaultCwd when provided and RELAY_DEFAULT_CWD is unset, and lets RELAY_DEFAULT_CWD override it (case-insensitively)', () => {
    const chats = '/home/me/harnessrelay/chats';
    expect(serverEnv({ ...o, base, defaultCwd: chats }).RELAY_DEFAULT_CWD).toBe(chats);
    expect(serverEnv({ ...o, base: { ...base, RELAY_DEFAULT_CWD: '/override' }, defaultCwd: chats }).RELAY_DEFAULT_CWD).toBe('/override');
    const lowerEnv = serverEnv({ ...o, base: { ...base, relay_default_cwd: '/lower-override' }, defaultCwd: chats });
    expect(lowerEnv.RELAY_DEFAULT_CWD).toBe('/lower-override');
    expect(Object.keys(lowerEnv).filter((k) => k.toLowerCase() === 'relay_default_cwd')).toEqual(['RELAY_DEFAULT_CWD']);
    const blankLowerEnv = serverEnv({ ...o, base: { ...base, relay_default_cwd: '   ' }, defaultCwd: chats });
    expect(blankLowerEnv.RELAY_DEFAULT_CWD).toBe(chats);
    expect(Object.keys(blankLowerEnv).filter((k) => k.toLowerCase() === 'relay_default_cwd')).toEqual(['RELAY_DEFAULT_CWD']);
    expect(serverEnv({ ...o, base, defaultCwd: '   ' }).RELAY_DEFAULT_CWD).toBe('/home/me');
  });

  it("files API keys apart from npm start's when it keeps its own data, and with them when the data is shared", () => {
    expect(DESKTOP_KEYRING_SERVICE).toBe('harness-relay-desktop');
    expect(serverEnv({ ...o, base }).RELAY_KEYRING_SERVICE).toBe('harness-relay-desktop');
    expect(serverEnv({ ...o, base: { ...base, RELAY_DATA_DIR: '/shared/data' } }).RELAY_KEYRING_SERVICE).toBeUndefined();
    expect(serverEnv({ ...o, base: { ...base, RELAY_KEYRING_SERVICE: 'mine' } }).RELAY_KEYRING_SERVICE).toBe('mine');
    // The key the secrets are encrypted with without a credential store follows the data too: a
    // shell's RELAY_SECRETS_KEY_FILE is the one for its RELAY_DATA_DIR's database, not the app's own.
    expect(serverEnv({ ...o, base: { ...base, RELAY_SECRETS_KEY_FILE: '/etc/relay.key' } })).not.toHaveProperty('RELAY_SECRETS_KEY_FILE');
    expect(
      serverEnv({ ...o, base: { ...base, RELAY_DATA_DIR: '/shared/data', RELAY_SECRETS_KEY_FILE: '/etc/relay.key' } })
        .RELAY_SECRETS_KEY_FILE,
    ).toBe('/etc/relay.key');
  });

  it('adds the tailnet name to the names the user allowed, once', () => {
    const env = serverEnv({
      ...o,
      base: { ...base, RELAY_ALLOWED_HOSTS: ' Other.example , my-mac.tail1.ts.net' },
      allowedHosts: ['my-mac.tail1.ts.net'],
    });
    expect(env.RELAY_ALLOWED_HOSTS).toBe('other.example,my-mac.tail1.ts.net');
    expect(allowedHostsOf(env)).toEqual(['other.example', 'my-mac.tail1.ts.net']);
  });

  it('deduplicates Windows case-variant keys so stale env entries can never shadow RELAY_WEB_DIR, PORT, HOST, or Electron stripping', () => {
    const env = serverEnv({
      ...o,
      base: {
        ...base,
        relay_web_dir: 'C:\\stale\\web',
        Relay_App_Browser_Dir: 'C:\\stale\\browser',
        port: '9999',
        host: '0.0.0.0',
        relay_allowed_hosts: 'Extra.Example',
        relay_secrets_key_file: 'C:\\stale\\secrets.key',
        electron_run_as_node: '1',
      },
      allowedHosts: ['box.tail1.ts.net'],
    });
    expect(env.RELAY_WEB_DIR).toBe('/app/web');
    expect(env.RELAY_APP_BROWSER_DIR).toBe('/support/browser');
    expect(env.PORT).toBe('8787');
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.RELAY_ALLOWED_HOSTS).toBe('extra.example,box.tail1.ts.net');
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'relay_web_dir')).toEqual(['RELAY_WEB_DIR']);
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'relay_app_browser_dir')).toEqual(['RELAY_APP_BROWSER_DIR']);
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'port')).toEqual(['PORT']);
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'host')).toEqual(['HOST']);
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'relay_allowed_hosts')).toEqual(['RELAY_ALLOWED_HOSTS']);
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'relay_secrets_key_file')).toEqual([]);
    expect(Object.keys(env).filter((k) => k.toLowerCase().startsWith('electron_'))).toEqual([]);

    // Whitespace-only case-variant RELAY_KEYRING_SERVICE is stripped even when RELAY_DATA_DIR is set.
    const sharedEnv = serverEnv({
      ...o,
      base: { ...base, RELAY_DATA_DIR: '/shared/data', relay_keyring_service: '   ' },
    });
    expect(Object.keys(sharedEnv).filter((k) => k.toLowerCase() === 'relay_keyring_service')).toEqual([]);
  });
});

describe("Windows' current environment, read again at a restart", () => {
  const answer = JSON.stringify({
    machine: { Path: 'C:\\Windows\\system32;C:\\Windows', USERNAME: 'SYSTEM', ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
    user: { Path: 'C:\\Users\\王\\AppData\\Roaming\\npm;C:\\Users\\王\\.local\\bin', ANTHROPIC_API_KEY: 'sk-new' },
  });

  it("reads PowerShell's answer, with or without a byte order mark", () => {
    expect(parseWindowsEnv(answer)?.user.ANTHROPIC_API_KEY).toBe('sk-new');
    expect(parseWindowsEnv(`\uFEFF${answer}\r\n`)?.machine.Path).toBe('C:\\Windows\\system32;C:\\Windows');
    expect(parseWindowsEnv('')).toBeUndefined();
    expect(parseWindowsEnv('Access is denied.')).toBeUndefined();
    expect(parseWindowsEnv('{"machine":{}}')).toBeUndefined();
  });

  it("makes PATH as Windows does (the system's, then the user's), keeping the app's own extras once", () => {
    const base = {
      Path: 'C:\\Windows\\system32;C:\\Program Files\\Electron Extra\\;C:\\Windows\\System32\\',
      USERNAME: 'me',
      HOMEPATH: '\\Users\\me',
    };
    const env = mergeWindowsEnv(base, parseWindowsEnv(answer)!);
    expect(env.Path).toBe(
      'C:\\Windows\\system32;C:\\Windows;C:\\Users\\王\\AppData\\Roaming\\npm;C:\\Users\\王\\.local\\bin;C:\\Program Files\\Electron Extra\\',
    );
    // One PATH, under the name the app's environment uses.
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path')).toEqual(['Path']);
    // The user's new variables come in; the system's defaults do not replace the session's own.
    expect(env.ANTHROPIC_API_KEY).toBe('sk-new');
    expect(env.USERNAME).toBe('me');
    expect(env.ComSpec).toBeUndefined();
  });
});

describe('default chats folder for fresh desktop installs', () => {
  it('builds ~/harnessrelay/chats on POSIX and Windows', () => {
    expect(DEFAULT_CHATS_FOLDER).toEqual(['harnessrelay', 'chats']);
    expect(defaultChatsDir('/Users/alice', posix.join)).toBe('/Users/alice/harnessrelay/chats');
    expect(defaultChatsDir('/home/alice', posix.join)).toBe('/home/alice/harnessrelay/chats');
    expect(defaultChatsDir('C:\\Users\\alice', win32.join)).toBe('C:\\Users\\alice\\harnessrelay\\chats');
  });

  it('gives fresh installs ~/harnessrelay/chats, keeps existing installs on home, and always honors RELAY_DEFAULT_CWD', () => {
    const home = '/Users/alice';
    const chats = '/Users/alice/harnessrelay/chats';
    // Fresh install (no saved choice, no existing data): create chats and persist 'chats'.
    const fresh = resolveDefaultFolder({ hasExistingData: false, home, chatsDir: chats });
    expect(fresh).toEqual({ source: 'chats', cwd: chats, createChatsDir: true, persist: 'chats' });
    expect(finalizeDefaultFolder(fresh, true, home)).toEqual(fresh);
    // Creation failure falls back to home without persisting 'chats'.
    expect(finalizeDefaultFolder(fresh, false, home)).toEqual({ source: 'home', cwd: home, createChatsDir: false });

    // Launch 2 of a fresh install (saved 'chats', now has relay.db): keeps chats without recreating.
    expect(resolveDefaultFolder({ saved: 'chats', hasExistingData: true, home, chatsDir: chats })).toEqual({
      source: 'chats',
      cwd: chats,
      createChatsDir: false,
    });

    // Existing install upgraded (no saved choice, has relay.db): keeps home and persists 'home', never creates chats.
    expect(resolveDefaultFolder({ hasExistingData: true, home, chatsDir: chats })).toEqual({
      source: 'home',
      cwd: home,
      createChatsDir: false,
      persist: 'home',
    });

    // Launch 2 of an existing install (saved 'home'): stays on home.
    expect(resolveDefaultFolder({ saved: 'home', hasExistingData: false, home, chatsDir: chats })).toEqual({
      source: 'home',
      cwd: home,
      createChatsDir: false,
    });

    // Explicit RELAY_DEFAULT_CWD always wins and never creates chats or persists a choice.
    expect(resolveDefaultFolder({ envDefaultCwd: ' /custom/work ', hasExistingData: false, home, chatsDir: chats })).toEqual({
      source: 'env',
      cwd: '/custom/work',
      createChatsDir: false,
    });
  });

  it('creates harnessrelay/chats safely and is idempotent when already present', () => {
    const fakeHome = mkdtempSync(join(dir, 'home-ok-'));
    const first = ensureDefaultChatsDir(fakeHome);
    expect(first).toEqual({ ok: true, path: join(fakeHome, 'harnessrelay', 'chats') });
    expect(statSync(first.path).isDirectory()).toBe(true);
    // Running again succeeds cleanly.
    expect(ensureDefaultChatsDir(fakeHome)).toEqual(first);
  });

  it('refuses a regular file, an existing git repository at ~/harnessrelay, or a missing home folder', () => {
    const fileParentHome = mkdtempSync(join(dir, 'home-file-parent-'));
    writeFileSync(join(fileParentHome, 'harnessrelay'), 'not a folder');
    expect(ensureDefaultChatsDir(fileParentHome).ok).toBe(false);

    const fileChatsHome = mkdtempSync(join(dir, 'home-file-chats-'));
    mkdirSync(join(fileChatsHome, 'harnessrelay'));
    writeFileSync(join(fileChatsHome, 'harnessrelay', 'chats'), 'not a folder');
    expect(ensureDefaultChatsDir(fileChatsHome).ok).toBe(false);

    const gitRepoHome = mkdtempSync(join(dir, 'home-git-parent-'));
    mkdirSync(join(gitRepoHome, 'harnessrelay', '.git'), { recursive: true });
    const gitRes = ensureDefaultChatsDir(gitRepoHome);
    expect(gitRes.ok).toBe(false);
    expect(gitRes.reason).toContain('git repository');

    expect(ensureDefaultChatsDir(join(dir, 'does-not-exist')).ok).toBe(false);
  });

  it('refuses symbolic links (and NTFS junctions on Windows) at harnessrelay or chats', () => {
    const target = mkdtempSync(join(dir, 'symlink-target-'));
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    const linkParentHome = mkdtempSync(join(dir, 'home-link-parent-'));
    symlinkSync(target, join(linkParentHome, 'harnessrelay'), linkType);
    const parentRes = ensureDefaultChatsDir(linkParentHome);
    expect(parentRes.ok).toBe(false);
    expect(parentRes.reason).toContain('symbolic link');

    const linkChatsHome = mkdtempSync(join(dir, 'home-link-chats-'));
    mkdirSync(join(linkChatsHome, 'harnessrelay'));
    symlinkSync(target, join(linkChatsHome, 'harnessrelay', 'chats'), linkType);
    const chatsRes = ensureDefaultChatsDir(linkChatsHome);
    expect(chatsRes.ok).toBe(false);
    expect(chatsRes.reason).toContain('symbolic link');
  });
});

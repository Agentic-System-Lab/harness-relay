import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PARENT_LINE } from '../src/server/parent';
import { parsePrefs } from '../desktop/src/prefs';
import {
  afterWslProblem,
  afterWslSetupCommand,
  atLeast,
  COPY_SCRIPT,
  ELEVATE_WSL_SCRIPT,
  elevatedWslLaunch,
  ensureWslDocker,
  forwarded,
  hasRebootedSince,
  INSTALL_DOCKER_SCRIPT,
  isRebootRequiredResult,
  isTransientWslInstallError,
  isUacCancelled,
  MIGRATE_DATA_SCRIPT,
  migrationGate,
  ParentLines,
  parseDistros,
  parseWslVersion,
  pickedForServer,
  powershellExe,
  prepareWsl,
  probeWslStatus,
  PROVISION_SCRIPT,
  PROVISION_VERSION,
  rebootFailureOutcome,
  serverKey,
  serverRuntime,
  setupWslDocker,
  shouldRetryWslInstall,
  spawnWslServer,
  START_DOCKER_SCRIPT,
  systemBootAt,
  UPGRADE_SCRIPT,
  upgradeWsl,
  windowsPathOf,
  windowsProtectedFolders,
  WSL_BROWSER_PACKAGES,
  WSL_DATA_DIR,
  WSL_DISTRO,
  WSL_IMAGE,
  WSL_NODE,
  WSL_TRIES,
  wslActionFor,
  wslEnv,
  wslNodeUrl,
  wslPathOf,
  wslProblem,
  wslServerCopyAction,
  wslServerLaunch,
  wslText,
  type WslHost,
} from '../desktop/src/wsl';

describe('paths between Windows and the app’s WSL2 distribution', () => {
  it('reads a Windows path as the distribution does', () => {
    expect(wslPathOf('C:\\Users\\Ann\\work')).toBe('/mnt/c/Users/Ann/work');
    expect(wslPathOf('D:\\')).toBe('/mnt/d');
    expect(wslPathOf('e:')).toBe('/mnt/e');
    expect(wslPathOf('C:/Users/Ann/My Projects/')).toBe('/mnt/c/Users/Ann/My Projects');
    expect(wslPathOf('\\\\?\\C:\\very\\long')).toBe('/mnt/c/very/long');
    // Its own share, by either name, whatever the letter case.
    expect(wslPathOf(`\\\\wsl.localhost\\${WSL_DISTRO}\\home\\relay\\proj`)).toBe('/home/relay/proj');
    expect(wslPathOf(`\\\\WSL$\\harnessrelay\\home\\relay`)).toBe('/home/relay');
    expect(wslPathOf(`\\\\wsl.localhost\\${WSL_DISTRO}`)).toBe('/');
    // What it cannot reach.
    expect(wslPathOf('\\\\wsl.localhost\\Ubuntu\\home\\ann')).toBeUndefined();
    expect(wslPathOf('\\\\server\\share\\x')).toBeUndefined();
    expect(wslPathOf('relative\\path')).toBeUndefined();
    // A path that climbs is refused, not resolved out of where it points.
    expect(wslPathOf('C:\\a\\..\\..\\etc')).toBeUndefined();
  });

  it('gives Windows a path of the distribution', () => {
    expect(windowsPathOf('/mnt/c/Users/Ann/work')).toBe('C:\\Users\\Ann\\work');
    expect(windowsPathOf('/mnt/d')).toBe('D:\\');
    expect(windowsPathOf('/home/relay/.harness-relay/data')).toBe(`\\\\wsl.localhost\\${WSL_DISTRO}\\home\\relay\\.harness-relay\\data`);
    expect(windowsPathOf('/')).toBe(`\\\\wsl.localhost\\${WSL_DISTRO}\\`);
    // Both ways round.
    for (const p of ['/mnt/c/a/b c', '/home/relay/x']) expect(wslPathOf(windowsPathOf(p))).toBe(p);
  });
});

describe("Windows' folder dialog, for the server in WSL2", () => {
  it('gives the server the folders as it reads them, and says when one is out of its reach', () => {
    expect(pickedForServer(['C:\\Users\\Ann\\work', `\\\\wsl.localhost\\${WSL_DISTRO}\\home\\relay\\p`])).toEqual({
      folders: ['/mnt/c/Users/Ann/work', '/home/relay/p'],
      unreachable: false,
    });
    expect(pickedForServer(['\\\\server\\share', 'D:\\x'])).toEqual({ folders: ['/mnt/d/x'], unreachable: true });
    expect(pickedForServer([])).toEqual({ folders: [], unreachable: false });
  });
});

describe('what wsl.exe says', () => {
  it('reads its distributions, in UTF-8 or UTF-16', () => {
    expect(parseDistros('Ubuntu\r\nHarnessRelay\r\n\r\n')).toEqual(['Ubuntu', 'HarnessRelay']);
    // UTF-16 read as UTF-8: a NUL after each ASCII character.
    expect(parseDistros('U\u0000b\u0000u\u0000n\u0000t\u0000u\u0000\r\u0000\n\u0000')).toEqual(['Ubuntu']);
    expect(wslText('\uFEFFok')).toBe('ok');
    expect(parseDistros('')).toEqual([]);
  });

  it('reads its version in any language, and tells one too old', () => {
    expect(parseWslVersion('WSL version: 3.0.5.0\nKernel version: 6.18.58.1-1')).toBe('3.0.5');
    expect(parseWslVersion('WSL 版本: 2.4.4.0\n核心版本: 5.15')).toBe('2.4.4');
    expect(parseWslVersion('usage: wsl.exe [Argument]')).toBeUndefined();
    expect(atLeast('3.0.5', '2.4.4')).toBe(true);
    expect(atLeast('2.4.4', '2.4.4')).toBe(true);
    expect(atLeast('2.4.3', '2.4.4')).toBe(false);
    expect(atLeast('2.10.0', '2.4.4')).toBe(true);
  });

  it('tells what is wrong by its error codes, whatever language its words are in', () => {
    expect(
      wslProblem(
        'WSL2 is unable to start since virtualization is not enabled on this machine.\nError code: Wsl/InstallDistro/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED',
      ),
    ).toBe('virtualization');
    expect(wslProblem('錯誤碼: Wsl/Service/CreateInstance/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED')).toBe('virtualization');
    expect(wslProblem('Error code: Wsl/WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED')).toBe('not-enabled');
    expect(wslProblem('Error code: Wsl/InstallDistro/E_ABORT')).toBe('failed');
  });
});

describe('where the server runs', () => {
  it('keeps running in WSL2 once it did, also after a start on Windows made data there', () => {
    expect(serverRuntime({ platform: 'win32', wslRan: true, nativeData: true })).toBe('wsl');
    expect(serverRuntime({ platform: 'win32', wslRan: true, nativeData: true, choice: 'native' })).toBe('native');
  });

  it('runs in WSL2 on Windows for a new install, or as the user chose; elsewhere as it is', () => {
    expect(serverRuntime({ platform: 'win32', nativeData: false })).toBe('wsl');
    // An app whose server ran on Windows keeps its conversations there until the user moves.
    expect(serverRuntime({ platform: 'win32', nativeData: true })).toBe('native');
    expect(serverRuntime({ platform: 'win32', nativeData: true, choice: 'wsl' })).toBe('wsl');
    expect(serverRuntime({ platform: 'win32', nativeData: false, choice: 'native' })).toBe('native');
    expect(serverRuntime({ platform: 'darwin', nativeData: false, choice: 'wsl' })).toBe('native');
    expect(serverRuntime({ platform: 'linux', nativeData: false })).toBe('native');
  });

  it("tries WSL2 again at a new install's next starts when its setup failed for a reason that may pass, then stays on Windows", () => {
    // The first start: a download failed. The data of the start on Windows does not keep it there.
    let after = afterWslProblem({ problem: 'failed' });
    expect(after).toEqual({ wslFailed: 1, next: 'next-start' });
    expect(serverRuntime({ platform: 'win32', wslFailed: after.wslFailed, nativeData: true })).toBe('wsl');
    after = afterWslProblem({ problem: 'failed', wslFailed: after.wslFailed });
    expect(after).toEqual({ wslFailed: 2, next: 'next-start' });
    expect(serverRuntime({ platform: 'win32', wslFailed: after.wslFailed, nativeData: true })).toBe('wsl');
    // The third: on Windows from now on, until the user turns WSL2 on in the menu.
    after = afterWslProblem({ problem: 'failed', wslFailed: after.wslFailed });
    expect(after).toEqual({ wslFailed: WSL_TRIES, next: 'menu' });
    expect(serverRuntime({ platform: 'win32', wslFailed: after.wslFailed, nativeData: true })).toBe('native');
    expect(serverRuntime({ platform: 'win32', wslFailed: after.wslFailed, nativeData: true, choice: 'wsl' })).toBe('wsl');
    // A problem the user has to fix first (no WSL, no virtualization): on Windows at once.
    for (const problem of ['not-installed', 'old', 'virtualization', 'not-enabled', 'wsl1'] as const) {
      expect(afterWslProblem({ problem }), problem).toEqual({ wslFailed: WSL_TRIES, next: 'menu' });
      expect(afterWslProblem({ problem, wslFailed: 1 }), problem).toEqual({ wslFailed: WSL_TRIES, next: 'menu' });
    }
  });

  it('keeps a server meant for WSL2 there whatever went wrong: Restart server tries again', () => {
    expect(afterWslProblem({ problem: 'failed', choice: 'wsl' })).toEqual({ next: 'restart' });
    expect(afterWslProblem({ problem: 'virtualization', wslRan: true })).toEqual({ next: 'restart' });
    expect(afterWslProblem({ problem: 'failed', wslRan: true, wslFailed: 1 })).toEqual({ wslFailed: 1, next: 'restart' });
    expect(serverRuntime({ platform: 'win32', choice: 'wsl', nativeData: true })).toBe('wsl');
  });

  it('names a build of the server by its version, server.mjs, and web/index.html', () => {
    const a = serverKey('2026-12-02', { size: 10, mtimeMs: 1000.4 });
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(serverKey('2026-12-02', { size: 10, mtimeMs: 1000 })).toBe(a);
    // A build of the day keeps its version: its file tells it apart.
    expect(serverKey('2026-12-02', { size: 11, mtimeMs: 1000 })).not.toBe(a);
    expect(serverKey('2026-12-03', { size: 10, mtimeMs: 1000 })).not.toBe(a);
    // Including web/index.html distinguishes builds where only the web UI changed.
    const withWeb = serverKey('2026-12-02', { size: 10, mtimeMs: 1000 }, { size: 500, mtimeMs: 2000 });
    expect(withWeb).not.toBe(a);
    expect(serverKey('2026-12-02', { size: 10, mtimeMs: 1000 }, { size: 501, mtimeMs: 2000 })).not.toBe(withWeb);
  });
});

describe("Windows' own folders, kept from the agents in WSL2", () => {
  const base = {
    home: 'C:\\Users\\fallback',
    install: 'C:\\Users\\ann\\AppData\\Local\\Programs\\Harness Relay',
    userData: 'C:\\Users\\ann\\AppData\\Roaming\\Harness Relay',
    disk: 'C:\\Users\\ann\\AppData\\Local\\Harness Relay\\wsl',
  };

  it("names the user's AppData, PowerShell's profiles in Documents and the app's own folders, each once", () => {
    expect(windowsProtectedFolders({ ...base, env: { USERPROFILE: 'C:\\Users\\ann' } })).toEqual([
      'C:\\Users\\ann\\AppData',
      'C:\\Users\\ann\\Documents\\PowerShell',
      'C:\\Users\\ann\\Documents\\WindowsPowerShell',
      base.install,
      base.userData,
      base.disk,
    ]);
    // Without USERPROFILE, the home Node knows.
    expect(windowsProtectedFolders({ ...base, env: {} })[0]).toBe('C:\\Users\\fallback\\AppData');
  });

  it('follows AppData and Documents where Windows was told to keep them (another drive, OneDrive)', () => {
    const folders = windowsProtectedFolders({
      ...base,
      env: { USERPROFILE: 'C:\\Users\\ann', LOCALAPPDATA: 'D:\\Local' },
      appData: 'D:\\Roaming',
      documents: 'C:\\Users\\ann\\OneDrive\\Documents',
    });
    expect(folders).toEqual(
      expect.arrayContaining([
        'D:\\Roaming',
        'D:\\Local',
        'C:\\Users\\ann\\OneDrive\\Documents\\PowerShell',
        'C:\\Users\\ann\\OneDrive\\Documents\\WindowsPowerShell',
        'C:\\Users\\ann\\Documents\\PowerShell',
      ]),
    );
    expect(new Set(folders).size).toBe(folders.length);
    // As the server reads them in WSL2.
    expect(
      JSON.parse(wslServerLaunch({}, { windowsEnv: {}, serverDir: '/s', protectedDirs: folders }).env.RELAY_WINDOWS_PROTECTED!),
    ).toEqual(expect.arrayContaining(['/mnt/d/Roaming', '/mnt/c/Users/ann/OneDrive/Documents/PowerShell']));
  });
});

describe('starting the server in WSL2', () => {
  const windowsEnv = { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\Ann', WSLENV: 'MINE/p' };
  const serverEnv = {
    Path: 'C:\\Windows\\System32',
    ANTHROPIC_API_KEY: 'sk-ant-not-for-wsl',
    PORT: '8787',
    HOST: '127.0.0.1',
    RELAY_DATA_DIR: 'C:\\Users\\Ann\\AppData\\Roaming\\Harness Relay\\data',
    RELAY_WEB_DIR: 'C:\\Program Files\\Harness Relay\\resources\\server\\web',
    RELAY_DEFAULT_CWD: 'C:\\Users\\Ann',
    RELAY_APP_BROWSER_DIR: 'C:\\Users\\Ann\\AppData\\Roaming\\Harness Relay\\browser',
    RELAY_ALLOWED_HOSTS: 'box.tail1234.ts.net',
    RELAY_KEYRING_SERVICE: 'harness-relay-desktop',
    RELAY_SECRETS_KEY_FILE: 'C:\\keys\\secrets.key',
    RELAY_MAX_TEAM_AGENTS: '6',
    RELAY_VOICE_DIR: '\\\\server\\share\\voice',
  };
  const launch = wslServerLaunch(serverEnv, { windowsEnv, serverDir: '/home/relay/.harness-relay/server/abc' });

  it('runs Node and the server, with no setting on its command line', () => {
    expect(launch.file).toBe('C:\\Windows\\System32\\wsl.exe');
    expect(launch.args.slice(0, 8)).toEqual(['-d', WSL_DISTRO, '-u', 'relay', '--cd', '/home/relay', '--exec', '/usr/bin/env']);
    expect(launch.args.slice(-2)).toEqual(['/opt/harness-relay/node/bin/node', '/home/relay/.harness-relay/server/abc/server.mjs']);
    expect(launch.args).toContain('LANG=C.UTF-8');
    expect(launch.args.find((a) => a.startsWith('PATH='))).toBe(
      'PATH=/opt/harness-relay/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/relay/.local/bin',
    );
    for (const value of Object.values(serverEnv)) expect(launch.args.join(' ')).not.toContain(value);
  });

  it('gives the server its settings through WSLENV, paths as the distribution reads them, and nothing else of Windows', () => {
    const env = launch.env;
    const passed = env.WSLENV!.split(':');
    expect(passed.every((p) => p.endsWith('/u'))).toBe(true);
    const names = passed.map((p) => p.slice(0, -2)).sort();
    expect(names).toEqual(
      [
        'PORT',
        'HOST',
        'RELAY_ALLOWED_HOSTS',
        'RELAY_APP_BROWSER_DIR',
        'RELAY_DATA_DIR',
        'RELAY_DEFAULT_CWD',
        'RELAY_MAX_TEAM_AGENTS',
        'RELAY_PARENT',
        'RELAY_WEB_DIR',
      ].sort(),
    );
    expect(env.RELAY_DATA_DIR).toBe(WSL_DATA_DIR);
    expect(env.RELAY_WEB_DIR).toBe('/home/relay/.harness-relay/server/abc/web');
    expect(env.RELAY_DEFAULT_CWD).toBe('/mnt/c/Users/Ann');
    expect(env.RELAY_APP_BROWSER_DIR).toBe('/mnt/c/Users/Ann/AppData/Roaming/Harness Relay/browser');
    expect(env.RELAY_PARENT).toBe('stdio');
    expect(env.WSL_UTF8).toBe('1');
    // The keyring's service and a Windows key file mean nothing there; a share it cannot reach is left out.
    expect(names).not.toContain('RELAY_KEYRING_SERVICE');
    expect(names).not.toContain('RELAY_SECRETS_KEY_FILE');
    expect(names).not.toContain('RELAY_VOICE_DIR');
    // wsl.exe itself still has Windows' variables, which never go through (the user's own WSLENV is not kept).
    expect(env.Path).toBe('C:\\Windows\\System32');
    expect(names).not.toContain('ANTHROPIC_API_KEY');
    expect(names).not.toContain('MINE');
  });

  it("names Windows' folders the agents may not reach, as WSL reads them, and no list of the user's own", () => {
    const env = wslServerLaunch(
      { ...serverEnv, RELAY_WINDOWS_PROTECTED: '["/"]' },
      {
        windowsEnv,
        serverDir: '/s',
        protectedDirs: [
          'C:\\Users\\Ann\\AppData',
          'C:\\Users\\Ann\\AppData',
          '\\\\server\\share',
          'C:\\Users\\Ann\\AppData\\Local\\Harness Relay\\wsl',
        ],
      },
    ).env;
    expect(JSON.parse(env.RELAY_WINDOWS_PROTECTED!)).toEqual([
      '/mnt/c/Users/Ann/AppData',
      '/mnt/c/Users/Ann/AppData/Local/Harness Relay/wsl',
    ]);
    expect(env.WSLENV!.split(':')).toContain('RELAY_WINDOWS_PROTECTED/u');
    expect('RELAY_WINDOWS_PROTECTED' in wslServerLaunch(serverEnv, { windowsEnv, serverDir: '/s' }).env).toBe(false);
  });

  it('a data folder of its own, when given (the app’s check)', () => {
    expect(wslServerLaunch(serverEnv, { windowsEnv, serverDir: '/s', dataDir: '/home/relay/check' }).env.RELAY_DATA_DIR).toBe(
      '/home/relay/check',
    );
  });

  it('wslEnv names exactly the variables it passes and strips Windows case-variant collisions', () => {
    expect(wslEnv({ A: '1' }, { B: '2', C: '3' })).toMatchObject({ A: '1', B: '2', C: '3', WSLENV: 'B/u:C/u', WSL_UTF8: '1' });
    expect(wslEnv({}, {}).WSLENV).toBe('');
    const clean = wslEnv(
      { Path: 'C:\\Windows', WslEnv: 'WT_SESSION', wsl_utf8: '0', relay_web_dir: 'C:\\stale\\web', port: '9999' },
      { RELAY_WEB_DIR: '/home/relay/web', PORT: '8787' },
    );
    expect(clean.WSLENV).toBe('RELAY_WEB_DIR/u:PORT/u');
    expect(clean.WSL_UTF8).toBe('1');
    expect(clean.RELAY_WEB_DIR).toBe('/home/relay/web');
    expect(clean.PORT).toBe('8787');
    expect(Object.keys(clean).filter((k) => k.toLowerCase() === 'wslenv')).toEqual(['WSLENV']);
    expect(Object.keys(clean).filter((k) => k.toLowerCase() === 'wsl_utf8')).toEqual(['WSL_UTF8']);
    expect(Object.keys(clean).filter((k) => k.toLowerCase() === 'relay_web_dir')).toEqual(['RELAY_WEB_DIR']);
    expect(Object.keys(clean).filter((k) => k.toLowerCase() === 'port')).toEqual(['PORT']);
    // wslServerLaunch also keeps WSLENV and RELAY_WEB_DIR free of case-variant shadows, and clears
    // a stale lowercase value when the canonical uppercase key is an unreachable Windows share.
    const launched = wslServerLaunch(
      { ...serverEnv, relay_web_dir: 'C:\\stale\\web', port: '9999', relay_voice_dir: '/stale/voice' },
      {
        windowsEnv: { ...windowsEnv, WslEnv: 'WT_SESSION', relay_web_dir: 'C:\\stale\\web' },
        serverDir: '/home/relay/.harness-relay/server/abc',
      },
    );
    expect(Object.keys(launched.env).filter((k) => k.toLowerCase() === 'wslenv')).toEqual(['WSLENV']);
    expect(Object.keys(launched.env).filter((k) => k.toLowerCase() === 'relay_web_dir')).toEqual(['RELAY_WEB_DIR']);
    expect(launched.env.RELAY_WEB_DIR).toBe('/home/relay/.harness-relay/server/abc/web');
    expect(launched.env.PORT).toBe('8787');
    expect(launched.env.RELAY_VOICE_DIR).toBeUndefined();
    expect(launched.env.WSLENV!.split(':')).not.toContain('RELAY_VOICE_DIR/u');
  });
});

describe("the server's messages on its stdout in WSL2", () => {
  const msg = (m: unknown) => `${PARENT_LINE}${JSON.stringify(m)}\n`;

  it('sorts its messages from its log, also when a chunk ends in the middle of one', () => {
    const lines = new ParentLines();
    expect(lines.push(`Harness Relay API listening\n${msg({ type: 'listening', host: '127.0.0.1', port: 8787 })}more log`)).toEqual({
      messages: [{ type: 'listening', host: '127.0.0.1', port: 8787 }],
      log: 'Harness Relay API listening\nmore log',
    });
    const whole = msg({ type: 'busy', conversations: 2 });
    expect(lines.push(`half a line ${whole.slice(0, 7)}`)).toEqual({ messages: [], log: 'half a line ' });
    expect(lines.push(whole.slice(7))).toEqual({ messages: [{ type: 'busy', conversations: 2 }], log: '' });
    // Something behind the separator that is no message is log.
    expect(lines.push(`${PARENT_LINE}not json\n`)).toEqual({ messages: [], log: 'not json\n' });
  });
});

/** A fake wsl.exe for spawnWslServer: its stdio, its exit. */
function fakeSpawn() {
  const made: {
    file: string;
    args: string[];
    child: EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; killed: boolean; kill(): void };
  }[] = [];
  const start = ((file: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      killed: false,
      kill() {
        child.killed = true;
      },
    });
    made.push({ file, args, child });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;
  return { start, made };
}

describe('the server in WSL2, as the supervisor sees it', () => {
  it('sends the app’s messages as lines on its stdin, and hands on its messages and its log', async () => {
    const { start, made } = fakeSpawn();
    let stopped = 0;
    const server = spawnWslServer(
      { file: 'wsl.exe', args: ['-d', 'X'], env: {} },
      () => stopped++,
      start,
      async () => true,
    );
    const messages: unknown[] = [];
    const output: string[] = [];
    let exit: number | undefined;
    server.onMessage((m) => messages.push(m));
    server.onOutput((o) => output.push(o));
    server.onExit((code) => (exit = code));
    const child = made[0]!.child;
    const written: string[] = [];
    child.stdin.on('data', (b: Buffer) => written.push(b.toString()));
    server.postMessage({ type: 'sign-in-link' });
    server.postMessage({ type: 'picked-folder', id: 3, folders: ['/mnt/c/x'] });
    await new Promise((r) => setImmediate(r));
    expect(written.join('')).toBe('{"type":"sign-in-link"}\n{"type":"picked-folder","id":3,"folders":["/mnt/c/x"]}\n');
    child.stdout.write(`log line\n${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":8787}\n`);
    child.stderr.write('a warning\n');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(messages).toEqual([{ type: 'listening', host: '127.0.0.1', port: 8787 }]);
    expect(output.join('')).toBe('log line\na warning\n');
    // Killed: wsl.exe, and everything in the distribution, which could run on without it.
    server.kill();
    expect(child.killed).toBe(true);
    expect(stopped).toBe(1);
    child.emit('exit', null);
    expect(exit).toBe(-1);
  });

  it('hands on that it listens once Windows reaches its port, and what it said meanwhile after it, in order', async () => {
    const { start, made } = fakeSpawn();
    let reach!: (ok: boolean) => void;
    const asked: number[] = [];
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => {},
      start,
      (port) => {
        asked.push(port);
        return new Promise((done) => (reach = done));
      },
    );
    const messages: unknown[] = [];
    const output: string[] = [];
    server.onMessage((m) => messages.push(m));
    server.onOutput((o) => output.push(o));
    const child = made[0]!.child;
    child.stdout.write(`${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":44117}\n${PARENT_LINE}{"type":"lang","lang":"en"}\n`);
    await new Promise((r) => setImmediate(r));
    // Not yet: WSL's forwarding has not reached the port.
    expect(asked).toEqual([44117]);
    expect(messages).toEqual([]);
    reach(true);
    await new Promise((r) => setImmediate(r));
    expect(messages).toEqual([
      { type: 'listening', host: '127.0.0.1', port: 44117 },
      { type: 'lang', lang: 'en' },
    ]);
    // After that, as they come.
    child.stdout.write(`${PARENT_LINE}{"type":"busy","conversations":0}\n`);
    await new Promise((r) => setImmediate(r));
    expect(messages.at(-1)).toEqual({ type: 'busy', conversations: 0 });
    expect(output).toEqual([]);
  });

  it('delivers a held wsl-bridge request to Supervisor after state transitions to running', async () => {
    const { Supervisor } = await import('../desktop/src/supervisor');
    const { start, made } = fakeSpawn();
    const requests: unknown[] = [];
    const supervisor = new Supervisor({
      fork: () =>
        spawnWslServer(
          { file: 'wsl.exe', args: [], env: {} },
          () => {},
          start,
          async () => true,
        ),
      portFree: async () => true,
    });
    supervisor.on('request', (r) => requests.push(r));
    const starting = supervisor.start({}, 8787);
    await new Promise((r) => setImmediate(r));
    const token = 'a'.repeat(64);
    made[0]!.child.stdout.write(
      `${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":8787}\n${PARENT_LINE}{"type":"wsl-bridge","port":51234,"token":"${token}"}\n`,
    );
    const state = await starting;
    await new Promise((r) => setImmediate(r));
    expect(state).toEqual({ kind: 'running', url: 'http://127.0.0.1:8787', port: 8787 });
    expect(requests).toEqual([{ type: 'wsl-bridge', port: 51234, token }]);
  });

  it('drops held post-listening messages if server is killed before the deferred microtask runs', async () => {
    const { start, made } = fakeSpawn();
    let reach!: (ok: boolean) => void;
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => {},
      start,
      () => new Promise((done) => (reach = done)),
    );
    const received: unknown[] = [];
    server.onMessage((m) => {
      received.push(m);
      if ((m as { type?: string }).type === 'listening') server.kill();
    });
    made[0]!.child.stdout.write(
      `${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":8787}\n${PARENT_LINE}{"type":"wsl-bridge","port":51234,"token":"${'b'.repeat(64)}"}\n`,
    );
    await new Promise((r) => setImmediate(r));
    reach(true);
    await new Promise((r) => setImmediate(r));
    expect(received).toEqual([{ type: 'listening', host: '127.0.0.1', port: 8787 }]);
  });

  it('stops a server Windows never reaches, saying why, so that its start fails rather than show an empty window', async () => {
    const { start, made } = fakeSpawn();
    let stopped = 0;
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => stopped++,
      start,
      async () => false,
    );
    const messages: unknown[] = [];
    const output: string[] = [];
    server.onMessage((m) => messages.push(m));
    server.onOutput((o) => output.push(o));
    made[0]!.child.stdout.write(`${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":9}\n`);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(messages).toEqual([]);
    expect(output.join('')).toContain('Windows does not reach port 9 of WSL2');
    expect(made[0]!.child.killed).toBe(true);
    expect(stopped).toBe(1);
  });

  it('stops waiting for the port once the server is gone, and then stops nothing', async () => {
    const { start, made } = fakeSpawn();
    let stopped = 0;
    let reach!: (ok: boolean) => void;
    let waitSignal: AbortSignal | undefined;
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => stopped++,
      start,
      (_port, signal) => {
        waitSignal = signal;
        return new Promise((done) => (reach = done));
      },
    );
    const output: string[] = [];
    server.onOutput((o) => output.push(o));
    made[0]!.child.stdout.write(`${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":9}\n`);
    await new Promise((r) => setImmediate(r));
    // The server exits (a restart, Try again): the wait ends, and its answer coming late kills nothing.
    made[0]!.child.emit('exit', 1);
    expect(waitSignal?.aborted).toBe(true);
    reach(false);
    await new Promise((r) => setImmediate(r));
    expect(stopped).toBe(0);
    expect(output.join('')).not.toContain('does not reach');
  });

  it('decodes a character cut between two chunks whole', async () => {
    const { start, made } = fakeSpawn();
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => {},
      start,
      async () => true,
    );
    const messages: unknown[] = [];
    const output: string[] = [];
    server.onMessage((m) => messages.push(m));
    server.onOutput((o) => output.push(o));
    const line = Buffer.from(`${PARENT_LINE}{"type":"pick-folder","id":1,"title":"選擇資料夾","start":"/mnt/c/Users/陳"}\n`);
    const cut = line.indexOf(Buffer.from('擇')) + 1;
    made[0]!.child.stdout.write(line.subarray(0, cut));
    made[0]!.child.stdout.write(line.subarray(cut));
    const log = Buffer.from('中文記錄\n');
    made[0]!.child.stderr.write(log.subarray(0, 2));
    made[0]!.child.stderr.write(log.subarray(2));
    await new Promise((r) => setImmediate(r));
    expect(messages).toEqual([{ type: 'pick-folder', id: 1, title: '選擇資料夾', start: '/mnt/c/Users/陳' }]);
    expect(output.join('')).toBe('中文記錄\n');
  });

  it('asks the port until the server the app started answers there, or gives up after its time', async () => {
    let calls = 0;
    const fetchImpl = (async (url: string) => {
      calls++;
      expect(url).toBe('http://127.0.0.1:44117/api/auth');
      if (calls < 3) throw new Error('ECONNREFUSED');
      // Another program that took the port on Windows meanwhile is not the server.
      if (calls === 3) return new Response('<html>');
      if (calls === 4) return new Response('{"signedIn":false}');
      return new Response('{"signedIn":false,"desktop":true}');
    }) as unknown as typeof fetch;
    expect(await forwarded(44117, 5000, fetchImpl)).toBe(true);
    expect(calls).toBe(5);
    const refused = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect(await forwarded(44117, 300, refused)).toBe(false);
    // The server gone: no more asking.
    const ended = new AbortController();
    ended.abort();
    expect(await forwarded(44117, 5000, refused, ended.signal)).toBe(false);
  });

  it('says when wsl.exe could not start', () => {
    const { start, made } = fakeSpawn();
    const server = spawnWslServer(
      { file: 'wsl.exe', args: [], env: {} },
      () => {},
      start,
      async () => true,
    );
    const output: string[] = [];
    let exit: number | undefined;
    server.onOutput((o) => output.push(o));
    server.onExit((code) => (exit = code));
    made[0]!.child.emit('error', new Error('spawn wsl.exe ENOENT'));
    expect(exit).toBe(-1);
    expect(output.join('')).toContain('wsl.exe could not start: spawn wsl.exe ENOENT');
  });
});

describe('setting the distribution up', () => {
  it('its scripts are fixed text, which take what they work on from their environment', () => {
    for (const script of [PROVISION_SCRIPT, COPY_SCRIPT]) {
      expect(script.startsWith('set -eu\n')).toBe(true);
      expect(script).not.toMatch(/https?:\/\//);
      expect(script).not.toMatch(/\/mnt\/|C:\\/);
    }
    // Node.js's download checked before it is used; set up once (its version kept).
    expect(PROVISION_SCRIPT).toContain('sha256sum -c -');
    expect(PROVISION_SCRIPT.indexOf('sha256sum -c -')).toBeLessThan(PROVISION_SCRIPT.indexOf('tar -xzf'));
    expect(PROVISION_SCRIPT).toContain('else echo ready; fi');
    // A WSL1 distribution refused; a half-done package setup finished; a download tried again and removed after.
    expect(PROVISION_SCRIPT).toContain('runs as WSL1" >&2; exit 4');
    expect(PROVISION_SCRIPT).toContain('dpkg --force-confold --configure -a');
    expect(PROVISION_SCRIPT).toContain('--retry 3');
    expect(PROVISION_SCRIPT).toMatch(/trap 'rm -rf "\$tmp"/);
    // Node.js put in again when it is not the version wanted, whatever the setup's version.
    expect(PROVISION_SCRIPT).toContain('!= "v$RELAY_NODE_VERSION"');
    // Nothing in the distribution starts a Windows program.
    expect(PROVISION_SCRIPT).toContain('[interop]\\nenabled=false');
    // What Settings' sandbox setup and Linux Chromium need, so that nothing is missing there.
    for (const pkg of [
      'bubblewrap',
      'socat',
      'ripgrep',
      'slirp4netns',
      'iproute2',
      'iptables',
      'util-linux',
      'bzip2',
      'git',
      'curl',
      'unzip',
      'libnspr4',
      'libnss3',
      'libasound2t64',
      'libgbm1',
      'fonts-liberation',
      'fonts-wqy-zenhei',
      'fonts-noto-color-emoji',
    ]) {
      expect(PROVISION_SCRIPT).toContain(` ${pkg}`);
    }
    expect(new Set(WSL_BROWSER_PACKAGES).size).toBe(WSL_BROWSER_PACKAGES.length);
    for (const pkg of WSL_BROWSER_PACKAGES) {
      expect(pkg).toMatch(/^[a-z0-9][a-z0-9.+-]*$/);
      expect(PROVISION_SCRIPT).toContain(` ${pkg}`);
    }
    expect(PROVISION_SCRIPT).toContain('appendWindowsPath=false');
    expect(COPY_SCRIPT).toContain('.complete');
  });

  it.skipIf(process.platform === 'win32')('its scripts are valid sh', () => {
    for (const script of [PROVISION_SCRIPT, COPY_SCRIPT, UPGRADE_SCRIPT]) {
      expect(spawnSync('/bin/sh', ['-n', '-c', script]).status).toBe(0);
    }
    expect(UPGRADE_SCRIPT).toContain('-mtime -7');
    // What a stopped upgrade left half done is mended before the next one, in both scripts.
    // Configuration files kept as they are, never asked about (no answer would come): every apt-get and dpkg.
    for (const script of [PROVISION_SCRIPT, UPGRADE_SCRIPT]) {
      expect(script.indexOf('dpkg --force-confold --configure -a')).toBeLessThan(script.indexOf('apt_get -f install -y'));
      expect(script).toContain('apt_get() { apt-get -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confold "$@"; }');
      expect(script.match(/apt-get /g)).toHaveLength(1);
    }
    expect(UPGRADE_SCRIPT.indexOf('-f install -y')).toBeLessThan(UPGRADE_SCRIPT.indexOf('upgrade -y -q --with-new-pkgs'));
    // At every start, after the once-per-version setup: the packages put back when one is gone, and
    // wsl.conf (no interop) written again when it is not the app's.
    const setupEnd = PROVISION_SCRIPT.indexOf('\nfi\n', PROVISION_SCRIPT.indexOf('RELAY_PROVISION_VERSION" ]; then'));
    expect(PROVISION_SCRIPT.indexOf("dpkg-query -W -f='${Status}'")).toBeGreaterThan(setupEnd);
    expect(PROVISION_SCRIPT.indexOf('cmp -s /etc/wsl.conf.harness-relay /etc/wsl.conf')).toBeGreaterThan(setupEnd);
  });

  it.skipIf(process.platform === 'win32')('copies the server once for a build, whole, and removes the copies of other builds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-wsl-copy-'));
    try {
      const src = join(dir, 'src');
      mkdirSync(join(src, 'web'), { recursive: true });
      writeFileSync(join(src, 'server.mjs'), 'one');
      writeFileSync(join(src, 'web', 'index.html'), '<title>');
      const servers = join(dir, 'server');
      mkdirSync(join(servers, 'old'), { recursive: true });
      const run = (key: string) =>
        spawnSync('/bin/sh', ['-c', COPY_SCRIPT], {
          env: { PATH: process.env.PATH, RELAY_SERVER_SRC: src, RELAY_SERVER_DEST: join(servers, key) },
          encoding: 'utf8',
        });
      const first = run('k1');
      expect(first.status).toBe(0);
      expect(first.stdout.trim()).toBe(join(servers, 'k1'));
      expect(readFileSync(join(servers, 'k1', 'server.mjs'), 'utf8')).toBe('one');
      expect(existsSync(join(servers, 'k1', 'web', 'index.html'))).toBe(true);
      expect(existsSync(join(servers, 'old'))).toBe(false);
      // The same build again: kept as it is.
      writeFileSync(join(src, 'server.mjs'), 'two');
      expect(run('k1').status).toBe(0);
      expect(readFileSync(join(servers, 'k1', 'server.mjs'), 'utf8')).toBe('one');
      // A new build: copied, the other removed.
      expect(run('k2').status).toBe(0);
      expect(readFileSync(join(servers, 'k2', 'server.mjs'), 'utf8')).toBe('two');
      expect(readdirSync(servers)).toEqual(['k2']);
      // Self-heals when .complete exists but web/index.html (or server.mjs) was removed from the cached copy.
      rmSync(join(servers, 'k2', 'web', 'index.html'));
      expect(run('k2').status).toBe(0);
      expect(readFileSync(join(servers, 'k2', 'web', 'index.html'), 'utf8')).toBe('<title>');
      rmSync(join(servers, 'k2', 'server.mjs'));
      expect(run('k2').status).toBe(0);
      expect(readFileSync(join(servers, 'k2', 'server.mjs'), 'utf8')).toBe('two');
      // Fails closed without creating .complete when the Windows source bundle is missing web/index.html or server.mjs.
      const incompleteSrc = join(dir, 'incomplete-src');
      mkdirSync(incompleteSrc, { recursive: true });
      writeFileSync(join(incompleteSrc, 'server.mjs'), 'only-server');
      const bad = spawnSync('/bin/sh', ['-c', COPY_SCRIPT], {
        env: { PATH: process.env.PATH, RELAY_SERVER_SRC: incompleteSrc, RELAY_SERVER_DEST: join(servers, 'k3') },
        encoding: 'utf8',
      });
      expect(bad.status).not.toBe(0);
      expect(existsSync(join(servers, 'k3', '.complete'))).toBe(false);
      const noServerSrc = join(dir, 'no-server-src');
      mkdirSync(join(noServerSrc, 'web'), { recursive: true });
      writeFileSync(join(noServerSrc, 'web', 'index.html'), '<title>');
      const badServer = spawnSync('/bin/sh', ['-c', COPY_SCRIPT], {
        env: { PATH: process.env.PATH, RELAY_SERVER_SRC: noServerSrc, RELAY_SERVER_DEST: join(servers, 'k4') },
        encoding: 'utf8',
      });
      expect(badServer.status).not.toBe(0);
      expect(existsSync(join(servers, 'k4', '.complete'))).toBe(false);
      // Pure copy action gate matches script behavior.
      expect(wslServerCopyAction({ hasComplete: true, hasServerMjs: true, hasWebIndex: true, srcValid: false })).toBe('reuse');
      expect(wslServerCopyAction({ hasComplete: true, hasServerMjs: true, hasWebIndex: false, srcValid: true })).toBe('install');
      expect(wslServerCopyAction({ hasComplete: true, hasServerMjs: true, hasWebIndex: false, srcValid: false })).toBe('fail-incomplete');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('downloads the Node.js 24 the server is built for, with the checksums of its release', () => {
    expect(WSL_NODE.version.startsWith('24.')).toBe(true);
    expect(wslNodeUrl('x64')).toBe(`https://nodejs.org/dist/v${WSL_NODE.version}/node-v${WSL_NODE.version}-linux-x64.tar.gz`);
    expect(WSL_NODE.sha256.x64).toMatch(/^[0-9a-f]{64}$/);
    expect(WSL_NODE.sha256.arm64).toMatch(/^[0-9a-f]{64}$/);
  });

  /** A wsl.exe that answers each call by its first argument(s). */
  function host(answers: {
    version?: string | null;
    list?: string;
    install?: { code: number; out: string };
    provision?: { code: number; out: string };
    copy?: { code: number; out: string };
  }) {
    const calls: { args: string[]; vars?: Record<string, string> }[] = [];
    const h: WslHost = {
      async run(args, o) {
        calls.push({ args, vars: o.vars });
        const ok = (out = '') => ({ code: 0, stdout: out, stderr: '' });
        if (args[0] === '--version')
          return answers.version === null ? { code: 1, stdout: '', stderr: 'no' } : ok(`WSL version: ${answers.version ?? '3.0.5.0'}`);
        if (args[0] === '--list') return ok(answers.list ?? '');
        if (args[0] === '--install')
          return answers.install ? { code: answers.install.code, stdout: answers.install.out, stderr: '' } : ok();
        if (args[0] === '--terminate') return ok();
        if (args.includes('root'))
          return answers.provision ? { code: answers.provision.code, stdout: answers.provision.out, stderr: '' } : ok('provisioned\n');
        return answers.copy
          ? { code: answers.copy.code, stdout: answers.copy.out, stderr: '' }
          : ok('/home/relay/.harness-relay/server/k\n');
      },
    };
    return { h, calls };
  }
  const base = {
    serverSrc: 'C:\\Program Files\\Harness Relay\\resources\\server',
    key: 'k',
    location: 'C:\\Users\\Ann\\AppData\\Local\\Harness Relay\\wsl',
  };

  it('installs the distribution, sets it up as root, restarts it, and puts the server in it', async () => {
    const { h, calls } = host({ list: 'Ubuntu\r\n' });
    let installing = 0;
    const r = await prepareWsl({ ...base, host: h, installing: () => installing++ });
    expect(r).toEqual({ ok: true, serverDir: '/home/relay/.harness-relay/server/k', installed: true });
    expect(installing).toBe(1);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual([
      '--version',
      '--list --quiet',
      `--install ${WSL_IMAGE}`,
      `-d ${WSL_DISTRO}`,
      `--terminate ${WSL_DISTRO}`,
      `-d ${WSL_DISTRO}`,
    ]);
    expect(calls[2]!.args).toEqual([
      '--install',
      WSL_IMAGE,
      '--name',
      WSL_DISTRO,
      '--location',
      base.location,
      '--version',
      '2',
      '--no-launch',
      '--web-download',
    ]);
    // Set up as root with the fixed script; its values in the environment.
    expect(calls[3]!.args).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', '/bin/sh', '-c', PROVISION_SCRIPT]);
    expect(calls[3]!.vars).toMatchObject({
      RELAY_PROVISION_VERSION: PROVISION_VERSION,
      RELAY_NODE_VERSION: WSL_NODE.version,
      RELAY_WSL_USER: 'relay',
      RELAY_NODE_SHA256_X64: WSL_NODE.sha256.x64,
      RELAY_NODE_SHA256_ARM64: WSL_NODE.sha256.arm64,
    });
    // The server copied as the app's user, from where the distribution reads the app's folder.
    expect(calls[5]!.args).toEqual(['-d', WSL_DISTRO, '-u', 'relay', '--exec', '/bin/sh', '-c', COPY_SCRIPT]);
    expect(calls[5]!.vars).toEqual({
      RELAY_SERVER_SRC: '/mnt/c/Program Files/Harness Relay/resources/server',
      RELAY_SERVER_DEST: '/home/relay/.harness-relay/server/k',
    });
  });

  it('uses the distribution there already, set up already: no install, no restart', async () => {
    const { h, calls } = host({ list: `Ubuntu\r\n${WSL_DISTRO}\r\n`, provision: { code: 0, out: 'ready\n' } });
    let installing = 0;
    const r = await prepareWsl({ ...base, host: h, installing: () => installing++ });
    expect(r).toMatchObject({ ok: true, installed: false });
    expect(installing).toBe(0);
    expect(calls.some((c) => c.args[0] === '--install' || c.args[0] === '--terminate')).toBe(false);
  });

  it('says why WSL2 cannot be used, asking for no administrator rights', async () => {
    expect(await prepareWsl({ ...base, host: host({ version: null }).h })).toMatchObject({ ok: false, problem: 'not-installed' });
    expect(await prepareWsl({ ...base, host: host({ version: '2.3.26.0' }).h })).toMatchObject({
      ok: false,
      problem: 'old',
      detail: 'WSL 2.3.26',
    });
    const vm = host({
      install: { code: 1, out: 'Error code: Wsl/InstallDistro/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED' },
    });
    expect(await prepareWsl({ ...base, host: vm.h })).toMatchObject({ ok: false, problem: 'virtualization' });
    // Nothing runs after a failure.
    expect(vm.calls.map((c) => c.args[0])).toEqual(['--version', '--list', '--install']);
    expect(
      await prepareWsl({ ...base, host: host({ list: WSL_DISTRO, provision: { code: 100, out: 'E: Unable to fetch' } }).h }),
    ).toMatchObject({
      ok: false,
      problem: 'failed',
      detail: 'E: Unable to fetch',
    });
    expect(await prepareWsl({ ...base, host: host({ list: WSL_DISTRO, copy: { code: 1, out: 'cp: no space' } }).h })).toMatchObject({
      ok: false,
      problem: 'failed',
    });
    expect(
      await prepareWsl({ ...base, host: host({ list: WSL_DISTRO, provision: { code: 4, out: 'This distribution runs as WSL1' } }).h }),
    ).toMatchObject({
      ok: false,
      problem: 'wsl1',
    });
    // The app's folder on a share WSL cannot reach.
    expect(await prepareWsl({ ...base, serverSrc: '\\\\server\\apps\\server', host: host({ list: WSL_DISTRO }).h })).toMatchObject({
      ok: false,
      problem: 'failed',
    });
  });

  it('retries transient HTTP/network failures during wsl --install and cleans up partial registrations', async () => {
    const serviceUnavail =
      "Failed to fetch the distribution list from 'https://raw.githubusercontent.com/microsoft/WSL/master/distributions/DistributionInfo.json'. Service unavailable (503).\nError code: Wsl/InstallDistro/HTTP_E_STATUS_SERVICE_UNAVAIL";
    expect(isTransientWslInstallError(serviceUnavail)).toBe(true);
    // Plain HTTP status messages without symbolic or hex HRESULT error codes must also match.
    expect(isTransientWslInstallError('Service unavailable (503).')).toBe(true);
    expect(isTransientWslInstallError('Bad Gateway (502)\n')).toBe(true);
    expect(isTransientWslInstallError('Gateway Timeout (504)')).toBe(true);
    expect(isTransientWslInstallError('Error code: Wsl/InstallDistro/HTTP_E_STATUS_BAD_GATEWAY')).toBe(true);
    expect(isTransientWslInstallError('Error code: Wsl/InstallDistro/0x801901f7')).toBe(true);
    expect(isTransientWslInstallError('Error code: Wsl/InstallDistro/WININET_E_TIMEOUT')).toBe(true);
    expect(isTransientWslInstallError('Error code: Wsl/InstallDistro/HTTP_E_STATUS_NOT_FOUND')).toBe(false);
    expect(isTransientWslInstallError('HCS_E_HYPERV_NOT_INSTALLED')).toBe(false);

    expect(shouldRetryWslInstall({ attempt: 1, maxAttempts: 3, problem: 'failed', transient: true })).toBe(true);
    expect(shouldRetryWslInstall({ attempt: 3, maxAttempts: 3, problem: 'failed', transient: true })).toBe(false);
    expect(shouldRetryWslInstall({ attempt: 1, maxAttempts: 3, problem: 'failed', transient: false })).toBe(false);
    expect(shouldRetryWslInstall({ attempt: 1, maxAttempts: 3, problem: 'virtualization', transient: true })).toBe(false);

    // Succeeds on attempt 2 after a transient 503 (with a partial registration cleaned up before retry).
    let installCalls = 0;
    let listCalls = 0;
    const calls: string[][] = [];
    const delays: number[] = [];
    let installing = 0;
    const retryHost: WslHost = {
      async run(args) {
        calls.push(args);
        if (args[0] === '--version') return { code: 0, stdout: 'WSL version: 3.0.5.0', stderr: '' };
        if (args[0] === '--list') {
          listCalls++;
          // Second list (after failed install #1) reports a half-registered distro to verify --unregister cleanup.
          return { code: 0, stdout: listCalls === 2 ? `${WSL_DISTRO}\r\n` : 'Ubuntu\r\n', stderr: '' };
        }
        if (args[0] === '--unregister') return { code: 0, stdout: '', stderr: '' };
        if (args[0] === '--install') {
          installCalls++;
          if (installCalls === 1) return { code: 1, stdout: '', stderr: serviceUnavail };
          return { code: 0, stdout: '', stderr: '' };
        }
        if (args[0] === '--terminate') return { code: 0, stdout: '', stderr: '' };
        if (args.includes('root')) return { code: 0, stdout: 'provisioned\n', stderr: '' };
        return { code: 0, stdout: '/home/relay/.harness-relay/server/k\n', stderr: '' };
      },
    };
    const ok = await prepareWsl({
      ...base,
      host: retryHost,
      installing: () => installing++,
      installAttempts: 3,
      installRetryDelayMs: 1000,
      sleep: async (ms) => void delays.push(ms),
    });
    expect(ok).toEqual({ ok: true, serverDir: '/home/relay/.harness-relay/server/k', installed: true });
    expect(installCalls).toBe(2);
    expect(installing).toBe(1); // notification only fired once
    expect(delays).toEqual([1000]);
    expect(calls.some((c) => c[0] === '--unregister' && c[1] === WSL_DISTRO)).toBe(true);

    // Stops after exhausting maxAttempts on persistent 503, and never retries non-transient failures.
    let persistentCalls = 0;
    const persistentDelays: number[] = [];
    const persistentHost: WslHost = {
      async run(args) {
        if (args[0] === '--version') return { code: 0, stdout: 'WSL version: 3.0.5.0', stderr: '' };
        if (args[0] === '--list') return { code: 0, stdout: '', stderr: '' };
        if (args[0] === '--install') {
          persistentCalls++;
          return { code: 1, stdout: '', stderr: serviceUnavail };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const exhausted = await prepareWsl({
      ...base,
      host: persistentHost,
      installAttempts: 3,
      installRetryDelayMs: 500,
      sleep: async (ms) => void persistentDelays.push(ms),
    });
    expect(exhausted).toMatchObject({ ok: false, problem: 'failed' });
    expect(persistentCalls).toBe(3);
    expect(persistentDelays).toEqual([500, 1000]);

    // Never retries non-transient HTTP 404 or permanent virtualization failures.
    for (const errCase of [
      { msg: 'Error code: Wsl/InstallDistro/HTTP_E_STATUS_NOT_FOUND', expectedProblem: 'failed' as const },
      {
        msg: 'Error code: Wsl/InstallDistro/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED',
        expectedProblem: 'virtualization' as const,
      },
    ]) {
      let nonTransientCalls = 0;
      const nonTransientDelays: number[] = [];
      const nonTransientHost: WslHost = {
        async run(args) {
          if (args[0] === '--version') return { code: 0, stdout: 'WSL version: 3.0.5.0', stderr: '' };
          if (args[0] === '--list') return { code: 0, stdout: '', stderr: '' };
          if (args[0] === '--install') {
            nonTransientCalls++;
            return { code: 1, stdout: '', stderr: errCase.msg };
          }
          return { code: 0, stdout: '', stderr: '' };
        },
      };
      const res = await prepareWsl({
        ...base,
        host: nonTransientHost,
        installAttempts: 3,
        installRetryDelayMs: 500,
        sleep: async (ms) => void nonTransientDelays.push(ms),
      });
      expect(res).toMatchObject({ ok: false, problem: errCase.expectedProblem });
      expect(nonTransientCalls).toBe(1);
      expect(nonTransientDelays).toEqual([]);
    }
  });
});

describe("the distribution's packages, kept up to date", () => {
  it('runs the weekly upgrade as root and says what it did', async () => {
    const calls: string[][] = [];
    const said = await upgradeWsl({
      run: async (args) => {
        calls.push(args);
        return { code: 0, stdout: 'Reading package lists...\nupgraded\n', stderr: '' };
      },
    });
    expect(said).toBe('upgraded');
    expect(calls[0]).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', '/bin/sh', '-c', UPGRADE_SCRIPT]);
    expect(await upgradeWsl({ run: async () => ({ code: 100, stdout: '', stderr: 'E: Could not get lock' }) })).toBe(
      'failed (100): E: Could not get lock',
    );
  });
});

describe('guided WSL2 install, update, elevation, probing and atomic data placement', () => {
  it('plans the right guided action and elevation requirements for each problem', () => {
    expect(wslActionFor('virtualization')).toBeUndefined();
    expect(wslActionFor('not-installed')).toEqual({
      action: 'install',
      needsAdmin: true,
      needsReboot: true,
      wslArgs: ['--install', '--no-distribution'],
      command: 'wsl --install --no-distribution',
    });
    expect(wslActionFor('not-enabled')).toMatchObject({ action: 'install', needsAdmin: true, needsReboot: true });
    expect(wslActionFor('old')).toEqual({
      action: 'update',
      needsAdmin: true,
      needsReboot: false,
      wslArgs: ['--update'],
      command: 'wsl --update',
    });
    expect(wslActionFor('wsl1')).toEqual({
      action: 'upgrade-version',
      needsAdmin: false,
      needsReboot: false,
      wslArgs: ['--set-version', WSL_DISTRO, '2'],
      command: `wsl --set-version ${WSL_DISTRO} 2`,
    });
    expect(wslActionFor('failed')).toEqual({ action: 'switch', needsAdmin: false, needsReboot: false, wslArgs: [] });
    expect(wslActionFor(undefined)).toEqual({ action: 'switch', needsAdmin: false, needsReboot: false, wslArgs: [] });
  });

  it('builds a fixed PowerShell UAC launch without interpolating arguments into script text', () => {
    const launch = elevatedWslLaunch({ SystemRoot: 'C:\\Windows' }, ['--install', '--no-distribution']);
    expect(launch.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(launch.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', ELEVATE_WSL_SCRIPT]);
    expect(launch.env.RELAY_WSL_EXE).toBe('C:\\Windows\\System32\\wsl.exe');
    expect(launch.env.RELAY_WSL_ARG0).toBe('--install');
    expect(launch.env.RELAY_WSL_ARG1).toBe('--no-distribution');
    expect(launch.env.RELAY_WSL_ARG2).toBe('');
    expect(() => elevatedWslLaunch({}, [])).toThrow();
    expect(() => elevatedWslLaunch({}, ['a', 'b', 'c', 'd'])).toThrow();
  });

  it('recognizes UAC cancellation and reboot-required exit results', () => {
    expect(isUacCancelled(1223, '')).toBe(true);
    expect(isUacCancelled(1, 'The operation was canceled by the user.')).toBe(true);
    expect(isUacCancelled(0, 'ok')).toBe(false);
    expect(isRebootRequiredResult(3010, '')).toBe(true);
    expect(isRebootRequiredResult(0, 'Changes will not be effective until the system is rebooted.')).toBe(true);
    expect(isRebootRequiredResult(0, '已安裝，請重新開機')).toBe(true);
    expect(isRebootRequiredResult(0, '請重新啟動電腦以完成安裝')).toBe(true);
    expect(isRebootRequiredResult(0, '請重新啟動您的系統')).toBe(true);
    expect(isRebootRequiredResult(0, '請重新啟動 WSL 服務')).toBe(false);
    expect(isRebootRequiredResult(0, 'WSL updated successfully')).toBe(false);
  });

  it('computes safe post-command transitions and enforces migrationGate', () => {
    expect(
      afterWslSetupCommand({
        action: 'install',
        succeeded: false,
        needsReboot: true,
        migrateRequested: true,
        sourceHasDb: true,
        targetHasDb: false,
      }),
    ).toEqual({ setRuntimeWsl: false, rebootPending: false, migratePending: false, switchNow: false });

    expect(
      afterWslSetupCommand({
        action: 'install',
        succeeded: true,
        needsReboot: true,
        migrateRequested: true,
        sourceHasDb: true,
        targetHasDb: false,
      }),
    ).toEqual({ setRuntimeWsl: true, rebootPending: true, migratePending: true, switchNow: false });

    expect(
      afterWslSetupCommand({
        action: 'update',
        succeeded: true,
        needsReboot: false,
        migrateRequested: true,
        sourceHasDb: true,
        targetHasDb: true,
      }),
    ).toEqual({ setRuntimeWsl: true, rebootPending: false, migratePending: false, switchNow: true });

    expect(migrationGate({ requested: false, sourceHasDb: true, targetHasDb: false, nativeServerRunning: false })).toBe(
      'skip-not-requested',
    );
    expect(migrationGate({ requested: true, sourceHasDb: false, targetHasDb: false, nativeServerRunning: false })).toBe('skip-no-source');
    expect(migrationGate({ requested: true, sourceHasDb: true, targetHasDb: true, nativeServerRunning: false })).toBe(
      'refuse-target-exists',
    );
    expect(migrationGate({ requested: true, sourceHasDb: true, targetHasDb: false, nativeServerRunning: true })).toBe('refuse-source-busy');
    expect(migrationGate({ requested: true, sourceHasDb: true, targetHasDb: false, nativeServerRunning: false })).toBe('allow');
  });

  it('persists wslMigratePending, wslRebootPending, and wslRebootAt in desktop.json prefs', () => {
    expect(
      parsePrefs(JSON.stringify({ runtime: 'wsl', wslMigratePending: true, wslRebootPending: true, wslRebootAt: 1_700_000_000_123.9 })),
    ).toMatchObject({
      runtime: 'wsl',
      wslMigratePending: true,
      wslRebootPending: true,
      wslRebootAt: 1_700_000_000_123,
    });
    // Legacy prefs without wslRebootAt still parse wslRebootPending cleanly.
    const legacy = parsePrefs(JSON.stringify({ runtime: 'wsl', wslRebootPending: true }));
    expect(legacy.wslRebootPending).toBe(true);
    expect(legacy.wslRebootAt).toBeUndefined();
    // wslRebootAt is ignored without wslRebootPending or when invalid.
    const orphan = parsePrefs(JSON.stringify({ wslRebootAt: 1_700_000_000_000 }));
    expect(orphan.wslRebootAt).toBeUndefined();
    const invalid = parsePrefs(JSON.stringify({ wslMigratePending: 'yes', wslRebootPending: true, wslRebootAt: -5 }));
    expect(invalid.wslMigratePending).toBeUndefined();
    expect(invalid.wslRebootAt).toBeUndefined();
    const zeroAt = parsePrefs(JSON.stringify({ wslRebootPending: true, wslRebootAt: 0 }));
    expect(zeroAt.wslRebootPending).toBe(true);
    expect(zeroAt.wslRebootAt).toBeUndefined();
    const invalidFlag = parsePrefs(JSON.stringify({ wslRebootPending: 1, wslRebootAt: 100 }));
    expect(invalidFlag.wslRebootPending).toBeUndefined();
    expect(invalidFlag.wslRebootAt).toBeUndefined();
  });

  it('detects whether Windows rebooted since wslRebootAt and clears stale reboot prompts on real post-reboot failures', () => {
    const boot1 = systemBootAt(10_000_000, 600); // booted at 9_400_000
    expect(boot1).toBe(9_400_000);
    // Negative uptime clamps to 0.
    expect(systemBootAt(10_000_000, -5)).toBe(10_000_000);
    const rebootRequestedAt = 10_000_000;
    // Same boot: boot time is still before when reboot was requested.
    expect(hasRebootedSince(rebootRequestedAt, systemBootAt(10_300_000, 900))).toBe(false);
    // After a reboot at 10_020_000: boot time is now >= rebootRequestedAt.
    expect(hasRebootedSince(rebootRequestedAt, systemBootAt(10_050_000, 30))).toBe(true);
    // Exact boundary.
    expect(hasRebootedSince(rebootRequestedAt, rebootRequestedAt)).toBe(true);
    // Legacy pending flag with no timestamp is treated as already rebooted so it never loops forever.
    expect(hasRebootedSince(undefined, boot1)).toBe(true);

    // Without rebootPending, failures are never suppressed.
    expect(
      rebootFailureOutcome({ rebootPending: false, hasRebooted: false, problem: 'virtualization', explicitRebootRequired: true }),
    ).toBe('clear-and-report');

    // Before reboot: missing WSL / VMP / unstarted hypervisor stay in reboot-required; unrelated problems report.
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'not-installed', explicitRebootRequired: false })).toBe(
      'keep-reboot-required',
    );
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'not-enabled', explicitRebootRequired: false })).toBe(
      'keep-reboot-required',
    );
    expect(
      rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'virtualization', explicitRebootRequired: false }),
    ).toBe('keep-reboot-required');
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'old', explicitRebootRequired: false })).toBe(
      'clear-and-report',
    );
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'wsl1', explicitRebootRequired: false })).toBe(
      'clear-and-report',
    );
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: false, problem: 'failed', explicitRebootRequired: false })).toBe(
      'clear-and-report',
    );

    // After a real reboot: HCS_E_HYPERV_NOT_INSTALLED (virtualization) and other non-reboot errors MUST clear and report!
    for (const problem of ['virtualization', 'not-installed', 'not-enabled', 'old', 'wsl1', 'failed'] as const) {
      expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: true, problem, explicitRebootRequired: false })).toBe(
        'clear-and-report',
      );
    }

    // Only when Windows explicitly emits a reboot-required message does it stay in reboot-required after reboot.
    expect(rebootFailureOutcome({ rebootPending: true, hasRebooted: true, problem: 'not-enabled', explicitRebootRequired: true })).toBe(
      'keep-reboot-required',
    );
  });

  it('probes WSL availability and whether HarnessRelay already has relay.db', async () => {
    expect(await probeWslStatus({ run: async () => ({ code: 1, stdout: '', stderr: '' }) })).toEqual({
      problem: 'not-installed',
      distroPresent: false,
      hasWslData: false,
    });
    expect(await probeWslStatus({ run: async () => ({ code: 0, stdout: 'WSL version: 2.3.0.0\n', stderr: '' }) })).toEqual({
      problem: 'old',
      distroPresent: false,
      hasWslData: false,
    });
    const noDistro: WslHost = {
      run: async (args) =>
        args[0] === '--version' ? { code: 0, stdout: 'WSL version: 2.5.0.0\n', stderr: '' } : { code: 0, stdout: 'Ubuntu\n', stderr: '' },
    };
    expect(await probeWslStatus(noDistro)).toEqual({ distroPresent: false, hasWslData: false });

    const withDb: WslHost = {
      run: async (args) =>
        args[0] === '--version'
          ? { code: 0, stdout: 'WSL version: 2.5.0.0\n', stderr: '' }
          : args[0] === '--list'
            ? { code: 0, stdout: `${WSL_DISTRO}\n`, stderr: '' }
            : { code: 0, stdout: 'yes\n', stderr: '' },
    };
    expect(await probeWslStatus(withDb)).toEqual({ distroPresent: true, hasWslData: true });
  });

  it.skipIf(process.platform === 'win32')(
    'MIGRATE_DATA_SCRIPT places staged data atomically and never overwrites an existing relay.db',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'relay-wsl-migscript-'));
      try {
        const src = join(root, 'src');
        const dest = join(root, 'home', '.harness-relay', 'data');
        mkdirSync(join(src, 'drafts'), { recursive: true });
        writeFileSync(join(src, 'relay.db'), 'migrated-db');
        writeFileSync(join(src, 'secrets.key'), 'secret-key-bytes');
        writeFileSync(join(src, 'drafts', 'a.md'), 'draft');

        const first = spawnSync('/bin/sh', ['-c', MIGRATE_DATA_SCRIPT], {
          env: { ...process.env, RELAY_MIGRATE_SRC: src, RELAY_MIGRATE_DEST: dest },
          encoding: 'utf8',
        });
        expect(first.status).toBe(0);
        expect(first.stdout.trim()).toBe('migrated');
        expect(readFileSync(join(dest, 'relay.db'), 'utf8')).toBe('migrated-db');
        expect(readFileSync(join(dest, 'secrets.key'), 'utf8')).toBe('secret-key-bytes');
        expect(readFileSync(join(dest, 'drafts', 'a.md'), 'utf8')).toBe('draft');

        // Second run must NEVER overwrite existing relay.db.
        writeFileSync(join(src, 'relay.db'), 'newer-overwrite-attempt');
        const second = spawnSync('/bin/sh', ['-c', MIGRATE_DATA_SCRIPT], {
          env: { ...process.env, RELAY_MIGRATE_SRC: src, RELAY_MIGRATE_DEST: dest },
          encoding: 'utf8',
        });
        expect(second.status).toBe(0);
        expect(second.stdout.trim()).toBe('exists');
        expect(readFileSync(join(dest, 'relay.db'), 'utf8')).toBe('migrated-db');

        // A failed copy (missing source) cleans up $dest.migrating via the EXIT trap.
        const failedDest = join(root, 'failed-dest');
        const failed = spawnSync('/bin/sh', ['-c', MIGRATE_DATA_SCRIPT], {
          env: { ...process.env, RELAY_MIGRATE_SRC: join(root, 'does-not-exist'), RELAY_MIGRATE_DEST: failedDest },
          encoding: 'utf8',
        });
        expect(failed.status).not.toBe(0);
        expect(existsSync(`${failedDest}.migrating`)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('ELEVATE_WSL_SCRIPT handles Win32 NativeErrorCode 1223 in any OS language and powershellExe falls back to SYSTEMROOT', () => {
    expect(ELEVATE_WSL_SCRIPT).toContain('NativeErrorCode -eq 1223');
    expect(ELEVATE_WSL_SCRIPT).toContain('exit 1223');
    expect(powershellExe({ SYSTEMROOT: 'D:\\Win' })).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('translates the fresh desktop chats folder path into WSL2 without overlapping protected Windows folders', () => {
    const winChats = 'C:\\Users\\Ann\\harnessrelay\\chats';
    const protectedDirs = windowsProtectedFolders({
      env: { USERPROFILE: 'C:\\Users\\Ann', LOCALAPPDATA: 'C:\\Users\\Ann\\AppData\\Local' },
      home: 'C:\\Users\\Ann',
      appData: 'C:\\Users\\Ann\\AppData\\Roaming',
      documents: 'C:\\Users\\Ann\\Documents',
      install: 'C:\\Users\\Ann\\AppData\\Local\\Programs\\Harness Relay',
      userData: 'C:\\Users\\Ann\\AppData\\Roaming\\Harness Relay',
      disk: 'C:\\Users\\Ann\\AppData\\Local\\Harness Relay\\wsl',
    });
    const launch = wslServerLaunch(
      { PORT: '8787', HOST: '127.0.0.1', RELAY_DEFAULT_CWD: winChats },
      { windowsEnv: { SystemRoot: 'C:\\Windows' }, serverDir: '/home/relay/.harness-relay/server-1', protectedDirs },
    );
    expect(launch.env.RELAY_DEFAULT_CWD).toBe('/mnt/c/Users/Ann/harnessrelay/chats');
    expect(launch.env.WSLENV?.split(':')).toContain('RELAY_DEFAULT_CWD/u');
    const protectedInWsl = JSON.parse(launch.env.RELAY_WINDOWS_PROTECTED!) as string[];
    for (const p of protectedInWsl) {
      expect(launch.env.RELAY_DEFAULT_CWD).not.toBe(p);
      expect(launch.env.RELAY_DEFAULT_CWD!.startsWith(`${p}/`)).toBe(false);
    }
  });
});

describe('Docker Engine inside HarnessRelay WSL2', () => {
  it.skipIf(process.platform === 'win32')('START_DOCKER_SCRIPT and INSTALL_DOCKER_SCRIPT have valid POSIX sh syntax', () => {
    for (const script of [START_DOCKER_SCRIPT, INSTALL_DOCKER_SCRIPT]) {
      const check = spawnSync('/bin/sh', ['-n', '-c', script], { encoding: 'utf8' });
      expect(check.status, check.stderr).toBe(0);
    }
    // Detached start closes inherited stdio so wsl.exe never hangs, and never chmods docker.sock world-writable.
    expect(START_DOCKER_SCRIPT).toContain('setsid /usr/bin/dockerd </dev/null');
    expect(START_DOCKER_SCRIPT).not.toContain('666');
    expect(INSTALL_DOCKER_SCRIPT).toContain('usermod -aG docker "$RELAY_WSL_USER"');
  });

  it('installs docker.io, adds relay to docker group, starts dockerd, and restarts whenever group changed or server lacks docker group', async () => {
    const calls: { args: string[]; vars?: Record<string, string> }[] = [];
    const host: WslHost = {
      async run(args, o) {
        calls.push({ args, vars: o.vars });
        if (args.includes(INSTALL_DOCKER_SCRIPT)) return { code: 0, stdout: 'installed:restart\n', stderr: '' };
        if (args.includes(START_DOCKER_SCRIPT)) return { code: 0, stdout: 'started\n', stderr: '' };
        return { code: 1, stdout: '', stderr: 'unexpected' };
      },
    };
    const res = await setupWslDocker({ host });
    expect(res).toEqual({ ok: true, needsRestart: true, source: 'engine' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.vars).toEqual({ RELAY_WSL_USER: 'relay' });

    const hostReady: WslHost = {
      async run(args) {
        if (args.includes(INSTALL_DOCKER_SCRIPT)) return { code: 0, stdout: 'installed:ready\n', stderr: '' };
        if (args.includes(START_DOCKER_SCRIPT)) return { code: 0, stdout: 'running\n', stderr: '' };
        return { code: 1, stdout: '', stderr: '' };
      },
    };
    // Retry after an earlier failed daemon start: relay is already in /etc/group, but the running
    // server process still lacks the docker group -> MUST restart.
    expect(await setupWslDocker({ host: hostReady, serverInDockerGroup: false })).toEqual({
      ok: true,
      needsRestart: true,
      source: 'engine',
    });
    // When the running server already carries the docker group, no server restart is needed.
    expect(await setupWslDocker({ host: hostReady, serverInDockerGroup: true })).toEqual({
      ok: true,
      needsRestart: false,
      source: 'engine',
    });
  });

  it('keeps an existing Docker Desktop WSL integration socket without installing docker.io, restarting if relay lacked access', async () => {
    const calls: string[][] = [];
    const hostReady: WslHost = {
      async run(args) {
        calls.push(args);
        return { code: 0, stdout: 'external:ready\n', stderr: '' };
      },
    };
    expect(await setupWslDocker({ host: hostReady, serverInDockerGroup: true })).toEqual({
      ok: true,
      needsRestart: false,
      source: 'external',
    });
    expect(calls).toHaveLength(1);

    const hostNeedsRestart: WslHost = {
      async run() {
        return { code: 0, stdout: 'external:restart\n', stderr: '' };
      },
    };
    expect(await setupWslDocker({ host: hostNeedsRestart, serverInDockerGroup: true })).toEqual({
      ok: true,
      needsRestart: true,
      source: 'external',
    });
  });

  it('surfaces errors when Docker installation or daemon startup fails', async () => {
    const badInstall: WslHost = {
      async run() {
        return { code: 100, stdout: '', stderr: 'E: Unable to locate package docker.io' };
      },
    };
    expect(await setupWslDocker({ host: badInstall })).toEqual({
      ok: false,
      detail: 'E: Unable to locate package docker.io',
    });

    const badStart: WslHost = {
      async run(args) {
        if (args.includes(INSTALL_DOCKER_SCRIPT)) return { code: 0, stdout: 'installed:restart\n', stderr: '' };
        return { code: 1, stdout: '', stderr: 'failed to start daemon: iptables error' };
      },
    };
    expect(await setupWslDocker({ host: badStart })).toEqual({
      ok: false,
      detail: 'failed to start daemon: iptables error',
    });
  });

  it('auto-starts Docker during prepareWsl only when the exact sentinel line is emitted, and never blocks boot if Docker fails', async () => {
    const ran: string[] = [];
    const host: WslHost = {
      async run(args) {
        if (args[0] === '--version') return { code: 0, stdout: 'WSL version: 2.5.0.0\n', stderr: '' };
        if (args[0] === '--list') return { code: 0, stdout: `${WSL_DISTRO}\n`, stderr: '' };
        if (args.includes(PROVISION_SCRIPT)) {
          ran.push('provision');
          return { code: 0, stdout: 'relay-docker=1\nready\n', stderr: '' };
        }
        if (args.includes(START_DOCKER_SCRIPT)) {
          ran.push('start-docker');
          return { code: 1, stdout: '', stderr: 'daemon failed' };
        }
        if (args.includes(COPY_SCRIPT)) {
          ran.push('copy');
          return { code: 0, stdout: '/home/relay/.harness-relay/server/k\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const logs: string[] = [];
    const prepared = await prepareWsl({
      host,
      serverSrc: 'C:\\App\\server',
      key: 'k',
      location: 'C:\\Users\\Ann\\wsl',
      log: (l) => logs.push(l),
    });
    expect(prepared).toEqual({ ok: true, serverDir: '/home/relay/.harness-relay/server/k', installed: false });
    expect(ran).toEqual(['provision', 'start-docker', 'copy']);
    expect(logs.some((l) => l.includes('Docker did not start on boot'))).toBe(true);

    // Without the sentinel line (even if apt output mentions the word "docker"), prepareWsl must NOT run START_DOCKER_SCRIPT.
    const noMarkerRan: string[] = [];
    const noMarkerHost: WslHost = {
      async run(args) {
        if (args[0] === '--version') return { code: 0, stdout: 'WSL version: 2.5.0.0\n', stderr: '' };
        if (args[0] === '--list') return { code: 0, stdout: `${WSL_DISTRO}\n`, stderr: '' };
        if (args.includes(PROVISION_SCRIPT)) {
          noMarkerRan.push('provision');
          return { code: 0, stdout: 'Suggested packages: docker-doc\nready\n', stderr: '' };
        }
        if (args.includes(START_DOCKER_SCRIPT)) {
          noMarkerRan.push('start-docker');
          return { code: 0, stdout: 'started\n', stderr: '' };
        }
        if (args.includes(COPY_SCRIPT)) {
          noMarkerRan.push('copy');
          return { code: 0, stdout: '/home/relay/.harness-relay/server/k\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    await prepareWsl({ host: noMarkerHost, serverSrc: 'C:\\App\\server', key: 'k', location: 'C:\\Users\\Ann\\wsl' });
    expect(noMarkerRan).toEqual(['provision', 'copy']);

    expect(await ensureWslDocker({ host: { run: async () => ({ code: 0, stdout: 'not-installed\n', stderr: '' }) } })).toEqual({
      ok: true,
      state: 'not-installed',
    });
  });
});

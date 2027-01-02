import { fork, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { smoke } from '../desktop/scripts/smoke';
import { withFakeClis, withoutOwnSettings } from '../desktop/src/selftest';
import { installFakeClis } from '../e2e/support/fake-cli';
import { openDatabase } from '../src/server/db';
import { desktopParent, PARENT_LINE } from '../src/server/parent';
import { ParentLines } from '../desktop/src/wsl';
import { slow, stuck } from './timeouts';

const dir = mkdtempSync(join(tmpdir(), 'relay-parent-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Electron's process.parentPort, as the server sees it in a utility process. */
function fakePort() {
  const sent: unknown[] = [];
  const listeners: ((e: { data: unknown }) => void)[] = [];
  return {
    sent,
    deliver: (data: unknown) => listeners.forEach((fn) => fn({ data })),
    port: { postMessage: (m: unknown) => sent.push(m), on: (_: 'message', fn: (e: { data: unknown }) => void) => listeners.push(fn) },
  };
}

describe('the desktop app, seen from the server', () => {
  it('is not there when the server was started any other way', () => {
    expect(desktopParent({})).toBeUndefined();
    expect(desktopParent({ parentPort: { nope: true } })).toBeUndefined();
  });

  it('hears that the server listens, and asks it to shut down', () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    parent.send({ type: 'listening', host: '127.0.0.1', port: 8787 });
    expect(fake.sent).toEqual([{ type: 'listening', host: '127.0.0.1', port: 8787 }]);
    let shutdowns = 0;
    parent.onShutdown(() => shutdowns++);
    fake.deliver({ type: 'something-else' });
    fake.deliver(undefined);
    expect(shutdowns).toBe(0);
    fake.deliver({ type: 'shutdown' });
    expect(shutdowns).toBe(1);
  });

  it('answers each request for a sign-in link with a new one', () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    let n = 0;
    parent.onSignInLink(() => `http://127.0.0.1:8787/#code=CODE${++n}`);
    fake.deliver({ type: 'shutdown' });
    expect(fake.sent).toEqual([]);
    fake.deliver({ type: 'sign-in-link' });
    fake.deliver({ type: 'sign-in-link' });
    expect(fake.sent).toEqual([
      { type: 'sign-in-link', link: 'http://127.0.0.1:8787/#code=CODE1' },
      { type: 'sign-in-link', link: 'http://127.0.0.1:8787/#code=CODE2' },
    ]);
  });

  it('hears what the app says of its updates, and nothing that is not that', () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    const heard: unknown[] = [];
    parent.onUpdate((u) => heard.push(u));
    fake.deliver({ type: 'update' });
    fake.deliver({ type: 'busy' });
    fake.deliver({ type: 'update', update: { updates: true, checking: true } });
    expect(heard).toEqual([{ updates: true, checking: true }]);
    expect(fake.sent).toEqual([]);
  });

  it('hears what the app says of its WSL2 status, and nothing that is not that', () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    const heard: unknown[] = [];
    parent.onWsl((w) => heard.push(w));
    fake.deliver({ type: 'wsl' });
    fake.deliver({ type: 'busy' });
    const wsl = {
      runtime: 'native' as const,
      problem: 'not-installed' as const,
      action: 'install' as const,
      needsAdmin: true,
      needsReboot: true,
      phase: 'idle' as const,
      hasNativeData: true,
      hasWslData: false,
      nativeWorktrees: 0,
    };
    fake.deliver({ type: 'wsl', wsl });
    expect(heard).toEqual([wsl]);
    expect(fake.sent).toEqual([]);
  });

  it('answers each question of how many conversations have agents at work, as it is then', () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    let busy = 2;
    parent.onBusy(() => busy);
    fake.deliver({ type: 'sign-in-link' });
    expect(fake.sent).toEqual([]);
    fake.deliver({ type: 'busy' });
    busy = 0;
    fake.deliver({ type: 'busy' });
    expect(fake.sent).toEqual([
      { type: 'busy', conversations: 2 },
      { type: 'busy', conversations: 0 },
    ]);
  });

  it('asks the app for the live Tailscale phone address by id, and stops waiting on timeout, abort or shutdown', async () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    const first = parent.phoneAddress(8787);
    const second = parent.phoneAddress(8787);
    expect(fake.sent).toEqual([
      { type: 'phone-address', id: 1, port: 8787 },
      { type: 'phone-address', id: 2, port: 8787 },
    ]);
    fake.deliver({ type: 'phone-address', id: 2, url: 'https://my-win.tail1234.ts.net' });
    fake.deliver({ type: 'phone-address', id: 1 });
    expect(await second).toBe('https://my-win.tail1234.ts.net');
    expect(await first).toBeUndefined();

    expect(await parent.phoneAddress(8787, { timeoutMs: 10 })).toBeUndefined();
    const ac = new AbortController();
    const aborted = parent.phoneAddress(8787, { signal: ac.signal });
    ac.abort();
    expect(await aborted).toBeUndefined();

    const pending = parent.phoneAddress(8787);
    fake.deliver({ type: 'shutdown' });
    expect(await pending).toBeUndefined();
    expect(await parent.phoneAddress(8787)).toBeUndefined();
  });

  it('asks the app for Tailscale status and persistent setup by id, and handles timeout/abort/shutdown', async () => {
    const fake = fakePort();
    const parent = desktopParent({ parentPort: fake.port })!;
    const statusP = parent.tailscaleStatus(8787);
    const setupP = parent.tailscaleSetup(8787);
    expect(fake.sent).toEqual([
      { type: 'tailscale-status', id: 1, port: 8787 },
      { type: 'tailscale-setup', id: 1, port: 8787 },
    ]);
    fake.deliver({
      type: 'tailscale-status',
      id: 1,
      status: {
        installed: true,
        running: true,
        dnsName: 'my-mac.tail1.ts.net',
        servedUrl: 'https://my-mac.tail1.ts.net',
        persistent: true,
        openAtLogin: true,
      },
    });
    fake.deliver({
      type: 'tailscale-setup',
      id: 1,
      outcome: { kind: 'ready', url: 'https://my-mac.tail1.ts.net', dnsName: 'my-mac.tail1.ts.net', persistent: true, openAtLogin: true },
    });
    expect(await statusP).toEqual({
      installed: true,
      running: true,
      dnsName: 'my-mac.tail1.ts.net',
      servedUrl: 'https://my-mac.tail1.ts.net',
      persistent: true,
      openAtLogin: true,
    });
    expect(await setupP).toEqual({
      kind: 'ready',
      url: 'https://my-mac.tail1.ts.net',
      dnsName: 'my-mac.tail1.ts.net',
      persistent: true,
      openAtLogin: true,
    });

    expect(await parent.tailscaleStatus(8787, { timeoutMs: 10 })).toBeUndefined();
    const pendingSetup = parent.tailscaleSetup(8787);
    fake.deliver({ type: 'shutdown' });
    expect(await pendingSetup).toEqual({ kind: 'failed', output: 'Desktop app stopped' });
  });
});

describe('the desktop app over stdio, as it talks to a server in WSL2', () => {
  function stdio() {
    const input = new PassThrough();
    const out: string[] = [];
    const parent = desktopParent({ stdin: input, stdout: { write: (s: string) => out.push(s) } }, { RELAY_PARENT: 'stdio' })!;
    return { input, out, parent };
  }

  it('reads the app’s messages as lines on stdin, also cut between chunks, and writes its own behind PARENT_LINE', async () => {
    const { input, out, parent } = stdio();
    let n = 0;
    parent.onSignInLink(() => `http://127.0.0.1:8787/#code=CODE${++n}`);
    parent.send({ type: 'listening', host: '127.0.0.1', port: 8787 });
    input.write('{"type":"sign-');
    input.write('in-link"}\nnot json\n\n{"type":"sign-in-link"}\n');
    await new Promise((r) => setImmediate(r));
    expect(out).toEqual([
      `${PARENT_LINE}{"type":"listening","host":"127.0.0.1","port":8787}\n`,
      `${PARENT_LINE}{"type":"sign-in-link","link":"http://127.0.0.1:8787/#code=CODE1"}\n`,
      `${PARENT_LINE}{"type":"sign-in-link","link":"http://127.0.0.1:8787/#code=CODE2"}\n`,
    ]);
  });

  it('shuts down when the app asks, and when its stdin ends (the app, or its wsl.exe, gone), once', async () => {
    const { input, parent } = stdio();
    let shutdowns = 0;
    parent.onShutdown(() => shutdowns++);
    input.write('{"type":"shutdown"}\n');
    await new Promise((r) => setImmediate(r));
    expect(shutdowns).toBe(1);
    input.end();
    input.emit('close');
    await new Promise((r) => setImmediate(r));
    expect(shutdowns).toBe(2);
  });

  it('drops what it cannot write once the app is gone, rather than fail midway through stopping', () => {
    const input = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    desktopParent({ stdin: input, stdout, stderr }, { RELAY_PARENT: 'stdio' });
    // EPIPE: the pipe to wsl.exe closed. Unhandled, it would throw.
    expect(() => stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
    expect(() => stderr.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
    // Not with Electron's parent port, where its own stdio is no pipe to the app.
    const own = new PassThrough();
    desktopParent({ parentPort: { postMessage() {}, on() {} }, stdout: own }, {});
    expect(own.listenerCount('error')).toBe(0);
  });

  it('tells a shutdown listener that comes after stdin ended (while the server was starting) at once', async () => {
    const { input, parent } = stdio();
    input.end();
    input.emit('close');
    await new Promise((r) => setImmediate(r));
    let shutdowns = 0;
    parent.onShutdown(() => shutdowns++);
    await new Promise((r) => setImmediate(r));
    expect(shutdowns).toBe(1);
  });

  it('asks the app for Windows’ folder dialog, each by its id, and takes only the folders of its answer', async () => {
    const { input, out, parent } = stdio();
    const first = parent.pickFolder!({ title: 'Choose a folder', start: '/mnt/c/Users/ann' });
    const second = parent.pickFolder!({ title: 'Choose a folder', start: '/home/relay' });
    expect(out.map((l) => JSON.parse(l.slice(1)))).toEqual([
      { type: 'pick-folder', id: 1, title: 'Choose a folder', start: '/mnt/c/Users/ann' },
      { type: 'pick-folder', id: 2, title: 'Choose a folder', start: '/home/relay' },
    ]);
    input.write('{"type":"picked-folder","id":2,"folders":["/home/relay/p",3,""]}\n');
    input.write('{"type":"picked-folder","id":1,"folders":"nope"}\n');
    expect(await second).toEqual(['/home/relay/p']);
    expect(await first).toEqual([]);
    // An answer nobody waits for any more changes nothing.
    input.write('{"type":"picked-folder","id":1,"folders":["/x"]}\n');
  });

  it('stops waiting for the dialog when its request is gone', async () => {
    const { parent } = stdio();
    const ac = new AbortController();
    const picked = parent.pickFolder!({ title: 't', start: '/', signal: ac.signal });
    ac.abort();
    expect(await picked).toEqual([]);
    expect(await parent.pickFolder!({ title: 't', start: '/', signal: AbortSignal.abort() })).toEqual([]);
  });

  it('asks the app for the Tailscale phone address over stdio (WSL2) and resolves on stdin end', async () => {
    const { input, out, parent } = stdio();
    const query = parent.phoneAddress(8787);
    expect(out.map((l) => JSON.parse(l.slice(1)))).toEqual([{ type: 'phone-address', id: 1, port: 8787 }]);
    input.write('{"type":"phone-address","id":1,"url":"https://win-box.tail1234.ts.net:8443"}\n');
    expect(await query).toBe('https://win-box.tail1234.ts.net:8443');

    const pending = parent.phoneAddress(8787);
    input.end();
    expect(await pending).toBeUndefined();
  });

  it('has no folder dialog of the app in a utility process (the server opens the system’s there)', () => {
    expect(desktopParent({ parentPort: fakePort().port }, {})!.pickFolder).toBeUndefined();
    // Without RELAY_PARENT=stdio, no stdio port.
    expect(desktopParent({ stdin: new PassThrough() }, {})).toBeUndefined();
  });
});

describe('a server the desktop app runs in WSL2, over its stdio', () => {
  it(
    'says it listens on stdout, gives the app a sign-in link, and stops when its stdin ends',
    async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          RELAY_DATA_DIR: join(dir, 'stdio-data'),
          RELAY_KEYRING: 'off',
          RELAY_WEB_DIR: join(dir, 'no-web'),
          RELAY_PARENT: 'stdio',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const lines = new ParentLines();
      const messages: { type: string; [k: string]: unknown }[] = [];
      let log = '';
      child.stdout.on('data', (b: Buffer) => {
        const got = lines.push(b.toString('utf8'));
        messages.push(...(got.messages as { type: string }[]));
        log += got.log;
      });
      const exited = new Promise<number | null>((r) => child.on('exit', r));
      const until = async (type: string) => {
        for (let i = 0; i < 600 && !messages.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 50));
        return messages.find((m) => m.type === type);
      };
      try {
        const listening = await until('listening');
        expect(listening).toMatchObject({ type: 'listening', host: '127.0.0.1' });
        child.stdin.write('{"type":"sign-in-link"}\n');
        const link = await until('sign-in-link');
        expect(String(link?.link)).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${listening!.port}/#code=`));
        // As in a utility process, the code never goes to the log.
        expect(log).not.toMatch(/#code=/);
        child.stdin.end();
        expect(await exited).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill();
      }
    },
    stuck(60_000),
  );

  it(
    'asks the desktop parent over stdio for the Tailscale pairing URL when generating a phone sign-in code in WSL2',
    async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          RELAY_ALLOWED_HOSTS: 'WIN-DESKTOP.tail1234.ts.net',
          RELAY_DATA_DIR: join(dir, 'stdio-phone-data'),
          RELAY_KEYRING: 'off',
          RELAY_WEB_DIR: join(dir, 'no-web'),
          RELAY_PARENT: 'stdio',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const lines = new ParentLines();
      const messages: { type: string; [k: string]: unknown }[] = [];
      child.stdout.on('data', (b: Buffer) => {
        const got = lines.push(b.toString('utf8'));
        for (const msg of got.messages as { type: string; id?: number; port?: number }[]) {
          messages.push(msg);
          if (msg.type === 'phone-address' && typeof msg.id === 'number') {
            child.stdin.write(`${JSON.stringify({ type: 'phone-address', id: msg.id, url: 'https://win-desktop.tail1234.ts.net' })}\n`);
          }
        }
      });
      const exited = new Promise<number | null>((r) => child.on('exit', r));
      const until = async (type: string) => {
        for (let i = 0; i < 600 && !messages.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 50));
        return messages.find((m) => m.type === type);
      };
      try {
        const listening = await until('listening');
        expect(listening).toMatchObject({ type: 'listening', host: '127.0.0.1' });
        const port = listening!.port as number;
        child.stdin.write('{"type":"sign-in-link"}\n');
        const linkMsg = await until('sign-in-link');
        const code = String(linkMsg?.link).split('#code=')[1]!;
        const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        expect(login.status).toBe(200);
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const { key } = (await login.json()) as { key: string };
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/codes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie, 'x-relay-key': key },
          body: '{}',
        });
        expect(res.status).toBe(200);
        const payload = (await res.json()) as { code: string; phoneUrl?: string };
        expect(payload.phoneUrl).toBe('https://win-desktop.tail1234.ts.net');
        expect(messages.some((m) => m.type === 'phone-address' && m.port === port)).toBe(true);
        child.stdin.end();
        expect(await exited).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill();
      }
    },
    stuck(60_000),
  );

  it(
    'warns at start when the data folder, the CLIs’ own folder, or an existing former one is in a temp folder',
    async () => {
      const data = join(dir, 'warn-data');
      const current = join(dir, 'warn-agents-now');
      const kept = join(dir, 'warn-agents-kept');
      const gone = join(dir, 'warn-agents-gone');
      for (const d of [data, current, kept]) mkdirSync(d, { recursive: true });
      const db = openDatabase(join(data, 'relay.db'));
      db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('agent_home', current);
      db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('open_agent_roots', JSON.stringify([gone, kept, current]));
      db.close();
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          RELAY_DATA_DIR: data,
          RELAY_KEYRING: 'off',
          RELAY_WEB_DIR: join(dir, 'no-web'),
          RELAY_PARENT: 'stdio',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const lines = new ParentLines();
      const messages: { type: string; [k: string]: unknown }[] = [];
      let stderr = '';
      child.stdout.on('data', (b: Buffer) => {
        messages.push(...(lines.push(b.toString('utf8')).messages as { type: string }[]));
      });
      child.stderr.on('data', (b: Buffer) => {
        stderr += b.toString('utf8');
      });
      const exited = new Promise<number | null>((r) => child.on('exit', r));
      const until = async (type: string) => {
        for (let i = 0; i < 600 && !messages.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 50));
        return messages.find((m) => m.type === type);
      };
      try {
        expect(await until('listening')).toMatchObject({ type: 'listening', host: '127.0.0.1' });
        child.stdin.end();
        expect(await exited).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill();
      }
      if (process.platform === 'win32') {
        expect(stderr).not.toContain('in a temp folder');
      } else {
        expect(stderr).toContain(`[server] The data folder ${data} is in a temp folder`);
        expect(stderr).toContain(`[settings] The CLIs' own folder ${current} is in a temp folder`);
        expect(stderr).toContain(`[settings] ${kept}, a folder the CLIs' own folder was in`);
        expect(stderr).toContain('may still hold');
        expect(stderr).not.toContain(gone);
      }
    },
    stuck(60_000),
  );
});

describe('the server, run as the desktop app runs it', () => {
  // The end-to-end tests' fake claude, codex and grok: on Windows built once as executables, which
  // takes a while, so outside the test's own time limit.
  let fakeClis = '';
  beforeAll(async () => {
    fakeClis = await installFakeClis();
  }, stuck(120_000));

  it(
    'listens, signs a browser in with a link it gives the app, has a team of the fake CLIs answer a question, prints no code, and shuts down when asked',
    async () => {
      // A stand-in for the built UI (npm run build is not run before the tests).
      const web = join(dir, 'web');
      mkdirSync(join(web, 'assets'), { recursive: true });
      writeFileSync(join(web, 'index.html'), '<!doctype html><title>Harness Relay</title>');
      const passed = await smoke({
        entry: resolve('src/server/index.ts'),
        execArgv: ['--import', pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href],
        webDir: web,
        fakeClis,
        timeoutMs: slow(30_000),
        // Shorter than the test's own limit, so that a slow run fails with the check's own message.
        turnTimeoutMs: slow(30_000),
      });
      expect(passed).toEqual([
        'loads the keyring module',
        expect.stringMatching(/^listens on http:\/\/127\.0\.0\.1:\d+$/),
        'serves the web app',
        'refuses the API to a browser that is not signed in',
        'gives a sign-in link for its own address',
        "signs a browser in with the link's code",
        'answers the signed-in browser',
        'starts a read-only chat with claude, codex and grok',
        'opens the static app on its own preview origin',
        'stops the static preview',
        'sends them a question',
        expect.stringMatching(/^the team's run ends within \d+ s$/),
        'claude answers it',
        'codex answers it',
        'grok answers it',
        "passes the language of the chat in the app's window on to the app",
        'prints no sign-in code',
        'says no conversation has agents at work',
        'exits with code 0 when asked to shut down (got 0)',
      ]);
    },
    stuck(60_000),
  );
});

describe("the desktop checks' environment", () => {
  it("leaves out the developer's own Harness Relay and end-to-end settings", () => {
    const env = withoutOwnSettings({
      PATH: '/bin',
      HOME: '/home/me',
      RELAY_DATA_DIR: '/home/me/relay',
      RELAY_MAX_TEAM_AGENTS: '2',
      E2E_BUILD: 'never',
    });
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/me' });
  });

  it("gives the stand-in CLIs homes of their own and none of the user's credentials", () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-fakes-env-'));
    try {
      const { env, cwd } = withFakeClis(
        {
          PATH: 'bin',
          ANTHROPIC_API_KEY: 'sk-ant',
          OPENAI_API_KEY: 'sk-oa',
          XAI_API_KEY: 'xai',
          GH_TOKEN: 'gho',
          GITHUB_TOKEN: 'ghp',
          NPM_TOKEN: 'npm',
          LANG: 'C.UTF-8',
          UserProfile: 'C:\\Users\\me',
          xdg_data_home: '/home/me/.local/share',
          COPILOT_HOME: '/home/me/.copilot',
          OPENCODE_DB: '/home/me/opencode.db',
          goose_path_root: '/home/me/goose',
          CLINE_DATA_DIR: '/home/me/.cline',
          OPENHANDS_PERSISTENCE_DIR: '/home/me/.openhands',
          PI_CODING_AGENT_DIR: '/home/me/.pi/agent',
        },
        join(root, 'fakes'),
        root,
      );
      expect(Object.keys(env).filter((k) => /KEY|TOKEN/.test(k))).toEqual([]);
      expect(env.LANG).toBe('C.UTF-8');
      expect(env.PATH!.split(delimiter)[0]).toBe(join(root, 'fakes'));
      expect([env.HOME, env.USERPROFILE, env.CODEX_HOME, env.XDG_DATA_HOME, env.GOOSE_PATH_ROOT, cwd]).toEqual([
        join(root, 'home'),
        join(root, 'home'),
        join(root, 'home', '.codex'),
        join(root, 'home', '.local', 'share'),
        join(root, 'home', '.goose'),
        join(root, 'work'),
      ]);
      expect(env.UserProfile).toBeUndefined();
      expect(env.xdg_data_home).toBeUndefined();
      expect(env.goose_path_root).toBeUndefined();
      for (const k of ['COPILOT_HOME', 'OPENCODE_DB', 'CLINE_DATA_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'PI_CODING_AGENT_DIR']) {
        expect(env[k]).toBeUndefined();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('a server whose port is taken', () => {
  it(
    'says so and exits with an error, instead of crashing with a stack trace',
    async () => {
      const taken = createServer();
      await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
      const port = (taken.address() as { port: number }).port;
      try {
        // HOST as well: a shell may export one, and the server must try the taken address.
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
          env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: String(port),
            RELAY_DATA_DIR: join(dir, 'data'),
            RELAY_KEYRING: 'off',
            RELAY_WEB_DIR: join(dir, 'no-web'),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const exited = new Promise<number | null>((r) => child.on('exit', r));
        try {
          let stderr = '';
          child.stderr.on('data', (b: Buffer) => (stderr += b.toString()));
          expect(await exited).toBe(1);
          expect(stderr).toContain(`could not listen on http://127.0.0.1:${port}`);
          expect(stderr).toContain('start with another PORT');
          expect(stderr).not.toContain('Unhandled');
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL');
          await exited;
        }
      } finally {
        await new Promise((r) => taken.close(r));
      }
    },
    stuck(30_000),
  );

  it(
    'tells the desktop app why (EADDRINUSE), which then explains it, and exits with code 1',
    async () => {
      const taken = createServer();
      await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
      const port = (taken.address() as { port: number }).port;
      try {
        const child = fork(resolve('src/server/index.ts'), [], {
          execArgv: [
            '--import',
            pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,
            '--import',
            pathToFileURL(resolve('desktop/scripts/parent-port.mjs')).href,
          ],
          env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: String(port),
            RELAY_DATA_DIR: join(dir, 'data-busy'),
            RELAY_KEYRING: 'off',
            RELAY_WEB_DIR: join(dir, 'no-web'),
          },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        const messages: unknown[] = [];
        child.on('message', (m) => messages.push(m));
        const exited = new Promise<number | null>((r) => child.on('exit', r));
        try {
          expect(await exited).toBe(1);
          expect(messages).toContainEqual(expect.objectContaining({ type: 'error', code: 'EADDRINUSE' }));
          expect(messages.some((m) => (m as { type?: string }).type === 'listening')).toBe(false);
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL');
          await exited;
        }
      } finally {
        await new Promise((r) => taken.close(r));
      }
    },
    stuck(30_000),
  );
});

describe('a server without the key its secrets are encrypted with', () => {
  it(
    'says how to make the key file RELAY_SECRETS_KEY_FILE names and exits with an error, before it listens',
    async () => {
      const data = join(dir, 'data-no-key');
      const keyFile = join(dir, 'no such folder', 'relay.key');
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          RELAY_DATA_DIR: data,
          RELAY_KEYRING: 'off',
          RELAY_SECRETS_KEY_FILE: keyFile,
          RELAY_WEB_DIR: join(dir, 'no-web'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const exited = new Promise<number | null>((r) => child.on('exit', r));
      try {
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (b: Buffer) => (stdout += b.toString()));
        child.stderr.on('data', (b: Buffer) => (stderr += b.toString()));
        expect(await exited).toBe(1);
        expect(stderr).toContain(`cannot read the secrets key file ${keyFile}`);
        expect(stderr).toContain('(RELAY_SECRETS_KEY_FILE). Make one with: ');
        expect(stderr).not.toContain('Unhandled');
        expect(stdout).not.toMatch(/listening|http:\/\/127\.0\.0\.1:\d+/i);
        // Nor did it make one, there or in its data folder.
        expect(existsSync(keyFile)).toBe(false);
        expect(existsSync(join(data, 'secrets.key'))).toBe(false);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await exited;
      }
    },
    stuck(30_000),
  );
});

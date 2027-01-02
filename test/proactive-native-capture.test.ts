import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NativeProactiveCapture,
  WINDOWS_CAPTURE_SCRIPT,
  computeJpegSignature,
  detectNativeCaptureSupport,
  parseMacFrontAppName,
  parseMacIdleSeconds,
  parseMacOnBattery,
} from '../src/server/proactiveCapture';
import { ProactiveService } from '../src/server/proactive';
import { ProactiveRouter } from '../src/server/proactiveRouter';
import { openDatabase } from '../src/server/db';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { defaultProactiveSettings } from '../src/shared/proactive';
import type { DesktopToServer, ServerToDesktop } from '../src/shared/types';
import type { SpawnOptions, SpawnResult } from '../src/server/process';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'relay-native-cap-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function okRes(stdout = '', stdoutBytes?: Buffer): SpawnResult {
  const bytes = stdoutBytes ?? Buffer.from(stdout, 'utf8');
  return {
    code: 0,
    signal: null,
    stdout,
    stdoutBytes: bytes,
    stdoutTruncated: false,
    stdoutSize: bytes.length,
    stderr: '',
    aborted: false,
    timedOut: false,
  };
}

function failRes(code = 1, stderr = 'denied'): SpawnResult {
  return {
    code,
    signal: null,
    stdout: '',
    stdoutBytes: Buffer.alloc(0),
    stdoutTruncated: false,
    stdoutSize: 0,
    stderr,
    aborted: false,
    timedOut: false,
  };
}

describe('detectNativeCaptureSupport & platform parsers', () => {
  it('detects macOS Aqua, Linux X11/Wayland/WSL2, Windows interactive, and RELAY_PROACTIVE_NATIVE=off', () => {
    expect(
      detectNativeCaptureSupport({
        platform: 'darwin',
        env: {},
        macGui: () => true,
        findBin: (n) => `/usr/bin/${n}`,
      }),
    ).toMatchObject({ available: true, backend: 'macos', wayland: false });

    // macOS over SSH (no Aqua session) -> unavailable.
    expect(
      detectNativeCaptureSupport({
        platform: 'darwin',
        env: {},
        macGui: () => false,
        findBin: (n) => `/usr/bin/${n}`,
      }),
    ).toMatchObject({ available: false, backend: 'none' });

    // Linux X11 without `xdotool` fails closed (`available: false`) so window exclusion cannot be bypassed.
    expect(
      detectNativeCaptureSupport({
        platform: 'linux',
        env: { DISPLAY: ':0' },
        findBin: (n) => (n === 'import' ? `/usr/bin/${n}` : undefined),
      }),
    ).toMatchObject({ available: false, backend: 'none' });

    // macOS without `lsappinfo` also fails closed.
    expect(
      detectNativeCaptureSupport({
        platform: 'darwin',
        env: {},
        macGui: () => true,
        findBin: (n) => (n === 'screencapture' ? `/usr/bin/${n}` : undefined),
      }),
    ).toMatchObject({ available: false, backend: 'none' });

    // Linux X11 with ImageMagick `import` + `xdotool`.
    expect(
      detectNativeCaptureSupport({
        platform: 'linux',
        env: { DISPLAY: ':0' },
        findBin: (n) => (n === 'import' || n === 'xdotool' ? `/usr/bin/${n}` : undefined),
      }),
    ).toMatchObject({ available: true, backend: 'linux-import', wayland: false });

    // Linux Wayland -> reports wayland (fail-closed ambient).
    expect(
      detectNativeCaptureSupport({
        platform: 'linux',
        env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
        findBin: () => undefined,
      }),
    ).toMatchObject({ available: true, backend: 'wayland', wayland: true });

    // WSL2 standalone without Electron -> unavailable.
    expect(
      detectNativeCaptureSupport({
        platform: 'linux',
        env: { DISPLAY: ':0', WSL_DISTRO_NAME: 'Ubuntu' },
        findBin: () => '/usr/bin/import',
      }),
    ).toMatchObject({ available: false, backend: 'none' });

    // Windows interactive desktop session vs headless Session 0.
    expect(
      detectNativeCaptureSupport({
        platform: 'win32',
        env: { SESSIONNAME: 'Console' },
        findBin: (n) => (n === 'powershell.exe' ? 'C:\\Windows\\powershell.exe' : undefined),
      }),
    ).toMatchObject({ available: true, backend: 'windows' });
    expect(
      detectNativeCaptureSupport({
        platform: 'win32',
        env: {},
        findBin: () => 'C:\\Windows\\powershell.exe',
      }),
    ).toMatchObject({ available: false, backend: 'none' });

    // Explicit env override disables native capture even on GUI host.
    expect(
      detectNativeCaptureSupport({
        platform: 'darwin',
        env: { RELAY_PROACTIVE_NATIVE: 'off' },
        macGui: () => true,
        findBin: (n) => `/usr/bin/${n}`,
      }),
    ).toMatchObject({ available: false, backend: 'none' });
  });

  it('parses macOS ioreg idle time, lsappinfo app name, pmset battery, and computes JPEG signatures', () => {
    expect(parseMacIdleSeconds('    | | |   "HIDIdleTime" = 42500000000\n')).toBe(42);
    expect(parseMacFrontAppName('"LSDisplayName"="Visual Studio Code"\n')).toBe('Visual Studio Code');
    expect(parseMacOnBattery("Now drawing from 'Battery Power'\n")).toBe(true);
    expect(parseMacOnBattery("Now drawing from 'AC Power'\n")).toBe(false);

    const jpgA = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(512, 40)]);
    const jpgB = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(512, 220)]);
    expect(computeJpegSignature(jpgA)).not.toEqual(computeJpegSignature(jpgB));
  });
});

describe('NativeProactiveCapture lifecycle & security invariants', () => {
  it('captures on macOS into an ephemeral relayTmpDir folder that is unconditionally removed, enforces exclusions & permission_denied', async () => {
    const tmpRoot = makeTmp();
    const frames: Array<Extract<DesktopToServer, { type: 'proactive-frame' }>> = [];
    const states: Array<Extract<DesktopToServer, { type: 'proactive-host-state' }>> = [];

    let frontApp = 'Visual Studio Code';
    let idleNs = 5_000_000_000;
    let captureDenied = false;
    let jpegFill = 50;

    const run = vi.fn(async (opts: SpawnOptions): Promise<SpawnResult> => {
      if (opts.bin.endsWith('ioreg')) return okRes(`"HIDIdleTime" = ${idleNs}\n`);
      if (opts.bin.endsWith('pmset')) return okRes("Now drawing from 'AC Power'\n");
      if (opts.bin.endsWith('lsappinfo') && opts.args[0] === 'front') return okRes('ASN:0x0-0x1234:\n');
      if (opts.bin.endsWith('lsappinfo') && opts.args[0] === 'info') return okRes(`"LSDisplayName"="${frontApp}"\n`);
      if (opts.bin.endsWith('screencapture')) {
        if (captureDenied) return failRes(1, 'could not create image from display');
        const outFile = opts.args[opts.args.length - 1]!;
        writeFileSync(outFile, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda]), Buffer.alloc(600, jpegFill)]));
        return okRes();
      }
      if (opts.bin.endsWith('sips')) return okRes();
      return failRes();
    });

    let now = 500_000;
    const cap = new NativeProactiveCapture({
      platform: 'darwin',
      env: {},
      macGui: () => true,
      findBin: (n) => `/usr/bin/${n}`,
      run,
      tmpRoot: () => tmpRoot,
      now: () => now,
      onFrame: (f) => {
        frames.push(f);
      },
      onHostState: (s) => states.push(s),
    });

    cap.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: ['MyBank'],
      batterySaver: true,
    });

    // 1. First ambient capture succeeds, records appName, and deletes temp dir cleanly.
    expect(await cap.capture('ambient')).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.appName).toBe('Visual Studio Code');
    expect(readdirSync(tmpRoot)).toEqual([]);

    // 2. Single-in-flight drops overlapping ambient capture until acked.
    expect(await cap.capture('ambient')).toBe(false);
    cap.ackFrame(frames[0]!.frameId);

    // 3. Identical JPEG is skipped by SHA-256 / signature diff.
    now += 15_000;
    expect(await cap.capture('ambient')).toBe(false);

    // 4. Built-in excluded app (1Password) blocks capture before invoking screencapture.
    jpegFill = 210;
    frontApp = '1Password';
    const callsBefore = run.mock.calls.filter((c) => c[0].bin.endsWith('screencapture')).length;
    expect(await cap.capture('ambient')).toBe(false);
    expect(run.mock.calls.filter((c) => c[0].bin.endsWith('screencapture')).length).toBe(callsBefore);

    // 5. Screen Recording denial emits `permission_denied` and stays pinned across excluded/idle ticks, then recovers on success.
    frontApp = 'Terminal';
    captureDenied = true;
    expect(await cap.capture('ambient')).toBe(false);
    expect(states[states.length - 1]?.state).toBe('permission_denied');
    expect(readdirSync(tmpRoot)).toEqual([]);

    // Reading Harness Relay Settings while still denied must NOT clear `permission_denied`.
    frontApp = 'Harness Relay';
    expect(await cap.capture('ambient')).toBe(false);
    expect(states[states.length - 1]?.state).toBe('permission_denied');

    // Granting permission later recovers cleanly back to `active` before emitting the captured frame.
    frontApp = 'Terminal';
    captureDenied = false;
    jpegFill = 175;
    now += 20_000;
    expect(await cap.capture('hotkey')).toBe(true);
    expect(states[states.length - 1]?.state).toBe('active');
    expect(frames).toHaveLength(2);

    // 6. Unparseable `lsappinfo` output fails closed without calling `screencapture`.
    const beforeBadProbe = run.mock.calls.filter((c) => c[0].bin.endsWith('screencapture')).length;
    frontApp = '';
    expect(await cap.capture('ambient')).toBe(false);
    expect(run.mock.calls.filter((c) => c[0].bin.endsWith('screencapture')).length).toBe(beforeBadProbe);

    cap.stop();
  });

  it('drops Windows frame on TOCTOU window switch to excluded app and does not mark abort/timeout as permission_denied', async () => {
    const winFrames: Array<Extract<DesktopToServer, { type: 'proactive-frame' }>> = [];
    const winCap = new NativeProactiveCapture({
      platform: 'win32',
      env: { SESSIONNAME: 'Console' },
      findBin: (n) => (n === 'powershell.exe' ? 'C:\\Windows\\powershell.exe' : undefined),
      run: async (opts) => {
        if (opts.env.RELAY_CAP_PROBE_ONLY === '1') {
          return okRes(JSON.stringify({ idleSec: 2, windowTitle: 'Visual Studio Code' }));
        }
        // User switched to 1Password between probe and bitmap capture!
        return okRes(
          JSON.stringify({
            idleSec: 2,
            windowTitle: '1Password — Vault',
            width: 960,
            height: 540,
            dataBase64: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda]), Buffer.alloc(400, 140)]).toString('base64'),
          }),
        );
      },
      onFrame: (f) => {
        winFrames.push(f);
      },
      onHostState: () => {},
    });
    winCap.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: [],
      batterySaver: true,
    });
    expect(await winCap.capture('ambient')).toBe(false);
    expect(winFrames).toHaveLength(0);
    winCap.stop();

    // macOS timed-out capture must NOT lock the host into `permission_denied`.
    const tmpRoot = makeTmp();
    const states: Array<Extract<DesktopToServer, { type: 'proactive-host-state' }>> = [];
    const macCap = new NativeProactiveCapture({
      platform: 'darwin',
      env: {},
      macGui: () => true,
      findBin: (n) => `/usr/bin/${n}`,
      tmpRoot: () => tmpRoot,
      run: async (opts) => {
        if (opts.bin.endsWith('ioreg')) return okRes('"HIDIdleTime" = 1000000000\n');
        if (opts.bin.endsWith('pmset')) return okRes("Now drawing from 'AC Power'\n");
        if (opts.bin.endsWith('lsappinfo') && opts.args[0] === 'front') return okRes('ASN:0x0-0x1:\n');
        if (opts.bin.endsWith('lsappinfo')) return okRes('"LSDisplayName"="Zed"\n');
        return { ...failRes(null as unknown as number, ''), timedOut: true };
      },
      onFrame: () => {},
      onHostState: (s) => states.push(s),
    });
    macCap.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: [],
      batterySaver: true,
    });
    expect(await macCap.capture('ambient')).toBe(false);
    expect(states.some((s) => s.state === 'permission_denied')).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
    macCap.stop();
    // After stop(), capture immediately returns false and never runs child processes.
    expect(await macCap.capture('hotkey')).toBe(false);
  });

  it('captures zero-disk stdout JPEG on Linux X11 import and fixed env-only PowerShell on Windows', async () => {
    const linuxFrames: Array<Extract<DesktopToServer, { type: 'proactive-frame' }>> = [];
    const linuxCap = new NativeProactiveCapture({
      platform: 'linux',
      env: { DISPLAY: ':0' },
      findBin: (n) => (n === 'import' || n === 'xdotool' || n === 'xprintidle' ? `/usr/bin/${n}` : undefined),
      run: async (opts) => {
        if (opts.bin.endsWith('xprintidle')) return okRes('2000');
        if (opts.bin.endsWith('xdotool')) return okRes('Zed — main.ts');
        if (opts.bin.endsWith('import')) {
          return okRes('', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda]), Buffer.alloc(500, 90)]));
        }
        return failRes();
      },
      onFrame: (f) => {
        linuxFrames.push(f);
      },
      onHostState: () => {},
    });
    linuxCap.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: [],
      batterySaver: true,
    });
    expect(await linuxCap.capture('ambient')).toBe(true);
    expect(linuxFrames[0]?.windowTitle).toBe('Zed — main.ts');
    linuxCap.stop();

    const winFrames: Array<Extract<DesktopToServer, { type: 'proactive-frame' }>> = [];
    const winCalls: SpawnOptions[] = [];
    const winCap = new NativeProactiveCapture({
      platform: 'win32',
      env: { SESSIONNAME: 'Console' },
      findBin: (n) => (n === 'powershell.exe' ? 'C:\\Windows\\powershell.exe' : undefined),
      run: async (opts) => {
        winCalls.push(opts);
        if (opts.env.RELAY_CAP_PROBE_ONLY === '1') {
          return okRes(JSON.stringify({ idleSec: 3, windowTitle: 'Visual Studio Code' }));
        }
        return okRes(
          JSON.stringify({
            idleSec: 3,
            windowTitle: 'Visual Studio Code',
            width: 960,
            height: 540,
            dataBase64: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda]), Buffer.alloc(400, 140)]).toString('base64'),
          }),
        );
      },
      onFrame: (f) => {
        winFrames.push(f);
      },
      onHostState: () => {},
    });
    winCap.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: [],
      batterySaver: true,
    });
    expect(await winCap.capture('ambient')).toBe(true);
    expect(winFrames).toHaveLength(1);
    // Security rule: PowerShell script is always fixed text with parameters passed only in env.
    expect(winCalls.every((c) => c.args[c.args.length - 1] === WINDOWS_CAPTURE_SCRIPT)).toBe(true);
    winCap.stop();
  });

  it('reports captureHost=native in ProactiveService without desktop app and never emits Electron proactive-toast IPC', async () => {
    const dir = makeTmp();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen2.5vl:3b'] });
    settings.setProactive({
      ...defaultProactiveSettings(),
      mode: 'ambient',
      observerModel: 'ollama/qwen2.5vl:3b',
      delivery: 'toast',
      useDecisionModel: false,
    });
    const providers = new ProviderService(settings);
    const router = new ProactiveRouter({
      settings,
      providers,
      native: { peekKnown: () => undefined },
      recentConversations: () => [],
      isEditAllowed: () => false,
    });
    const hostMsgs: ServerToDesktop[] = [];
    let call = 0;
    const proactive = new ProactiveService({
      db,
      settings,
      router,
      startDelegation: async () => 'c1',
      hasDesktop: () => false,
      hasNativeCapture: () => true,
      sendToDesktop: (m) => hostMsgs.push(m),
      llmDeps: {
        send: async () => {
          call++;
          const text =
            call === 1
              ? JSON.stringify({
                  current_task: 'Draft reply',
                  task_continuity: 'new',
                  repeats_dismissed_support: 'no',
                  observation: 'Drafting email',
                  user_intent: 'Write reply',
                  inefficiency_patterns: 'Manual drafting',
                  mistake_made_by_human: 'no human mistake detected',
                  task_complete: 'no',
                  applying_ai_output: 'no',
                  status: 'inefficient',
                })
              : JSON.stringify({
                  kind: 'content',
                  title: 'Email draft',
                  dimensions: ['execution'],
                  body: 'Hi team, confirmed for Friday.',
                  intent: 'draft_doc',
                  complexity: 'quick',
                  needs_write: false,
                });
          return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
        net: { lookup: async () => ['127.0.0.1'] },
        relayPorts: () => [8787],
        own: () => ['127.0.0.1'],
      },
    });

    expect(proactive.status().captureHost).toBe('native');
    expect(proactive.status().state).toBe('active');

    const item = await proactive.handleFrame({
      type: 'proactive-frame',
      frameId: 'fr_native_1',
      trigger: 'hotkey',
      capturedAt: Date.now(),
      mime: 'image/jpeg',
      dataBase64: Buffer.from('jpg').toString('base64'),
      width: 960,
      height: 540,
      mseDiff: 1,
      appName: 'Mail',
    });
    expect(item?.kind).toBe('content');
    // Native standalone host must NEVER receive Electron `proactive-toast` IPC messages.
    expect(hostMsgs.some((m) => m.type === 'proactive-toast')).toBe(false);
    expect(hostMsgs.some((m) => m.type === 'proactive-frame-ack')).toBe(true);

    proactive.stop();
    db.close();
  });
});

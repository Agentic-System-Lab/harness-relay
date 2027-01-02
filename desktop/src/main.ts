/**
 * The Harness Relay desktop app: runs the server in the background (an Electron utility process),
 * shows the chat in a window of its own, signed in, and keeps an icon in the menu bar (macOS) or the
 * system tray (Windows, Linux). Closing the window leaves the server running, so a phone reaches it
 * through `tailscale serve` (docs/remote-access.md); the menu also opens the chat in the browser.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  utilityProcess,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import { autostartFile, desktopEntry, isAutostartOn, setAutostart } from './autostart';
import { chosenWithoutPicker, displayStreams, macSystemPickerAvailable, macSystemPickerSource, pickDisplaySource } from './displayPicker';
import {
  allowedHostsOf,
  DESKTOP_KEYRING_SERVICE,
  ensureDefaultChatsDir,
  envVar,
  finalizeDefaultFolder,
  loginShell,
  loginShellEnv,
  mergeShellEnv,
  mergeWindowsEnv,
  resolveDefaultFolder,
  serverEnv,
  windowsEnv,
  withCommonPaths,
} from './env';
import { capture, spawnDetached } from '../../src/server/process';
import { isReleaseCoveredByLicense } from '../../src/shared/licensing';
import { RELAY_FOLDER } from '../../src/shared/auth';
import type { DesktopWslStatus, WslDockerPhase, WslSetupPhase } from '../../src/shared/types';
import { appLang, messages } from './i18n';
import {
  chatAddress,
  crashNotice,
  displayMediaDecision,
  finalizeDefaultOpenAtLogin,
  hasForbiddenDebugArg,
  HIDDEN_ARG,
  guardContents,
  ie4uinitExe,
  launchCommand,
  needsRestartFor,
  permissionAllowed,
  permissionChecked,
  planWindowsShortcutRepair,
  reopenAction,
  resolveDefaultOpenAtLogin,
  resolveWindowsShortcutIcon,
  startedAtLogin,
  tailnetName,
  trayIconPath,
  windowIconPath,
  windowsShortcutCandidates,
} from './lifecycle';
import { ServerLog } from './log';
import { loadPrefs, savePrefs, withLang, type DesktopPrefs } from './prefs';
import { bitmapToLuma, ProactiveCaptureController } from './proactiveCapture';
import { buildProactiveToastHtml, parseToastTitleEvent, TOAST_HEIGHT, TOAST_WIDTH } from './proactiveToast';
import { prepareBrowserDir } from './profile';
import { checkServer, checkTurn, printsNoCode, withFakeClis, withoutOwnSettings } from './selftest';
import { portFree, Supervisor, type ServerChild, type ServerRequest, type ServerState, type StartError } from './supervisor';
import { LiveMenu, menuText, patchMenu, REOPEN_DELAY_MS } from './traymenu';
import {
  afterWslProblem,
  afterWslSetupCommand,
  cleanupStaleWslRollbackSnapshot,
  elevatedWslLaunch,
  hasRebootedSince,
  isRebootRequiredResult,
  isUacCancelled,
  pickedForServer,
  prepareWsl,
  probeWslStatus,
  readWslDbSchemaVersion,
  rebootFailureOutcome,
  restoreWslDb,
  serverKey,
  serverRuntime,
  setupWslDocker,
  snapshotWslDb,
  spawnWslServer,
  systemBootAt,
  windowsPathOf,
  WSL_DATA_DIR,
  WSL_DISTRO,
  wslActionFor,
  wslEnv,
  wslExe,
  wslServerLaunch,
  wslText,
  upgradeWsl,
  windowsProtectedFolders,
  wslPathOf,
  type WslHost,
  type WslProblem,
} from './wsl';
import {
  DEFAULT_KEYRING_SERVICE,
  inspectNativeData,
  migrateNativeDataToWsl,
  type KeyringReader,
  type NativeDataInspection,
} from './wslMigrate';
import { WslBridgeClient } from './wslBridge';
import {
  appImageDownload,
  appImageTarget,
  busyWithoutAsking,
  changesPage,
  chatUpdate,
  CheckAnswers,
  CHECK_EVERY_MS,
  CHECK_TIMEOUT_MS,
  CheckLimited,
  checkNow,
  checkLatest,
  DOWNLOAD_CONNECTIONS,
  downloadUpdate,
  type Fetch,
  fetchReleaseByTag,
  FIRST_CHECK_MS,
  installPlan,
  isNewer,
  LimitWait,
  macAppOf,
  placeAppImage,
  relaunchCommand,
  relaunchEnv,
  removeAppImageLeftovers,
  removeMacLeftovers,
  rollbackMacApp,
  stageMacApp,
  type StartCommand,
  takesCandidates,
  swapMacApp,
  undoRollbackMacApp,
  UpdateError,
  updateSystem,
  verifyMacBundle,
  verifyWindowsInstaller,
  whenIdle,
  WINDOWS_INSTALLER_ARGS,
  type Locate,
  type UpdateRelease,
  type Updating,
} from './update';
import {
  backupAppImage,
  cacheWindowsInstallers,
  cleanupStaleRollbackArtifacts,
  clearRollbackState,
  hasSchemaAdvanced,
  loadRollbackState,
  readSqliteUserVersion,
  recordRolledBackWindowsInstaller,
  releaseTagPage,
  restoreNativeDb,
  rollbackDir,
  sanitizeVersionSegment,
  saveRollbackState,
  shouldOfferCrashRollback,
  snapshotNativeDb,
  stageRollbackAppImage,
  toRollbackOffer,
  validateRollbackRecord,
  verifyCachedWindowsInstaller,
  type RollbackDbSnapshot,
  type RollbackRecord,
} from './rollback';
import { decodeUpdateSource, type BuiltUpdateSource } from './updateSource';
import { MIRROR } from '../../site/assets/downloads.js';
import { compareSemver, parseVersion, semverOf } from '../../scripts/release';
import { findTailscale, inspectTailscale, persistentSharePlan, setupPersistentTailscale, Tailscale } from '../../src/server/tailscale';

/** The version the app was built as (desktop/scripts/build.ts): a release's date version, or the package's. */
declare const __RELAY_VERSION__: string;

/**
 * Where the app downloads its updates from, as it was built (desktop/scripts/build.ts, from
 * RELAY_UPDATES_REPO and RELAY_UPDATES_TOKEN: updateSource.ts), the token encoded there so that it never
 * stands in the app as a token's text. The token, if any, goes to GitHub's API alone, and only when the
 * app updates; never into the log or the chat.
 */
declare const __RELAY_UPDATE_SOURCE__: BuiltUpdateSource;
const UPDATE_SOURCE = decodeUpdateSource(__RELAY_UPDATE_SOURCE__);

/** Matches appId in electron-builder.yml (Windows needs it for notifications). */
const APP_ID = 'io.github.agentic-system-lab.harness-relay';

/**
 * `--smoke-test[=<report file>]`: the packaged app checks itself and exits (desktop/scripts/check-package.ts,
 * the Release workflow), with its own temporary data, apart from a Harness Relay that may be running.
 * With `--smoke-test-clis=<folder>`, the fake CLIs there (e2e/support/fake-cli.ts) answer a question too.
 * With `--smoke-test-wsl` (Windows), the server runs in WSL2, as the app runs it there by default, in a
 * distribution of the check's own (`SMOKE_DISTRO`), removed at its end.
 */
const SMOKE_ARG = '--smoke-test';
const SMOKE_CLIS_ARG = '--smoke-test-clis=';
const SMOKE_WSL_ARG = '--smoke-test-wsl';
const SMOKE_DISTRO = `${WSL_DISTRO}Check`;
const smokeArg = process.argv.find((a) => a === SMOKE_ARG || a.startsWith(`${SMOKE_ARG}=`));

if (
  hasForbiddenDebugArg(process.argv) ||
  app.commandLine.hasSwitch('remote-debugging-port') ||
  app.commandLine.hasSwitch('remote-debugging-pipe')
) {
  app.exit(1);
} else if (smokeArg !== undefined) {
  const clis = process.argv.find((a) => a.startsWith(SMOKE_CLIS_ARG))?.slice(SMOKE_CLIS_ARG.length);
  smokeTest(
    smokeArg.includes('=') ? smokeArg.slice(SMOKE_ARG.length + 1) : undefined,
    clis || undefined,
    process.argv.includes(SMOKE_WSL_ARG),
  );
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  run();
}

/** The server, the built web app and the keyring module, next to the app (see scripts/build.ts). */
function serverDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'server') : join(app.getAppPath(), '..', 'server');
}

/** Opens Windows Credential Manager via the packaged `@napi-rs/keyring` beside `server.mjs` (for WSL2 migration). */
function openWindowsKeyring(service: string, env: NodeJS.ProcessEnv): KeyringReader | undefined {
  if (process.platform !== 'win32' || env.RELAY_KEYRING === 'off') return undefined;
  try {
    const req = createRequire(join(serverDir(), 'server.mjs'));
    const keyring = req('@napi-rs/keyring') as typeof import('@napi-rs/keyring');
    const entry = (name: string) => new keyring.Entry(service, name);
    entry('availability-check').getPassword();
    return {
      get: (name) => entry(name).getPassword(),
    };
  } catch {
    return undefined;
  }
}

/** wsl.exe, run through the server's process code (stopped after its time limit), for `prepareWsl`. */
function wslHost(env: NodeJS.ProcessEnv): WslHost {
  return {
    async run(args, o) {
      try {
        return await capture(wslExe(env), args, wslEnv(env, o.vars ?? {}), { timeoutMs: o.timeoutMs, maxCapture: 1024 * 1024 });
      } catch (err) {
        // wsl.exe is not there at all: no WSL.
        return { code: null, stdout: '', stderr: (err as Error).message };
      }
    },
  };
}

/** Electron's path for `name` (`appData`, `desktop`, `documents`), or undefined where this system has none. */
function appPath(name: 'appData' | 'desktop' | 'documents'): string | undefined {
  try {
    return app.getPath(name);
  } catch {
    return undefined;
  }
}

/**
 * Self-heals existing Windows shortcuts (Desktop, Start Menu, Taskbar pin) on packaged startup if
 * an older upgrade, OneDrive sync conflict, or stale Shell cache left them pointing at
 * `Harness Relay.exe,0` or a deleted `%TEMP%\ns*.tmp\old-install\` target. Never creates shortcuts
 * the user deleted and never touches shortcuts that do not belong to Harness Relay.
 */
function repairWindowsShortcuts(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  // Use app.getVersion() (semver from package.json) so it matches NSIS's ${VERSION} in icon-${VERSION}-<tick>.ico.
  const expectedIcon = resolveWindowsShortcutIcon({ resourcesPath: process.resourcesPath, version: app.getVersion() });
  if (!expectedIcon) return;
  const candidates = windowsShortcutCandidates({
    desktopDir: appPath('desktop'),
    profileDir: process.env.USERPROFILE || homedir(),
    appDataDir: appPath('appData'),
  });
  let repaired = false;
  for (const lnk of candidates) {
    const exists = existsSync(lnk);
    if (!exists) continue;
    let details;
    try {
      details = shell.readShortcutLink(lnk);
    } catch {
      continue;
    }
    const plan = planWindowsShortcutRepair({
      exists,
      details,
      expectedExe: process.execPath,
      expectedIcon,
      expectedAppId: APP_ID,
    });
    if (plan.action !== 'repair' || !plan.update) continue;
    try {
      if (shell.writeShortcutLink(lnk, 'update', plan.update)) repaired = true;
    } catch {
      /* best effort: never block app startup */
    }
  }
  if (repaired) {
    const ie4uinit = ie4uinitExe(process.env);
    if (existsSync(ie4uinit)) {
      void capture(ie4uinit, ['-show'], process.env, { timeoutMs: 5_000 }).catch(() => undefined);
    }
  }
}

/** The Windows folders agents in WSL2 may not reach (`windowsProtectedFolders`), for the app's data in `userData` and its disk in `disk`. */
function protectedFolders(env: NodeJS.ProcessEnv, userData: string, disk: string): string[] {
  return windowsProtectedFolders({
    env,
    home: homedir(),
    appData: appPath('appData'),
    documents: appPath('documents'),
    install: dirname(process.execPath),
    userData,
    disk,
  });
}

/** Stops everything in a distribution of the app's (the server, when wsl.exe went without it); resolves once it did. */
function stopDistro(env: NodeJS.ProcessEnv, distro = WSL_DISTRO): Promise<void> {
  return capture(wslExe(env), ['--terminate', distro], wslEnv(env, {}), { timeoutMs: 60_000 }).then(
    () => undefined,
    () => undefined,
  );
}

/** Where the app's distribution keeps its disk: %LOCALAPPDATA%\Harness Relay\wsl (not the roaming folder). */
function wslLocation(env: NodeJS.ProcessEnv, distro = WSL_DISTRO): string {
  return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Harness Relay', distro === WSL_DISTRO ? 'wsl' : distro);
}

/** The key of this build's server (`serverKey`): its version, its `server.mjs`, and its `web/index.html`. */
function thisServerKey(): string {
  const dir = serverDir();
  const file = statSync(join(dir, 'server.mjs'));
  let webIndex: { size: number; mtimeMs: number } | undefined;
  try {
    const st = statSync(join(dir, 'web', 'index.html'));
    webIndex = { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    /* COPY_SCRIPT fails closed if web/index.html is missing */
  }
  return serverKey(__RELAY_VERSION__, { size: file.size, mtimeMs: file.mtimeMs }, webIndex);
}

/**
 * A fetch for each connection an update downloads on (`download`): each in a session of its own, kept
 * in memory, as Chromium sends one session's requests to a host down one HTTP/2 connection, which goes
 * no faster than one would. Nothing of them is cached.
 */
function updateConnections(): { connections: Fetch[]; dispose: () => Promise<void> } {
  const sessions = Array.from({ length: DOWNLOAD_CONNECTIONS }, (_, i) => session.fromPartition(`relay-update-${i}`));
  return {
    connections: sessions.map((s) => (url, init) => s.fetch(url, { ...init, cache: 'no-store' })),
    dispose: async () => {
      await Promise.allSettled(
        sessions.map(async (s) => {
          await s.closeAllConnections();
          await s.clearCache();
        }),
      );
    },
  };
}

/**
 * Where a download's address leads (`Locate`), asked without following it: net.fetch follows a
 * redirect and keeps nothing of where it went (its Response's url stays empty).
 */
const locateRedirect: Locate = (url, signal, headers) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const req = net.request({ url, redirect: 'manual', cache: 'no-store' });
    for (const [name, value] of Object.entries(headers ?? {})) req.setHeader(name, value);
    const onAbort = () => {
      req.abort();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const settle = (answer: { status: number; location?: string }) => {
      signal.removeEventListener('abort', onAbort);
      resolve(answer);
      req.abort();
    };
    req.on('redirect', (status, _method, location) => settle({ status, location }));
    req.on('response', (res) => settle({ status: res.statusCode }));
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.end();
  });

/** The server in an Electron utility process, as the supervisor sees it. */
function forkServer(childEnv: NodeJS.ProcessEnv): ServerChild {
  const child = utilityProcess.fork(join(serverDir(), 'server.mjs'), [], {
    env: childEnv,
    cwd: homedir(),
    stdio: 'pipe',
    serviceName: 'Harness Relay server',
  });
  return {
    postMessage: (m) => child.postMessage(m),
    kill: () => void child.kill(),
    onMessage: (fn) => void child.on('message', fn),
    onExit: (fn) => void child.on('exit', fn),
    onOutput(fn) {
      child.stdout?.on('data', (b: Buffer) => fn(b.toString('utf8')));
      child.stderr?.on('data', (b: Buffer) => fn(b.toString('utf8')));
      // A fatal error of the process (out of memory, say): logged; its exit follows. Without a
      // listener, Electron would also show an error dialog of its own.
      child.on('error', (type: string, location: string) => fn(`[app] the server process failed: ${type} (${location})\n`));
    },
  };
}

/**
 * The packaged app's check of itself, in Electron as it ships (its fuses, its archive, the server in
 * a utility process): the keyring module loads, the server starts, serves the web app and signs a
 * browser in with the links it gives the app, a team of the fake CLIs in `clis` (when given) answers
 * a question, a sandboxed window signs in with one, and the server stops when asked. Prints what
 * passed (and writes it to `report`), then exits with 0 or 1.
 */
function smokeTest(report: string | undefined, clis: string | undefined, wsl: boolean): void {
  const home = mkdtempSync(join(tmpdir(), 'harness-relay-smoke-'));
  app.setPath('userData', home);
  app.setPath('sessionData', join(home, 'browser'));
  const lines: string[] = [];
  let failed = false;
  const check = (ok: unknown, what: string) => {
    lines.push(`${ok ? '✓' : '✗'} ${what}`);
    if (!ok) {
      failed = true;
      throw new Error(what);
    }
  };
  void app.whenReady().then(async () => {
    let fork: (env: NodeJS.ProcessEnv) => ServerChild = forkServer;
    const supervisor = new Supervisor({ fork: (env) => fork(env), portFree, startTimeoutMs: 120_000 });
    let output = '';
    supervisor.on('output', (chunk) => (output += chunk));
    try {
      const keyring = createRequire(join(serverDir(), 'server.mjs'))('@napi-rs/keyring') as { Entry?: unknown };
      check(typeof keyring.Entry === 'function', "loads the keyring module from the server's folder");
      if (wsl) {
        // As the app sets WSL2 up on Windows, in a distribution of the check's own.
        const prepared = await prepareWsl({
          host: wslHost(process.env),
          serverSrc: serverDir(),
          key: thisServerKey(),
          location: wslLocation(process.env, SMOKE_DISTRO),
          distro: SMOKE_DISTRO,
          log: (line) => (output += `${line}\n`),
        });
        check(
          prepared.ok,
          `sets up WSL2 and puts the server in it${prepared.ok ? '' : ` (${prepared.problem}: ${prepared.detail.slice(-600)})`}`,
        );
        const serverDirInWsl = (prepared as Extract<typeof prepared, { ok: true }>).serverDir;
        fork = (env) =>
          spawnWslServer(
            wslServerLaunch(env, {
              windowsEnv: process.env,
              serverDir: serverDirInWsl,
              dataDir: '/home/relay/.harness-relay/check-data',
              distro: SMOKE_DISTRO,
              protectedDirs: protectedFolders(process.env, home, wslLocation(process.env, SMOKE_DISTRO)),
            }),
            () => stopDistro(process.env, SMOKE_DISTRO),
          );
      }
      // The developer's own settings (a data folder above all) are not the check's, however it starts.
      const base = withoutOwnSettings(process.env);
      // The fake CLIs are Windows' programs: in WSL2 none answers.
      const fakes = clis && !wsl ? withFakeClis(base, clis, home) : undefined;
      const chats = ensureDefaultChatsDir(home);
      check(chats.ok, `creates the default chats folder (${chats.path})`);
      const childEnv = serverEnv({
        base: fakes?.env ?? base,
        dataDir: join(home, 'data'),
        webDir: join(serverDir(), 'web'),
        port: 0,
        home,
        defaultCwd: chats.path,
        allowedHosts: [],
        browserDir: join(home, 'browser'),
      });
      childEnv.RELAY_KEYRING = 'off'; // never the user's credential store
      const state = await supervisor.start(childEnv, 0);
      check(state.kind === 'running', `starts the server ${wsl ? 'in WSL2' : 'in a utility process'} (${state.kind})`);
      const url = (state as Extract<ServerState, { kind: 'running' }>).url;
      const auth = await checkServer(url, () => supervisor.signInLink(), check);
      {
        const sr = await fetch(`${url}/api/settings`, { headers: { Cookie: auth.cookie, 'x-relay-key': auth.key, Origin: url } });
        const sv = sr.ok ? ((await sr.json()) as { defaultCwd?: unknown; defaultEditRefused?: unknown }) : undefined;
        const expectedCwd = wsl ? wslPathOf(chats.path, SMOKE_DISTRO) : chats.path;
        check(sv?.defaultCwd === expectedCwd, `sets the default folder to ${expectedCwd} (${String(sv?.defaultCwd)})`);
        if (!wsl) check(!sv?.defaultEditRefused, 'allows file changes in the default chats folder');
      }
      if (wsl) {
        // The setup put in everything Settings looks for: no sandbox lacks anything there.
        const r = await fetch(`${url}/api/sandbox-setup`, { headers: { Cookie: auth.cookie, 'x-relay-key': auth.key, Origin: url } });
        const needs = r.ok ? ((await r.json()) as { needs?: unknown[] }).needs : undefined;
        check(Array.isArray(needs) && needs.length === 0, `finds nothing missing for the sandboxes in WSL2 (${JSON.stringify(needs)})`);
        // Windows' own folders: edit mode refused in AppData, also spelled in another letter case and by
        // its short name (as the runner's TEMP has it), which Windows finds as well: the server tells
        // a folder by its file ID there.
        const refuses = async (cwd: string) => {
          const r = await fetch(`${url}/api/conversations`, {
            method: 'POST',
            headers: { Cookie: auth.cookie, 'x-relay-key': auth.key, Origin: url, 'Content-Type': 'application/json' },
            body: JSON.stringify({ settings: { autoTeam: true, permission: 'edit', cwd } }),
          });
          const code = ((await r.json().catch(() => ({}))) as { code?: unknown }).code;
          check(r.status === 400 && code === RELAY_FOLDER, `refuses edit mode in ${cwd} (${r.status} ${String(code)})`);
        };
        const appData = wslPathOf(join(process.env.USERPROFILE ?? homedir(), 'AppData'), SMOKE_DISTRO);
        check(appData?.startsWith('/mnt/'), `finds Windows' AppData in WSL2 (${appData})`);
        const drive = (appData as string).slice(0, '/mnt/c/'.length);
        await refuses(`${drive}${(appData as string).slice(drive.length).toLowerCase()}/local`);
        const shortAppData = /^(.*~\d[^\\]*\\AppData)\\/i.exec(process.env.TEMP ?? '')?.[1];
        const shortInWsl = shortAppData && wslPathOf(shortAppData, SMOKE_DISTRO);
        if (shortInWsl) await refuses(`${shortInWsl}/Roaming`);
        else lines.push(`- no short name in TEMP to try (${process.env.TEMP})`);
        // No interop there: wsl.conf as the app writes it, and a Windows program that is there does not start.
        const wsl = (args: string[]) =>
          capture(wslExe(process.env), ['-d', SMOKE_DISTRO, '-u', 'relay', '--exec', ...args], wslEnv(process.env, {}), {
            timeoutMs: 60_000,
          }).catch((err: Error) => ({ code: null, stdout: '', stderr: err.message }));
        const conf = await wsl(['/bin/cat', '/etc/wsl.conf']);
        check(
          /\[interop\]\s*enabled=false/.test(conf.stdout),
          `turns WSL's interop off in wsl.conf (${conf.stdout.trim().replace(/\s+/g, ' ')})`,
        );
        const cmd = '/mnt/c/Windows/System32/cmd.exe';
        check((await wsl(['/usr/bin/test', '-f', cmd])).code === 0, `finds ${cmd} from WSL2`);
        const windowsProgram = await wsl([cmd, '/c', 'ver']);
        check(
          typeof windowsProgram.code === 'number' && windowsProgram.code !== 0 && !/Microsoft Windows/i.test(windowsProgram.stdout),
          `starts no Windows program in WSL2 (cmd.exe: exit ${windowsProgram.code}, ${windowsProgram.stderr.trim().slice(0, 120)})`,
        );
      }
      if (fakes) await checkTurn(url, auth, check, { cwd: fakes.cwd });
      else
        lines.push(
          `- asks no agent a question (${wsl ? 'in WSL2: the fake CLIs are programs of Windows' : 'no --smoke-test-clis folder'})`,
        );
      check(printsNoCode(output), 'prints no sign-in code');
      const busy = await supervisor.busy();
      check(busy === 0, busy === 0 ? 'says no conversation has agents at work' : `says no conversation has agents at work (got ${busy})`);

      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      await win.loadURL(chatAddress(url, await supervisor.signInLink()));
      let signedIn = false;
      for (let i = 0; i < 150 && !signedIn; i++) {
        signedIn =
          (await win.webContents.executeJavaScript(
            '!document.querySelector("[data-signin]") && (document.getElementById("root")?.childElementCount ?? 0) > 0',
          )) === true;
        if (!signedIn) await new Promise((r) => setTimeout(r, 100));
      }
      check(signedIn, 'signs a sandboxed window in with a link and shows the chat');
      // Its last window gone, the app stays until the check is done (stopping the server in WSL2 takes a while).
      app.on('window-all-closed', () => {});
      win.destroy();

      await supervisor.stop();
      check(supervisor.state.kind === 'stopped', 'stops the server when asked');
    } catch (err) {
      if (!failed) lines.push(`✗ ${(err as Error).message}`);
      failed = true;
    }
    // A failed check leaves the server, and the agents of a failed turn, running in `home`.
    if (supervisor.state.kind !== 'stopped') await supervisor.stop().catch(() => undefined);
    if (wsl) {
      // The check's own distribution goes, with its disk.
      await capture(wslExe(process.env), ['--unregister', SMOKE_DISTRO], wslEnv(process.env, {}), { timeoutMs: 120_000 }).catch(
        () => undefined,
      );
      try {
        rmSync(wslLocation(process.env, SMOKE_DISTRO), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch (err) {
        lines.push(`- could not remove the check's distribution's disk: ${(err as Error).message}`);
      }
    }
    if (failed) lines.push('--- server output ---', output.slice(-4000));
    const text = `${lines.join('\n')}\n`;
    process.stdout.write(text);
    if (report) {
      try {
        writeFileSync(report, text);
      } catch {
        /* printed above */
      }
    }
    try {
      // Windows may hold a file a moment after its process ended.
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      /* in the temporary folder */
    }
    app.exit(failed ? 1 : 0);
  });
}

function run(): void {
  const userData = app.getPath('userData');
  // The window's cookies and localStorage go in a folder of their own, kept from agents (profile.ts).
  const browser = prepareBrowserDir(userData);
  app.setPath('sessionData', browser);
  const prefsFile = join(userData, 'desktop.json');
  const logFile = join(app.getPath('logs'), 'server.log');
  const appPath = app.getAppPath();
  const winIcon = windowIconPath({
    platform: process.platform,
    packaged: app.isPackaged,
    appPath,
    resourcesPath: process.resourcesPath,
  });

  let prefs: DesktopPrefs = loadPrefs(prefsFile);
  /** The app's words: in the language the chat in its window shows (i18n.ts), the system's until it has told. */
  let t = messages(appLang(prefs.lang, app.getPreferredSystemLanguages()));
  let env: NodeJS.ProcessEnv = process.env;
  let envReady: Promise<void> | undefined;
  /** The environment the running server got (its data folder, the names it answers to). */
  let started: NodeJS.ProcessEnv | undefined;
  /** A start under way, from reading the shell's environment until the server listens or fails. */
  let starting: Promise<void> | undefined;
  /** Until the first start is over, `activate` (macOS sends one at launch) does nothing. */
  let launched = false;
  let phoneUrl: string | undefined;
  let tray: Tray | undefined;
  /** The tray's menu, and what it shows (traymenu.ts, `menuText`). */
  let trayMenu: Menu | undefined;
  let trayShows = '';
  /** Windows: where the user opened the tray menu, to open it there again. */
  let menuAnchor: Electron.Point | undefined;
  /**
   * An open tray menu shows what changed (an update's progress) by being opened again (macOS,
   * Windows). Linux's menus are set anew as they change, open or not.
   */
  const liveMenu = process.platform === 'linux' ? undefined : new LiveMenu({ reopen: () => reopenTray() });
  /** The chat's window, while it is open. */
  let win: BrowserWindow | undefined;
  let awake: number | undefined;
  let quitting = false;
  /** A newer release than this app, when GitHub has one with an installer for this system. */
  let update: UpdateRelease | undefined;
  /** An update under way: downloading, being checked and put in place, or waiting for the conversations. */
  let updating: Updating | undefined;
  /** GitHub is being asked for its newest release now. */
  let checking = false;
  /** When GitHub was last asked (a check asked for sooner gives what is known), and last answered. */
  let askedAt: number | undefined;
  let checkedAt: number | undefined;
  /** The last question could not reach GitHub (offline, or its hourly limit). */
  let checkFailed = false;
  /**
   * After a question GitHub refused for its rate limit: when the app asks again by itself, which the chat
   * is told and the hourly check waits for (the chat's own checks ask, five minutes apart, as from
   * another network GitHub may answer).
   */
  const limitWait = new LimitWait(() => void checkForUpdate());
  /** Mutual-exclusion guard shared by updates and rollbacks: never run two version switches at once. */
  let transitionBusy = false;
  /** Validated rollback record for the running version, if an update left a recoverable previous version. */
  let rollbackRecord: RollbackRecord | undefined;
  /** Whether rolling back uses a local backup (true) or downloads the previous installer (Windows first upgrade). */
  let rollbackOffline = false;
  /** Whether the live DB schema has moved past `rollbackRecord.dbSnapshot.schemaVersion` (checked asynchronously). */
  let rollbackSchemaChanged = false;
  /** Ensures the post-update startup-failure rollback prompt is shown at most once per launch. */
  let crashRollbackPrompted = false;
  /** The chat's checks the app owes an answer to. */
  const checkAnswers = new CheckAnswers();
  /** While an update waits for the conversations: switches at once (the menu's "Switch to the new version now"). */
  let switchNow: (() => void) | undefined;
  /** Where downloaded installers wait (macOS, Windows): emptied at each start. */
  const updatesDir = join(userData, 'updates');

  /** Windows: where the server runs now, in WSL2 (wsl.ts) or on Windows, and how it is started there. */
  let runtime: 'wsl' | 'native' = 'native';
  let forkNow: (childEnv: NodeJS.ProcessEnv) => ServerChild = forkServer;
  /** WSL2 being set up (the first time: Ubuntu downloading), before the server starts in it. */
  let wslPreparing = false;
  /** Live phase of a guided WSL2 install/update/switch/migration run from the chat or tray menu. */
  let wslPhase: WslSetupPhase = prefs.wslRebootPending && !hasRebootedSince(prefs.wslRebootAt, systemBootAt()) ? 'reboot-required' : 'idle';
  /** Last known WSL problem on Windows when running natively (`prepareWsl` or `probeWslStatus`). */
  let wslProblemNow: WslProblem | undefined;
  /** Last failure detail of a guided WSL2 setup action. */
  let wslError: string | undefined;
  /** Whether the `HarnessRelay` WSL2 distribution already has a `relay.db` (never overwritten by migration). */
  let wslHasData = false;
  /** Re-entrancy guard for guided WSL2 setup/elevation. */
  let wslSetupBusy = false;
  /** Live phase of installing/starting Docker Engine inside `HarnessRelay` WSL2. */
  let wslDockerPhase: WslDockerPhase = 'idle';
  /** Last failure detail of Docker Engine setup inside `HarnessRelay` WSL2. */
  let wslDockerError: string | undefined;
  /** Re-entrancy guard for WSL2 Docker setup. */
  let wslDockerBusy = false;
  /** Why the server last ran on Windows when it was to run in WSL2, and what comes next (`problem:next`), told once per run of the app. */
  let wslToldProblem: string | undefined;
  /** Cached native Windows data inspection so `tellServer()` never re-opens SQLite synchronously on every tick. */
  let cachedNativeData: NativeDataInspection | undefined;
  /** Native Windows data folder (own app data folder unless RELAY_DATA_DIR is set). */
  const nativeDataDir = () => env.RELAY_DATA_DIR?.trim() || join(userData, 'data');
  /** Reads (and caches) native Windows DB presence + active worktree count. */
  const nativeDataInfo = (refresh = false): NativeDataInspection => {
    if (refresh || !cachedNativeData) cachedNativeData = inspectNativeData(nativeDataDir());
    return cachedNativeData;
  };
  /** Matching Windows Credential Manager service name for `nativeDataDir()`. */
  const nativeKeyringService = () =>
    env.RELAY_KEYRING_SERVICE?.trim() || (env.RELAY_DATA_DIR?.trim() ? DEFAULT_KEYRING_SERVICE : DESKTOP_KEYRING_SERVICE);
  /** Whether the server is to run in WSL2 (`serverRuntime`: the user's choice, else WSL2 for a new install). */
  const wantsWsl = () =>
    serverRuntime({
      platform: process.platform,
      choice: prefs.runtime,
      wslRan: prefs.wslRan,
      wslFailed: prefs.wslFailed,
      nativeData: existsSync(join(userData, 'data', 'relay.db')) || Boolean(env.RELAY_DATA_DIR?.trim()),
    }) === 'wsl';
  /** A `wsl --terminate` after the server in WSL2 was killed: the next setup waits for it, which would stop it otherwise. */
  let terminating: Promise<void> = Promise.resolve();
  /** Windows -> WSL2 loopback bridge client so WSL2 NAT mode can reach Windows' localhost servers. */
  let wslBridge: WslBridgeClient | undefined;
  const stopWslBridge = () => {
    wslBridge?.stop();
    wslBridge = undefined;
  };
  /** Windows' folder dialog is open for the server: one at a time. */
  let picking = false;

  // Three minutes to start: after an update, macOS may ask for the keychain before the server listens.
  const supervisor = new Supervisor({ fork: (childEnv) => forkNow(childEnv), portFree, startTimeoutMs: 180_000 });
  let previous: ServerState = supervisor.state;
  /** Incremented whenever a server instance starts or stops so stale async IPC replies are dropped. */
  let serverGen = 0;
  const log = new ServerLog(logFile);
  supervisor.on('output', (chunk) => log.write(chunk));
  let proactiveEnabled = false;
  let proactivePaused = false;
  let proactiveBlocked = false;
  let proactiveToastWindow: BrowserWindow | undefined;
  let registeredHotkey: string | undefined;

  const proactiveCapture = new ProactiveCaptureController({
    platform: process.platform,
    env: process.env,
    hasScreenPermission: () => {
      if (process.platform !== 'darwin') return true;
      return systemPreferences.getMediaAccessStatus('screen') === 'granted';
    },
    isRelayFocused: () => BrowserWindow.getFocusedWindow() !== null,
    visibleWindowTitles: async () => {
      const wins = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      return wins.map((w) => w.name).filter(Boolean);
    },
    grabDisplay: async (maxWidth, jpegQuality) => {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const aspect = display.size.width > 0 ? display.size.height / display.size.width : 9 / 16;
      const width = Math.min(maxWidth, Math.max(320, display.size.width));
      const height = Math.max(180, Math.round(width * aspect));
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
      if (!sources.length) return undefined;
      const chosen = sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) ?? sources[0]!;
      const img = chosen.thumbnail;
      if (img.isEmpty()) return undefined;
      const size = img.getSize();
      const luma64x36 = bitmapToLuma(img.resize({ width: 64, height: 36 }).toBitmap());
      const dataBase64 = img.toJPEG(jpegQuality).toString('base64');
      // Zero-Accessibility fullscreen detection on macOS: fullscreen apps hide the menu bar/dock so workArea === size.
      const fullscreen =
        process.platform === 'darwin' &&
        display.size.width > 0 &&
        display.size.height > 0 &&
        display.workArea.width === display.size.width &&
        display.workArea.height === display.size.height;
      return {
        dataBase64,
        width: size.width,
        height: size.height,
        luma64x36,
        ...(fullscreen ? { fullscreen: true } : {}),
      };
    },
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    onBattery: () => powerMonitor.isOnBatteryPower(),
    setHotkey: (accelerator, onTrigger) => {
      if (registeredHotkey) {
        try {
          globalShortcut.unregister(registeredHotkey);
        } catch {
          /* ignore */
        }
        registeredHotkey = undefined;
      }
      if (!accelerator) return;
      try {
        if (globalShortcut.register(accelerator, onTrigger)) registeredHotkey = accelerator;
      } catch {
        /* shortcut already taken by OS or invalid */
      }
    },
    send: (msg) => {
      if (msg.type === 'proactive-frame' || msg.type === 'proactive-host-state' || msg.type === 'proactive-user-action') {
        return supervisor.tell(msg);
      }
      return false;
    },
  });

  function showProactiveToast(item: Extract<ServerRequest, { type: 'proactive-toast' }>['item']): void {
    if (proactiveToastWindow && !proactiveToastWindow.isDestroyed()) proactiveToastWindow.destroy();
    if (item.delivery === 'nudge') {
      if (Notification.isSupported()) {
        const n = new Notification({ title: item.title, body: item.evidence });
        n.on('click', () => void openWindow());
        n.show();
      }
      return;
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = new BrowserWindow({
      x: workArea.x + workArea.width - TOAST_WIDTH - 16,
      y: workArea.y + 16,
      width: TOAST_WIDTH,
      height: TOAST_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    proactiveToastWindow = win;
    win.setAlwaysOnTop(true, 'floating');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-redirect', (event) => event.preventDefault());
    win.on('page-title-updated', (event, title) => {
      event.preventDefault();
      const parsed = parseToastTitleEvent(title, item.id);
      if (!parsed) return;
      const decision = parsed.decision;
      if (decision) {
        if (decision.feedback === 'copy') {
          if (item.copyText) clipboard.writeText(item.copyText);
          else void openWindow();
        }
        supervisor.tell({
          type: 'proactive-user-action',
          action: 'toast-action',
          itemId: decision.itemId,
          feedback: decision.feedback,
          dwellMs: decision.dwellMs,
        });
        if (decision.feedback === 'delegate') void openWindow();
      }
      if (!win.isDestroyed()) win.destroy();
    });
    win.on('closed', () => {
      if (proactiveToastWindow === win) proactiveToastWindow = undefined;
    });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    const html = buildProactiveToastHtml({
      item,
      labels: {
        badge: t.proactiveToastBadge,
        copy: t.proactiveToastCopy,
        delegate: t.proactiveToastDelegate,
        dismiss: t.proactiveToastDismiss,
        notHelpful: t.proactiveToastNotHelpful,
      },
      dark: nativeTheme.shouldUseDarkColors,
      lang: prefs.lang ?? 'en',
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }

  // Asked from the chat (Settings' Version card, Sandboxes WSL2 setup, the dialog offering a new
  // version), or told the language the chat in the window shows.
  supervisor.on('request', (request) => {
    switch (request.type) {
      case 'lang':
        followLang(request.lang);
        return;
      case 'update-check':
        checkAnswers.ask(request.id);
        void checkForUpdate();
        return;
      case 'update-install':
        void installFromChat();
        return;
      case 'update-rollback':
        void rollbackFromChat();
        return;
      case 'license-updates-until':
        licenseUpdatesUntil = request.updatesUntil;
        updateTray();
        tellServer();
        return;
      case 'wsl-setup':
        void runWslGuidedSetup({ migrateData: request.migrateData, fromChat: true });
        return;
      case 'wsl-docker-setup':
        void runWslDockerSetup(Boolean(request.serverInDockerGroup));
        return;
      case 'wsl-bridge':
        if (process.platform === 'win32' && runtime === 'wsl' && supervisor.state.kind === 'running') {
          stopWslBridge();
          wslBridge = new WslBridgeClient({
            tunnelPort: request.port,
            token: request.token,
            serverPort: supervisor.state.port,
            log: (line) => log.write(`${line}\n`),
          });
          wslBridge.start();
        }
        return;
      case 'pick-folder':
        void pickFolderForServer(request);
        return;
      case 'proactive-config':
        proactiveEnabled = request.enabled;
        proactivePaused = request.paused;
        proactiveCapture.applyConfig(request);
        updateTray();
        return;
      case 'proactive-frame-ack':
        proactiveCapture.ackFrame(request.frameId);
        return;
      case 'proactive-toast':
        showProactiveToast(request.item);
        return;
      case 'proactive-status':
        proactivePaused = request.state === 'paused' && request.pauseReason === 'user';
        proactiveBlocked = request.state === 'paused' && request.pauseReason !== 'user';
        updateTray();
        return;
      case 'proactive-capture-now':
        void proactiveCapture.capture('hotkey');
        return;
      case 'phone-address':
        void answerPhoneAddress(request);
        return;
      case 'tailscale-status':
        void answerTailscaleStatus(request);
        return;
      case 'tailscale-setup':
        void answerTailscaleSetup(request);
        return;
      default:
        // A request added to the supervisor's REQUESTS needs its own case here.
        request satisfies never;
    }
  });
  supervisor.on('state', (state) => {
    if (state.kind === 'running' || previous.kind === 'running') serverGen++;
    if (state.kind === 'stopped' || state.kind === 'stopping') stopWslBridge();
    if (state.kind === 'running') {
      markRollbackVerified();
      void refreshRollbackSchemaState();
    }
    updateTray();
    // A server that just started (or started again) learns what the chat shows of updates.
    if (state.kind === 'running') tellServer();
    if (crashNotice(previous, state, quitting) && Notification.isSupported()) {
      new Notification({ title: t.crashed, body: t.crashedDetail }).show();
    }
    previous = state;
  });

  /**
   * The login shell's environment (macOS, Linux), so the CLIs are found as in a terminal. Read at
   * launch, and again before a restart or a start from the menu (`fresh`), to pick up a CLI installed
   * since. Windows apps get the user's PATH from the system at launch; a fresh start reads Windows'
   * current one.
   */
  function loadEnv(fresh = false): Promise<void> {
    if (fresh) envReady = undefined;
    envReady ??= (async () => {
      if (process.platform === 'win32') {
        const current = fresh ? await windowsEnv(process.env) : undefined;
        env = current ? mergeWindowsEnv(process.env, current) : process.env;
        return;
      }
      const shellEnv = await loginShellEnv(process.env);
      env = shellEnv ? mergeShellEnv(process.env, shellEnv) : withCommonPaths(process.env, homedir());
      // The CLIs run their commands in $SHELL, which an app is not always given.
      env.SHELL ||= loginShell(process.env);
    })();
    return envReady;
  }

  /**
   * The chat in the window shows `lang` (as it opens, or the user picked it there): the tray menu, the
   * menu bar and the dialogs from now on speak it, also at the next start (desktop.json).
   */
  function followLang(value: unknown): void {
    const next = withLang(prefs, value);
    if (!next?.lang) return;
    prefs = next;
    try {
      savePrefs(prefsFile, prefs);
    } catch {
      /* kept for this run */
    }
    t = messages(next.lang);
    updateTray();
    Menu.setApplicationMenu(appMenu());
    // Linux: the autostart entry's comment, in it too.
    refreshAutostart();
  }

  function openLog(): void {
    log.open(`\n--- ${new Date().toISOString()} Harness Relay ${__RELAY_VERSION__} ---\n`);
  }

  /** This computer's tailnet name (also before Tailscale has connected, when it knows it), and whether it runs. */
  async function tailnet(): Promise<{ tailscale?: Tailscale; dnsName?: string; running: boolean }> {
    const bin = findTailscale(env);
    if (!bin) return { running: false };
    const tailscale = new Tailscale(bin, env);
    const status = await tailscale.status();
    return { tailscale, dnsName: status.dnsName, running: status.running };
  }

  /**
   * Answers the server's live Tailscale Serve lookup (`phone-address`): in WSL2, Tailscale runs on
   * Windows where the server cannot reach it, and on every platform this uses the desktop app's own
   * environment and keeps the tray's copied address in step.
   */
  async function answerPhoneAddress(request: Extract<ServerRequest, { type: 'phone-address' }>): Promise<void> {
    const gen = serverGen;
    let url: string | undefined;
    try {
      const state = supervisor.state;
      if (state.kind !== 'running' || request.port !== state.port) {
        if (state.kind === 'running') supervisor.tell({ type: 'phone-address', id: request.id });
        return;
      }
      const port = state.port;
      let bin = findTailscale(env);
      if (!bin) {
        await loadEnv(true);
        if (gen !== serverGen || supervisor.state.kind !== 'running') return;
        bin = findTailscale(env);
      }
      if (bin) {
        const ts = new Tailscale(bin, env);
        const [status, served] = await Promise.all([ts.status(), ts.servedUrl(port)]);
        url = status.running ? served : undefined;
      }
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      if (url !== phoneUrl) {
        phoneUrl = url;
        updateTray();
      }
    } catch {
      url = undefined;
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
    }
    supervisor.tell({ type: 'phone-address', id: request.id, ...(url ? { url } : {}) });
  }

  /** Answers Settings → Notifications → Open on another device's live computer Tailscale status query. */
  async function answerTailscaleStatus(request: Extract<ServerRequest, { type: 'tailscale-status' }>): Promise<void> {
    const gen = serverGen;
    try {
      const state = supervisor.state;
      if (state.kind !== 'running' || request.port !== state.port) {
        if (state.kind === 'running') supervisor.tell({ type: 'tailscale-status', id: request.id });
        return;
      }
      let bin = findTailscale(env);
      if (!bin) {
        await loadEnv(true);
        if (gen !== serverGen || supervisor.state.kind !== 'running') return;
        bin = findTailscale(env);
      }
      const ts = bin ? new Tailscale(bin, env) : undefined;
      const status = await inspectTailscale(ts, state.port, { openAtLogin: openAtLogin(true) });
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      if (status.dnsName) rememberTailnet(status.dnsName);
      const nextUrl = status.running ? status.servedUrl : undefined;
      if (nextUrl !== phoneUrl) {
        phoneUrl = nextUrl;
        updateTray();
      }
      supervisor.tell({ type: 'tailscale-status', id: request.id, status });
    } catch {
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      supervisor.tell({ type: 'tailscale-status', id: request.id });
    }
  }

  /**
   * Runs persistent (`--bg`) Tailscale Serve setup when the user clicks "Set up Tailscale on this computer"
   * in Settings, remembers the tailnet hostname for restarts, and ensures Open at login is enabled so
   * remote access survives computer restarts.
   */
  async function answerTailscaleSetup(request: Extract<ServerRequest, { type: 'tailscale-setup' }>): Promise<void> {
    const gen = serverGen;
    try {
      const state = supervisor.state;
      if (state.kind !== 'running' || request.port !== state.port) {
        if (state.kind === 'running') {
          supervisor.tell({ type: 'tailscale-setup', id: request.id, outcome: { kind: 'failed', output: 'Server is not running' } });
        }
        return;
      }
      await loadEnv(true);
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      const bin = findTailscale(env);
      const ts = bin ? new Tailscale(bin, env) : undefined;
      const outcome = await setupPersistentTailscale(ts, state.port);
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      if (outcome.kind === 'needs-approval') {
        void shell.openExternal(outcome.link);
      }
      if (outcome.kind === 'ready') {
        rememberTailnet(outcome.dnsName);
        phoneUrl = outcome.url;
        let needsLoginItemApproval = false;
        if (!openAtLogin(true)) {
          try {
            needsLoginItemApproval = writeOpenAtLogin(true).needsApproval;
            markOpenAtLoginInitialized();
          } catch {
            /* best effort: Tailscale Serve persistence still succeeded */
          }
          cachedOpenAtLogin = undefined;
        }
        const loginOn = openAtLogin(true);
        updateTray();
        supervisor.tell({
          type: 'tailscale-setup',
          id: request.id,
          outcome: {
            ...outcome,
            openAtLogin: loginOn,
            ...(needsLoginItemApproval ? { needsLoginItemApproval: true } : {}),
          },
        });
        return;
      }
      supervisor.tell({ type: 'tailscale-setup', id: request.id, outcome });
    } catch (err) {
      if (gen !== serverGen || supervisor.state.kind !== 'running') return;
      supervisor.tell({ type: 'tailscale-setup', id: request.id, outcome: { kind: 'failed', output: (err as Error).message } });
    }
  }

  /**
   * Resolves the fallback working directory (`RELAY_DEFAULT_CWD`): fresh installs get `~/harnessrelay/chats`
   * created automatically and persisted in `desktop.json`; existing installs keep the user's home folder
   * unless changed in Settings or overridden by `RELAY_DEFAULT_CWD`.
   */
  async function resolveDesktopDefaultCwd(): Promise<string> {
    const home = homedir();
    const dataDir = nativeDataDir();
    const envDefaultCwd = envVar(env, 'RELAY_DEFAULT_CWD');
    let hasExistingData = existsSync(join(dataDir, 'relay.db')) || existsSync(join(userData, 'data', 'relay.db')) || Boolean(prefs.wslRan);
    if (!hasExistingData && !prefs.defaultFolder && !envDefaultCwd?.trim() && process.platform === 'win32') {
      // A Windows install whose desktop.json was reset may still have an existing WSL2 database.
      const probed = await probeWslStatus(wslHost(env)).catch(() => undefined);
      if (probed?.hasWslData) {
        wslHasData = true;
        hasExistingData = true;
      } else if (probed?.distroPresent && probed.problem) {
        // Distro exists but DB probe failed transiently: fall back to home without locking desktop.json.
        log.write(`[app] WSL2 data probe failed (${probed.problem}); keeping ${home} without persisting defaultFolder\n`);
        return home;
      }
    }
    let decision = resolveDefaultFolder({
      envDefaultCwd,
      saved: prefs.defaultFolder,
      hasExistingData,
      home,
    });
    if (decision.createChatsDir) {
      const ensured = ensureDefaultChatsDir(home);
      if (!ensured.ok) {
        log.write(
          `[app] could not create default chats folder ${ensured.path} (${ensured.reason ?? 'unknown'}); falling back to ${home}\n`,
        );
      }
      decision = finalizeDefaultFolder(decision, ensured.ok, home);
    }
    if (decision.persist && prefs.defaultFolder !== decision.persist) {
      prefs = { ...prefs, defaultFolder: decision.persist };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }
    }
    return decision.cwd;
  }

  /** Starts the server (once at a time), then opens the chat's window if asked; explains a failure. */
  async function startServer(o: { openWindow: boolean; freshEnv?: boolean }): Promise<void> {
    if (starting) return starting;
    const attempt = (async (): Promise<ServerState> => {
      await loadEnv(o.freshEnv);
      const net = await tailnet();
      rememberTailnet(net.dnsName);
      const name = tailnetName(net.dnsName, prefs.tailnetName);
      openLog();
      const defaultCwd = await resolveDesktopDefaultCwd();
      const childEnv = serverEnv({
        base: env,
        dataDir: join(userData, 'data'),
        webDir: join(serverDir(), 'web'),
        port: prefs.port,
        home: homedir(),
        defaultCwd,
        allowedHosts: name ? [name] : [],
        browserDir: browser,
        rollbackDir: rollbackDir(userData),
      });
      await useRuntime(childEnv);
      const state = await supervisor.start(childEnv, prefs.port);
      if (state.kind !== 'running') return state;
      started = runtime === 'wsl' ? { ...childEnv, RELAY_DATA_DIR: windowsPathOf(WSL_DATA_DIR) } : childEnv;
      if (runtime === 'wsl') ranInWsl();
      phoneUrl = net.tailscale && net.running ? await net.tailscale.servedUrl(prefs.port) : undefined;
      return state;
    })();
    // `starting` covers the start itself, not the dialogs after it (whose "Try again" starts anew).
    starting = attempt.then(
      () => undefined,
      () => undefined,
    );
    updateTray();
    let state: ServerState;
    try {
      state = await attempt;
    } catch (err) {
      await dialog.showMessageBox({ type: 'error', message: t.startFailed, detail: String(err), buttons: [t.ok] });
      return;
    } finally {
      starting = undefined;
      updateTray();
    }
    if (state.kind === 'running' && o.openWindow) await openWindow();
    if (state.kind === 'stopped' && state.error) await explainStartFailure(state.error, o);
  }

  /** Current Windows WSL2 status pushed to the server for Settings → Advanced → Sandboxes and New chat. */
  function desktopWslStatus(): DesktopWslStatus | undefined {
    if (process.platform !== 'win32') return undefined;
    if (runtime === 'wsl') {
      return {
        runtime: 'wsl',
        phase: 'idle',
        hasNativeData: false,
        hasWslData: true,
        nativeWorktrees: 0,
        ...(wslDockerPhase !== 'idle' ? { dockerPhase: wslDockerPhase } : {}),
        ...(wslDockerPhase === 'failed' && wslDockerError ? { dockerError: wslDockerError } : {}),
      };
    }
    const native = nativeDataInfo();
    const plan = wslActionFor(wslProblemNow);
    return {
      runtime,
      ...(wslProblemNow ? { problem: wslProblemNow } : {}),
      ...(plan ? { action: plan.action, needsAdmin: plan.needsAdmin, needsReboot: plan.needsReboot } : {}),
      ...(plan?.command ? { command: plan.command } : {}),
      phase: wslPhase,
      ...(wslPhase === 'failed' && wslError ? { error: wslError } : {}),
      hasNativeData: native.hasNativeData,
      hasWslData: wslHasData,
      nativeWorktrees: native.nativeWorktrees,
      ...(prefs.wslRebootPending ? { autoApplyPending: true } : {}),
      ...(prefs.wslMigratePending ? { migratePending: true } : {}),
    };
  }

  /** Background read-only probe of WSL2 state while running on native Windows. */
  async function refreshWslProbe(): Promise<void> {
    if (process.platform !== 'win32' || runtime === 'wsl' || wslSetupBusy) return;
    try {
      nativeDataInfo(true);
      const probed = await probeWslStatus(wslHost(env));
      wslHasData = probed.hasWslData;
      if (probed.problem) wslProblemNow = probed.problem;
      else if (wslProblemNow !== 'virtualization' && wslProblemNow !== 'wsl1') wslProblemNow = undefined;
      tellServer();
    } catch {
      /* keep last known probe state */
    }
  }

  /**
   * Gets the server's next start ready where it is to run: in WSL2 (setting the app's distribution up
   * first, with the server in it), or on Windows itself, also when WSL2 cannot run here, saying why.
   */
  async function useRuntime(childEnv: NodeJS.ProcessEnv): Promise<void> {
    runtime = 'native';
    forkNow = forkServer;
    if (!wantsWsl()) {
      if (process.platform === 'win32') {
        if (prefs.wslRebootPending && hasRebootedSince(prefs.wslRebootAt, systemBootAt())) {
          const { wslRebootPending: _r, wslRebootAt: _at, ...rest } = prefs;
          prefs = rest;
          wslPhase = 'idle';
          try {
            savePrefs(prefsFile, prefs);
          } catch {
            /* kept for this run */
          }
        }
        void refreshWslProbe();
      }
      return;
    }
    wslPreparing = true;
    wslPhase = 'preparing';
    wslError = undefined;
    updateTray();
    tellServer();
    let prepared: Awaited<ReturnType<typeof prepareWsl>>;
    try {
      await terminating;
      prepared = await prepareWsl({
        host: wslHost(env),
        serverSrc: serverDir(),
        key: thisServerKey(),
        location: wslLocation(env),
        installing: () => notify(t.wslSettingUp, t.wslSettingUpDetail),
        log: (line) => log.write(`${line}\n`),
      });
    } catch (err) {
      prepared = { ok: false, problem: 'failed', detail: (err as Error).message };
    } finally {
      wslPreparing = false;
      updateTray();
    }
    if (!prepared.ok) {
      wslProblemNow = prepared.problem;
      const hasRebooted = hasRebootedSince(prefs.wslRebootAt, systemBootAt());
      const outcome = rebootFailureOutcome({
        rebootPending: Boolean(prefs.wslRebootPending),
        hasRebooted,
        problem: prepared.problem,
        explicitRebootRequired: isRebootRequiredResult(null, prepared.detail),
      });
      if (outcome === 'keep-reboot-required') {
        wslPhase = 'reboot-required';
        if (hasRebooted) {
          prefs = { ...prefs, wslRebootPending: true as const, wslRebootAt: Date.now() };
          try {
            savePrefs(prefsFile, prefs);
          } catch {
            /* kept for this run */
          }
        }
      } else {
        wslPhase = 'idle';
        if (prefs.wslRebootPending || prefs.wslRebootAt !== undefined) {
          const { wslRebootPending: _r, wslRebootAt: _at, ...rest } = prefs;
          prefs = rest;
          try {
            savePrefs(prefsFile, prefs);
          } catch {
            /* kept for this run */
          }
        }
      }
      nativeDataInfo(true);
      log.write(`[app] the server runs on Windows: WSL2 is not available (${prepared.problem})\n`);
      updateTray();
      tellServer();
      void tellWslProblem(prepared.problem, prepared.detail, outcome === 'keep-reboot-required');
      return;
    }
    wslProblemNow = undefined;
    wslToldProblem = undefined;

    // First-time native Windows → WSL2 data migration (native server is stopped here).
    if (prefs.wslMigratePending) {
      wslPhase = 'migrating';
      updateTray();
      tellServer();
      const probed = await probeWslStatus(wslHost(env));
      wslHasData = probed.hasWslData;
      const migrated = await migrateNativeDataToWsl({
        host: wslHost(env),
        nativeDataDir: nativeDataDir(),
        requested: true,
        targetHasDb: probed.hasWslData,
        nativeServerRunning: supervisor.state.kind !== 'stopped',
        sourceKeyring: openWindowsKeyring(nativeKeyringService(), env),
        sourceKeyFile: env.RELAY_SECRETS_KEY_FILE?.trim() || undefined,
        log: (line) => log.write(`${line}\n`),
      });
      const { wslMigratePending: _done, ...rest } = prefs;
      prefs = rest;
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }
      if (!migrated.ok) {
        log.write(`[app] WSL2 migration failed: ${migrated.error}\n`);
        notify(t.wslUnavailable, t.wslMigrateFailed(migrated.error));
      }
    }

    wslPhase = 'idle';
    wslHasData = true;
    const launch = wslServerLaunch(childEnv, {
      windowsEnv: env,
      serverDir: prepared.serverDir,
      // Windows' own folders, out of the agents' reach in WSL2 (`windowsProtectedFolders`).
      protectedDirs: protectedFolders(env, userData, wslLocation(env)),
    });
    runtime = 'wsl';
    forkNow = () =>
      spawnWslServer(launch, () => {
        terminating = stopDistro(env);
      });
    cachedOpenAtLogin = undefined;
    openAtLogin(true);
    updateTray();
  }

  /** The server runs in WSL2: remembered (a start on Windows later does not move it for good), and its packages kept up to date. */
  function ranInWsl(): void {
    if (!prefs.wslRan || prefs.wslFailed || prefs.wslRebootPending || prefs.wslRebootAt !== undefined || prefs.wslMigratePending) {
      const { wslFailed: _tries, wslRebootPending: _reboot, wslRebootAt: _at, wslMigratePending: _mig, ...rest } = prefs;
      prefs = { ...rest, wslRan: true };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }
    }
    wslPhase = 'idle';
    wslProblemNow = undefined;
    wslHasData = true;
    if (wslDockerPhase === 'restarting') {
      wslDockerPhase = 'idle';
      wslDockerError = undefined;
    }
    tellServer();
    void upgradeWsl(wslHost(env)).then((said) => log.write(`[app] WSL2's packages: ${said}\n`));
  }

  /**
   * Installs and starts Docker Engine inside `HarnessRelay` WSL2 on request from Settings → Common apps →
   * Computer (Cua). Restarts the WSL server when `relay` was just added to the `docker` group or the
   * currently running WSL server process does not yet carry the `docker` group.
   */
  async function runWslDockerSetup(serverInDockerGroup = false): Promise<void> {
    if (process.platform !== 'win32' || runtime !== 'wsl' || wslDockerBusy || wslSetupBusy || starting || quitting) {
      if (process.platform === 'win32') tellServer();
      return;
    }
    wslDockerBusy = true;
    wslDockerPhase = 'installing';
    wslDockerError = undefined;
    updateTray();
    tellServer();
    try {
      const result = await setupWslDocker({
        host: wslHost(env),
        serverInDockerGroup,
        log: (line) => log.write(`${line}\n`),
      });
      if (quitting || runtime !== 'wsl') return;
      if (!result.ok) {
        wslDockerPhase = 'failed';
        wslDockerError = result.detail;
        tellServer();
        return;
      }
      if (result.needsRestart) {
        wslDockerPhase = 'restarting';
        tellServer();
        await restartServer(false);
        if (quitting || runtime !== 'wsl') return;
        wslDockerPhase = 'idle';
        wslDockerError = undefined;
        tellServer();
        return;
      }
      wslDockerPhase = 'idle';
      wslDockerError = undefined;
      tellServer();
    } catch (err) {
      if (quitting) return;
      wslDockerPhase = 'failed';
      wslDockerError = (err as Error).message;
      log.write(`[app] WSL2 Docker setup error: ${wslDockerError}\n`);
      tellServer();
    } finally {
      wslDockerBusy = false;
      updateTray();
    }
  }

  function notify(title: string, body: string): void {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  }

  /**
   * Guided WSL2 setup triggered from the chat (Settings / New chat dialog), tray menu, or problem
   * dialog: runs `wsl --install --no-distribution` / `wsl --update` elevated via Windows UAC (or
   * `wsl --set-version` directly), persists auto-apply & optional first-time data migration, and
   * switches immediately when no reboot is needed.
   */
  async function runWslGuidedSetup(o: { migrateData: boolean; fromChat: boolean }): Promise<void> {
    if (process.platform !== 'win32' || runtime === 'wsl' || wslSetupBusy || starting) {
      // Sync authoritative desktop state back to the server so optimistic UI phase cannot get stuck.
      if (process.platform === 'win32' && o.fromChat) tellServer();
      return;
    }
    wslSetupBusy = true;
    wslError = undefined;
    try {
      const retryingReboot = wslPhase === 'reboot-required' || Boolean(prefs.wslRebootPending);
      if (retryingReboot) {
        // Transition to `preparing` before probing so concurrent `tellServer()` pushes cannot
        // revert the optimistic UI phase back to `reboot-required` and halt polling.
        wslPhase = 'preparing';
        updateTray();
        tellServer();
      }
      const probed = await probeWslStatus(wslHost(env));
      wslHasData = probed.hasWslData;
      if (retryingReboot) {
        const native = nativeDataInfo(true);
        if (probed.problem) {
          const { wslRebootPending: _r, wslRebootAt: _at, ...rest } = prefs;
          prefs = rest;
          try {
            savePrefs(prefsFile, prefs);
          } catch {
            /* kept for this run */
          }
          wslProblemNow = probed.problem;
          wslPhase = 'idle';
          updateTray();
          tellServer();
          return;
        }
        const next = afterWslSetupCommand({
          action: 'switch',
          succeeded: true,
          needsReboot: false,
          migrateRequested: o.migrateData || Boolean(prefs.wslMigratePending),
          sourceHasDb: native.hasNativeData,
          targetHasDb: wslHasData,
        });
        const { wslFailed: _f, wslRebootPending: _r, wslRebootAt: _at, wslMigratePending: _m, ...rest } = prefs;
        prefs = {
          ...rest,
          ...(next.setRuntimeWsl ? { runtime: 'wsl' as const } : {}),
          ...(next.migratePending ? { wslMigratePending: true as const } : {}),
        };
        try {
          savePrefs(prefsFile, prefs);
        } catch {
          /* kept for this run */
        }
        wslProblemNow = undefined;
        wslToldProblem = undefined;
        wslPhase = 'preparing';
        updateTray();
        tellServer();
        await stopServer();
        await startServer({ openWindow: true, freshEnv: true });
        return;
      }

      if (probed.problem) wslProblemNow = probed.problem;
      else if (wslProblemNow !== 'virtualization' && wslProblemNow !== 'wsl1') wslProblemNow = undefined;

      const plan = wslActionFor(wslProblemNow);
      if (!plan) {
        wslPhase = 'idle';
        updateTray();
        tellServer();
        return;
      }

      const native = nativeDataInfo(true);
      if (plan.action === 'switch') {
        const next = afterWslSetupCommand({
          action: 'switch',
          succeeded: true,
          needsReboot: false,
          migrateRequested: o.migrateData,
          sourceHasDb: native.hasNativeData,
          targetHasDb: wslHasData,
        });
        const { wslFailed: _f, wslRebootPending: _r, wslRebootAt: _at, wslMigratePending: _m, ...rest } = prefs;
        prefs = {
          ...rest,
          ...(next.setRuntimeWsl ? { runtime: 'wsl' as const } : {}),
          ...(next.migratePending ? { wslMigratePending: true as const } : {}),
        };
        try {
          savePrefs(prefsFile, prefs);
        } catch {
          /* kept for this run */
        }
        wslToldProblem = undefined;
        wslPhase = 'preparing';
        updateTray();
        tellServer();
        await stopServer();
        await startServer({ openWindow: true, freshEnv: true });
        return;
      }

      wslPhase = 'elevating';
      updateTray();
      tellServer();

      let res: { code: number | null; stdout: string; stderr: string };
      if (plan.needsAdmin) {
        const launch = elevatedWslLaunch(env, plan.wslArgs);
        log.write(`[app] WSL2 guided setup (${plan.action}): elevating wsl.exe ${plan.wslArgs.join(' ')}\n`);
        res = await capture(launch.file, launch.args, launch.env, { timeoutMs: 30 * 60_000, maxCapture: 1024 * 1024 });
      } else {
        log.write(`[app] WSL2 guided setup (${plan.action}): wsl.exe ${plan.wslArgs.join(' ')}\n`);
        res = await wslHost(env).run([...plan.wslArgs], { timeoutMs: 15 * 60_000 });
      }
      const combined = wslText(`${res.stdout}\n${res.stderr}`).trim();

      if (plan.needsAdmin && isUacCancelled(res.code, combined)) {
        log.write(`[app] WSL2 guided setup (${plan.action}) cancelled at UAC prompt\n`);
        wslPhase = prefs.wslRebootPending && !hasRebootedSince(prefs.wslRebootAt, systemBootAt()) ? 'reboot-required' : 'idle';
        updateTray();
        tellServer();
        return;
      }

      const succeeded = plan.action === 'install' ? res.code === 0 || res.code === 3010 : res.code === 0;
      if (!succeeded) {
        const detail = combined || `exit code ${res.code ?? -1}`;
        log.write(`[app] WSL2 guided setup (${plan.action}) failed: ${detail}\n`);
        wslPhase = 'failed';
        wslError = detail.slice(-1200);
        updateTray();
        tellServer();
        if (!o.fromChat) {
          const { response } = await dialog.showMessageBox({
            type: 'warning',
            message: t.wslUnavailable,
            detail: `${t.wslProblem.failed}\n\n${wslError}`,
            buttons: [t.ok, t.showLog],
            defaultId: 0,
          });
          if (response === 1) void shell.openPath(logFile);
        }
        return;
      }

      let needsReboot = plan.needsReboot;
      if (plan.action === 'install') {
        if (isRebootRequiredResult(res.code, combined)) {
          needsReboot = true;
        } else {
          // Elevated `-Verb RunAs` does not capture stdout and `wsl --install --no-distribution` often
          // exits 0 even when VirtualMachinePlatform requires a reboot. Only skip the reboot notice if
          // a real WSL2 distribution is already present and responds cleanly without a problem.
          const afterProbe = await probeWslStatus(wslHost(env));
          wslHasData = afterProbe.hasWslData;
          needsReboot = !(afterProbe.distroPresent && !afterProbe.problem);
        }
      }

      const next = afterWslSetupCommand({
        action: plan.action,
        succeeded: true,
        needsReboot,
        migrateRequested: o.migrateData,
        sourceHasDb: native.hasNativeData,
        targetHasDb: wslHasData,
      });

      const { wslFailed: _f, wslRebootPending: _r, wslRebootAt: _at, wslMigratePending: _m, ...rest } = prefs;
      prefs = {
        ...rest,
        ...(next.setRuntimeWsl ? { runtime: 'wsl' as const } : {}),
        ...(next.rebootPending ? { wslRebootPending: true as const, wslRebootAt: Date.now() } : {}),
        ...(next.migratePending ? { wslMigratePending: true as const } : {}),
      };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }

      if (next.rebootPending) {
        wslPhase = 'reboot-required';
        log.write('[app] WSL2 installed; waiting for Windows restart to auto-apply WSL2\n');
        updateTray();
        tellServer();
        if (!o.fromChat) {
          const detail = next.migratePending ? `${t.wslRebootDetail}\n\n${t.wslRebootMigrateNote}` : t.wslRebootDetail;
          await dialog.showMessageBox({
            type: 'info',
            message: t.wslRebootTitle,
            detail,
            buttons: [t.ok],
            defaultId: 0,
          });
        }
        return;
      }

      wslProblemNow = undefined;
      wslToldProblem = undefined;
      wslPhase = 'preparing';
      updateTray();
      tellServer();
      await stopServer();
      await startServer({ openWindow: true, freshEnv: true });
    } catch (err) {
      wslPhase = 'failed';
      wslError = (err as Error).message;
      log.write(`[app] WSL2 guided setup error: ${wslError}\n`);
      updateTray();
      tellServer();
    } finally {
      wslSetupBusy = false;
      updateTray();
    }
  }

  /**
   * Says why the server runs on Windows when it was to run in WSL2, and what comes next
   * (`afterWslProblem`: tried again, at the next start for a new install that failed for a reason that
   * may pass): in a dialog when the user chose WSL2 in the menu, else in a notification; once per run each.
   */
  async function tellWslProblem(problem: WslProblem, detail: string, keepRebootNotice = false): Promise<void> {
    if (keepRebootNotice) {
      const msg = prefs.wslMigratePending ? `${t.wslRebootDetail} ${t.wslRebootMigrateNote}` : t.wslRebootDetail;
      notify(t.wslRebootTitle, msg);
      return;
    }
    const after = afterWslProblem({ problem, choice: prefs.runtime, wslRan: prefs.wslRan, wslFailed: prefs.wslFailed });
    if (after.wslFailed !== prefs.wslFailed) {
      const { wslFailed: _before, ...rest } = prefs;
      prefs = { ...rest, ...(after.wslFailed ? { wslFailed: after.wslFailed } : {}) };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }
    }
    // Once per run for each problem and what comes next (told again when the tries run out).
    const told = `${problem}:${after.next}`;
    if (wslToldProblem === told) return;
    wslToldProblem = told;
    const text = `${t.wslProblem[problem]} ${t.wslNext[after.next]}`;
    if (prefs.runtime !== 'wsl') {
      notify(t.wslUnavailable, text);
      return;
    }
    const plan = wslActionFor(problem);
    const hasGuided = Boolean(plan && plan.action !== 'switch');
    const buttons = hasGuided ? [t.wslActionButton[plan!.action], t.showLog, t.cancel] : [t.ok, t.showLog];
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: t.wslUnavailable,
      detail: `${text}${detail ? `\n\n${detail.slice(-1200)}` : ''}`,
      buttons,
      defaultId: 0,
      ...(hasGuided ? { cancelId: 2 } : {}),
    });
    if (hasGuided && response === 0) {
      // Honour the user's explicit prior migration choice instead of silently opting them in.
      void runWslGuidedSetup({ migrateData: Boolean(prefs.wslMigratePending), fromChat: false });
      return;
    }
    if (response === 1) void shell.openPath(logFile);
  }

  /** The server in WSL2 asks for a folder (WSL has no dialog): Windows' own, its folders as WSL reads them. */
  async function pickFolderForServer(request: Extract<ServerRequest, { type: 'pick-folder' }>): Promise<void> {
    // One dialog at a time: a second ask while one is open (its request gone meanwhile) gets no folder.
    if (picking) {
      supervisor.tell({ type: 'picked-folder', id: request.id, folders: [] });
      return;
    }
    picking = true;
    const options: Electron.OpenDialogOptions = {
      title: request.title,
      defaultPath: windowsPathOf(request.start),
      properties: ['openDirectory', 'multiSelections', 'createDirectory'],
    };
    const parent = win && !win.isDestroyed() ? win : undefined;
    let folders: string[] = [];
    try {
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      const mapped = pickedForServer(picked.canceled ? [] : picked.filePaths);
      folders = mapped.folders;
      // A share of another computer or another WSL distribution: the server in WSL2 cannot reach it.
      if (mapped.unreachable) {
        void dialog.showMessageBox({
          type: 'info',
          message: t.wslFolderUnreachable,
          detail: t.wslFolderUnreachableDetail,
          buttons: [t.ok],
        });
      }
    } finally {
      picking = false;
      supervisor.tell({ type: 'picked-folder', id: request.id, folders });
    }
  }

  /** The menu's "Run in WSL2": asks first (offering guided WSL install/update and first-time native data copy), then restarts the server there. */
  async function chooseRuntime(wsl: boolean): Promise<void> {
    if (!wsl) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: t.wslOff,
        detail: t.wslOffDetail,
        buttons: [t.wslOffButton, t.cancel],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) {
        updateTray();
        return;
      }
      const { wslMigratePending: _m, wslRebootPending: _r, wslRebootAt: _at, ...rest } = prefs;
      prefs = { ...rest, runtime: 'native' };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* kept for this run */
      }
      wslPhase = 'idle';
      wslToldProblem = undefined;
      await stopServer();
      await startServer({ openWindow: true, freshEnv: true });
      return;
    }

    await refreshWslProbe();
    const native = nativeDataInfo(true);
    const canCopy = native.hasNativeData && !wslHasData;
    const detailParts = [
      t.wslOnDetail,
      ...(canCopy ? [t.wslOnCopyDetail] : []),
      ...(canCopy && native.nativeWorktrees > 0 ? [t.wslOnWorktreeWarning(native.nativeWorktrees)] : []),
    ];
    const buttons = canCopy ? [t.wslOnCopyButton, t.wslOnWithoutCopyButton, t.cancel] : [t.wslOnButton, t.cancel];
    const cancelId = buttons.length - 1;
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: t.wslOn,
      detail: detailParts.join('\n\n'),
      buttons,
      defaultId: 0,
      cancelId,
    });
    if (response === cancelId) {
      updateTray();
      return;
    }
    const migrateData = canCopy && response === 0;
    const plan = wslActionFor(wslProblemNow);
    if (plan && plan.action !== 'switch') {
      await runWslGuidedSetup({ migrateData, fromChat: false });
      return;
    }
    const { wslFailed: _f, wslRebootPending: _r, wslRebootAt: _at, wslMigratePending: _m, ...rest } = prefs;
    prefs = {
      ...rest,
      runtime: 'wsl',
      ...(migrateData ? { wslMigratePending: true as const } : {}),
    };
    try {
      savePrefs(prefsFile, prefs);
    } catch {
      /* kept for this run */
    }
    wslToldProblem = undefined;
    await stopServer();
    await startServer({ openWindow: true, freshEnv: true });
  }

  /** Keeps this computer's tailnet name, so the server answers to it also when Tailscale connects late. */
  function rememberTailnet(name: string | undefined): void {
    if (!name || name === prefs.tailnetName) return;
    prefs = { ...prefs, tailnetName: name };
    try {
      savePrefs(prefsFile, prefs);
    } catch {
      /* kept for this run */
    }
  }

  async function explainStartFailure(error: StartError, o: { openWindow: boolean }): Promise<void> {
    if (error.kind === 'port-in-use') {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        message: t.portInUse(error.port),
        detail: t.portInUseDetail,
        buttons: [t.retry, t.quitApp, t.cancel],
        defaultId: 0,
        cancelId: 2,
      });
      if (response === 0) await startServer(o);
      else if (response === 1) app.quit();
      return;
    }
    if (shouldOfferCrashRollback({ record: rollbackRecord, error, alreadyPrompted: crashRollbackPrompted }) && rollbackRecord) {
      crashRollbackPrompted = true;
      const prevVer = rollbackRecord.previousVersion;
      const { response } = await dialog.showMessageBox({
        type: 'error',
        message: t.startFailedAfterUpdate(__RELAY_VERSION__, prevVer),
        detail: t.startFailedAfterUpdateDetail(prevVer, error.log.slice(-1500)),
        buttons: [t.rollbackToPrevious(prevVer), t.showLog, t.ok],
        defaultId: 0,
        cancelId: 2,
      });
      if (response === 0) {
        await rollbackVersion({ skipConfirm: true, preferRestoreDb: true });
      } else if (response === 1) {
        void shell.openPath(logFile);
      }
      return;
    }
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: error.kind === 'timeout' ? t.startTimedOut : t.startFailed,
      detail: `${error.kind === 'timeout' ? `${t.startTimedOutDetail}\n\n` : ''}${t.startFailedDetail(error.log.slice(-1500))}`,
      buttons: [t.ok, t.showLog],
      defaultId: 0,
    });
    if (response === 1) void shell.openPath(logFile);
  }

  async function stopServer(): Promise<void> {
    await supervisor.stop();
    started = undefined;
  }

  async function restartServer(confirm: boolean): Promise<void> {
    if (confirm) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: t.restartConfirm,
        detail: t.restartDetail,
        buttons: [t.restartNow, t.cancel],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return;
    }
    await stopServer();
    await startServer({ openWindow: false, freshEnv: true });
  }

  /** Opens the chat in the default browser, signed in with a new one-time code from the server. */
  async function openBrowser(pairPhone = false): Promise<void> {
    const state = supervisor.state;
    if (state.kind !== 'running') return;
    const url = new URL(chatAddress(state.url, await supervisor.signInLink()));
    if (pairPhone) {
      if (url.hash) url.searchParams.set('pair', '1');
      else url.hash = '/settings/home-screen';
    }
    await shell.openExternal(url.href);
  }

  /** The server's address, while it runs (the window's pages must come from it). */
  function serverUrl(): string | undefined {
    const state = supervisor.state;
    return state.kind === 'running' ? state.url : undefined;
  }

  /** Keeps a window's pages on the server (lifecycle.ts, `guardContents`). */
  function guard(contents: WebContents): void {
    guardContents(contents, { serverUrl, openExternal: (url) => void shell.openExternal(url), windowOptions });
  }

  function windowOptions(): Electron.BrowserWindowConstructorOptions {
    return {
      title: 'Harness Relay',
      // The page's own background, so no white flash in dark mode.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#141415' : '#ffffff',
      // On Windows and Linux the menu bar shows with Alt (its Quit is there when a tray icon is hidden).
      autoHideMenuBar: true,
      ...(winIcon ? { icon: winIcon } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
    };
  }

  /**
   * Shows the chat's window (made anew after it was closed), signed in with a new one-time code. A
   * window left open on the sign-in page (its sign-in was revoked, or its link no longer worked) is
   * signed in again the same way.
   */
  async function openWindow(): Promise<void> {
    const state = supervisor.state;
    if (state.kind !== 'running') return;
    if (win && !win.isDestroyed()) {
      const shown = win;
      if (shown.isMinimized()) shown.restore();
      shown.show();
      shown.focus();
      // The sign-in page marks itself (src/web/components/SignIn.tsx).
      const signedOut = await shown.webContents.executeJavaScript('document.querySelector("[data-signin]") !== null').catch(() => false);
      if (signedOut === true && !shown.isDestroyed()) await shown.loadURL(chatAddress(state.url, await supervisor.signInLink()));
      return;
    }
    const size = prefs.window ?? { width: 1280, height: 860 };
    const options = windowOptions();
    const opened = new BrowserWindow({
      ...options,
      ...size,
      minWidth: 360,
      minHeight: 400,
      show: false,
      // The chat tells you when agents finish or need you (it has no push service): its checks keep
      // their pace behind other windows, instead of Chromium's once a minute for a page long hidden.
      webPreferences: { ...options.webPreferences, backgroundThrottling: false },
    });
    win = opened;
    guard(opened.webContents);
    opened.once('ready-to-show', () => opened.show());
    opened.on('close', () => {
      const [width, height] = opened.getSize();
      if (width && height && !opened.isFullScreen() && !opened.isMaximized()) {
        prefs = { ...prefs, window: { width, height } };
        try {
          savePrefs(prefsFile, prefs);
        } catch {
          /* kept for this run */
        }
      }
    });
    opened.on('closed', () => {
      if (win === opened) win = undefined;
      // Back to the menu bar only, once no window of the app is left.
      if (BrowserWindow.getAllWindows().length === 0) app.dock?.hide();
    });
    void app.dock?.show();
    await opened.loadURL(chatAddress(state.url, await supervisor.signInLink()));
  }

  /** Opening the app again: the second instance (Windows, Linux), `activate` (macOS), the Dock icon. */
  async function reopen(): Promise<void> {
    const action = reopenAction(starting ? 'starting' : supervisor.state.kind);
    if (action === 'open') await openWindow();
    else if (action === 'start') await startServer({ openWindow: true, freshEnv: true });
  }

  async function shareWithPhone(): Promise<void> {
    await loadEnv(true);
    const net = await tailnet();
    if (!net.tailscale) {
      const { response } = await dialog.showMessageBox({
        type: 'info',
        message: t.tailscaleMissing,
        detail: t.tailscaleMissingDetail,
        buttons: [t.openDownloadPage, t.ok],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return;
      await shell.openExternal('https://tailscale.com/download');
    }
    if (!net.tailscale || !net.running || !net.dnsName) {
      const { response } = await dialog.showMessageBox({
        type: 'info',
        message: t.tailscaleNotRunning,
        detail: t.tailscaleNotRunningDetail,
        buttons: [t.checkConnection, t.cancel],
        cancelId: 1,
      });
      if (response === 0) await shareWithPhone();
      return;
    }
    rememberTailnet(net.dnsName);
    // Never take over what the computer already shares on an HTTPS port (nor when that is unknown).
    // Upgrade ephemeral foreground serves to persistent `--bg` so sharing survives computer restarts.
    const plan = persistentSharePlan(await net.tailscale.serveStatus(), prefs.port);
    if (plan.kind === 'unknown') {
      await dialog.showMessageBox({ type: 'warning', message: t.tailscaleFailed, detail: t.tailscaleStatusUnknown, buttons: [t.ok] });
      return;
    }
    if (plan.kind === 'ports-taken') {
      await dialog.showMessageBox({ type: 'warning', message: t.tailscaleFailed, detail: t.tailscalePortsTaken, buttons: [t.ok] });
      return;
    }
    let url: string;
    if (plan.kind === 'shared') url = plan.url;
    else {
      const https = plan.https;
      const result = await net.tailscale.share(prefs.port, https);
      if (result.kind === 'needs-approval') {
        void shell.openExternal(result.link);
        await dialog.showMessageBox({ type: 'info', message: t.tailscaleApproval, detail: t.tailscaleApprovalDetail, buttons: [t.ok] });
        return;
      }
      if (result.kind === 'access-denied') {
        await dialog.showMessageBox({
          type: 'warning',
          message: t.tailscaleAccessDenied,
          detail: t.tailscaleAccessDeniedDetail(result.output.slice(-800)),
          buttons: [t.ok],
        });
        return;
      }
      if (result.kind === 'failed') {
        await dialog.showMessageBox({
          type: 'error',
          message: t.tailscaleFailed,
          detail: t.tailscaleFailedDetail(result.output.slice(-800)),
          buttons: [t.ok],
        });
        return;
      }
      url = (await net.tailscale.servedUrl(prefs.port)) ?? result.url ?? `https://${net.dnsName}${https === 443 ? '' : `:${https}`}`;
    }
    phoneUrl = url;
    updateTray();
    // The server checks the Host of every request: it has to know this name (RELAY_ALLOWED_HOSTS).
    if (needsRestartFor(net.dnsName, started ? allowedHostsOf(started) : undefined)) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: t.needsRestart,
        detail: t.needsRestartDetail(url),
        buttons: [t.restartNow, t.later],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return;
      await restartServer(false);
      if (supervisor.state.kind !== 'running' || !phoneUrl) return;
    }
    await openBrowser(true);
  }

  // --- Updates ------------------------------------------------------------------------------

  /** Whether the app asks GitHub for new releases: a packaged app, unless RELAY_UPDATES=off. */
  function checksUpdates(): boolean {
    return app.isPackaged && (env.RELAY_UPDATES ?? process.env.RELAY_UPDATES)?.trim().toLowerCase() !== 'off';
  }

  /**
   * Asks GitHub for the newest release (a release candidate too); the menu, and the chat, offer it when
   * it is newer. A failure waits for the next time, written in the log; one GitHub refused for its rate
   * limit, for the limit's end (`limitWait`), when the app asks again by itself, the hourly check
   * (`waitForLimit`) not before then. GitHub is asked at most every five minutes (`mayAskGitHub`): a
   * check asked for sooner from the chat gives what is known.
   */
  async function checkForUpdate(waitForLimit = false): Promise<void> {
    const limitedUntil = waitForLimit ? limitWait.until : undefined;
    if (!checkNow({ updates: checksUpdates(), updating: !!updating, checking, askedAt, limitedUntil, now: Date.now() })) {
      tellServer();
      return;
    }
    checking = true;
    const asked = Date.now();
    askedAt = asked;
    limitWait.stop();
    tellServer();
    try {
      // A release candidate is offered only to an app that is one (or a build of your own): a release, only releases.
      const latest = await checkLatest((url, init) => net.fetch(url, init), {
        source: UPDATE_SOURCE,
        candidates: takesCandidates(app.getVersion()),
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      const system = updateSystem(process.platform, process.arch);
      update = isNewer(latest, app.getVersion()) && system && latest.assets[system] ? latest : undefined;
      checkedAt = Date.now();
      checkFailed = false;
      limitWait.over();
    } catch (err) {
      // Offline, or GitHub's limit: the menu stays as it is. Refused for its limit, the app asks again as
      // soon as it ended rather than at the next hourly check, and the chat says when.
      checkFailed = true;
      if (err instanceof CheckLimited) limitWait.refused(err.resetAt, asked, Date.now());
      else limitWait.over();
      log.line(`${new Date().toISOString()} Harness Relay could not check GitHub for updates: ${checkProblem(err)}`);
    } finally {
      checking = false;
    }
    updateTray();
    tellServer();
  }

  /** Why a check failed, for the log: the error, and its cause (Electron's network error, such as net::ERR_INTERNET_DISCONNECTED). */
  function checkProblem(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
    return cause && cause !== message ? `${message} (${cause})` : message;
  }

  /** Pro Perpetual 1-year update eligibility cutoff (`YYYY-MM-DD`) reported by the server, when active. */
  let licenseUpdatesUntil: string | undefined;

  /** What the chat shows of updates (Settings' Version card, the dialog offering a new version). */
  function desktopUpdate() {
    return chatUpdate({
      updates: checksUpdates(),
      current: __RELAY_VERSION__,
      update,
      updatesUntil: licenseUpdatesUntil,
      rollback: rollbackRecord
        ? toRollbackOffer(rollbackRecord, { offline: rollbackOffline, schemaChanged: rollbackSchemaChanged })
        : undefined,
      rolledBackFrom: prefs.rolledBackFrom,
      updating,
      checking,
      checkedAt,
      checkFailed,
      limitedUntil: limitWait.until,
    });
  }

  /** Tells the server what the chat shows of updates, each time that changes, and which of its checks that answers. */
  function tellServer(): void {
    const answered = checkAnswers.take(checking);
    supervisor.tell({ type: 'update', update: answered ? { ...desktopUpdate(), answered } : desktopUpdate() });
    const wsl = desktopWslStatus();
    if (wsl) supervisor.tell({ type: 'wsl', wsl });
  }

  /** Update, chosen in the chat: asked first, as from the menu, with the chat's window in front for it. */
  async function installFromChat(): Promise<void> {
    if (update && !isReleaseCoveredByLicense(update.version, licenseUpdatesUntil)) return;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    await installUpdate();
  }

  /** Rollback, chosen in the chat: asked first, as from the menu, with the chat's window in front for it. */
  async function rollbackFromChat(): Promise<void> {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    await rollbackVersion();
  }

  /**
   * Loads and validates any rollback record left by the previous update. Stale records (after a
   * rollback or a manual reinstall) are cleared; stale `rolledBackFrom` entries are also cleared.
   */
  function initRollbackState(): void {
    const loaded = loadRollbackState(userData);
    const macApp = process.platform === 'darwin' && app.isPackaged ? macAppOf(process.execPath) : undefined;
    const validation = validateRollbackRecord(loaded, {
      platform: process.platform,
      packaged: app.isPackaged,
      currentVersion: __RELAY_VERSION__,
      currentSemver: app.getVersion(),
      userData,
      macApp,
      appImage: process.env.APPIMAGE,
    });
    if (loaded && validation.valid) {
      rollbackRecord = loaded;
      rollbackOffline = validation.offline;
    } else {
      rollbackRecord = undefined;
      rollbackOffline = false;
      try {
        cleanupStaleRollbackArtifacts({
          userData,
          dataDir: nativeDataDir(),
          currentVersion: __RELAY_VERSION__,
          currentSemver: app.getVersion(),
        });
      } catch {
        /* next start */
      }
      if (process.platform === 'win32' && wantsWsl()) {
        void cleanupStaleWslRollbackSnapshot(wslHost(env));
      }
    }
    // Clear `rolledBackFrom` once the user is running that version again or a newer one.
    if (prefs.rolledBackFrom) {
      const parsed = parseVersion(prefs.rolledBackFrom);
      const stale =
        prefs.rolledBackFrom === __RELAY_VERSION__ || (parsed.ok && compareSemver(semverOf(parsed.value), app.getVersion()) <= 0);
      if (stale) {
        const { rolledBackFrom: _r, ...rest } = prefs;
        prefs = rest;
        try {
          savePrefs(prefsFile, prefs);
        } catch {
          /* kept in memory */
        }
      }
    }
  }

  /** Clears `pendingVerification` once the newly updated version starts its server cleanly. */
  function markRollbackVerified(): void {
    if (!rollbackRecord?.pendingVerification) return;
    const { pendingVerification: _p, ...verified } = rollbackRecord;
    rollbackRecord = verified;
    try {
      saveRollbackState(userData, verified);
    } catch {
      /* best effort */
    }
  }

  /** Checks asynchronously whether the live DB schema has advanced past the pre-update snapshot. */
  async function refreshRollbackSchemaState(): Promise<void> {
    const snap = rollbackRecord?.dbSnapshot;
    if (!snap) {
      rollbackSchemaChanged = false;
      return;
    }
    try {
      const liveSchema =
        snap.runtime === 'wsl' ? await readWslDbSchemaVersion(wslHost(env)) : readSqliteUserVersion(join(nativeDataDir(), 'relay.db'));
      const changed = hasSchemaAdvanced(liveSchema, snap.schemaVersion);
      if (changed !== rollbackSchemaChanged) {
        rollbackSchemaChanged = changed;
        tellServer();
      }
    } catch {
      /* keep previous value */
    }
  }

  function scheduleUpdateChecks(): void {
    setTimeout(() => void checkForUpdate(), FIRST_CHECK_MS).unref?.();
    setInterval(() => void checkForUpdate(true), CHECK_EVERY_MS).unref?.();
    // A timer stops while the computer sleeps: the check after GitHub's limit is set again from the clock.
    powerMonitor.on('resume', () => limitWait.arm(Date.now()));
  }

  /**
   * What an update left behind: downloaded installers, on macOS a swap leftover (`.old`) or unused
   * staged bundle (keeping `.previous` while a valid rollback record references it), and on Linux a new
   * AppImage never put in place.
   */
  function removeUpdateLeftovers(): void {
    try {
      rmSync(updatesDir, { recursive: true, force: true });
    } catch {
      /* the installer may still be running (Windows): next time */
    }
    const bundle = process.platform === 'darwin' && app.isPackaged ? macAppOf(process.execPath) : undefined;
    if (bundle) {
      try {
        removeMacLeftovers(bundle, { keepPrevious: Boolean(rollbackRecord && rollbackRecord.kind === 'mac') });
      } catch {
        /* next time */
      }
    }
    const appImage = process.platform === 'linux' && app.isPackaged ? process.env.APPIMAGE : undefined;
    if (appImage) {
      try {
        removeAppImageLeftovers(appImage);
      } catch {
        /* next time */
      }
    }
  }

  function setUpdating(state: Updating | undefined): void {
    updating = state;
    updateTray();
    tellServer();
  }

  /** What the menu says of the update or rollback under way. */
  function updatingLabel(u: Updating): string {
    if (u.kind === 'downloading') return t.updateDownloading(Math.floor(u.done * 100));
    if (u.kind === 'rolling-back') {
      if (u.phase === 'downloading') return t.rollbackDownloading(Math.floor(u.done * 100));
      return u.phase === 'waiting' ? t.rollbackWaiting : t.rollbackRestoring;
    }
    return u.kind === 'waiting' ? t.updateWaiting : t.updateInstalling;
  }

  /**
   * How many conversations have agents at work: the server's answer while it runs, none once it
   * stopped by itself, and unknown while it starts or stops, or the app quits (update.ts,
   * `busyWithoutAsking`), or when it does not answer.
   */
  async function busyConversations(): Promise<number | undefined> {
    if (wslDockerBusy) return 1;
    const known = busyWithoutAsking(supervisor.state.kind, { starting: !!starting, quitting });
    return known === 'ask' ? supervisor.busy() : known;
  }

  /**
   * The target version is ready: waits until no conversation has agents at work (update.ts, `whenIdle`),
   * the menu saying so meanwhile, or until the user chooses to switch at once from the menu. False
   * when the app is quitting meanwhile: then nothing is put in place, and this version stays.
   */
  async function waitForConversations(o: { rollback?: boolean } = {}): Promise<boolean> {
    const now = new Promise<void>((resolve) => (switchNow = resolve));
    try {
      await whenIdle({
        busy: busyConversations,
        now,
        // Once: the menu says the same thing until the wait is over.
        onWaiting: () => {
          if (o.rollback) {
            if (!(updating?.kind === 'rolling-back' && updating.phase === 'waiting')) {
              setUpdating({ kind: 'rolling-back', phase: 'waiting' });
            }
          } else if (updating?.kind !== 'waiting') {
            setUpdating({ kind: 'waiting' });
          }
        },
      });
    } finally {
      switchNow = undefined;
    }
    if (quitting) return false;
    setUpdating(o.rollback ? { kind: 'rolling-back', phase: 'restoring' } : { kind: 'installing' });
    return true;
  }

  /** The menu's "Switch to the new/previous version now": asked first, since replying conversations stop. */
  async function confirmSwitchNow(): Promise<void> {
    if (!switchNow) return;
    const replying = await busyConversations();
    const isRollback = updating?.kind === 'rolling-back';
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: isRollback ? t.rollbackSwitchConfirm : t.updateSwitchConfirm,
      detail: t.updateSwitchDetail(replying),
      buttons: [t.updateSwitch, t.cancel],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) switchNow?.();
  }

  /** Offers the release's page instead, when this copy cannot update itself (`why`), or the update failed. */
  async function offerReleasePage(release: UpdateRelease, message: string, detail: string): Promise<void> {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      message,
      detail,
      buttons: [t.openDownloadPage, t.cancel],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) void shell.openExternal(release.page);
  }

  /** Takes a pre-update DB snapshot (native or WSL2) after the server has stopped. */
  async function takePreUpdateSnapshot(activeRuntime: 'wsl' | 'native'): Promise<RollbackDbSnapshot | undefined> {
    try {
      if (process.platform === 'win32' && activeRuntime === 'wsl') {
        const wslSnap = await snapshotWslDb(wslHost(env));
        if (!wslSnap) return undefined;
        return {
          file: wslSnap.file,
          runtime: 'wsl',
          schemaVersion: wslSnap.schemaVersion,
        };
      }
      return snapshotNativeDb({ dataDir: nativeDataDir() });
    } catch (err) {
      log.write(`[app] pre-update DB snapshot skipped: ${(err as Error).message}\n`);
      return undefined;
    }
  }

  /**
   * Updates to `update` (update.ts): asks first, downloads and checks the installer, waits until no
   * conversation has agents at work (or the user switches at once), keeps a rollback snapshot of the
   * previous version and DB, puts the new version in place, then quits and the new one starts.
   */
  async function installUpdate(): Promise<void> {
    if (transitionBusy) return;
    transitionBusy = true;
    try {
      await runUpdate();
    } finally {
      transitionBusy = false;
    }
  }

  /** Rolls back to the previous version kept from the last update (`rollback.ts`). */
  async function rollbackVersion(o?: { skipConfirm?: boolean; preferRestoreDb?: boolean }): Promise<void> {
    if (transitionBusy) return;
    transitionBusy = true;
    try {
      await runRollback(o);
    } finally {
      transitionBusy = false;
    }
  }

  async function runUpdate(): Promise<void> {
    const release = update;
    if (!release || updating || !isReleaseCoveredByLicense(release.version, licenseUpdatesUntil)) return;
    const system = updateSystem(process.platform, process.arch);
    const asset = system ? release.assets[system] : undefined;
    const plan = installPlan({
      platform: process.platform,
      packaged: app.isPackaged,
      execPath: process.execPath,
      appImage: process.env.APPIMAGE,
      asset,
    });
    if (plan.kind === 'manual' || !asset) {
      await offerReleasePage(release, t.updateManual, t.updateManualDetail(plan.kind === 'manual' ? plan.why : 'no-installer'));
      return;
    }
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: t.updateConfirm(release.version),
      detail: t.updateConfirmDetail,
      buttons: [t.updateNow, t.whatChanged, t.cancel],
      defaultId: 0,
      cancelId: 2,
    });
    // Every change since this version, however many versions came out in between.
    if (response === 1) void shell.openExternal(changesPage(release, __RELAY_VERSION__));
    if (response !== 0) return;

    setUpdating({ kind: 'downloading', done: 0 });
    let shown = -1;
    const onProgress = (done: number) => {
      const percent = Math.floor(done * 100);
      if (percent === shown) return;
      shown = percent;
      setUpdating({ kind: 'downloading', done });
    };
    const fetch: Fetch = (url, init) => net.fetch(url, init);
    const updatePool = updateConnections();
    // The copy found with the token for a private copies' repository (the installer itself when it cannot be
    // had); from the download mirror first when the app was built with one (MIRROR), counted on GitHub.
    const fromGitHub = {
      fetch,
      connections: updatePool.connections,
      locate: locateRedirect,
      source: UPDATE_SOURCE,
      mirror: MIRROR,
      tag: release.version,
      lookupSignal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      asset,
      onProgress,
    };
    let installer: string | undefined;
    let poolDisposed = false;
    const disposePool = () => {
      if (poolDisposed) return;
      poolDisposed = true;
      void updatePool.dispose();
    };
    const recordUpdateRollback = async (o: {
      activeRuntime: 'wsl' | 'native';
      kind: 'mac' | 'win' | 'linux';
      backupPath?: string;
      backupSha256?: string;
      previousAppImagePath?: string;
    }) => {
      const dbSnapshot = await takePreUpdateSnapshot(o.activeRuntime);
      if (prefs.rolledBackFrom) {
        const { rolledBackFrom: _r, ...rest } = prefs;
        prefs = rest;
        try {
          savePrefs(prefsFile, prefs);
        } catch {
          /* best effort */
        }
      }
      try {
        saveRollbackState(userData, {
          format: 1,
          previousVersion: __RELAY_VERSION__,
          previousSemver: app.getVersion(),
          updatedToVersion: release.version,
          updatedToSemver: release.semver,
          updatedAt: Date.now(),
          kind: o.kind,
          ...(o.backupPath ? { backupPath: o.backupPath } : {}),
          ...(o.backupSha256 ? { backupSha256: o.backupSha256 } : {}),
          ...(o.previousAppImagePath ? { previousAppImagePath: o.previousAppImagePath } : {}),
          ...(dbSnapshot ? { dbSnapshot } : {}),
          pendingVerification: true,
        });
      } catch (err) {
        log.write(`[app] could not persist rollback state: ${(err as Error).message}\n`);
      }
    };
    try {
      if (plan.kind === 'linux') {
        // Downloaded next to the AppImage, so that putting it in place is a rename.
        const target = appImageTarget(plan.appImage, asset.name, __RELAY_VERSION__);
        const downloaded = appImageDownload(plan.appImage, asset.name);
        try {
          await downloadUpdate({ ...fromGitHub, to: downloaded });
        } finally {
          disposePool();
        }
        setUpdating({ kind: 'installing' });
        if (!(await waitForConversations())) return;
        let appBackup: { backupPath: string; sha256: string } | undefined;
        try {
          appBackup = await backupAppImage(plan.appImage, userData);
        } catch (err) {
          log.write(`[app] could not back up previous AppImage: ${(err as Error).message}\n`);
        }
        placeAppImage(downloaded, target, plan.appImage);
        if (process.platform === 'linux' && isAutostartOn(autostartFile(process.env, homedir())))
          writeAutostart([target, ...relaunchArgs()]);
        await finishUpdate(relaunchCommand('linux', process.pid, target, relaunchEnv(process.env), relaunchArgs()), {
          beforeSpawn: async (activeRuntime) => {
            await recordUpdateRollback({
              activeRuntime,
              kind: 'linux',
              backupPath: appBackup?.backupPath,
              backupSha256: appBackup?.sha256,
              previousAppImagePath: plan.appImage,
            });
          },
        });
        return;
      }
      mkdirSync(updatesDir, { recursive: true });
      installer = join(updatesDir, asset.name);
      try {
        await downloadUpdate({ ...fromGitHub, to: installer });
      } finally {
        disposePool();
      }
      setUpdating({ kind: 'installing' });
      if (plan.kind === 'mac') {
        await stageMacApp({ dmg: installer, app: plan.app, bundleId: APP_ID, semver: release.semver, env });
        // Staged and checked: swapped only once the conversations are done (the running app's files
        // stay where they are until then), while the server still runs: a swap that fails leaves
        // everything as it was.
        if (!(await waitForConversations())) return;
        const previousBundle = swapMacApp(plan.app, { keepPrevious: true });
        await finishUpdate(relaunchCommand('darwin', process.pid, plan.app, process.env), {
          beforeSpawn: async (activeRuntime) => {
            await recordUpdateRollback({
              activeRuntime,
              kind: 'mac',
              backupPath: previousBundle,
            });
          },
        });
      } else {
        await verifyWindowsInstaller({ installer, currentExe: process.execPath, env: process.env });
        if (!(await waitForConversations())) return;
        let preSnapshot: RollbackDbSnapshot | undefined;
        await finishUpdate(
          { bin: installer, args: WINDOWS_INSTALLER_ARGS, env: process.env },
          {
            beforeSpawn: async (activeRuntime) => {
              preSnapshot = await takePreUpdateSnapshot(activeRuntime);
            },
            // Commit the Windows installer cache & rollback manifest only after NSIS has spawned
            // (NSIS --updated waits for this process to exit before modifying $INSTDIR).
            afterSpawn: async () => {
              let winCache: { previousPath?: string; previousSha256?: string } = {};
              if (asset.sha256 && installer) {
                try {
                  winCache = await cacheWindowsInstallers({
                    userData,
                    currentVersion: __RELAY_VERSION__,
                    currentSemver: app.getVersion(),
                    nextVersion: release.version,
                    nextSemver: release.semver,
                    nextInstaller: installer,
                    nextSha256: asset.sha256,
                    nextAssetName: asset.name,
                  });
                } catch (err) {
                  log.write(`[app] could not cache Windows installer for rollback: ${(err as Error).message}\n`);
                }
              }
              if (prefs.rolledBackFrom) {
                const { rolledBackFrom: _r, ...rest } = prefs;
                prefs = rest;
                try {
                  savePrefs(prefsFile, prefs);
                } catch {
                  /* best effort */
                }
              }
              try {
                saveRollbackState(userData, {
                  format: 1,
                  previousVersion: __RELAY_VERSION__,
                  previousSemver: app.getVersion(),
                  updatedToVersion: release.version,
                  updatedToSemver: release.semver,
                  updatedAt: Date.now(),
                  kind: 'win',
                  ...(winCache.previousPath ? { backupPath: winCache.previousPath } : {}),
                  ...(winCache.previousSha256 ? { backupSha256: winCache.previousSha256 } : {}),
                  ...(preSnapshot ? { dbSnapshot: preSnapshot } : {}),
                  pendingVerification: true,
                });
              } catch (err) {
                log.write(`[app] could not persist rollback state: ${(err as Error).message}\n`);
              }
            },
          },
        );
      }
    } catch (err) {
      disposePool();
      setUpdating(undefined);
      const failure = err instanceof UpdateError ? err.failure : 'download';
      // On a Mac, the downloaded .dmg still installs by hand (App Management may keep an app from replacing itself).
      const byHand = plan.kind === 'mac' && failure === 'replace' && installer && existsSync(installer);
      if (byHand) void shell.openPath(installer!);
      await offerReleasePage(
        release,
        t.updateFailed,
        `${t.updateFailedDetail(failure)}${byHand ? `\n\n${t.updateOpenedInstaller}` : ''}\n\n${(err as Error).message}`.trim(),
      );
    }
  }

  /**
   * Executes a rollback to `rollbackRecord.previousVersion` across macOS, Linux, and Windows (including
   * online fallback when the previous Windows installer wasn't cached yet, and optional DB snapshot
   * restore when the SQLite schema advanced).
   */
  async function runRollback(o: { skipConfirm?: boolean; preferRestoreDb?: boolean } = {}): Promise<void> {
    const record = rollbackRecord;
    if (!record || updating) return;
    const macApp = process.platform === 'darwin' && app.isPackaged ? macAppOf(process.execPath) : undefined;
    const appImage = process.platform === 'linux' && app.isPackaged ? process.env.APPIMAGE : undefined;
    const validation = validateRollbackRecord(record, {
      platform: process.platform,
      packaged: app.isPackaged,
      currentVersion: __RELAY_VERSION__,
      currentSemver: app.getVersion(),
      userData,
      macApp,
      appImage,
    });
    if (!validation.valid) {
      rollbackRecord = undefined;
      rollbackOffline = false;
      updateTray();
      tellServer();
      return;
    }

    // Check whether the live database schema has advanced since the pre-update snapshot.
    let liveSchema: number | undefined;
    if (record.dbSnapshot) {
      try {
        liveSchema =
          record.dbSnapshot.runtime === 'wsl'
            ? await readWslDbSchemaVersion(wslHost(env))
            : readSqliteUserVersion(join(nativeDataDir(), 'relay.db'));
      } catch {
        liveSchema = undefined;
      }
    }
    const schemaChanged = hasSchemaAdvanced(liveSchema, record.dbSnapshot?.schemaVersion);

    let restoreDb = false;
    if (!o.skipConfirm) {
      if (schemaChanged && record.dbSnapshot) {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: t.rollbackConfirm(record.previousVersion),
          detail: t.rollbackSchemaChangedDetail(__RELAY_VERSION__, record.previousVersion),
          buttons: [t.rollbackRestoreDb, t.rollbackKeepDb, t.cancel],
          defaultId: 0,
          cancelId: 2,
        });
        if (response === 0) restoreDb = true;
        else if (response === 1) restoreDb = false;
        else return;
      } else {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          message: t.rollbackConfirm(record.previousVersion),
          detail: validation.offline ? t.rollbackConfirmDetail : t.rollbackConfirmOnlineDetail,
          buttons: [t.rollbackNow, t.cancel],
          defaultId: 0,
          cancelId: 1,
        });
        if (response !== 0) return;
      }
    } else {
      // Crash-on-launch recovery (pendingVerification): always restore the pre-update DB snapshot
      // (after saving a safety copy of the current DB) as promised in the error dialog.
      restoreDb = Boolean(o.preferRestoreDb && record.dbSnapshot);
    }

    const restoreDatabaseIfNeeded = async () => {
      if (!restoreDb || !record.dbSnapshot) return;
      try {
        if (record.dbSnapshot.runtime === 'wsl') {
          await restoreWslDb(wslHost(env), {
            updatedToVersion: record.updatedToVersion,
          });
        } else {
          restoreNativeDb({
            dataDir: nativeDataDir(),
            snapshot: record.dbSnapshot,
            updatedToVersion: record.updatedToVersion,
          });
        }
      } catch (err) {
        throw err instanceof UpdateError ? err : new UpdateError('replace', (err as Error).message);
      }
    };

    const markRolledBack = () => {
      prefs = { ...prefs, rolledBackFrom: __RELAY_VERSION__ };
      try {
        savePrefs(prefsFile, prefs);
      } catch {
        /* best effort */
      }
      clearRollbackState(userData);
      rollbackRecord = undefined;
      rollbackOffline = false;
    };

    let poolDisposed = false;
    let updatePool: ReturnType<typeof updateConnections> | undefined;
    const disposePool = () => {
      if (poolDisposed || !updatePool) return;
      poolDisposed = true;
      void updatePool.dispose();
    };

    try {
      if (record.kind === 'mac' && macApp && record.backupPath) {
        setUpdating({ kind: 'rolling-back', phase: 'restoring' });
        await verifyMacBundle({
          bundle: record.backupPath,
          currentApp: macApp,
          bundleId: APP_ID,
          semver: record.previousSemver,
          env,
        });
        if (!(await waitForConversations({ rollback: true }))) return;
        let swapped = false;
        await finishUpdate(relaunchCommand('darwin', process.pid, macApp, process.env), {
          beforeSpawn: async () => {
            // Swap binary first (keeping .old) so a failed swap never touches the database.
            rollbackMacApp(macApp, { keepOld: true });
            swapped = true;
            await restoreDatabaseIfNeeded();
          },
          onError: () => {
            if (swapped) undoRollbackMacApp(macApp);
          },
          afterSpawn: async () => {
            markRolledBack();
            removeMacLeftovers(macApp, { keepPrevious: false });
          },
        });
        return;
      }

      if (record.kind === 'linux' && appImage && record.backupPath && record.backupSha256) {
        setUpdating({ kind: 'rolling-back', phase: 'restoring' });
        const { staged, target } = await stageRollbackAppImage({
          backupPath: record.backupPath,
          expectedSha256: record.backupSha256,
          currentAppImage: appImage,
          previousAppImagePath: record.previousAppImagePath,
        });
        if (!(await waitForConversations({ rollback: true }))) {
          rmSync(staged, { force: true });
          return;
        }
        let placed = false;
        await finishUpdate(relaunchCommand('linux', process.pid, target, relaunchEnv(process.env), relaunchArgs()), {
          beforeSpawn: async () => {
            // Replace the AppImage first so a replace failure never touches the database.
            placeAppImage(staged, target, appImage);
            placed = true;
            await restoreDatabaseIfNeeded();
          },
          onError: () => {
            if (!placed) rmSync(staged, { force: true });
          },
          afterSpawn: async () => {
            if (process.platform === 'linux' && isAutostartOn(autostartFile(process.env, homedir())))
              writeAutostart([target, ...relaunchArgs()]);
            markRolledBack();
          },
        });
        return;
      }

      if (record.kind === 'win') {
        mkdirSync(updatesDir, { recursive: true });
        let installer: string;
        let installerSha256: string;
        let installerAssetName: string;
        if (validation.offline && record.backupPath && record.backupSha256 && existsSync(record.backupPath)) {
          setUpdating({ kind: 'rolling-back', phase: 'restoring' });
          installerAssetName = `Harness-Relay-${sanitizeVersionSegment(record.previousVersion)}-rollback.exe`;
          installer = join(updatesDir, installerAssetName);
          // Copy first, then verify SHA-256 and Authenticode on the exact copy being executed.
          copyFileSync(record.backupPath, installer);
          await verifyCachedWindowsInstaller(installer, record.backupSha256);
          installerSha256 = record.backupSha256;
        } else {
          // Online fallback: fetch the official release for `record.previousVersion` from Mirror / GitHub.
          setUpdating({ kind: 'rolling-back', phase: 'downloading', done: 0 });
          let shown = -1;
          const onProgress = (done: number) => {
            const percent = Math.floor(done * 100);
            if (percent === shown) return;
            shown = percent;
            setUpdating({ kind: 'rolling-back', phase: 'downloading', done });
          };
          const fetch: Fetch = (url, init) => net.fetch(url, init);
          let prevRelease: UpdateRelease | undefined;
          try {
            prevRelease = await fetchReleaseByTag(fetch, {
              tag: record.previousVersion,
              source: UPDATE_SOURCE,
              signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
            });
          } catch (err) {
            throw err instanceof UpdateError ? err : new UpdateError('download', (err as Error).message);
          }
          const system = updateSystem(process.platform, process.arch);
          const asset = system ? prevRelease?.assets[system] : undefined;
          if (!prevRelease || !asset || !asset.sha256) {
            throw new UpdateError('download', `no verified installer found for ${record.previousVersion}`);
          }
          installerAssetName = asset.name;
          installerSha256 = asset.sha256;
          installer = join(updatesDir, asset.name);
          updatePool = updateConnections();
          try {
            await downloadUpdate({
              fetch,
              connections: updatePool.connections,
              locate: locateRedirect,
              source: UPDATE_SOURCE,
              mirror: MIRROR,
              tag: prevRelease.version,
              lookupSignal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
              asset,
              to: installer,
              onProgress,
            });
          } finally {
            disposePool();
          }
          setUpdating({ kind: 'rolling-back', phase: 'restoring' });
        }
        await verifyWindowsInstaller({ installer, currentExe: process.execPath, env: process.env });
        if (!(await waitForConversations({ rollback: true }))) return;
        await finishUpdate(
          { bin: installer, args: WINDOWS_INSTALLER_ARGS, env: process.env },
          {
            beforeSpawn: async () => {
              await restoreDatabaseIfNeeded();
            },
            // Only commit installer cache & clear rollback state after NSIS has spawned.
            afterSpawn: async () => {
              try {
                recordRolledBackWindowsInstaller({
                  userData,
                  version: record.previousVersion,
                  semver: record.previousSemver,
                  installerPath: installer,
                  sha256: installerSha256,
                  assetName: installerAssetName,
                });
              } catch (err) {
                log.write(`[app] could not update cached Windows installer during rollback: ${(err as Error).message}\n`);
              }
              markRolledBack();
            },
          },
        );
      }
    } catch (err) {
      disposePool();
      setUpdating(undefined);
      const failure = err instanceof UpdateError ? err.failure : 'replace';
      const page = releaseTagPage(record.previousVersion);
      const { response } = await dialog.showMessageBox({
        type: 'error',
        message: t.rollbackFailed,
        detail: `${t.rollbackFailedDetail(failure)}\n\n${(err as Error).message}`.trim(),
        buttons: [t.openDownloadPage, t.ok],
        defaultId: 1,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(page);
    }
  }

  /**
   * Stops the server, runs `beforeSpawn` (while the database is cleanly closed), starts what brings up
   * the target version once this app exits, runs `afterSpawn` bookkeeping (while the spawned relauncher
   * or NSIS waits for this process to exit), and exits. If `beforeSpawn` or `spawnDetached` throws, runs
   * `onError` and restarts the server cleanly.
   */
  async function finishUpdate(
    { bin, args, env: childEnv }: StartCommand,
    hooks?: {
      beforeSpawn?: (activeRuntime: 'wsl' | 'native') => Promise<void>;
      afterSpawn?: (activeRuntime: 'wsl' | 'native') => Promise<void>;
      onError?: () => void;
    },
  ): Promise<void> {
    const activeRuntime = runtime;
    quitting = true;
    await stopServer();
    try {
      await hooks?.beforeSpawn?.(activeRuntime);
      await spawnDetached(bin, args, childEnv);
    } catch (err) {
      try {
        hooks?.onError?.();
      } catch {
        /* best effort */
      }
      // Nothing started the target version: run on as before.
      quitting = false;
      setUpdating(undefined);
      await startServer({ openWindow: false });
      throw err instanceof UpdateError ? err : new UpdateError('start', (err as Error).message);
    }
    try {
      await hooks?.afterSpawn?.(activeRuntime);
    } catch (err) {
      log.write(`[app] post-spawn transition bookkeeping warning: ${(err as Error).message}\n`);
    }
    setKeepAwake(false);
    log.close();
    app.exit(0);
  }

  /** The arguments the new version starts with: this one's, but not the one that starts it hidden at login. */
  function relaunchArgs(): string[] {
    return process.argv.slice(1).filter((a) => a === '--no-sandbox');
  }

  // --- Open at login ------------------------------------------------------------------------

  function appCommand(): string[] {
    const command = launchCommand({
      execPath: process.execPath,
      appImage: process.env.APPIMAGE,
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
    });
    // An AppImage that only starts without Chromium's sandbox (Ubuntu 24.04) must start so at login too.
    return process.argv.includes('--no-sandbox') ? [...command, '--no-sandbox'] : command;
  }

  /** Cached OS login-item state so high-frequency `updateTray()` calls (e.g. 1% download ticks) skip synchronous OS/FS queries. */
  let cachedOpenAtLogin: boolean | undefined;
  function openAtLogin(refresh = false): boolean {
    if (!refresh && cachedOpenAtLogin !== undefined) return cachedOpenAtLogin;
    if (process.platform === 'linux') return (cachedOpenAtLogin = isAutostartOn(autostartFile(process.env, homedir())));
    const [path, ...args] = appCommand();
    const settings =
      process.platform === 'win32' ? app.getLoginItemSettings({ path, args: [...args, HIDDEN_ARG] }) : app.getLoginItemSettings();
    return (cachedOpenAtLogin = settings.openAtLogin);
  }

  /** Linux: the autostart entry that starts `command` hidden at login. */
  function writeAutostart(command: string[]): void {
    const entry = desktopEntry({ name: 'Harness Relay', comment: t.open, icon: 'harness-relay', exec: [...command, HIDDEN_ARG] });
    setAutostart(autostartFile(process.env, homedir()), true, entry);
  }

  /**
   * Linux: an autostart entry that is on is written again at each start, so that it starts the
   * AppImage this app runs from (a new one downloaded by hand has another name).
   */
  function refreshAutostart(): void {
    if (process.platform !== 'linux' || !process.env.APPIMAGE || !isAutostartOn(autostartFile(process.env, homedir()))) return;
    try {
      writeAutostart(appCommand());
    } catch {
      /* left as it is */
    }
  }

  /** Writes the OS login-item / Linux XDG autostart setting without showing any dialog. */
  function writeOpenAtLogin(on: boolean): { needsApproval: boolean } {
    if (process.platform === 'linux') {
      if (on) writeAutostart(appCommand());
      else setAutostart(autostartFile(process.env, homedir()), false, '');
      return { needsApproval: false };
    }
    if (process.platform === 'win32') {
      const [path, ...args] = appCommand();
      app.setLoginItemSettings({ openAtLogin: on, path, args: [...args, HIDDEN_ARG] });
      return { needsApproval: false };
    }
    app.setLoginItemSettings({ openAtLogin: on });
    return { needsApproval: on && app.getLoginItemSettings().status === 'requires-approval' };
  }

  /** Persists `openAtLoginInitialized: true` once so startup never overrides a later opt-out. */
  function markOpenAtLoginInitialized(): void {
    if (prefs.openAtLoginInitialized) return;
    prefs = { ...prefs, openAtLoginInitialized: true };
    try {
      savePrefs(prefsFile, prefs);
    } catch {
      /* kept for this run */
    }
  }

  /**
   * Enables "Open at login" once by default on fresh desktop installs, without overriding existing
   * installs or a user who later turns it off (in the tray menu or OS settings).
   */
  function initDefaultOpenAtLogin(): void {
    const hasExistingInstall =
      existsSync(join(nativeDataDir(), 'relay.db')) ||
      existsSync(join(userData, 'data', 'relay.db')) ||
      Boolean(prefs.wslRan) ||
      Boolean(prefs.defaultFolder);
    let decision = resolveDefaultOpenAtLogin({
      initialized: Boolean(prefs.openAtLoginInitialized),
      currentlyOn: openAtLogin(true),
      hasExistingInstall,
    });
    if (decision.enableInOs) {
      let enableOk = false;
      try {
        writeOpenAtLogin(true);
        enableOk = true;
      } catch {
        enableOk = false;
      }
      cachedOpenAtLogin = undefined;
      decision = finalizeDefaultOpenAtLogin(decision, enableOk);
    }
    if (decision.persistInitialized) markOpenAtLoginInitialized();
  }

  async function setOpenAtLogin(on: boolean): Promise<void> {
    const { needsApproval } = writeOpenAtLogin(on);
    if (needsApproval) {
      await dialog.showMessageBox({ type: 'info', message: t.loginItemApproval, detail: t.loginItemApprovalDetail, buttons: [t.ok] });
    }
    markOpenAtLoginInitialized();
    cachedOpenAtLogin = undefined;
    openAtLogin(true);
    updateTray();
  }

  function setKeepAwake(on: boolean): void {
    if (on && awake === undefined) awake = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && awake !== undefined) {
      powerSaveBlocker.stop(awake);
      awake = undefined;
    }
  }

  // --- The menu -----------------------------------------------------------------------------

  function statusLabel(state: ServerState): string {
    if (wslPhase === 'elevating') return t.wslElevating;
    if (wslPhase === 'migrating') return t.wslMigrating;
    if (wslPreparing || wslPhase === 'preparing') return t.wslPreparing;
    if (starting || state.kind === 'starting') return t.starting;
    if (state.kind === 'running') {
      if (runtime === 'wsl') return t.runningInWsl(state.url);
      if (wslPhase === 'reboot-required') return t.wslRebootRequired;
      return t.running(state.url);
    }
    if (state.kind === 'stopping') return t.stopping;
    return t.stopped;
  }

  /**
   * The tray menu as it should be now. Always the same items, by id, shown or hidden, so that an open
   * menu can be changed in place (traymenu.ts).
   */
  function trayTemplate(): MenuItemConstructorOptions[] {
    const state = supervisor.state;
    const running = state.kind === 'running' && !starting;
    const stopped = state.kind === 'stopped' && !starting;
    const phone = running ? phoneUrl : undefined;
    return [
      { id: 'status', label: statusLabel(state), enabled: false },
      { id: 'open', label: t.open, enabled: running, click: () => void openWindow() },
      { id: 'browser', label: t.openInBrowser, enabled: running, click: () => void openBrowser() },
      {
        id: 'proactive-capture',
        label: t.proactiveCaptureNow,
        visible: running && proactiveEnabled,
        click: () => void proactiveCapture.capture('hotkey'),
      },
      {
        id: 'proactive-toggle',
        label: proactivePaused ? t.proactiveResume : t.proactivePause,
        visible: running && proactiveEnabled && !proactiveBlocked,
        click: () => {
          supervisor.tell({ type: 'proactive-user-action', action: proactivePaused ? 'resume' : 'pause' });
        },
      },
      { type: 'separator' },
      { id: 'share', label: t.shareWithPhone, enabled: running, click: () => void shareWithPhone() },
      { id: 'phone', label: t.copyPhoneAddress(phone ?? ''), visible: !!phone, click: () => phoneUrl && clipboard.writeText(phoneUrl) },
      { type: 'separator' },
      { id: 'login', label: t.openAtLogin, type: 'checkbox', checked: openAtLogin(), click: (item) => void setOpenAtLogin(item.checked) },
      {
        id: 'awake',
        label: t.keepAwake,
        type: 'checkbox',
        checked: prefs.keepAwake,
        click: (item) => {
          prefs = { ...prefs, keepAwake: item.checked };
          savePrefs(prefsFile, prefs);
          setKeepAwake(item.checked);
          updateTray();
        },
      },
      {
        id: 'wsl',
        label: t.runInWsl,
        type: 'checkbox',
        visible: process.platform === 'win32',
        checked: process.platform === 'win32' && wantsWsl(),
        enabled: !starting && !wslPreparing && !wslSetupBusy && !wslDockerBusy,
        click: (item) => void chooseRuntime(item.checked),
      },
      { type: 'separator' },
      {
        id: 'data',
        label: t.openDataFolder,
        click: () => {
          const dir = started?.RELAY_DATA_DIR ?? join(userData, 'data');
          void shell.openPath(existsSync(dir) ? dir : userData);
        },
      },
      { id: 'log', label: t.showLog, click: () => void shell.openPath(logFile) },
      { id: 'start', label: t.start, visible: stopped, click: () => void startServer({ openWindow: true, freshEnv: true }) },
      { id: 'restart', label: t.restart, visible: !stopped, enabled: running && !wslDockerBusy, click: () => void restartServer(true) },
      { type: 'separator' },
      { id: 'version', label: `${t.version} ${__RELAY_VERSION__}`, enabled: false },
      { id: 'update-status', label: updating ? updatingLabel(updating) : '', enabled: false, visible: !!updating },
      {
        id: 'update-offer',
        label: update ? t.updateTo(update.version) : '',
        visible: !updating && !!update && isReleaseCoveredByLicense(update.version, licenseUpdatesUntil),
        click: () => void installUpdate(),
      },
      {
        id: 'rollback-offer',
        label: rollbackRecord ? t.rollbackTo(rollbackRecord.previousVersion) : '',
        visible: !updating && !!rollbackRecord,
        click: () => void rollbackVersion(),
      },
      {
        id: 'update-switch',
        label: updating?.kind === 'rolling-back' ? t.rollbackSwitchNow : t.updateSwitchNow,
        visible: updating?.kind === 'waiting' || (updating?.kind === 'rolling-back' && updating.phase === 'waiting'),
        click: () => void confirmSwitchNow(),
      },
      { id: 'quit', label: t.quit, click: () => app.quit() },
    ];
  }

  function updateTray(): void {
    if (!tray) return;
    tray.setToolTip(`Harness Relay ${__RELAY_VERSION__}${updating ? `\n${updatingLabel(updating)}` : ''}`);
    const template = trayTemplate();
    const text = menuText(template);
    // An open menu keeps showing what it showed (macOS, Windows): changed in place, and opened again to show it.
    if (trayMenu && liveMenu?.isOpen && patchMenu((id) => trayMenu!.getMenuItemById(id), template)) {
      trayShows = text;
      liveMenu.changed(text);
      return;
    }
    // Skip rebuilding and reassigning the native Menu when nothing in the template actually changed.
    if (trayMenu && trayShows === text) return;
    const menu = Menu.buildFromTemplate(template);
    if (liveMenu) {
      const live = liveMenu;
      menu.on('menu-will-show', () => {
        if (menu !== trayMenu) return;
        // Record LiveMenu open state FIRST so any external openAtLogin change patches the open menu in place
        // instead of replacing `trayMenu` while this menu is opening (which would strand `liveMenu.isOpen`).
        if (live.opened(trayShows) && process.platform === 'win32') menuAnchor = screen.getCursorScreenPoint();
        const was = cachedOpenAtLogin;
        if (openAtLogin(true) !== was) updateTray();
      });
      menu.on('menu-will-close', () => {
        if (menu === trayMenu) live.closed();
      });
    } else {
      menu.on('menu-will-show', () => {
        if (menu !== trayMenu) return;
        const was = cachedOpenAtLogin;
        if (openAtLogin(true) !== was) updateTray();
      });
    }
    trayMenu = menu;
    trayShows = text;
    tray.setContextMenu(menu);
  }

  /**
   * Closes the open tray menu and opens it again, as it is now (LiveMenu): a moment later, once the
   * closing menu's loop has ended (traymenu.ts, `REOPEN_DELAY_MS`).
   */
  function reopenTray(): void {
    if (!tray || !trayMenu) return;
    tray.closeContextMenu();
    setTimeout(() => {
      if (!tray || !trayMenu || quitting) return;
      if (process.platform === 'win32' && menuAnchor) tray.popUpContextMenu(trayMenu, menuAnchor);
      else tray.popUpContextMenu();
    }, REOPEN_DELAY_MS);
  }

  function createTray(): void {
    const { path: iconPath, template } = trayIconPath({ platform: process.platform, appPath });
    const image = nativeImage.createFromPath(iconPath);
    if (template) image.setTemplateImage(true);
    tray = new Tray(image);
    // On Windows a click opens the chat; the menu is on the right button.
    if (process.platform === 'win32') {
      tray.on('click', () => void (supervisor.state.kind === 'running' && !starting ? openWindow() : tray?.popUpContextMenu()));
    }
    cachedOpenAtLogin = undefined;
    openAtLogin(true);
    updateTray();
  }

  /**
   * The chat window's menu bar: the app's own items, editing (the shortcuts for copy and paste work in
   * a window on macOS only through it), zoom, and the window. In the user's language.
   */
  function appMenu(): Menu {
    const mac = process.platform === 'darwin';
    const app_: MenuItemConstructorOptions = mac
      ? {
          label: 'Harness Relay',
          submenu: [
            { label: t.mAbout, role: 'about' },
            { type: 'separator' },
            { label: t.openInBrowser, click: () => void openBrowser() },
            { type: 'separator' },
            { label: t.mHide, role: 'hide' },
            { label: t.mHideOthers, role: 'hideOthers' },
            { label: t.mShowAll, role: 'unhide' },
            { type: 'separator' },
            { label: t.quit, accelerator: 'Command+Q', click: () => app.quit() },
          ],
        }
      : {
          label: 'Harness Relay',
          submenu: [
            { label: t.openInBrowser, click: () => void openBrowser() },
            { type: 'separator' },
            { label: t.quit, accelerator: 'Ctrl+Q', click: () => app.quit() },
          ],
        };
    return Menu.buildFromTemplate([
      app_,
      {
        label: t.mEdit,
        submenu: [
          { label: t.mUndo, role: 'undo' },
          { label: t.mRedo, role: 'redo' },
          { type: 'separator' },
          { label: t.mCut, role: 'cut' },
          { label: t.mCopy, role: 'copy' },
          { label: t.mPaste, role: 'paste' },
          { label: t.mSelectAll, role: 'selectAll' },
        ],
      },
      {
        label: t.mView,
        submenu: [
          { label: t.mReload, role: 'reload' },
          { type: 'separator' },
          { label: t.mActualSize, role: 'resetZoom' },
          { label: t.mZoomIn, role: 'zoomIn' },
          { label: t.mZoomOut, role: 'zoomOut' },
          { type: 'separator' },
          { label: t.mFullScreen, role: 'togglefullscreen' },
        ],
      },
      {
        label: t.mWindow,
        submenu: [
          { label: t.mMinimize, role: 'minimize' },
          { label: t.mClose, role: 'close' },
        ],
      },
    ]);
  }

  /** What the window's pages may use: the microphone and the clipboard, for the server's own pages. */
  function permissions(): void {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      const server = serverUrl();
      const url = details.requestingUrl ?? contents.getURL();
      const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
      if (!server || !permissionAllowed(permission, url, server, mediaTypes)) return callback(false);
      // Keep display-capture restricted to the top frame (the display media handler below checks it again).
      if (permission === 'display-capture' && 'isMainFrame' in details && details.isMainFrame === false) return callback(false);
      // macOS asks the user once whether Harness Relay may use the microphone (Info.plist says why).
      if (permission === 'media' && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
        void systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false));
        return;
      }
      callback(true);
    });
    ses.setPermissionCheckHandler((_contents, permission, origin, details) =>
      permissionChecked(permission, origin, serverUrl(), (details as { mediaType?: string }).mediaType),
    );
    // Meeting notes: capture system/meeting audio (loopback) and optional screen frames for the server's own pages.
    // On macOS 15+ the answer opens macOS's own picker (ScreenCaptureKit) and adds the system's audio (Core Audio
    // taps): not through Electron's `useSystemPicker` option, which answers with the video alone, so no audio
    // track would ever arrive. On Windows, Linux, and macOS < 15, the handler opens our own picker modal.
    let pickingDisplay = false;
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      let answered = false;
      const reply = (streams: Electron.Streams) => {
        if (answered) return;
        answered = true;
        try {
          callback(streams);
        } catch {
          /* frame destroyed before the user picked a source */
        }
      };
      const frame = request.frame;
      if (!frame || frame !== frame.top) return reply({});
      const decision = displayMediaDecision(frame.url, serverUrl(), process.platform);
      if (decision === 'deny') return reply({});
      const wantAudio = decision === 'loopback' && request.audioRequested !== false;
      if (macSystemPickerAvailable(process.platform, process.getSystemVersion())) {
        return reply(displayStreams(macSystemPickerSource(), wantAudio));
      }
      if (pickingDisplay) return reply({});
      pickingDisplay = true;
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 320, height: 180 },
          fetchWindowIcons: true,
        });
        if (!sources.length) return reply({});
        // On Linux under Wayland the system's own dialog asked already, and only its choice came back.
        const chosen = chosenWithoutPicker(process.platform, sources);
        if (chosen) return reply(displayStreams(chosen, wantAudio));
        const source = await pickDisplaySource({
          BrowserWindow,
          parent: win,
          sources,
          dark: nativeTheme.shouldUseDarkColors,
          lang: appLang(prefs.lang, app.getPreferredSystemLanguages()),
          ...(winIcon ? { icon: winIcon } : {}),
          labels: {
            title: t.pickDisplayTitle,
            screens: t.pickDisplayScreens,
            windows: t.pickDisplayWindows,
            share: t.pickDisplayShare,
            cancel: t.cancel,
            empty: t.pickDisplayEmpty,
            ...(wantAudio ? { audioNote: t.pickDisplayAudioNote } : {}),
          },
        });
        if (!source) return reply({});
        reply(displayStreams(source, wantAudio));
      } catch {
        reply({});
      } finally {
        pickingDisplay = false;
      }
    });
  }

  // --- Life cycle ---------------------------------------------------------------------------

  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  app.setAboutPanelOptions({ applicationName: 'Harness Relay', applicationVersion: __RELAY_VERSION__, version: '' });
  // Closing the chat's window leaves the app (and the server, for the phone) running in the tray.
  app.on('window-all-closed', () => {});

  app.on('second-instance', () => void reopen());
  // On macOS, opening the app again activates the running one (no second instance starts).
  app.on('activate', () => {
    if (launched) void reopen();
  });

  // Stop the server (and with it every agent) before the app goes away. app.exit() does not come back here.
  app.on('before-quit', (event) => {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    proactiveCapture.stop();
    if (proactiveToastWindow && !proactiveToastWindow.isDestroyed()) proactiveToastWindow.destroy();
    void stopServer().finally(() => {
      setKeepAwake(false);
      log.close();
      app.exit(0);
    });
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());

  void app.whenReady().then(async () => {
    app.dock?.hide();
    Menu.setApplicationMenu(appMenu());
    permissions();
    // macOS and Linux: the system shuts down or restarts. Delay it, and quit (stopping the agents).
    // (Windows ends every process of the session itself, agents included.)
    powerMonitor.on('suspend', () => proactiveCapture.setSleeping(true));
    powerMonitor.on('lock-screen', () => proactiveCapture.setSleeping(true));
    powerMonitor.on('resume', () => proactiveCapture.setSleeping(false));
    powerMonitor.on('unlock-screen', () => proactiveCapture.setSleeping(false));
    powerMonitor.on('shutdown', (...args: unknown[]) => {
      (args[0] as { preventDefault?: () => void } | undefined)?.preventDefault?.();
      app.quit();
    });
    initRollbackState();
    removeUpdateLeftovers();
    repairWindowsShortcuts();
    refreshAutostart();
    initDefaultOpenAtLogin();
    createTray();
    setKeepAwake(prefs.keepAwake);
    const atLogin = startedAtLogin(
      process.argv,
      process.platform,
      process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin,
    );
    // Before the start, whose dialogs (a port in use, say) wait for the user.
    scheduleUpdateChecks();
    await startServer({ openWindow: !atLogin });
    launched = true;
  });
}

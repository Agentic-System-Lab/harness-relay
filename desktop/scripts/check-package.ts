/**
 * Checks the packaged app electron-builder left in desktop/release/ (the folder next to the installer:
 * mac-universal/, mac-arm64/, win-unpacked/, linux-unpacked/), as the Release workflow does on each
 * system before it publishes the installers, and as anyone can after `npm run desktop:dist`:
 *
 * - its fuses are set as desktop/electron-builder.yml sets them (no running as Node, its code only
 *   from its archive, checked);
 * - the server and the keyring module are in its resources (a universal Mac app holds the module's
 *   native part for both processors), and so are Harness Relay's own sandbox host, Pi's gate extension
 *   and the sandbox runtime (on Linux, with its seccomp helper executable);
 * - the repository's LICENSE is in its resources and in its archive (beside the package.json whose
 *   `license` names it), the same file;
 * - no file the server runs holds a GitHub token (`github_pat_`), and the app's own main process holds
 *   none as text: the token an app may be built with to download its updates (RELAY_UPDATES_TOKEN) goes
 *   into its main process alone, encoded. Its main process holds the repository and the token this
 *   script's own environment names (RELAY_UPDATES_REPO, RELAY_UPDATES_TOKEN; the default repository
 *   without them), encoded (src/updateSource.ts): it cannot tell what the app was built with, so it is
 *   run with the build's values, as the Release workflow and CI run it;
 * - the app passes its own check (`--smoke-test`, desktop/src/main.ts): in Electron as it ships, the
 *   server starts in a utility process, a team of claude, codex and grok answers a question (the fake
 *   CLIs of the end-to-end tests, e2e/fake-cli/, built here and given to it with `--smoke-test-clis`),
 *   it signs a sandboxed window in, and stops;
 * - on Windows with RELAY_CHECK_WSL=1 (CI's Windows job), the same check with its server in WSL2, as the
 *   app runs it there by default (`--smoke-test-wsl`): a distribution of the check's own is installed and
 *   set up (Ubuntu and Node.js downloaded), the server copied into it and started there, and the
 *   distribution removed at the end. No team answers there: the fake CLIs are programs of Windows.
 *
 * On Linux, the app needs a display: run this under xvfb-run (the Release workflow does), and the
 * app runs with --no-sandbox (a CI machine's chrome-sandbox is not set up as an installed one is).
 *
 * Usage: tsx desktop/scripts/check-package.ts [--dir <folder electron-builder wrote to>]
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFile } from '@electron/asar';
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { installFakeClis } from '../../e2e/support/fake-cli';
import {
  DESKTOP_ICONS,
  hasValidWindowsIconSet,
  inspectIcns,
  inspectIco,
  inspectPeIcons,
  LINUX_ICON_SIZES,
  packagedIconsValid,
  pngDimensions,
  REQUIRED_ICNS_TYPES,
  RUNTIME_ICON_FILES,
} from '../src/icons';
import { withoutOwnSettings } from '../src/selftest';
import { encodeUpdateSource, updateSourceFrom } from '../src/updateSource';
import { powershellExe } from '../src/wsl';
import { packagedApps } from './packaged';

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(DESKTOP, '..');

/** Fixed PowerShell script that verifies real Win32 LoadImageW + PrivateExtractIconsW render visible icons. */
const WIN32_ICON_PROBE_PS = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Drawing',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class RelayIconCheck {',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  public static extern IntPtr LoadImageW(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  public static extern uint PrivateExtractIconsW(string lpszFile, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  public static extern bool DestroyIcon(IntPtr hIcon);',
  '}',
  '"@',
  'function Assert-IconVisible([IntPtr]$hIcon, [int]$size, [string]$label) {',
  '  if ($hIcon -eq [IntPtr]::Zero) { throw "$label (${size}px): null HICON" }',
  '  $icon = $null',
  '  $bmp = $null',
  '  try {',
  '    $icon = [System.Drawing.Icon]::FromHandle($hIcon)',
  '    $bmp = $icon.ToBitmap()',
  '    if ($bmp.Width -ne $size -or $bmp.Height -ne $size) {',
  '      throw "$label (${size}px): got $($bmp.Width)x$($bmp.Height)"',
  '    }',
  '    $visible = ($bmp.GetPixel([int]($size / 2), [int]($size / 2)).A -gt 0)',
  '    for ($y = 0; $y -lt $bmp.Height -and -not $visible; $y++) {',
  '      for ($x = 0; $x -lt $bmp.Width; $x++) {',
  '        if ($bmp.GetPixel($x, $y).A -gt 0) { $visible = $true; break }',
  '      }',
  '    }',
  '    if (-not $visible) { throw "$label (${size}px): bitmap is completely transparent" }',
  '  } finally {',
  '    if ($null -ne $bmp) { $bmp.Dispose() }',
  '    if ($null -ne $icon) { $icon.Dispose() }',
  '    [void][RelayIconCheck]::DestroyIcon($hIcon)',
  '  }',
  '}',
  'foreach ($s in @(16, 32, 48, 256)) {',
  '  $hIco = [RelayIconCheck]::LoadImageW([IntPtr]::Zero, $env:RELAY_CHECK_ICO, 1, $s, $s, 0x00000010)',
  '  Assert-IconVisible $hIco $s "resources/icon.ico"',
  '  $ph = New-Object IntPtr[] 1',
  '  $iconIds = New-Object uint32[] 1',
  '  $n = [RelayIconCheck]::PrivateExtractIconsW($env:RELAY_CHECK_EXE, 0, $s, $s, $ph, $iconIds, 1, 0)',
  '  if ($n -ne 1) { throw "Harness Relay.exe (${s}px): PrivateExtractIconsW returned $n" }',
  '  Assert-IconVisible $ph[0] $s "Harness Relay.exe"',
  '}',
  'Write-Output "OK"',
].join('\n');

function verifyWin32IconsLive(icoPath: string, exePath: string): { ok: boolean; error?: string } {
  try {
    const out = execFileSync(powershellExe(process.env), ['-NoProfile', '-NonInteractive', '-Command', WIN32_ICON_PROBE_PS], {
      env: { ...process.env, RELAY_CHECK_ICO: icoPath, RELAY_CHECK_EXE: exePath },
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out === 'OK' ? { ok: true } : { ok: false, error: `unexpected probe output: ${out}` };
  } catch (err) {
    const e = err as { stderr?: string | Buffer; message?: string };
    const detail = (typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8'))?.trim() || e.message || String(err);
    return { ok: false, error: detail };
  }
}

/** The file `name` in the asar archive at `archive`, or undefined when it is not there. */
function fromArchive(archive: string, name: string): Buffer | undefined {
  try {
    return extractFile(archive, name);
  } catch {
    return undefined;
  }
}

/** A fuse's state in the binary, as @electron/fuses reads it (its FuseState: the characters '0' and '1'). */
const OFF = 48;
const ON = 49;

/** The fuses electron-builder.yml sets, as the binary must have them. */
export const EXPECTED_FUSES: Partial<Record<FuseV1Options, number>> = {
  [FuseV1Options.RunAsNode]: OFF,
  [FuseV1Options.EnableCookieEncryption]: OFF,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: OFF,
  [FuseV1Options.EnableNodeCliInspectArguments]: OFF,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: ON,
  [FuseV1Options.OnlyLoadAppFromAsar]: ON,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: OFF,
};

/**
 * Runs the app's own check, with the fake CLIs in `clis` (or, `wsl`, with its server in WSL2); resolves
 * with its report and exit code.
 */
function selfCheck(
  exe: string,
  clis: string,
  o: { wsl?: boolean; timeoutMs?: number } = {},
): Promise<{ code: number | null; report: string; written: boolean }> {
  const timeoutMs = o.timeoutMs ?? (o.wsl ? 40 * 60_000 : 180_000);
  const work = mkdtempSync(join(tmpdir(), 'relay-check-package-'));
  const report = join(work, 'report.txt');
  const args = [
    `--smoke-test=${report}`,
    ...(o.wsl ? ['--smoke-test-wsl'] : [`--smoke-test-clis=${clis}`]),
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ];
  // The developer's own Harness Relay settings (a data folder, a team size) are not the check's.
  const env = withoutOwnSettings(process.env);
  return new Promise((done) => {
    const child = spawn(exe, args, { env, stdio: ['ignore', 'ignore', 'inherit'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      let text = '';
      let written = false;
      try {
        text = readFileSync(report, 'utf8');
        written = true;
      } catch {
        text = '(no report written)\n';
      }
      rmSync(work, { recursive: true, force: true });
      done({ code, report: text, written });
    };
    child.on('exit', finish);
    child.on('error', (err) => {
      clearTimeout(timer);
      rmSync(work, { recursive: true, force: true });
      done({ code: null, report: `could not start it: ${err.message}\n`, written: false });
    });
  });
}

async function main(): Promise<number> {
  const at = process.argv.indexOf('--dir');
  const dir = at >= 0 ? resolve(process.argv[at + 1] ?? '') : join(DESKTOP, 'release');
  const apps = existsSync(dir) ? packagedApps(dir) : [];
  if (!apps.length) {
    console.error(`✗ No packaged app in ${dir}: run electron-builder (npm run desktop:dist) first.`);
    return 1;
  }
  const license = readFileSync(join(ROOT, 'LICENSE'));
  const clis = await installFakeClis();
  let failed = false;
  const check = (ok: unknown, what: string) => {
    console.log(`${ok ? '✓' : '✗'} ${what}`);
    if (!ok) failed = true;
  };
  for (const app of apps) {
    console.log(`\n${app.fuses}`);
    const wire = (await getCurrentFuseWire(app.fuses)) as unknown as Record<number, number>;
    for (const [option, state] of Object.entries(EXPECTED_FUSES)) {
      const name = FuseV1Options[Number(option)];
      check(wire[Number(option)] === state, `fuse ${name}: ${state === ON ? 'on' : 'off'}`);
    }
    const server = join(app.resources, 'server');
    const webIndex = join(server, 'web', 'index.html');
    check(
      existsSync(join(server, 'server.mjs')) && existsSync(webIndex) && readFileSync(webIndex, 'utf8').includes('<title>Harness Relay'),
      'the server and the built web app are in its resources',
    );
    const napi = join(server, 'node_modules', '@napi-rs');
    const keyring = existsSync(napi) ? readdirSync(napi) : [];
    check(
      keyring.includes('keyring') && keyring.some((n) => n.startsWith('keyring-')),
      `the keyring module is in its resources (${keyring.join(', ') || 'none'})`,
    );
    if (app.universal) {
      check(
        keyring.includes('keyring-darwin-arm64') && keyring.includes('keyring-darwin-x64'),
        'the keyring module has its native part for Apple Silicon and Intel',
      );
    }
    const runtime = join(server, 'node_modules', '@anthropic-ai', 'sandbox-runtime');
    check(
      existsSync(join(server, 'relaySandboxHost.mjs')) &&
        existsSync(join(server, 'piGate.js')) &&
        existsSync(join(runtime, 'package.json')),
      "the relay sandbox's host, Pi's gate and the sandbox runtime are in its resources",
    );
    if (process.platform === 'linux') {
      const seccomp = join(runtime, 'vendor', 'seccomp', process.arch === 'arm64' ? 'arm64' : 'x64', 'apply-seccomp');
      check(existsSync(seccomp) && (statSync(seccomp).mode & 0o111) !== 0, "the sandbox runtime's seccomp helper is executable");
    }
    const shipped = join(app.resources, 'LICENSE');
    check(existsSync(shipped) && readFileSync(shipped).equals(license), "the repository's LICENSE is in its resources");
    const archive = join(app.resources, 'app.asar');
    check(fromArchive(archive, 'LICENSE')?.equals(license), "the repository's LICENSE is in its archive, beside its package.json");
    // Runtime icons inside app.asar (every platform).
    const runtimeIconsOk = RUNTIME_ICON_FILES.every((file) => {
      const spec = DESKTOP_ICONS.find((i) => i.file === file);
      const data = fromArchive(archive, `icons/${file}`);
      const dims = data ? pngDimensions(data) : undefined;
      return !!spec && !!dims && dims.width === spec.size && dims.height === spec.size;
    });
    check(runtimeIconsOk, `the runtime icons are valid PNGs inside app.asar (${RUNTIME_ICON_FILES.join(', ')})`);
    // Platform-specific application icons and window-association metadata.
    if (process.platform === 'darwin') {
      const icnsPath = join(app.resources, 'icon.icns');
      const icns = existsSync(icnsPath) ? inspectIcns(readFileSync(icnsPath)) : { ok: false, types: [] as string[], error: 'missing' };
      const hasSizes = icns.ok && REQUIRED_ICNS_TYPES.every((t) => icns.types.includes(t));
      const plistPath = join(app.fuses, 'Contents', 'Info.plist');
      const plistHasIcon =
        existsSync(plistPath) && /<key>CFBundleIconFile<\/key>\s*<string>icon(?:\.icns)?<\/string>/.test(readFileSync(plistPath, 'utf8'));
      const macIconOk = hasSizes && plistHasIcon;
      check(macIconOk, `macOS icon.icns has small and Retina frames (${icns.types.join(', ') || icns.error}) and Info.plist names it`);
      check(
        packagedIconsValid({ platform: 'darwin', hasRuntimePngs: runtimeIconsOk, hasPlatformIcon: macIconOk, hasDesktopName: true }),
        'macOS packaged icon completeness gate passes',
      );
    } else if (process.platform === 'win32') {
      const icoPath = join(app.resources, 'icon.ico');
      const ico = existsSync(icoPath) ? inspectIco(readFileSync(icoPath)) : { ok: false, entries: [], error: 'missing' };
      const icoOk = ico.ok && hasValidWindowsIconSet(ico.entries);
      check(icoOk, `Windows resources/icon.ico exists outside app.asar with DIB (<256) and PNG (256) frames`);
      const pe = inspectPeIcons(readFileSync(app.exe));
      // Windows Shell always renders the primary (lowest-ID) RT_GROUP_ICON resource.
      const primaryGroup = pe.groups[0];
      const peOk = pe.ok && !!primaryGroup && hasValidWindowsIconSet(primaryGroup.entries);
      check(
        peOk,
        `Windows executable primary RT_GROUP_ICON embeds valid DIB (<256) and PNG (256) frames${pe.error ? ` (${pe.error})` : ''}`,
      );
      const win32Live = verifyWin32IconsLive(icoPath, app.exe);
      check(
        win32Live.ok,
        `Windows Win32 LoadImageW / PrivateExtractIconsW render visible 16–256 px icons${win32Live.error ? ` (${win32Live.error})` : ''}`,
      );
      check(
        packagedIconsValid({
          platform: 'win32',
          hasRuntimePngs: runtimeIconsOk,
          hasPlatformIcon: icoOk && peOk && win32Live.ok,
          hasDesktopName: true,
        }),
        'Windows packaged icon completeness gate passes',
      );
    } else if (process.platform === 'linux') {
      const pkgRaw = fromArchive(archive, 'package.json')?.toString('utf8');
      let pkg: { desktopName?: string } = {};
      if (pkgRaw) {
        try {
          pkg = JSON.parse(pkgRaw) as { desktopName?: string };
        } catch {
          pkg = {};
        }
      }
      const desktopNameOk = pkg.desktopName === 'harness-relay.desktop';
      check(desktopNameOk, 'Linux app.asar package.json sets desktopName for Wayland/X11 window-icon association');
      // When an AppImage was built in `dir` (Release / desktop:dist), inspect the shipped AppImage directly;
      // otherwise (CI `--linux dir`), check the build resource hicolor icon set electron-builder consumes.
      const appImages = readdirSync(dir).filter((f) => f.endsWith('.AppImage'));
      let hicolorOk = false;
      let appImageDesktopOk = true;
      if (appImages.length > 0) {
        const tmp = mkdtempSync(join(tmpdir(), 'relay-check-appimage-'));
        try {
          const appImagePath = join(dir, appImages[0]!);
          execFileSync(appImagePath, ['--appimage-extract', 'harness-relay.desktop'], { cwd: tmp, stdio: 'ignore', timeout: 60_000 });
          execFileSync(appImagePath, ['--appimage-extract', 'usr/share/icons/hicolor'], { cwd: tmp, stdio: 'ignore', timeout: 60_000 });
          const desktopFile = join(tmp, 'squashfs-root', 'harness-relay.desktop');
          const desktopContent = existsSync(desktopFile) ? readFileSync(desktopFile, 'utf8') : '';
          appImageDesktopOk = desktopContent.includes('Icon=harness-relay') && desktopContent.includes('StartupWMClass=harness-relay');
          hicolorOk = LINUX_ICON_SIZES.every((size) => {
            const file = join(tmp, 'squashfs-root', 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps', 'harness-relay.png');
            if (!existsSync(file)) return false;
            const dims = pngDimensions(readFileSync(file));
            return !!dims && dims.width === size && dims.height === size;
          });
        } catch {
          hicolorOk = false;
          appImageDesktopOk = false;
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
        check(appImageDesktopOk, `Linux AppImage bundles harness-relay.desktop with Icon and StartupWMClass`);
      } else {
        const iconsDir = join(DESKTOP, 'build', 'resources', 'icons');
        hicolorOk = LINUX_ICON_SIZES.every((size) => {
          const file = join(iconsDir, `${size}x${size}.png`);
          if (!existsSync(file)) return false;
          const dims = pngDimensions(readFileSync(file));
          return !!dims && dims.width === size && dims.height === size;
        });
      }
      check(hicolorOk, `Linux freedesktop hicolor icon set has every standard size (${LINUX_ICON_SIZES.join(', ')})`);
      check(
        packagedIconsValid({
          platform: 'linux',
          hasRuntimePngs: runtimeIconsOk,
          hasPlatformIcon: hicolorOk && appImageDesktopOk,
          hasDesktopName: desktopNameOk,
        }),
        'Linux packaged icon completeness gate passes',
      );
    }
    // The token for the app's updates, if it was built with one, is its main process's alone (desktop/scripts/build.ts).
    const bundles = ['server.mjs', 'relaySandboxHost.mjs', 'piGate.js']
      .map((name) => join(server, name))
      .filter((path) => existsSync(path));
    const token = /github_pat_[A-Za-z0-9_]{20,}/;
    check(
      bundles.length === 3 && bundles.every((path) => !token.test(readFileSync(path, 'latin1'))),
      'no file the server runs holds a GitHub token',
    );
    const main = fromArchive(archive, 'main.cjs')?.toString('latin1');
    check(main !== undefined && !token.test(main), "the app's main process holds no GitHub token as text (only encoded)");
    check(
      main !== undefined && !/fileURLToPath\((?:void 0|undefined)\)/.test(main),
      "the app's main process has no undefined import.meta.url call at startup",
    );
    // What it was built to download its updates with, as this environment names it.
    const source = updateSourceFrom(process.env);
    if (source.ok) {
      const { repo, encodedToken } = encodeUpdateSource(source.value);
      // As the build's define puts it (`repo: "…"`): the default repository's name is in the app's code anyway.
      check(main?.includes(`repo: ${JSON.stringify(repo)}`), `the app downloads its updates from ${repo}`);
      if (encodedToken) check(main?.includes(JSON.stringify(encodedToken)), 'the app holds the read token it was built with, encoded');
    } else {
      check(false, source.error);
    }
    // Passed only with its report: an app that quit before its end (its last window closed) exits with 0 too.
    const { code, report, written } = await selfCheck(app.exe, clis);
    process.stdout.write(report.replace(/^/gm, '  '));
    check(code === 0 && written, `the app checks itself (--smoke-test): exit code ${code}${written ? '' : ', no report'}`);
    if (process.platform === 'win32' && process.env.RELAY_CHECK_WSL === '1') {
      const wsl = await selfCheck(app.exe, clis, { wsl: true });
      process.stdout.write(wsl.report.replace(/^/gm, '  '));
      check(
        wsl.code === 0 && wsl.written,
        `the app checks itself with its server in WSL2 (--smoke-test-wsl): exit code ${wsl.code}${wsl.written ? '' : ', no report'}`,
      );
    }
  }
  console.log(failed ? '\nThe packaged app is not as it must be.' : '\nThe packaged app is as it must be.');
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: Error) => {
      console.error(`✗ ${err.message}`);
      process.exit(1);
    },
  );
}

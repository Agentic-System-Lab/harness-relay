import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHROMIUM_LINUX_LIBS, browserInstallPlan, hasChromiumLinuxLibs } from '../src/server/browser/install';
import { BROWSER } from '../src/server/browser/release';
import { t, withLang } from '../src/server/i18n';
import { InstallJob } from '../src/server/cliInstall';
import type { runShellScript, SpawnOptions, SpawnResult } from '../src/server/process';
import type { LinuxPackages, PackageManager } from '../src/server/sandboxSetup';

const result = (code = 0): SpawnResult => ({
  code,
  signal: null,
  stdout: '',
  stdoutBytes: Buffer.alloc(0),
  stdoutTruncated: false,
  stdoutSize: 0,
  stderr: '',
  aborted: false,
  timedOut: false,
});

function linuxHost(pm: PackageManager | undefined = 'apt', allowed = true) {
  return {
    packageManager: vi.fn<LinuxPackages['packageManager']>(() => pm),
    adminWay: vi.fn<LinuxPackages['adminWay']>(() => (allowed ? 'pkexec' : undefined)),
    install: vi.fn<LinuxPackages['install']>(async () => {}),
  };
}

const app = 'Google Chrome.app';

// No command touches the network or mounts an image. On Darwin the final exclusive rename uses
// the real system call on these scratch directories, including in the concurrent-destination test.
function macFixture(intercept?: (request: SpawnOptions, job: InstallJob) => SpawnResult | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'relay-browser-test-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const temp = join(root, 'temp');
  const home = join(root, "User's Home");
  const apps = join(home, 'Applications');
  const dest = join(apps, app);
  mkdirSync(temp);
  const job = new InstallJob();
  let mount!: string;
  const run = vi.fn(async (request: SpawnOptions) => {
    const { bin, args } = request;
    if (bin === '/usr/bin/hdiutil' && args[0] === 'attach') {
      mount = args[args.indexOf('-mountpoint') + 1]!;
      mkdirSync(join(mount, app));
      writeFileSync(join(mount, app, 'contents'), 'application data');
    }
    const override = intercept?.(request, job);
    if (override) return override;
    if (bin === '/usr/bin/curl') writeFileSync(args[args.indexOf('--output') + 1]!, 'disk image');
    else if (bin === '/usr/bin/ditto') cpSync(args.at(-2)!, args.at(-1)!, { recursive: true });
    else if (bin === '/usr/bin/hdiutil' && args[0] === 'detach') rmSync(join(mount, app), { recursive: true });
    return result();
  });
  const plan = browserInstallPlan(linuxHost(), {
    platform: 'darwin',
    env: {},
    home,
    temp,
    run,
    ...(process.platform === 'darwin'
      ? {}
      : {
          publish: (from: string, to: string) => {
            if (existsSync(to)) throw new Error('Destination exists');
            renameSync(from, to);
          },
        }),
  });
  return { install: () => plan.install!(job), job, run, apps, temp, mount: () => mount, dest };
}

describe('installing the browser on the Relay computer', () => {
  it('publishes only the signed Chrome bundle from the read-only Google image and cleans up', async () => {
    const { apps, dest, install, run, temp } = macFixture();
    expect(run).not.toHaveBeenCalled();
    await install();
    expect(readdirSync(apps)).toEqual([app]);
    expect(readFileSync(join(dest, 'contents'), 'utf8')).toBe('application data');
    expect(readdirSync(temp)).toEqual([]);
    const calls = run.mock.calls.map(([o]) => o);
    expect(calls.map((o) => [o.bin, o.args[0]])).toEqual([
      ['/usr/bin/curl', '-q'],
      ['/usr/bin/hdiutil', 'attach'],
      ['/usr/bin/ditto', '--norsrc'],
      ['/usr/bin/codesign', '--verify'],
      ['/usr/bin/hdiutil', 'detach'],
    ]);
    expect(calls[0]!.args).toContain('https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg');
    expect(calls[1]!.args).toContain('-readonly');
    expect(calls[2]!.args.slice(0, 3)).toEqual(['--norsrc', '--qtn', '--acl']);
    const signature = calls[3]!.args;
    expect(signature).toEqual(['--verify', '--deep', '--strict', '--all-architectures', '-R', expect.any(String), calls[2]!.args.at(-1)]);
    expect(signature[5]).toContain('anchor apple generic and identifier "com.google.Chrome"');
    expect(signature[5]).toContain('certificate leaf[subject.OU] = "EQHXZ8M8AV"');
  });

  it.runIf(process.platform === 'darwin')('copies an HFS application without FinderInfo and retains its quarantine flag', async () => {
    const fixture = macFixture((o) => {
      if (o.bin !== '/usr/bin/ditto') return undefined;
      const source = o.args.at(-2)!;
      execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '54455854' + '00'.repeat(28), join(source, 'contents')]);
      execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;66000000;Harness Relay;', source]);
      execFileSync(o.bin, o.args);
      return result();
    });
    await fixture.install();
    const attrs = (path: string) => execFileSync('/usr/bin/xattr', [path], { encoding: 'utf8' }).split('\n');
    expect(attrs(join(fixture.dest, 'contents'))).not.toContain('com.apple.FinderInfo');
    expect(attrs(fixture.dest)).toContain('com.apple.quarantine');
  });

  it.each(['/usr/bin/curl', '/usr/bin/ditto', '/usr/bin/codesign'])('cleans up without publishing on failure of %s', async (bin) => {
    const fixture = macFixture((o) => (o.bin === bin ? result(1) : undefined));
    await expect(fixture.install()).rejects.toThrow();
    expect(readdirSync(fixture.apps)).toEqual([]);
    expect(readdirSync(fixture.temp)).toEqual([]);
  });

  it('reports an image with no Chrome bundle in the selected language before copying anything', async () => {
    const fixture = macFixture((o) => {
      if (o.args[0] === 'attach') rmSync(join(fixture.mount(), app), { recursive: true });
      return undefined;
    });
    await withLang('zh-TW', async () => {
      await expect(fixture.install()).rejects.toThrow(t().macAppMissingBundle('Google Chrome'));
    });
    expect(fixture.run.mock.calls.map(([o]) => o.bin)).not.toContain('/usr/bin/ditto');
    expect(readdirSync(fixture.temp)).toEqual([]);
  });

  it('detaches an image even when hdiutil was cancelled before reporting a successful mount', async () => {
    const fixture = macFixture((o, job) => {
      if (o.args[0] === 'attach') job.abort.abort();
      return o.args[0] === 'detach' && !o.args.includes('-force') ? result(1) : undefined;
    });
    await expect(fixture.install()).rejects.toThrow();
    const detaches = fixture.run.mock.calls.map(([o]) => o).filter((o) => o.args[0] === 'detach');
    expect(detaches.map((o) => o.args)).toEqual([
      ['detach', fixture.mount()],
      ['detach', '-force', fixture.mount()],
    ]);
    expect(detaches.every((o) => !o.signal)).toBe(true);
    expect(readdirSync(fixture.apps)).toEqual([]);
    expect(readdirSync(fixture.temp)).toEqual([]);
  });

  it('leaves a busy mount and backing image intact when even forced ejection fails', async () => {
    const fixture = macFixture((o) => (o.args[0] === 'detach' ? result(1) : undefined));
    await expect(fixture.install()).rejects.toThrow();
    const mount = fixture.mount();
    expect(readFileSync(join(mount, app, 'contents'), 'utf8')).toBe('application data');
    expect(readFileSync(join(mount, '..', 'installer.dmg'), 'utf8')).toBe('disk image');
    expect(readdirSync(fixture.apps)).toEqual([]);
  });

  it('honors cancellation during cleanup before publishing the verified bundle', async () => {
    const fixture = macFixture((o, job) => {
      if (o.args[0] === 'detach') job.abort.abort();
      return undefined;
    });
    await expect(fixture.install()).rejects.toThrow();
    expect(readdirSync(fixture.apps)).toEqual([]);
    expect(readdirSync(fixture.temp)).toEqual([]);
  });

  it('leaves an existing application alone without starting the download', async () => {
    const fixture = macFixture();
    mkdirSync(fixture.dest, { recursive: true });
    writeFileSync(join(fixture.dest, 'user-data'), 'keep me');
    await withLang('zh-TW', async () => {
      await expect(fixture.install()).rejects.toThrow(t().macAppDestinationExists(fixture.dest));
    });
    expect(fixture.run).not.toHaveBeenCalled();
    expect(readFileSync(join(fixture.dest, 'user-data'), 'utf8')).toBe('keep me');
  });

  it('preserves even an empty destination created just before the atomic rename', async () => {
    const fixture = macFixture((o) => {
      if (o.args[0] === 'detach') mkdirSync(fixture.dest);
      return undefined;
    });
    await expect(fixture.install()).rejects.toThrow();
    expect(readdirSync(fixture.dest)).toEqual([]);
    expect(readdirSync(fixture.apps)).toEqual([app]);
    expect(readdirSync(fixture.temp)).toEqual([]);
  });

  const profile = 'C:\\Users\\reader';
  const local = profile + '\\AppData\\Local';
  const alias = local + '\\Microsoft\\WindowsApps\\winget.exe';
  const system32 = 'C:\\Windows\\System32';
  const shell = system32 + '\\WindowsPowerShell\\v1.0\\powershell.exe';
  const projectBin = 'D:\\workspace\\node_modules\\.bin';
  const projectPrograms = [projectBin + '\\winget.exe', projectBin + '\\powershell.exe', 'relative\\winget.exe'];
  const windowsHas = (paths: string[]) => (candidate: string) => paths.some((p) => p.toLowerCase() === candidate.toLowerCase());
  const winEnv = {
    UserProfile: profile,
    LocalAppData: local,
    Path: ['relative', projectBin, 'D:\\workspace'].join(';'),
    ComSpec: projectBin + '\\cmd.exe',
    GH_TOKEN: 'fixture-github-token',
    OPENAI_API_KEY: 'fixture-api-key',
    PSModulePath: projectBin,
    NODE_OPTIONS: '--require=fixture-project-module',
  };

  it.each(['direct', 'PowerShell alias'] as const)(
    'launches only the registered WinGet with an isolated environment (%s)',
    async (launch) => {
      const run = vi.fn(async (_o: SpawnOptions) => result());
      const runScript = vi.fn<typeof runShellScript>(async () => result());
      const programs = [...projectPrograms, launch === 'direct' ? alias : shell];
      const plan = browserInstallPlan(linuxHost(), {
        platform: 'win32',
        env: winEnv,
        hasProgram: windowsHas(programs),
        hasAlias: (p) => p === alias,
        run,
        runScript,
      });
      await plan.install!(new InstallJob());
      const options = launch === 'direct' ? run.mock.calls[0]![0] : runScript.mock.calls[0]![3];
      expect(options.cwd).toBe(system32);
      expect(options.env).toEqual({
        USERPROFILE: profile,
        LOCALAPPDATA: local,
        SYSTEMROOT: 'C:\\Windows',
        WINDIR: 'C:\\Windows',
        COMSPEC: system32 + '\\cmd.exe',
        PATH: system32 + ';C:\\Windows',
        PATHEXT: '.EXE',
        DO_NOT_TRACK: '1',
        OTEL_SDK_DISABLED: 'true',
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        ...(launch === 'direct' ? {} : { HARNESS_RELAY_WINGET: alias }),
      });
      if (launch === 'direct') {
        expect(run).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ bin: alias, args: expect.arrayContaining(['--exact', '--id', 'Google.Chrome', '--source', 'winget']) }),
        );
        expect(runScript).not.toHaveBeenCalled();
      } else {
        expect(runScript).toHaveBeenCalledExactlyOnceWith(
          shell,
          ['-NoProfile', '-NonInteractive'],
          expect.stringContaining('install --exact --id Google.Chrome --source winget'),
          options,
        );
        expect(run).not.toHaveBeenCalled();
      }
    },
  );

  it('rejects standalone WinGet copies and a project-local PowerShell masquerading as the alias launcher', () => {
    const packageName = 'Microsoft.DesktopAppInstaller_1.29.160.0_x64__8wekyb3d8bbwe';
    const fake = 'D:\\workspace\\WindowsApps\\' + packageName;
    const wrongPublisher = 'C:\\Program Files\\WindowsApps\\Microsoft.DesktopAppInstaller_1.29.160.0_x64__otherpublisher';
    const programs = [...projectPrograms, fake + '\\winget.exe', wrongPublisher + '\\winget.exe'];
    const host = {
      platform: 'win32' as const,
      env: { ...winEnv, Path: winEnv.Path + ';' + fake + ';' + wrongPublisher },
      hasProgram: windowsHas(programs),
    };
    expect(browserInstallPlan(linuxHost(), { ...host, hasAlias: () => false })).toEqual({});
    expect(browserInstallPlan(linuxHost(), { ...host, hasAlias: (p) => p === alias })).toEqual({});
  });

  it('supports the protected Microsoft App Installer package when no per-user alias exists', async () => {
    const dir = 'D:\\Program Files\\WindowsApps\\Microsoft.DesktopAppInstaller_1.29.160.0_arm64__8wekyb3d8bbwe';
    const run = vi.fn(async (_o: SpawnOptions) => result());
    const plan = browserInstallPlan(linuxHost(), {
      platform: 'win32',
      env: { ...winEnv, ProgramFiles: 'D:\\Program Files', Path: winEnv.Path + ';' + dir },
      hasProgram: windowsHas([...projectPrograms, dir + '\\winget.exe']),
      hasAlias: () => false,
      run,
    });
    await plan.install!(new InstallJob());
    expect(run.mock.calls[0]![0].bin).toBe(dir + '\\winget.exe');
  });

  it.each([
    ['apt', 'ID="ubuntu"', 'chromium-browser'],
    ['apt', 'ID=debian', 'chromium'],
    ['apt', 'ID=linuxmint\nID_LIKE="ubuntu debian"', 'chromium'],
    ['dnf', 'ID=fedora', 'chromium'],
    ['pacman', 'ID=arch', 'chromium'],
    ['zypper', 'ID=opensuse-leap', 'chromium'],
  ] as const)('uses the system package manager %s for %s, or gives its manual command', async (pm, os, pkg) => {
    const job = new InstallJob();
    const linux = linuxHost(pm);
    const host = {
      platform: 'linux' as const,
      osRelease: () => os,
      hasSystemd: () => true,
      hasChromiumLibs: () => false,
    };
    await browserInstallPlan(linux, host).install!(job);
    expect(linux.install).toHaveBeenCalledExactlyOnceWith(job, [pkg]);
    const manual = linuxHost(pm, false);
    const plan = browserInstallPlan(manual, host);
    expect(plan.install).toBeUndefined();
    expect(plan.command).toMatch(new RegExp('^sudo .* ' + pkg + '$'));
    expect(manual.install).not.toHaveBeenCalled();
  });

  it('offers no install for an unsupported OS or an unknown system package manager without Chromium libs', () => {
    const linux = linuxHost();
    linux.packageManager.mockReturnValue(undefined);
    expect(browserInstallPlan(linux, { platform: 'linux', hasChromiumLibs: () => false })).toEqual({});
    expect(browserInstallPlan(linux, { platform: 'freebsd' })).toEqual({});
    expect(linux.adminWay).not.toHaveBeenCalled();
  });

  it('never uses Ubuntu chromium-browser snap without systemd (e.g. WSL2) and refuses manual snap command when libs are missing', () => {
    const linux = linuxHost('apt', true);
    const plan = browserInstallPlan(linux, {
      platform: 'linux',
      arch: 'x64',
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => false,
      archiveTool: (name) => `/usr/bin/${name}`,
    });
    expect(plan).toEqual({});
    expect(linux.adminWay).not.toHaveBeenCalled();
    expect(linux.install).not.toHaveBeenCalled();
  });

  it('installs rootless SHA-256-verified Chrome for Testing in WSL2 / non-systemd Ubuntu and non-admin Linux when libs are present', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-linux-browser-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const managedDir = join(root, 'browser-runtime');
    const archivePayload = Buffer.from('fake-cft-zip-bytes');
    const sha256 = createHash('sha256').update(archivePayload).digest('hex');
    const build = { url: BROWSER.builds.x64.url, sha256, size: archivePayload.length };
    const run = vi.fn(async (request: SpawnOptions): Promise<SpawnResult> => {
      if (request.bin === '/usr/bin/curl') {
        const out = request.args[request.args.indexOf('--output') + 1]!;
        writeFileSync(out, archivePayload);
        return result();
      }
      if (request.bin === '/usr/bin/unzip') {
        const dest = request.args[request.args.indexOf('-d') + 1]!;
        const inner = join(dest, 'chrome-linux64');
        mkdirSync(inner, { recursive: true });
        writeFileSync(join(inner, 'chrome'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
        return result();
      }
      if (request.bin.endsWith('/chrome') || request.bin.endsWith('\\chrome')) {
        return { ...result(), stdout: `Google Chrome for Testing ${BROWSER.version}\n` };
      }
      return result(1);
    });

    const linux = linuxHost('apt', false);
    const plan = browserInstallPlan(linux, {
      platform: 'linux',
      arch: 'x64',
      env: { PATH: '/usr/bin:/bin', OPENAI_API_KEY: 'secret-not-inherited' },
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => true,
      archiveTool: (name) => (name === 'curl' || name === 'unzip' ? `/usr/bin/${name}` : undefined),
      managedDir,
      portableBuild: build,
      run,
    });
    expect(plan.install).toBeTypeOf('function');
    expect(plan.command).toBeUndefined();
    expect(linux.adminWay).not.toHaveBeenCalled();

    const job = new InstallJob();
    await plan.install!(job);
    expect(readFileSync(join(managedDir, 'chrome'), 'utf8')).toContain('echo ok');
    expect(readdirSync(root)).toEqual(['browser-runtime']);

    const calls = run.mock.calls.map(([o]) => o);
    expect(calls.map((c) => c.bin)).toEqual(['/usr/bin/curl', '/usr/bin/unzip', expect.stringMatching(/chrome$/)]);
    expect(calls[0]!.args).toContain('--max-filesize');
    expect(calls[0]!.args).toContain(String(build.size));
    expect(calls[0]!.args).toContain(build.url);
    expect(calls[0]!.env.OPENAI_API_KEY).toBeUndefined();
    expect(calls[1]!.args).toEqual(['-q', expect.stringMatching(/chromium\.zip$/), '-d', expect.stringMatching(/unpacked$/)]);
    expect(calls[2]!.args).toEqual(['--version']);
  });

  it('rejects a tampered archive digest before unpacking and leaves managedDir untouched', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-linux-browser-bad-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const managedDir = join(root, 'browser-runtime');
    const build = { url: BROWSER.builds.x64.url, sha256: '0'.repeat(64), size: 32 };
    const run = vi.fn(async (request: SpawnOptions): Promise<SpawnResult> => {
      if (request.bin === '/usr/bin/curl') {
        writeFileSync(request.args[request.args.indexOf('--output') + 1]!, 'tampered');
        return result();
      }
      return result();
    });
    const plan = browserInstallPlan(linuxHost('apt', false), {
      platform: 'linux',
      arch: 'x64',
      env: { PATH: '/usr/bin' },
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => true,
      archiveTool: (name) => `/usr/bin/${name}`,
      managedDir,
      portableBuild: build,
      run,
    });
    const job = new InstallJob();
    await withLang('en', async () => {
      await expect(plan.install!(job)).rejects.toThrow(t().browserArchiveDownload);
    });
    expect(run.mock.calls.map(([o]) => o.bin)).toEqual(['/usr/bin/curl']);
    expect(existsSync(managedDir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    expect(job.view().log).toContain('SHA-256 mismatch');
  });

  it('rejects a failing chrome --version probe (e.g. missing shared library) and logs stderr without publishing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-linux-browser-probe-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const managedDir = join(root, 'browser-runtime');
    const archivePayload = Buffer.from('zip-ok');
    const sha256 = createHash('sha256').update(archivePayload).digest('hex');
    const build = { url: BROWSER.builds.arm64.url, sha256, size: archivePayload.length };
    const run = vi.fn(async (request: SpawnOptions): Promise<SpawnResult> => {
      if (request.bin === '/usr/bin/curl') {
        writeFileSync(request.args[request.args.indexOf('--output') + 1]!, archivePayload);
        return result();
      }
      if (request.bin === '/usr/bin/unzip') {
        const dest = request.args[request.args.indexOf('-d') + 1]!;
        mkdirSync(join(dest, 'chrome-linux-arm64'), { recursive: true });
        writeFileSync(join(dest, 'chrome-linux-arm64', 'chrome'), 'bin');
        return result();
      }
      return {
        ...result(127),
        stderr: 'chrome: error while loading shared libraries: libnspr4.so: cannot open shared object file: No such file or directory\n',
      };
    });
    const plan = browserInstallPlan(linuxHost('apt', false), {
      platform: 'linux',
      arch: 'arm64',
      env: { PATH: '/usr/bin' },
      osRelease: () => 'ID=debian',
      hasSystemd: () => true,
      hasChromiumLibs: () => true,
      archiveTool: (name) => `/usr/bin/${name}`,
      managedDir,
      portableBuild: build,
      run,
    });
    const job = new InstallJob();
    await withLang('en', async () => {
      await expect(plan.install!(job)).rejects.toThrow(t().browserArchiveRun);
    });
    expect(existsSync(managedDir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    expect(job.view().log).toContain('libnspr4.so');
  });

  it.skipIf(process.platform === 'win32')('refuses archives whose chrome entry is a symbolic link', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-linux-browser-link-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const managedDir = join(root, 'browser-runtime');
    const archivePayload = Buffer.from('zip-link');
    const sha256 = createHash('sha256').update(archivePayload).digest('hex');
    const build = { url: BROWSER.builds.x64.url, sha256, size: archivePayload.length };
    const run = vi.fn(async (request: SpawnOptions): Promise<SpawnResult> => {
      if (request.bin === '/usr/bin/curl') {
        writeFileSync(request.args[request.args.indexOf('--output') + 1]!, archivePayload);
        return result();
      }
      if (request.bin === '/usr/bin/unzip') {
        const dest = request.args[request.args.indexOf('-d') + 1]!;
        mkdirSync(join(dest, 'chrome-linux64'), { recursive: true });
        symlinkSync('/bin/sh', join(dest, 'chrome-linux64', 'chrome'));
        return result();
      }
      return result();
    });
    const plan = browserInstallPlan(linuxHost('apt', false), {
      platform: 'linux',
      arch: 'x64',
      env: { PATH: '/usr/bin' },
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => true,
      archiveTool: (name) => `/usr/bin/${name}`,
      managedDir,
      portableBuild: build,
      run,
    });
    await expect(plan.install!(new InstallJob())).rejects.toThrow();
    expect(existsSync(managedDir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  it('checks all required Linux Chromium shared libraries on x64 and arm64', () => {
    const x64All = new Set(CHROMIUM_LINUX_LIBS.map((lib) => `/usr/lib/x86_64-linux-gnu/${lib}`));
    expect(hasChromiumLinuxLibs('x64', (p) => x64All.has(p))).toBe(true);
    x64All.delete('/usr/lib/x86_64-linux-gnu/libnspr4.so');
    expect(hasChromiumLinuxLibs('x64', (p) => x64All.has(p))).toBe(false);

    const armAll = new Set(CHROMIUM_LINUX_LIBS.map((lib) => `/usr/lib/aarch64-linux-gnu/${lib}`));
    expect(hasChromiumLinuxLibs('arm64', (p) => armAll.has(p))).toBe(true);
    armAll.delete('/usr/lib/aarch64-linux-gnu/libasound.so.2');
    expect(hasChromiumLinuxLibs('arm64', (p) => armAll.has(p))).toBe(false);
  });

  it('covers Linux browserInstallPlan boundary matrices (systemd, missing tools, unknown pm, unsupported arch)', async () => {
    // 1. Ubuntu WITH systemd + admin + libs present prefers OS package and skips probing Chromium libs.
    const libsSpy = vi.fn(() => true);
    const ubuntuAdmin = linuxHost('apt', true);
    const job = new InstallJob();
    await browserInstallPlan(ubuntuAdmin, {
      platform: 'linux',
      arch: 'x64',
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => true,
      hasChromiumLibs: libsSpy,
      archiveTool: (n) => `/usr/bin/${n}`,
    }).install!(job);
    expect(ubuntuAdmin.install).toHaveBeenCalledExactlyOnceWith(job, ['chromium-browser']);
    expect(libsSpy).not.toHaveBeenCalled();

    // 2. Non-admin Debian WITH libs but missing unzip falls back to manual package command.
    expect(
      browserInstallPlan(linuxHost('apt', false), {
        platform: 'linux',
        arch: 'x64',
        osRelease: () => 'ID=debian',
        hasSystemd: () => true,
        hasChromiumLibs: () => true,
        archiveTool: (n) => (n === 'curl' ? '/usr/bin/curl' : undefined),
      }),
    ).toEqual({ command: 'sudo apt-get install -y chromium' });

    // 3. Ubuntu WITHOUT systemd + libs but missing unzip returns {} (never suggests snap command).
    expect(
      browserInstallPlan(linuxHost('apt', false), {
        platform: 'linux',
        arch: 'x64',
        osRelease: () => 'ID=ubuntu',
        hasSystemd: () => false,
        hasChromiumLibs: () => true,
        archiveTool: (n) => (n === 'curl' ? '/usr/bin/curl' : undefined),
      }),
    ).toEqual({});

    // 4. Unknown package manager WITH libs + tools + supported arch offers portable install.
    const unknownPm = linuxHost(undefined, false);
    const unknownPlan = browserInstallPlan(unknownPm, {
      platform: 'linux',
      arch: 'x64',
      hasChromiumLibs: () => true,
      archiveTool: (n) => `/usr/bin/${n}`,
    });
    expect(unknownPlan.install).toBeTypeOf('function');
    expect(unknownPlan.command).toBeUndefined();

    // 5. Unsupported arch (arm) with libs + tools never offers portable; falls back to manual on Debian or {} on non-systemd Ubuntu.
    expect(
      browserInstallPlan(linuxHost('apt', false), {
        platform: 'linux',
        arch: 'arm',
        osRelease: () => 'ID=debian',
        hasSystemd: () => true,
        hasChromiumLibs: () => true,
        archiveTool: (n) => `/usr/bin/${n}`,
      }),
    ).toEqual({ command: 'sudo apt-get install -y chromium' });
    expect(
      browserInstallPlan(linuxHost('apt', false), {
        platform: 'linux',
        arch: 'arm',
        osRelease: () => 'ID=ubuntu',
        hasSystemd: () => false,
        hasChromiumLibs: () => true,
        archiveTool: (n) => `/usr/bin/${n}`,
      }),
    ).toEqual({});
  });

  it('replaces an existing managedDir atomically and preserves it on failure, abort, or malformed archive', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-linux-browser-lifecycle-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const managedDir = join(root, 'browser-runtime');
    mkdirSync(managedDir, { recursive: true });
    writeFileSync(join(managedDir, 'chrome'), 'existing-v1');

    const payload = Buffer.from('zip-v2');
    const sha256 = createHash('sha256').update(payload).digest('hex');
    const build = { url: BROWSER.builds.x64.url, sha256, size: payload.length };

    // A. Cancellation during download aborts cleanly without logging noisy curl stderr or touching managedDir.
    const abortJob = new InstallJob();
    const abortPlan = browserInstallPlan(linuxHost('apt', false), {
      platform: 'linux',
      arch: 'x64',
      env: { PATH: '/usr/bin' },
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => true,
      archiveTool: (n) => `/usr/bin/${n}`,
      managedDir,
      portableBuild: build,
      run: async () => {
        abortJob.abort.abort();
        return { ...result(1), aborted: true, stderr: 'curl: (23) partial abort noise\n' };
      },
    });
    await expect(abortPlan.install!(abortJob)).rejects.toThrow();
    expect(abortJob.view().log).not.toContain('partial abort noise');
    expect(readFileSync(join(managedDir, 'chrome'), 'utf8')).toBe('existing-v1');
    expect(readdirSync(root)).toEqual(['browser-runtime']);

    // B. Malformed archive (two top-level entries or top-level file) fails without touching managedDir.
    for (const layout of ['two-dirs', 'top-file'] as const) {
      const badPlan = browserInstallPlan(linuxHost('apt', false), {
        platform: 'linux',
        arch: 'x64',
        env: { PATH: '/usr/bin' },
        osRelease: () => 'ID=ubuntu',
        hasSystemd: () => false,
        hasChromiumLibs: () => true,
        archiveTool: (n) => `/usr/bin/${n}`,
        managedDir,
        portableBuild: build,
        run: async (req) => {
          if (req.bin === '/usr/bin/curl') {
            writeFileSync(req.args[req.args.indexOf('--output') + 1]!, payload);
            return result();
          }
          if (req.bin === '/usr/bin/unzip') {
            const dest = req.args[req.args.indexOf('-d') + 1]!;
            if (layout === 'two-dirs') {
              mkdirSync(join(dest, 'a'), { recursive: true });
              mkdirSync(join(dest, 'b'), { recursive: true });
            } else {
              writeFileSync(join(dest, 'not-a-dir'), 'oops');
            }
            return result();
          }
          return result();
        },
      });
      await expect(badPlan.install!(new InstallJob())).rejects.toThrow();
      expect(readFileSync(join(managedDir, 'chrome'), 'utf8')).toBe('existing-v1');
      expect(readdirSync(root)).toEqual(['browser-runtime']);
    }

    // C. Successful install replaces existing managedDir atomically and cleans up previous/temp dirs.
    const upgradePlan = browserInstallPlan(linuxHost('apt', false), {
      platform: 'linux',
      arch: 'x64',
      env: { PATH: '/usr/bin' },
      osRelease: () => 'ID=ubuntu',
      hasSystemd: () => false,
      hasChromiumLibs: () => true,
      archiveTool: (n) => `/usr/bin/${n}`,
      managedDir,
      portableBuild: build,
      run: async (req) => {
        if (req.bin === '/usr/bin/curl') {
          writeFileSync(req.args[req.args.indexOf('--output') + 1]!, payload);
          return result();
        }
        if (req.bin === '/usr/bin/unzip') {
          const dest = req.args[req.args.indexOf('-d') + 1]!;
          mkdirSync(join(dest, 'chrome-linux64'), { recursive: true });
          writeFileSync(join(dest, 'chrome-linux64', 'chrome'), 'installed-v2');
          return result();
        }
        return { ...result(), stdout: `Google Chrome for Testing ${BROWSER.version}\n` };
      },
    });
    await upgradePlan.install!(new InstallJob());
    expect(readFileSync(join(managedDir, 'chrome'), 'utf8')).toBe('installed-v2');
    expect(readdirSync(root)).toEqual(['browser-runtime']);
  });
});

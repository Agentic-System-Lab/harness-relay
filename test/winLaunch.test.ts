import { describe, expect, it } from 'vitest';
import { withLang } from '../src/server/i18n';
import { findOnPath, searchDirs, windowsDriveMounts } from '../src/server/executable';
import { launchOf, posixLaunch, type PosixLaunchFs } from '../src/server/process';
import { findWindowsCommand, npmShimTarget, windowsLaunch, WindowsScriptError, type LaunchFs } from '../src/server/winLaunch';

/** A disk of Windows paths: files with their text, and the folders they make. */
function disk(files: Record<string, string>): LaunchFs {
  const key = (p: string) => p.toLowerCase();
  const all = new Map(Object.entries(files).map(([p, text]) => [key(p), text]));
  const dirs = new Set<string>();
  for (const p of Object.keys(files))
    for (let d = p; d.includes('\\'); d = d.slice(0, d.lastIndexOf('\\'))) dirs.add(key(d.slice(0, d.lastIndexOf('\\'))));
  return {
    isFile: (p) => all.has(key(p)),
    isDir: (p) => dirs.has(key(p)),
    read: (p) => all.get(key(p)),
    list: (d) => [
      ...new Set(
        Object.keys(files)
          .filter((p) => key(p).startsWith(`${key(d)}\\`))
          .map((p) => p.slice(d.length + 1).split('\\')[0]!),
      ),
    ],
  };
}

const NPM = 'C:\\Users\\me\\AppData\\Roaming\\npm';
const PREAMBLE = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n';
// npm's cmd-shim, as npm 11 writes it: a program, and a Node script.
const programShim = (rel: string) => `${PREAMBLE}"%dp0%\\${rel}"   %*\r\n`;
const nodeShim = (rel: string) =>
  `${PREAMBLE}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n` +
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*\r\n`;
const env = (path: string, more: Record<string, string> = {}) => ({ Path: path, PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS', ...more });

describe('finding a CLI on Windows', () => {
  it('takes the first match on the PATH in PATHEXT order, as a shell does, whatever the letter case of PATH', () => {
    const fs = disk({ [`${NPM}\\claude.cmd`]: programShim('x.exe'), 'C:\\Tools\\claude.exe': '', 'C:\\Tools\\claude': 'not a program' });
    expect(findWindowsCommand('claude', env(`${NPM};C:\\Tools`), fs)).toBe(`${NPM}\\claude.cmd`);
    expect(findWindowsCommand('claude', env(`C:\\Tools;${NPM}`), fs)).toBe('C:\\Tools\\claude.exe');
    expect(findWindowsCommand('claude', { PATH: `C:\\Tools` }, fs)).toBe('C:\\Tools\\claude.exe');
    // A path, with or without its extension; a file without one of PATHEXT's is never taken.
    expect(findWindowsCommand(`${NPM}\\claude`, env(''), fs)).toBe(`${NPM}\\claude.cmd`);
    expect(findWindowsCommand('C:\\Tools\\claude.exe', env(''), fs)).toBe('C:\\Tools\\claude.exe');
    expect(findWindowsCommand('missing', env(`${NPM};C:\\Tools`), fs)).toBeUndefined();
    // Programs only, when asked.
    expect(findWindowsCommand('claude', env(`${NPM};C:\\Tools`), fs, ['.exe', '.com'])).toBe('C:\\Tools\\claude.exe');
  });

  it('reads PATH as Node passes it to the child (of Path and PATH, the first in sorted order), and passes over what it cannot start', () => {
    const fs = disk({ 'C:\\Old\\claude.exe': '', 'C:\\New\\claude.exe': '', 'C:\\Js\\claude.js': '', 'C:\\Js2\\claude.exe': '' });
    expect(findWindowsCommand('claude', { Path: 'C:\\Old', PATH: 'C:\\New', PATHEXT: '.EXE' }, fs)).toBe('C:\\New\\claude.exe');
    // A .JS (or .VBS, .PS1…) PATHEXT names, found first, is not taken: Windows would not start it.
    expect(findWindowsCommand('claude', { PATH: 'C:\\Js;C:\\Js2', PATHEXT: '.JS;.EXE' }, fs)).toBe('C:\\Js2\\claude.exe');
  });
});

describe('starting a CLI on Windows', () => {
  it('starts a program as it is, and leaves a command that is not there for spawn to report missing', () => {
    const fs = disk({ 'C:\\Users\\me\\.grok\\bin\\grok.exe': '' });
    expect(windowsLaunch('grok', ['agent', 'stdio'], env('C:\\Users\\me\\.grok\\bin'), fs)).toEqual({
      file: 'C:\\Users\\me\\.grok\\bin\\grok.exe',
      args: ['agent', 'stdio'],
    });
    // Not there: said so, not started bare (Windows would look in the working directory first).
    expect(windowsLaunch('codex', ['app-server'], env('C:\\nowhere'), fs)).toEqual({ file: 'codex', args: ['app-server'], missing: true });
  });

  it("starts the program an npm shim names (Claude Code's, OpenCode's)", () => {
    const fs = disk({
      [`${NPM}\\claude.cmd`]: programShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'),
      [`${NPM}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`]: '',
    });
    expect(windowsLaunch('claude', ['-p', '--output-format', 'stream-json'], env(NPM), fs)).toEqual({
      file: `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
      args: ['-p', '--output-format', 'stream-json'],
    });
  });

  it("runs the script an npm shim names with Node: the one beside it, else the PATH's, else Harness Relay's (Codex, Cline, Pi)", () => {
    const shim = nodeShim('node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js');
    const script = `${NPM}\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js`;
    const onPath = disk({ [`${NPM}\\pi.cmd`]: shim, [script]: '', 'C:\\Program Files\\nodejs\\node.exe': '' });
    expect(windowsLaunch('pi', ['--mode', 'rpc'], env(`${NPM};C:\\Program Files\\nodejs`), onPath, 'C:\\relay\\node.exe')).toEqual({
      file: 'C:\\Program Files\\nodejs\\node.exe',
      args: [script, '--mode', 'rpc'],
    });
    const beside = disk({ [`${NPM}\\pi.cmd`]: shim, [script]: '', [`${NPM}\\node.exe`]: '', 'C:\\Program Files\\nodejs\\node.exe': '' });
    expect(windowsLaunch('pi', [], env(`${NPM};C:\\Program Files\\nodejs`), beside).file).toBe(`${NPM}\\node.exe`);
    const none = disk({ [`${NPM}\\pi.cmd`]: shim, [script]: '' });
    expect(windowsLaunch('pi', [], env(NPM), none, 'C:\\relay\\node.exe')).toEqual({ file: 'C:\\relay\\node.exe', args: [script] });
    // No Node at all (the desktop app is no Node): said so.
    expect(() => withLang('en', () => windowsLaunch('pi', [], env(NPM), none, null))).toThrow(
      `"pi" is ${NPM}\\pi.cmd, which runs on Node.js, and no Node.js is on the PATH`,
    );
    // Its script not there: a broken install, said so.
    expect(() =>
      withLang('en', () => windowsLaunch('pi', [], env(NPM), disk({ [`${NPM}\\pi.cmd`]: shim }), 'C:\\relay\\node.exe')),
    ).toThrow(`and ${script}, which it runs, is not there: install pi again`);
    // Older npm: `%~dp0`, node.exe named in the line.
    const old = disk({
      [`${NPM}\\cline.cmd`]:
        '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\cline\\bin\\cline" %*\r\n) ELSE (\r\n  @SETLOCAL\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\node_modules\\cline\\bin\\cline" %*\r\n)\r\n',
      [`${NPM}\\node_modules\\cline\\bin\\cline`]: '',
    });
    expect(windowsLaunch('cline', ['--acp'], env(NPM), old, 'C:\\relay\\node.exe')).toEqual({
      file: 'C:\\relay\\node.exe',
      args: [`${NPM}\\node_modules\\cline\\bin\\cline`, '--acp'],
    });
  });

  it("starts Cursor's newest version as its launcher does, saying how it was invoked", () => {
    const home = 'C:\\Users\\me\\AppData\\Local\\cursor-agent';
    const version = (name: string) => ({ [`${home}\\versions\\${name}\\node.exe`]: '', [`${home}\\versions\\${name}\\index.js`]: '' });
    const fs = disk({
      [`${home}\\cursor-agent.cmd`]:
        '@echo off\r\nset "CURSOR_INVOKED_AS=%~nx0"\r\n%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*\r\n',
      [`${home}\\versions\\promote-staged.cmd`]: '',
      ...version('2026.9.30-aaaa111'),
      ...version('2026.11.2-bbbb222'),
      ...version('2026.11.11-b912975'),
      ...version('2026.11.11-10-00-00-c0ffee1'),
      [`${home}\\versions\\not-a-version\\node.exe`]: '',
    });
    const newest = `${home}\\versions\\2026.11.11-b912975`;
    expect(windowsLaunch('cursor-agent', ['acp'], env(home, { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }), fs)).toEqual({
      file: `${newest.replace('b912975', '10-00-00-c0ffee1')}\\node.exe`,
      args: [`${newest.replace('b912975', '10-00-00-c0ffee1')}\\index.js`, 'acp'],
      env: { CURSOR_INVOKED_AS: 'cursor-agent.cmd', NODE_COMPILE_CACHE: 'C:\\Users\\me\\AppData\\Local\\cursor-compile-cache' },
    });
    // A compile cache of the user's own is kept.
    expect(windowsLaunch('cursor-agent', [], env(home, { NODE_COMPILE_CACHE: 'D:\\cache' }), fs).env).toEqual({
      CURSOR_INVOKED_AS: 'cursor-agent.cmd',
    });
    // The newest folder without its files (an update cut short): the newest whole one.
    const cut = disk({
      [`${home}\\cursor-agent.cmd`]: fs.read(`${home}\\cursor-agent.cmd`)!,
      ...version('2026.11.2-bbbb222'),
      [`${home}\\versions\\2026.11.11-b912975\\node.exe`]: '',
    });
    expect(windowsLaunch('cursor-agent', [], env(home), cut).file).toBe(`${home}\\versions\\2026.11.2-bbbb222\\node.exe`);
    // Another script beside such folders is not taken for Cursor's launcher.
    const other = disk({ [`${home}\\mine.cmd`]: '@echo off\r\nmine.exe %*\r\n', ...version('2026.11.2-bbbb222') });
    expect(() => windowsLaunch('mine', [], env(home), other)).toThrow(WindowsScriptError);
  });

  it("starts Muse Code's active binary as its launcher does, the one its .muse-version names", () => {
    const home = 'C:\\Users\\me\\AppData\\Local\\Programs\\muse';
    // `muse.cmd` as Muse's install.ps1 writes it.
    const shim =
      '@echo off\r\nsetlocal\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0.muse-launcher.ps1" %*\r\nexit /b %ERRORLEVEL%\r\n';
    const fs = disk({
      [`${home}\\muse.cmd`]: shim,
      [`${home}\\.muse-launcher.ps1`]: '',
      [`${home}\\.muse-version`]: '1.4.18-R8587.1\r\n',
      [`${home}\\muse-bin-1.4.18-R8587.1.exe`]: '',
      [`${home}\\muse-bin-1.4.17-R8100.exe`]: '',
    });
    expect(windowsLaunch('muse', ['acp'], env(home), fs)).toEqual({ file: `${home}\\muse-bin-1.4.18-R8587.1.exe`, args: ['acp'] });
    // No binary for the version it names (an update cut short), or no version: the run fails saying so.
    const cut = disk({ [`${home}\\muse.cmd`]: shim, [`${home}\\.muse-version`]: '1.4.19-R9000' });
    expect(() => windowsLaunch('muse', [], env(home), cut)).toThrow(WindowsScriptError);
    const odd = disk({
      [`${home}\\muse.cmd`]: shim,
      [`${home}\\.muse-version`]: '..\\..\\evil',
      [`${home}\\muse-bin-..\\..\\evil.exe`]: '',
    });
    expect(() => windowsLaunch('muse', [], env(home), odd)).toThrow(WindowsScriptError);
  });

  it("takes a script for npm's shim only when every line of it is one npm writes, for Node", () => {
    expect(npmShimTarget(programShim('node_modules\\x\\x.exe'))).toEqual({ program: 'node_modules\\x\\x.exe' });
    expect(npmShimTarget(nodeShim('node_modules\\x\\cli.js'))).toEqual({ node: 'node_modules\\x\\cli.js' });
    // A script of the user's own that sets something first: what it sets would be lost.
    const mine = `@echo off\r\nset CLAUDE_CODE_USE_BEDROCK=1\r\nset AWS_PROFILE=work\r\n"%~dp0\\bin\\claude.exe" %*\r\n`;
    expect(npmShimTarget(mine)).toBeUndefined();
    const fs = disk({ 'C:\\Tools\\claude.cmd': mine, 'C:\\Tools\\bin\\claude.exe': '' });
    expect(() => windowsLaunch('claude', [], env('C:\\Tools'), fs)).toThrow(WindowsScriptError);
    // A shim for another interpreter (bun, deno, sh…) is not one for Node.
    expect(npmShimTarget(nodeShim('node_modules\\x\\cli.ts').replace('SET "_prog=node"', 'SET "_prog=bun"'))).toBeUndefined();
    // Nor one that runs two different things.
    expect(npmShimTarget(`${programShim('a.exe')}"%dp0%\\b.exe"   %*\r\n`)).toBeUndefined();
  });

  it('does not start a script whose program it cannot tell, and says why', () => {
    const fs = disk({ 'C:\\Tools\\mycli.bat': '@echo off\r\npowershell -File mycli.ps1 %*\r\n' });
    expect(() => windowsLaunch('mycli', [], env('C:\\Tools'), fs)).toThrow(WindowsScriptError);
    expect(() => withLang('en', () => windowsLaunch('mycli', [], env('C:\\Tools'), fs))).toThrow(
      '"mycli" is the script C:\\Tools\\mycli.bat, which Harness Relay cannot start',
    );
    expect(() => windowsLaunch('mycli', [], env('C:\\Tools'), fs)).toThrow(
      '「mycli」是腳本 C:\\Tools\\mycli.bat，Harness Relay 無法啟動它',
    );
    // Nor a shim whose program is not there: a broken install, said so.
    const gone = disk({ [`${NPM}\\opencode.cmd`]: programShim('node_modules\\opencode-ai\\bin\\opencode.exe') });
    expect(() => withLang('en', () => windowsLaunch('opencode', [], env(NPM), gone))).toThrow(
      'which it runs, is not there: install opencode again',
    );
  });

  it('is used on Windows only', () => {
    expect(launchOf('claude', ['-p'], { PATH: '/usr/bin' }, 'darwin')).toEqual({ file: 'claude', args: ['-p'] });
    expect(launchOf('codex', ['app-server'], { PATH: '/usr/bin' }, 'linux', [])).toEqual({ file: 'codex', args: ['app-server'] });
  });
});

describe('posixLaunch', () => {
  /** A disk of POSIX paths: programs, and files with their text (through links, as reading follows them). */
  function posixDisk(programs: Record<string, string>): PosixLaunchFs {
    return { isProgram: (p) => p in programs, head: (p) => programs[p] };
  }
  const NODE_SCRIPT = '#!/usr/bin/env node\nimport "./x.js";\n';
  // Harness Relay's install of Codex with Node.js's own build in its folder (npm not on the PATH).
  const fs = posixDisk({ '/clis/codex/bin/codex': NODE_SCRIPT, '/clis/codex/bin/node': '\u007fELF' });

  it('starts a Node script with the node beside it when the PATH has none, as npm’s shims and Windows do', () => {
    expect(posixLaunch('/clis/codex/bin/codex', ['app-server'], { PATH: '/usr/bin:/bin' }, fs)).toEqual({
      file: '/clis/codex/bin/node',
      args: ['/clis/codex/bin/codex', 'app-server'],
    });
    expect(posixLaunch('/clis/codex/bin/codex', [], {}, fs)).toEqual({ file: '/clis/codex/bin/node', args: ['/clis/codex/bin/codex'] });
    const crlf = posixDisk({ '/n/bin/cli': '#!/usr/bin/env node \r\n', '/n/bin/node': '' });
    expect(posixLaunch('/n/bin/cli', [], { PATH: '/usr/bin' }, crlf).file).toBe('/n/bin/node');
  });

  it('starts everything else as it is: with a node on the PATH, without one beside it, or another kind of program', () => {
    const as = (bin: string, env: NodeJS.ProcessEnv, disk: PosixLaunchFs = fs) =>
      expect(posixLaunch(bin, ['-v'], env, disk, [])).toEqual({ file: bin, args: ['-v'] });
    // A node on the PATH: `env` finds it, as it always did.
    as(
      '/clis/codex/bin/codex',
      { PATH: '/usr/bin:/opt/node/bin' },
      posixDisk({ '/clis/codex/bin/codex': NODE_SCRIPT, '/clis/codex/bin/node': '', '/opt/node/bin/node': '' }),
    );
    // No node beside it.
    as('/usr/local/bin/codex', { PATH: '/usr/bin' }, posixDisk({ '/usr/local/bin/codex': NODE_SCRIPT }));
    // A program, a shell script, or a Node script with flags of its own `env` would read (`-S`).
    as(
      '/clis/claude/bin/claude',
      { PATH: '/usr/bin' },
      posixDisk({ '/clis/claude/bin/claude': '\u007fELF\u0002', '/clis/claude/bin/node': '' }),
    );
    as('/x/bin/cli', { PATH: '/usr/bin' }, posixDisk({ '/x/bin/cli': '#!/bin/sh\nexec node "$0.js"\n', '/x/bin/node': '' }));
    as('/x/bin/cli', { PATH: '/usr/bin' }, posixDisk({ '/x/bin/cli': '#!/usr/bin/env -S node --no-warnings\n', '/x/bin/node': '' }));
    // A name the PATH finds, or one that cannot be read.
    as('codex', { PATH: '/usr/bin' });
    as('/x/bin/gone', { PATH: '/usr/bin' }, posixDisk({ '/x/bin/node': '' }));
    // A PATH entry that is not a folder's full path is not looked in, as Harness Relay never starts from one.
    expect(posixLaunch('/clis/codex/bin/codex', [], { PATH: 'bin' }, fs).file).toBe('/clis/codex/bin/node');
  });

  it('is what launchOf starts on macOS and Linux', () => {
    // On a real disk only in process.test.ts; here a path nothing is at starts as it is.
    expect(launchOf('/nowhere/bin/codex', ['exec'], { PATH: '/usr/bin' }, 'linux', [])).toEqual({
      file: '/nowhere/bin/codex',
      args: ['exec'],
    });
  });
});

describe('finding a program in WSL', () => {
  // /proc/mounts in WSL2 (drvfs over 9P), with WSL1's kind of line, a drive whose folder has a space,
  // and what WSL mounts besides that is not a Windows drive.
  const MOUNTS = [
    '/dev/sdd / ext4 rw,relatime,discard,errors=remount-ro,data=ordered 0 0',
    'none /mnt/wslg tmpfs rw,relatime 0 0',
    'none /mnt/wsl tmpfs rw,relatime 0 0',
    'C:\\134 /mnt/c 9p rw,noatime,aname=drvfs;path=C:\\134;uid=1000;gid=1000;symlinkroot=/mnt/,cache=0x5,access=client,msize=65536,trans=fd,rfd=6,wfd=6 0 0',
    'D:\\134 /mnt/d 9p rw,noatime,aname=drvfs;path=D:\\134;uid=1000;gid=1000 0 0',
    'E:\\134 /mnt/my\\040drive drvfs rw,noatime,uid=1000,gid=1000 0 0',
    'other /srv/share 9p rw,trans=virtio 0 0',
  ].join('\n');
  const drives = windowsDriveMounts(MOUNTS);
  // WSL's PATH: Linux's, then Windows' (`appendWindowsPath`), with npm's global folder for Windows in it.
  const PATH =
    '/home/u/.local/bin:/usr/local/bin:/usr/bin:/bin:/mnt/wsl/docker-desktop/cli-tools/usr/bin:/mnt/c/Windows/system32:/mnt/c/Users/u/AppData/Roaming/npm:/mnt/my drive/tools';

  it('reads the Windows drives from /proc/mounts, and nothing else', () => {
    expect(drives).toEqual(['/mnt/c', '/mnt/d', '/mnt/my drive']);
    expect(windowsDriveMounts('/dev/sda1 / ext4 rw 0 0\nproc /proc proc rw 0 0\n')).toEqual([]);
    expect(windowsDriveMounts('')).toEqual([]);
  });

  it('looks in the PATH’s Linux folders only', () => {
    expect(searchDirs(PATH, drives)).toEqual([
      '/home/u/.local/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/mnt/wsl/docker-desktop/cli-tools/usr/bin',
    ]);
    // A folder whose name only starts like a drive's is not on it.
    expect(searchDirs('/mnt/cache/bin:/mnt/c:/mnt/c/x', ['/mnt/c'])).toEqual(['/mnt/cache/bin']);
    // Elsewhere (no Windows drive), the whole PATH.
    expect(searchDirs(PATH, [])).toEqual(PATH.split(':'));
  });

  it('never finds a CLI on the Windows drives, where npm’s shims for Windows are', () => {
    const disk = new Set(['/mnt/c/Users/u/AppData/Roaming/npm/codex', '/usr/bin/git', '/mnt/c/Windows/system32/git']);
    const isFile = (p: string) => disk.has(p);
    expect(findOnPath('codex', { PATH }, 'linux', [], isFile, drives)).toBeUndefined();
    expect(findOnPath('git', { PATH }, 'linux', [], isFile, drives)).toBe('/usr/bin/git');
    // Outside WSL the PATH is looked through as it is; on Windows, its own way.
    expect(findOnPath('codex', { PATH }, 'linux', [], isFile, [])).toBe('/mnt/c/Users/u/AppData/Roaming/npm/codex');
    expect(findOnPath('codex', { PATH: '/mnt/c/x' }, 'linux', ['/mnt/c/Users/u/AppData/Roaming/npm'], isFile, drives)).toBe(
      '/mnt/c/Users/u/AppData/Roaming/npm/codex',
    );
  });

  it('starts a name it finds in Linux, and says one only Windows has is missing', () => {
    const disk: PosixLaunchFs = {
      isProgram: (p) => ['/home/u/.local/bin/claude', '/mnt/c/Users/u/AppData/Roaming/npm/codex'].includes(p),
      head: () => '\u007fELF',
    };
    expect(posixLaunch('claude', ['-p'], { PATH }, disk, drives)).toEqual({ file: '/home/u/.local/bin/claude', args: ['-p'] });
    expect(posixLaunch('codex', ['app-server'], { PATH }, disk, drives)).toEqual({ file: 'codex', args: ['app-server'], missing: true });
    expect(posixLaunch('gone', [], { PATH }, disk, drives)).toEqual({ file: 'gone', args: [], missing: true });
    // A path is started as it is, also one on a Windows drive (the user chose it).
    expect(posixLaunch('/mnt/c/tools/cli', [], { PATH }, disk, drives)).toEqual({ file: '/mnt/c/tools/cli', args: [] });
    expect(launchOf('codex', [], { PATH }, 'linux', drives).missing).toBe(true);
  });
});

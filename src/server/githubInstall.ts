import { join, win32, posix } from 'node:path';
import { GITHUB_CLI_VERSION } from '../shared/toolVersions';
import type { InstallJob } from './cliInstall';
import { BREW_DIRS, findOnPath, isProgram } from './executable';
import { t } from './i18n';
import { installPortableArchive, portableInstallEnv, systemArchiveTool, type ArchiveHost, type PortableBuild } from './portableInstall';
import { runProcess } from './process';
import { cliFolder } from './protect';

const VERSION = GITHUB_CLI_VERSION;
export { GITHUB_CLI_VERSION };
// https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_checksums.txt
const SUMS: Record<string, string> = {
  macOS_amd64: '6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4',
  macOS_arm64: '1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509',
  linux_386: 'd49bb99ea094b012a1581b318b393c405cca8ff6e3b7f062cfe5678b8bd7ecaf',
  linux_amd64: '09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e',
  linux_arm64: '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02',
  linux_armv6: 'f29480e946c6db6033b9da3ef9e335a123047db7f8b5093b01a742801d876460',
  windows_386: '98b271472aad678952b86dae3dc9a564b0f9699e1d9d43f48977e35c8407f47d',
  windows_amd64: 'fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7',
  windows_arm64: 'b5c83ab9c836e89ebbe779902495565903b9eddf98688c7bf4af8898693c087e',
};

/** The version `gh --version` printed ("gh version 2.88.1 (2026-03-12)"). */
export function parseGhVersion(stdout: string): string | undefined {
  return /gh version (\d+\.\d+\.\d+)/.exec(stdout)?.[1];
}

export function githubCliBuild(platform: NodeJS.Platform = process.platform, arch: string = process.arch): PortableBuild | undefined {
  const systems: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', linux: 'linux', win32: 'windows' };
  const architectures: Record<string, string> = { x64: 'amd64', arm64: 'arm64', arm: 'armv6', ia32: '386' };
  const target = systems[platform] + '_' + architectures[arch];
  const sha256 = SUMS[target];
  if (!sha256) return;
  const file = 'gh_' + VERSION + '_' + target + (platform === 'linux' ? '.tar.gz' : '.zip');
  return {
    url: 'https://github.com/cli/cli/releases/download/v' + VERSION + '/' + file,
    sha256,
    exe: platform === 'win32' ? 'bin/gh.exe' : 'bin/gh',
    stripDirectory: platform !== 'win32',
  };
}

const githubFolder = () => join(cliFolder(), 'github-cli');

/** Keep using gh from the user's PATH or package manager before the portable copy that Relay installed. */
export function findGithubCli(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  hasProgram = isProgram,
  folder = githubFolder(),
): string | undefined {
  // The desktop app may still have the PATH from before a system installation.
  const windowsPrograms = env.ProgramFiles ?? env.PROGRAMFILES;
  const extra = platform === 'win32' ? (windowsPrograms ? [win32.join(windowsPrograms, 'GitHub CLI')] : []) : BREW_DIRS;
  const onPath = findOnPath('gh', env, platform, extra, hasProgram);
  if (onPath) return onPath;
  const privateBin = (platform === 'win32' ? win32 : posix).join(folder, 'bin', platform === 'win32' ? 'gh.exe' : 'gh');
  return hasProgram(privateBin) ? privateBin : undefined;
}

export function githubCliAvailable(): boolean {
  return Boolean(findGithubCli());
}

export function canInstallGithubCli(platform = process.platform, arch: string = process.arch, tool = systemArchiveTool): boolean {
  return Boolean(githubCliBuild(platform, arch) && tool('curl') && tool('tar'));
}

interface GithubInstallHost extends ArchiveHost {
  build?: PortableBuild;
  folder?: string;
  current?: () => string | undefined;
  probe?: (exe: string) => Promise<boolean>;
}

export async function installGithubCli(
  job: InstallJob,
  { build = githubCliBuild(), folder = githubFolder(), current = findGithubCli, probe, ...host }: GithubInstallHost = {},
): Promise<void> {
  const signal = job.abort.signal;
  signal.throwIfAborted();
  if (current()) return;
  if (!build) throw new Error(t().appInstallManual);
  const env = portableInstallEnv();
  const version = async (exe: string) => {
    try {
      const result = await runProcess({ bin: exe, args: ['--version'], signal, env, timeoutMs: 10_000, maxCapture: 1024 });
      return result.code === 0 && parseGhVersion(result.stdout) === VERSION;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  };
  job.append('GitHub CLI ' + VERSION + '\n');
  await installPortableArchive(
    build,
    folder,
    signal,
    env,
    probe ?? version,
    (step) => new Error({ tools: t().appInstallManual, download: t().githubArchiveDownload, run: t().githubArchiveRun }[step]),
    host,
  );
}

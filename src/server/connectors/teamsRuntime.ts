import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { POWERSHELL_VERSION } from '../../shared/toolVersions';
import { t } from '../i18n';
import { installPortableArchive, type ArchiveHost } from '../portableInstall';
import { cliFolder } from '../protect';

export { publishPortableDirectory as publishTeamsDirectory } from '../portableInstall';

// SHA-256 digests from Microsoft's official release:
// https://github.com/PowerShell/PowerShell/releases/tag/v7.7.1
const VERSION = POWERSHELL_VERSION;
export { POWERSHELL_VERSION };
const SUMS: Record<string, string> = {
  'osx-arm64': '3f52dfa9246041c054f5014f43662e0823c25ad4a0e61401c878ad15b7863e27',
  'osx-x64': 'd81d48109194f69b072c2bb518d6adabb5d9b5e7e29df81f1356ab426fb84d90',
  'linux-x64': 'a65a8c81e51dbc4d4f492c737b0a0c635444107748bfb470b04819932dde79eb',
  'linux-arm64': 'e406d329edfec0a7c14b97acfce69c58365a4c709c8b682f1b4f71c0988d8ea1',
  'linux-arm32': '8b529b2bd888905cc25b7cae009dd292c5acc4f2ec7ee8a8a835c95a0cc08e51',
  'linux-musl-x64': '988e778e989dd1e78dee7e10915392cf1e29041cc11af848ed215064bd5d0126',
  'win-x64': '8f4c3878c8da9a5a599c23294fd585ab3c4269a4ec140cf18b7904cdca132a48',
  'win-arm64': 'b0717912547d5ec7c1cf02ab61543fe1034ac6d1e91a4bba96d317cab5b9fe42',
  'win-x86': 'd97b3dec79b63bfb5f6bd31f6ee9cf03d4dd8fa5ad1ee352be4e4b8d8dc48cd7',
};

export function powerShellBuild(platform: NodeJS.Platform, arch: string, musl: boolean) {
  const systems: Partial<Record<NodeJS.Platform, string>> = { darwin: 'osx', linux: musl ? 'linux-musl' : 'linux', win32: 'win' };
  const os = systems[platform];
  if (!os) return;
  const target = os + '-' + (arch === 'arm' ? 'arm32' : arch === 'ia32' ? 'x86' : arch);
  const sha256 = SUMS[target];
  if (!sha256) return;
  const windows = platform === 'win32';
  const file = (windows ? 'PowerShell-' : 'powershell-') + VERSION + '-' + target + (windows ? '.zip' : '.tar.gz');
  return {
    url: 'https://github.com/PowerShell/PowerShell/releases/download/v' + VERSION + '/' + file,
    sha256,
    exe: windows ? 'pwsh.exe' : 'pwsh',
  };
}

export const runtimeFolder = () => join(cliFolder(), 'teams-powershell-' + VERSION);

export const teamsModulesFolder = () => join(cliFolder(), 'teams-modules');

export class TeamsRuntimeError extends Error {}

/** Publish only an intact official archive whose pwsh starts here. A cancelled install leaves any previous runtime in place. */
export async function installTeamsRuntime(
  signal: AbortSignal,
  probe: (executable: string) => Promise<number | null>,
  env: NodeJS.ProcessEnv,
  {
    build = powerShellBuild(
      process.platform,
      process.arch,
      ['/lib/ld-musl-x86_64.so.1', '/lib/ld-musl-aarch64.so.1', '/lib/ld-musl-armhf.so.1'].some(existsSync),
    ),
    folder = runtimeFolder(),
    ...host
  }: ArchiveHost & { build?: ReturnType<typeof powerShellBuild>; folder?: string } = {},
): Promise<void> {
  if (!build) throw new TeamsRuntimeError(t().teamsRuntimeUnsupported);
  await installPortableArchive(
    build,
    folder,
    signal,
    env,
    async (exe) => {
      const code = await probe(exe);
      return code === 0 || code === 21;
    },
    (step) => new TeamsRuntimeError({ tools: t().teamsRuntimeTools, download: t().teamsRuntimeDownload, run: t().teamsRuntimeRun }[step]),
    host,
  );
}

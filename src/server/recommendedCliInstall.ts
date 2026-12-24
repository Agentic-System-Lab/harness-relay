import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, posix, resolve, sep, win32 } from 'node:path';
import { GITHUB_CLI_VERSION } from '../shared/toolVersions';
import type { InstallJob } from './cliInstall';
import { BREW_DIRS, findOnPath, isProgram } from './executable';
import { canInstallGithubCli, findGithubCli, githubCliBuild, installGithubCli } from './githubInstall';
import {
  installPortableArchive,
  portableInstallEnv,
  publishPortableDirectory,
  systemArchiveTool,
  type ArchiveHost,
  type PortableBuild,
} from './portableInstall';
import { runProcess } from './process';
import { cliFolder } from './protect';

/*
 * Isolated, pinned one-click installer and remover for recommended official CLIs.
 *
 * Security invariants (modeled in bend/features.bend and cross-checked in test/bend-verify.test.ts):
 * - NEVER auto-installed during kit apply or Auto Team (`canAutoInstallCli` is always false).
 * - Only runs on an explicit per-CLI user click (`POST /api/tools/recommendations/cli/install`).
 * - Every install goes into its own private folder under `cliFolder()`:
 *     - `gh` → `<cliFolder>/github-cli` (reusing `githubInstall.ts` pinned `GITHUB_CLI_VERSION` + SHA-256)
 *     - `duckdb`, `pandoc`, `uv`, `metabase`, `eas`, `firebase` → `<cliFolder>/recommended/<slug>`
 * - Never writes to `/usr/local/bin`, global npm, or the user's system PATH.
 * - Portable binary archives verify exact pinned SHA-256 digests (`installPortableArchive`).
 * - npm CLIs install pinned exact versions with `--ignore-scripts --no-audit --no-fund` into a
 *   staging prefix and publish atomically (`publishPortableDirectory`).
 * - Removing (`POST /api/tools/recommendations/cli/remove`) ONLY deletes Harness Relay's own
 *   private folder (with symlink containment checks) and NEVER touches a system-installed CLI.
 */

const GH_VERSION = GITHUB_CLI_VERSION;

const DUCKDB_VERSION = '2.0.1';
// https://github.com/duckdb/duckdb/releases/tag/v2.0.1
const DUCKDB_SUMS: Record<string, string> = {
  'osx-arm64': '7809dc1ea9215db53f76bdd539e38186c2310b6a3b5800581bf65876048556aa',
  'osx-amd64': 'f63131b6e1e69ded1a55e0b96f2f1d77658e4cf5b666346487c927820a4d53c5',
  'linux-amd64': 'b676268be4d39e4e41a904442c9796c9914e645cc085c7505f048f2c992b5eca',
  'linux-arm64': '84e37891fcc45c887e30220f51a4914995cd8174139e87f8efd311ac83c956a7',
  'windows-amd64': '9df372514a06e9edbdca294cc43fdfbfc4e80799c8292d0964239cfcbb8718cf',
  'windows-arm64': '484f1c0df9949f33c30dd81288ac28bbf751a01c61045e8ad2c03527d33e3634',
};

const PANDOC_VERSION = '3.14';
// https://github.com/jgm/pandoc/releases/tag/3.14
const PANDOC_SUMS: Record<string, { file: string; sha256: string; exe: string }> = {
  darwin_arm64: {
    file: `pandoc-${PANDOC_VERSION}-arm64-macOS.zip`,
    sha256: '58d6593884fec9d4424b641b92503c316d9c36decb2891ff8d73ae74dd3b6304',
    exe: 'bin/pandoc',
  },
  darwin_x64: {
    file: `pandoc-${PANDOC_VERSION}-x86_64-macOS.zip`,
    sha256: '891708579061e7b1c1a6ce0df30ebb3cb2b6d0ca045ed3c8554ab830c1e0c270',
    exe: 'bin/pandoc',
  },
  linux_x64: {
    file: `pandoc-${PANDOC_VERSION}-linux-amd64.tar.gz`,
    sha256: 'c5f4720cdefb3f7bdc5d07202ef579feef0d1370773c873804dd8fdaa8c4f1b8',
    exe: 'bin/pandoc',
  },
  linux_arm64: {
    file: `pandoc-${PANDOC_VERSION}-linux-arm64.tar.gz`,
    sha256: 'c692f3d78a415741bbbac4cdbbbe26fa7edca1f43d2301b982fbf4009cc8cf7f',
    exe: 'bin/pandoc',
  },
  win32_x64: {
    file: `pandoc-${PANDOC_VERSION}-windows-x86_64.zip`,
    sha256: '0144b96e8c7b023fd382ec5ef5bdc475e873f1019d6fa72502492df2c9a94a3b',
    exe: 'pandoc.exe',
  },
};

const UV_VERSION = '0.13.17';
// https://github.com/astral-sh/uv/releases/tag/0.13.17
const UV_SUMS: Record<string, { file: string; sha256: string; exe: string; stripDirectory: boolean }> = {
  darwin_arm64: {
    file: 'uv-aarch64-apple-darwin.tar.gz',
    sha256: '12d7e5283a4107716389940d8b7b9eff3e5e8152edf3cf51b26d3a7b6736b4ab',
    exe: 'uv',
    stripDirectory: true,
  },
  darwin_x64: {
    file: 'uv-x86_64-apple-darwin.tar.gz',
    sha256: 'eb37547e938896bcaa35fb0d7e52b41cb5f62cf4e41f5ea5cc676216e8ef25ff',
    exe: 'uv',
    stripDirectory: true,
  },
  linux_x64: {
    file: 'uv-x86_64-unknown-linux-gnu.tar.gz',
    sha256: 'aed32e5d7f83da8d91dc5cd266791282eb2c4d0393ae825d26786d1cf72ac55c',
    exe: 'uv',
    stripDirectory: true,
  },
  linux_arm64: {
    file: 'uv-aarch64-unknown-linux-gnu.tar.gz',
    sha256: '2eefc2d3869caf3d37b709ac7c06b5edf41fedae286a0c0d98f62ee20f8980b4',
    exe: 'uv',
    stripDirectory: true,
  },
  win32_x64: {
    file: 'uv-x86_64-pc-windows-msvc.zip',
    sha256: '36f0b1614657755db8782842a627bc56f293a6275cfc5d14fa2d62b215646a55',
    exe: 'uv.exe',
    stripDirectory: false,
  },
};

export type ManagedRecommendedCliSlug = 'gh' | 'duckdb' | 'pandoc' | 'uv' | 'metabase' | 'eas' | 'firebase';

export interface RecommendedCliRecipe {
  slug: ManagedRecommendedCliSlug;
  binary: string;
  version: string;
  method: 'github' | 'archive' | 'npm';
  npmPackage?: string;
}

export const RECOMMENDED_CLI_RECIPES: Readonly<Record<ManagedRecommendedCliSlug, RecommendedCliRecipe>> = {
  gh: { slug: 'gh', binary: 'gh', version: GH_VERSION, method: 'github' },
  duckdb: { slug: 'duckdb', binary: 'duckdb', version: DUCKDB_VERSION, method: 'archive' },
  pandoc: { slug: 'pandoc', binary: 'pandoc', version: PANDOC_VERSION, method: 'archive' },
  uv: { slug: 'uv', binary: 'uv', version: UV_VERSION, method: 'archive' },
  metabase: { slug: 'metabase', binary: 'mb', version: '0.6.1', method: 'npm', npmPackage: '@metabase/cli' },
  eas: { slug: 'eas', binary: 'eas', version: '28.5.0', method: 'npm', npmPackage: 'eas-cli' },
  firebase: { slug: 'firebase', binary: 'firebase', version: '16.0.0', method: 'npm', npmPackage: 'firebase-tools' },
};

export function isManagedCliSlug(slug: string): slug is ManagedRecommendedCliSlug {
  return Object.prototype.hasOwnProperty.call(RECOMMENDED_CLI_RECIPES, slug);
}

export function duckdbBuild(platform: NodeJS.Platform = process.platform, arch: string = process.arch): PortableBuild | undefined {
  const os = platform === 'darwin' ? 'osx' : platform === 'linux' ? 'linux' : platform === 'win32' ? 'windows' : undefined;
  const cpu = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : undefined;
  if (!os || !cpu) return undefined;
  const key = `${os}-${cpu}`;
  const sha256 = DUCKDB_SUMS[key];
  if (!sha256) return undefined;
  const ext = platform === 'win32' ? '.zip' : '.tar.gz';
  return {
    url: `https://github.com/duckdb/duckdb/releases/download/v${DUCKDB_VERSION}/duckdb-cli-${key}${ext}`,
    sha256,
    exe: platform === 'win32' ? 'duckdb.exe' : 'duckdb',
    stripDirectory: false,
  };
}

export function pandocBuild(platform: NodeJS.Platform = process.platform, arch: string = process.arch): PortableBuild | undefined {
  const entry = PANDOC_SUMS[`${platform}_${arch}`];
  if (!entry) return undefined;
  return {
    url: `https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/${entry.file}`,
    sha256: entry.sha256,
    exe: entry.exe,
    stripDirectory: true,
  };
}

export function uvBuild(platform: NodeJS.Platform = process.platform, arch: string = process.arch): PortableBuild | undefined {
  const entry = UV_SUMS[`${platform}_${arch}`];
  if (!entry) return undefined;
  return {
    url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${entry.file}`,
    sha256: entry.sha256,
    exe: entry.exe,
    stripDirectory: entry.stripDirectory,
  };
}

function pathMod(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix;
}

function pathDelimiter(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':';
}

/**
 * Resolves how to launch npm without going through a shell (`cmd.exe`): on macOS/Linux uses the
 * `npm` binary on PATH (or Homebrew dirs); on Windows runs `node.exe` beside `npm.cmd` with
 * `node_modules\npm\bin\npm-cli.js` (or `npm.exe` directly), matching `cliInstall.ts`.
 */
export function launchRecommendedNpm(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hasProgram = isProgram,
  hasFile: (path: string) => boolean = existsSync,
): { bin: string; args: string[] } | undefined {
  if (platform !== 'win32') {
    const npm = findOnPath('npm', env, platform, platform === 'darwin' ? BREW_DIRS : [], hasProgram);
    return npm ? { bin: npm, args: [] } : undefined;
  }
  const npm = findOnPath('npm', env, platform, [], hasProgram);
  if (!npm) return undefined;
  if (/\.exe$/i.test(npm)) return { bin: npm, args: [] };
  const dir = win32.dirname(npm);
  const node = win32.join(dir, 'node.exe');
  const cli = win32.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return hasProgram(node) && hasFile(cli) ? { bin: node, args: [cli] } : undefined;
}

/** Private installation folder for a Relay-managed recommended CLI. */
export function managedCliFolder(
  slug: ManagedRecommendedCliSlug,
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
): string {
  const p = pathMod(platform);
  return slug === 'gh' ? p.join(clisDir, 'github-cli') : p.join(clisDir, 'recommended', slug);
}

/** Executable path inside a Relay-managed recommended CLI's private folder. */
export function managedCliExe(
  slug: ManagedRecommendedCliSlug,
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
): string {
  const folder = managedCliFolder(slug, clisDir, platform);
  const p = pathMod(platform);
  if (slug === 'gh') return p.join(folder, 'bin', platform === 'win32' ? 'gh.exe' : 'gh');
  if (slug === 'duckdb') return p.join(folder, platform === 'win32' ? 'duckdb.exe' : 'duckdb');
  if (slug === 'uv') return p.join(folder, platform === 'win32' ? 'uv.exe' : 'uv');
  if (slug === 'pandoc') return platform === 'win32' ? p.join(folder, 'pandoc.exe') : p.join(folder, 'bin', 'pandoc');
  const bin = RECOMMENDED_CLI_RECIPES[slug].binary;
  return platform === 'win32' ? p.join(folder, `${bin}.cmd`) : p.join(folder, 'bin', bin);
}

/** Directory containing the executable for PATH injection when installed by Harness Relay. */
export function managedCliBinDir(
  slug: ManagedRecommendedCliSlug,
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
): string {
  return pathMod(platform).dirname(managedCliExe(slug, clisDir, platform));
}

export function isManagedRecommendedCli(
  slug: string,
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
  hasProgram = isProgram,
): boolean {
  if (!isManagedCliSlug(slug)) return false;
  return hasProgram(managedCliExe(slug, clisDir, platform));
}

export interface RecommendedCliProbe {
  installed: boolean;
  managed: boolean;
  canInstall: boolean;
  version?: string;
}

export function canInstallRecommendedCliRecipe(
  slug: string,
  {
    platform = process.platform,
    arch = process.arch,
    env = process.env,
    tool = systemArchiveTool,
    hasProgram = isProgram,
  }: {
    platform?: NodeJS.Platform;
    arch?: string;
    env?: NodeJS.ProcessEnv;
    tool?: typeof systemArchiveTool;
    hasProgram?: typeof isProgram;
  } = {},
): boolean {
  if (!isManagedCliSlug(slug)) return false;
  const recipe = RECOMMENDED_CLI_RECIPES[slug];
  if (recipe.method === 'github') return canInstallGithubCli(platform, arch, tool);
  if (recipe.method === 'archive') {
    const build = slug === 'duckdb' ? duckdbBuild(platform, arch) : slug === 'uv' ? uvBuild(platform, arch) : pandocBuild(platform, arch);
    return Boolean(build && tool('curl') && tool('tar'));
  }
  return Boolean(launchRecommendedNpm(env, platform, hasProgram));
}

export function probeRecommendedCli(
  slug: string,
  binary: string,
  {
    clisDir = cliFolder(),
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    tool = systemArchiveTool,
    hasProgram = isProgram,
  }: {
    clisDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    arch?: string;
    tool?: typeof systemArchiveTool;
    hasProgram?: typeof isProgram;
  } = {},
): RecommendedCliProbe {
  const managed = isManagedRecommendedCli(slug, clisDir, platform, hasProgram);
  const onPath =
    slug === 'gh'
      ? Boolean(findGithubCli(env, platform, hasProgram, managedCliFolder('gh', clisDir, platform)))
      : Boolean(findOnPath(binary, env, platform, platform === 'win32' ? [] : BREW_DIRS, hasProgram));
  const version = isManagedCliSlug(slug) ? RECOMMENDED_CLI_RECIPES[slug].version : undefined;
  const canInstall = canInstallRecommendedCliRecipe(slug, { platform, arch, env, tool, hasProgram });
  return {
    installed: onPath || managed,
    managed,
    canInstall,
    ...(version ? { version } : {}),
  };
}

/** Returns existing `bin` directories for Relay-managed recommended CLIs (appended to agent PATH). */
export function recommendedCliBinDirs(
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
  hasProgram = isProgram,
): string[] {
  const dirs: string[] = [];
  for (const slug of Object.keys(RECOMMENDED_CLI_RECIPES) as ManagedRecommendedCliSlug[]) {
    if (!isManagedRecommendedCli(slug, clisDir, platform, hasProgram)) continue;
    const dir = managedCliBinDir(slug, clisDir, platform);
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}

/**
 * Appends Relay-managed recommended CLI bin directories to an agent's PATH without overriding
 * any user-installed system binaries (system PATH entries stay first).
 */
export function addRecommendedClisToPath(
  env: NodeJS.ProcessEnv,
  clisDir = cliFolder(),
  platform: NodeJS.Platform = process.platform,
  hasProgram = isProgram,
): void {
  const extra = recommendedCliBinDirs(clisDir, platform, hasProgram);
  if (!extra.length) return;
  const delim = pathDelimiter(platform);
  const key = platform === 'win32' ? (Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH') : 'PATH';
  const cur = (env[key] ?? '').split(delim).filter(Boolean);
  const added = extra.filter((d) => !cur.includes(d));
  if (!added.length) return;
  env[key] = [...cur, ...added].join(delim);
}

export interface RecommendedCliManager {
  probe(slug: string, binary: string): RecommendedCliProbe;
  install(slug: string): Promise<{ installed: true; managed: true; version: string }>;
  remove(slug: string): Promise<{ removed: true }>;
}

function pathFirst(env: NodeJS.ProcessEnv, dir: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const next = { ...env };
  const delim = pathDelimiter(platform);
  const key = platform === 'win32' ? (Object.keys(next).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH') : 'PATH';
  const parts = (next[key] ?? '').split(delim).filter(Boolean);
  next[key] = [dir, ...parts.filter((p) => p !== dir)].join(delim);
  return next;
}

function assertSafeManagedFolder(folder: string, clisDir: string): void {
  const realClis = existsSync(clisDir) ? realpathSync(clisDir) : resolve(clisDir);
  const prefix = realClis.endsWith(sep) ? realClis : realClis + sep;
  const checkEntry = (target: string): void => {
    let st;
    try {
      st = lstatSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing to modify non-directory or symlink CLI path: ${target}`);
    }
    const realTarget = realpathSync(target);
    if (!realTarget.startsWith(prefix)) {
      throw new Error(`CLI folder escapes managed directory: ${target}`);
    }
  };
  const parent = dirname(folder);
  if (resolve(parent) !== resolve(clisDir)) checkEntry(parent);
  checkEntry(folder);
}

export function createRecommendedCliManager(
  options: {
    clisDir?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    env?: NodeJS.ProcessEnv;
    archiveHost?: ArchiveHost;
  } = {},
): RecommendedCliManager {
  const clisDir = options.clisDir ?? cliFolder();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const activeOps = new Set<string>();

  return {
    probe(slug, binary) {
      return probeRecommendedCli(slug, binary, { clisDir, env, platform, arch });
    },

    async install(slug) {
      if (!isManagedCliSlug(slug)) {
        throw new Error(`CLI "${slug}" does not support one-click installation.`);
      }
      if (activeOps.has(slug)) {
        throw new Error(`Another operation is already running for "${slug}".`);
      }
      activeOps.add(slug);
      try {
        const recipe = RECOMMENDED_CLI_RECIPES[slug];
        const folder = managedCliFolder(slug, clisDir, platform);
        const signal = new AbortController().signal;

        assertSafeManagedFolder(folder, clisDir);
        if (isManagedRecommendedCli(slug, clisDir, platform)) {
          return { installed: true, managed: true, version: recipe.version };
        }

        if (recipe.method === 'github') {
          const job = { abort: new AbortController(), append: () => {} } as unknown as InstallJob;
          await installGithubCli(job, {
            build: githubCliBuild(platform, arch),
            folder,
            current: () => (isManagedRecommendedCli('gh', clisDir, platform) ? managedCliExe('gh', clisDir, platform) : undefined),
            ...options.archiveHost,
          });
          return { installed: true, managed: true, version: recipe.version };
        }

        if (recipe.method === 'archive') {
          const build =
            slug === 'duckdb' ? duckdbBuild(platform, arch) : slug === 'uv' ? uvBuild(platform, arch) : pandocBuild(platform, arch);
          if (!build) throw new Error(`No official verified binary build for ${slug} on ${platform}/${arch}.`);
          const installEnv = portableInstallEnv(env);
          const probeExe = async (exe: string) => {
            try {
              const res = await runProcess({ bin: exe, args: ['--version'], signal, env: installEnv, timeoutMs: 15_000, maxCapture: 1024 });
              return res.code === 0 && !res.timedOut;
            } catch {
              return false;
            }
          };
          await installPortableArchive(
            build,
            folder,
            signal,
            installEnv,
            probeExe,
            (step) => new Error(`Could not install ${slug} (${step}).`),
            options.archiveHost,
          );
          return { installed: true, managed: true, version: recipe.version };
        }

        // Isolated npm CLI install (--strict-allow-scripts=false --ignore-scripts, pinned version, private prefix).
        const npm = launchRecommendedNpm(env, platform);
        if (!npm) {
          throw new Error(`npm is required on PATH to install ${recipe.npmPackage}.`);
        }
        const p = pathMod(platform);
        await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
        const temp = await mkdtemp(folder + '-install-');
        const staged = p.join(temp, 'prefix');
        const cache = p.join(temp, 'install-cache');
        try {
          await mkdir(staged, { mode: 0o700 });
          const installEnv = pathFirst(portableInstallEnv(env), p.dirname(npm.bin), platform);
          // Preserve .CMD on Windows so winLaunch.ts can resolve npm's installed `<binary>.cmd` shim.
          if (platform === 'win32') installEnv.PATHEXT = '.COM;.EXE;.BAT;.CMD';
          const res = await runProcess({
            bin: npm.bin,
            args: [
              ...npm.args,
              'install',
              '--global',
              '--prefix',
              staged,
              '--cache',
              cache,
              '--no-audit',
              '--no-fund',
              '--strict-allow-scripts=false',
              '--ignore-scripts',
              `${recipe.npmPackage}@${recipe.version}`,
            ],
            cwd: staged,
            env: installEnv,
            signal,
            timeoutMs: 180_000,
            maxCapture: 16_000,
          });
          if (res.code !== 0 || res.timedOut) {
            throw new Error(`npm install failed for ${recipe.npmPackage}@${recipe.version}.`);
          }
          const stagedExe = platform === 'win32' ? win32.join(staged, `${recipe.binary}.cmd`) : posix.join(staged, 'bin', recipe.binary);
          if (!isProgram(stagedExe)) {
            throw new Error(`Installed ${recipe.npmPackage} did not produce ${recipe.binary}.`);
          }
          const check = await runProcess({
            bin: stagedExe,
            args: ['--version'],
            cwd: staged,
            env: installEnv,
            signal,
            timeoutMs: 30_000,
            maxCapture: 1024,
          });
          if (check.code !== 0 || check.timedOut) {
            throw new Error(`Installed ${recipe.binary} failed --version check.`);
          }
          assertSafeManagedFolder(folder, clisDir);
          await publishPortableDirectory(staged, folder, signal);
          return { installed: true, managed: true, version: recipe.version };
        } finally {
          await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        }
      } finally {
        activeOps.delete(slug);
      }
    },

    async remove(slug) {
      if (!isManagedCliSlug(slug)) {
        throw new Error(`CLI "${slug}" is not managed by Harness Relay.`);
      }
      if (activeOps.has(slug)) {
        throw new Error(`Another operation is already running for "${slug}".`);
      }
      activeOps.add(slug);
      try {
        if (!isManagedRecommendedCli(slug, clisDir, platform)) {
          throw new Error(`CLI "${slug}" is not installed by Harness Relay and cannot be removed here.`);
        }
        const folder = managedCliFolder(slug, clisDir, platform);
        assertSafeManagedFolder(folder, clisDir);
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
        return { removed: true };
      } finally {
        activeOps.delete(slug);
      }
    },
  };
}

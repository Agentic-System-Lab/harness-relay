/**
 * The agent CLIs a Docker image comes with (the Dockerfile's RELAY_CLIS; docs/docker.md, "Without
 * internet"), for a machine that cannot download them: each installed as Settings installs it
 * (`CliInstaller`, `CLI_RECIPES`), at the version Harness Relay was checked with, into a folder of its
 * own in the folder given, with a link to its program in that folder's `bin`, which the image puts on
 * the PATH. The image's copies are read-only and never update themselves: a newer one comes with an
 * image built again.
 *
 * Only the CLIs whose install is the version checked (`INSTALLS_CHECKED`): Claude Code, Codex, Copilot
 * and the open agents, which are also the ones that run on the user's own model server with no service
 * of their maker's (Claude Code, Codex and Copilot on an endpoint need no sign-in). Grok needs its own
 * sign-in to start, Cursor, Antigravity and Muse Code their own services, and their installers take
 * their maker's newest, which updates itself: Settings installs those.
 *
 * Usage, in the image's build (as root):
 *   node --import tsx scripts/docker/clis.ts <folder> <cli>...
 *     <cli>  claude, codex, copilot, opencode, goose, cline, openhands, pi, or `all` for the eight;
 *            separated by spaces or commas, as RELAY_CLIS is
 */
import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHECKED_VERSIONS } from '../../src/shared/cliVersions';
import { PROVIDERS, PROVIDER_LABEL, type BuiltinProvider as Provider } from '../../src/shared/types';
import { CLI_RECIPES, CliInstaller, INSTALLS_CHECKED, installedProgram } from '../../src/server/cliInstall';
import { parseVersion } from '../../src/server/cliVersion';
import { runProcess } from '../../src/server/process';
import type { SettingsStore } from '../../src/server/settings';

/** The CLIs an image can come with, in Settings' order: those whose install is the version checked. */
export const IMAGE_CLIS: readonly Provider[] = PROVIDERS.filter((p) => INSTALLS_CHECKED.has(p));

/**
 * The CLIs RELAY_CLIS names (words separated by spaces or commas, `all` for every one an image can
 * come with), each once, in Settings' order; and the words that name none of them.
 */
export function parseClis(words: readonly string[]): { clis: Provider[]; refused: string[] } {
  const asked = new Set<string>();
  const refused: string[] = [];
  for (const word of words.flatMap((w) => w.split(/[\s,]+/)).filter(Boolean)) {
    const name = word.toLowerCase();
    if (name === 'all') for (const p of IMAGE_CLIS) asked.add(p);
    else if ((IMAGE_CLIS as readonly string[]).includes(name)) asked.add(name);
    else refused.push(word);
  }
  return { clis: IMAGE_CLIS.filter((p) => asked.has(p)), refused };
}

/** Why a word of RELAY_CLIS was refused, in a line of the build's log. */
export function refusal(word: string): string {
  const other = PROVIDERS.find((p) => p === word.toLowerCase());
  return other
    ? `${PROVIDER_LABEL[other]} (${word}) cannot come with the image: it needs its maker's own service and updates itself. Install it from its card in Settings.`
    : `${word} is not a CLI the image can come with: ${IMAGE_CLIS.join(', ')}, or all.`;
}

/** The program's `--version`, run as a check that it runs where it was installed. */
async function versionOf(bin: string, signal: AbortSignal): Promise<string | undefined> {
  const r = await runProcess({ bin, args: ['--version'], env: process.env, timeoutMs: 2 * 60_000, signal });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(-400) || (r.timedOut ? 'timed out' : `exit ${r.code}`));
  return parseVersion(r.stdout || r.stderr);
}

/** What `installClis()` needs of Settings' installer (`CliInstaller`; a stand-in in tests). */
export type ImageInstaller = Pick<CliInstaller, 'install' | 'view' | 'folder'>;

/**
 * Installs `clis` into `folder`, all at once, with the installer `make` gives (told through `changed`
 * when each install has ended), and links each program into `<folder>/bin`; says how each went, and
 * where a long one is now and then. 0 when every one was installed, else 1: one refused before it
 * starts or failing leaves the others to finish. A version other than the one checked only warns.
 */
export async function installClis(
  folder: string,
  clis: readonly Provider[],
  make: (changed: (p: Provider) => void) => ImageInstaller,
  say: Pick<Console, 'log' | 'warn' | 'error'> = console,
): Promise<number> {
  const bin = join(folder, 'bin');
  mkdirSync(bin, { recursive: true });
  const ended = new Map<Provider, () => void>();
  const installer = make((p) => ended.get(p)?.());
  let failed = 0;
  // A long install (OpenHands' Python and packages) says where it is now and then, as Settings' card does.
  const pending = new Set(clis);
  const progress = setInterval(() => {
    for (const p of pending) {
      const last = (installer.view(p).job?.log ?? '').trim().split('\n').at(-1)?.slice(0, 200);
      say.log(`[clis] ${PROVIDER_LABEL[p]}: still installing${last ? `: ${last}` : ''}`);
    }
  }, 30_000);
  try {
    await Promise.all(
      clis.map(async (p) => {
        const done = new Promise<void>((resolve) => ended.set(p, resolve));
        say.log(`[clis] ${PROVIDER_LABEL[p]} ${CHECKED_VERSIONS[p]}: installing into ${installer.folder(p)}`);
        let refusedNow: string | undefined;
        try {
          installer.install(p);
        } catch (err) {
          // Refused before anything started (a copy there already, a tool it needs missing): the others go on.
          refusedNow = (err as Error).message;
        }
        // Nothing started, so nothing ends: no waiting for it.
        if (refusedNow !== undefined || installer.view(p).job?.state !== 'running') ended.get(p)?.();
        await done;
        pending.delete(p);
        const job = installer.view(p).job;
        if (refusedNow !== undefined || job?.state !== 'success') {
          failed++;
          say.error(`[clis] ${PROVIDER_LABEL[p]} was not installed: ${refusedNow ?? job?.error ?? 'no install ran'}\n${job?.log ?? ''}`);
          return;
        }
        const program = installedProgram(CLI_RECIPES[p], installer.folder(p), 'linux');
        const link = join(bin, basename(program));
        rmSync(link, { force: true });
        symlinkSync(program, link);
        const version = installer.view(p).installed?.version;
        say.log(`[clis] ${PROVIDER_LABEL[p]}: ${link} -> ${program}, version ${version ?? '(not said)'}`);
        if (version !== CHECKED_VERSIONS[p])
          say.warn(`[clis] ${PROVIDER_LABEL[p]} says it is ${version ?? 'no version'}, not ${CHECKED_VERSIONS[p]}`);
      }),
    );
  } finally {
    clearInterval(progress);
  }
  return failed ? 1 : 0;
}

async function main(): Promise<number> {
  const [folder, ...words] = process.argv.slice(2);
  if (!folder) {
    console.error('Usage: node --import tsx scripts/docker/clis.ts <folder> <cli>...');
    return 2;
  }
  const { clis, refused } = parseClis(words);
  if (refused.length) {
    for (const word of refused) console.error(refusal(word));
    return 2;
  }
  // Settings' installer, its executable path setting the only part of Settings it would change: none here.
  const settings = { customBin: () => '', update: () => undefined, env: () => process.env } as unknown as SettingsStore;
  return installClis(
    folder,
    clis,
    (changed) => new CliInstaller(settings, { changed }, { dir: folder, version: (_p, b, signal) => versionOf(b, signal) }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();

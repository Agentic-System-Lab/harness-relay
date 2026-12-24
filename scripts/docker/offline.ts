/**
 * What the offline image comes with besides Harness Relay (the Dockerfile's `offline` stage, Docker Hub's
 * `<version>-offline` and `offline` tags; docs/docker.md, "The offline image"), for a machine that cannot
 * download them: voice input's engine (whisper-server), its three models and speaker separation, in a
 * folder the image keeps read-only for the user it runs as (RELAY_VOICE_DIR, with RELAY_VOICE_PROVIDED=on,
 * so that Harness Relay uses them as they are), and Cua's program for the computer tools, linked on the
 * PATH. Each is installed as Settings installs it, by the same code: the same downloads, checksums and
 * checks (voice input's engine started with each model and answering), on the image's own processor.
 *
 * Usage, in the image's build (as root):
 *   node --import tsx scripts/docker/offline.ts <voice folder> <Cua's folder> <Cua's link>
 *
 * With RELAY_DATA_DIR and TMPDIR set to scratch folders of the build's own: what the installs write
 * besides (voice input's served folder, downloads in progress) goes there, never in the image's /data.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { VOICE_MODELS, type VoiceModelId } from '../../src/shared/types';
import { InstallJob } from '../../src/server/cliInstall';
import { CUA_VERSION, installCua, parseCuaVersion } from '../../src/server/computer/install';
import { withLang } from '../../src/server/i18n';
import { runProcess } from '../../src/server/process';
import type { SettingsStore, VoiceSettings } from '../../src/server/settings';
import { VoiceService } from '../../src/server/voice';

/** The models the image comes with: every one Settings offers (`VOICE_MODELS`), none of the older ones. */
export const IMAGE_VOICE_MODELS: readonly VoiceModelId[] = VOICE_MODELS;

/**
 * Settings as the installs read and write them (`settings.voice`, `setVoice`, `backends.forRun()`), kept in
 * memory only: nothing of a build's is saved. The cloud engine, so that an install's end starts no engine of
 * its own (its check starts one, which `shutdown()` stops).
 */
export function buildSettings(): SettingsStore {
  let voice: VoiceSettings = {
    mode: 'cloud',
    cloudBackend: 'openai',
    cloudModel: '',
    cloudApi: 'auto',
    language: 'auto',
    bin: '',
    diarization: false,
    controlMode: 'command',
    tts: true,
    shortcut: 'Alt+Space',
    realtimeModel: 'gpt-realtime-mini',
    realtimeVoice: 'alloy',
    parserModel: '',
  };
  const settings = {
    get voice() {
      return voice;
    },
    setVoice(u: Partial<VoiceSettings>) {
      voice = { ...voice, ...u };
    },
    backends: { forRun: () => ({ apis: {}, endpoints: [] }) },
  };
  return settings as unknown as SettingsStore;
}

/** A job of Settings' as the build follows it: its id, its state, how far its download is, its log and error. */
interface JobLike {
  id: string;
  state: string;
  step?: string;
  received?: number;
  total?: number;
  log: string;
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

/** Waits for a job to end, saying how far it is now and then; throws with its error and log when it fails. */
async function follow(what: string, job: () => JobLike | undefined, id: string | undefined): Promise<void> {
  let said = 0;
  for (;;) {
    const j = job();
    if (!j || (id && j.id !== id)) throw new Error(`${what}: no install under way`);
    if (j.state !== 'running') {
      if (j.state !== 'success') throw new Error(`${what}: ${j.error ?? j.state}\n${j.log.slice(-3000)}`);
      console.log(`${what}: done`);
      return;
    }
    if (Date.now() - said > 15_000) {
      said = Date.now();
      console.log(`${what}: ${j.step ?? ''}${j.received ? ` ${mb(j.received)}${j.total ? ` of ${mb(j.total)}` : ''}` : ''}`);
    }
    await sleep(1000);
  }
}

/** Voice input's engine, models and speaker separation, into `dir`, each checked as Settings checks it. */
export async function installVoice(dir: string, scratch: string): Promise<void> {
  const voice = new VoiceService(buildSettings(), {
    dir,
    publicDir: join(scratch, 'voice-public'),
    ownDir: false,
    provided: false,
  });
  try {
    for (const model of IMAGE_VOICE_MODELS) {
      const started = voice.install(model);
      await follow(`Voice input, ${model}`, () => voice.status().job, started.job?.id);
    }
    voice.shutdown();
    const started = voice.diarization.install();
    await follow('Speaker separation', () => voice.diarization.status().job, started.job?.id);
    const status = voice.status();
    const missing = IMAGE_VOICE_MODELS.filter((m) => !status.models.find((x) => x.id === m)?.downloaded);
    if (!status.engine.installed || missing.length) throw new Error(`Voice input is not complete: ${missing.join(', ') || 'no engine'}`);
    if (!voice.diarization.isInstalled()) throw new Error('Speaker separation is not complete');
  } finally {
    voice.shutdown();
  }
}

/** Cua's program into `folder`, as Settings installs it, linked at `link`, and checked to be the version it installs. */
export async function installCuaProgram(folder: string, link: string): Promise<void> {
  const job = new InstallJob();
  mkdirSync(dirname(folder), { recursive: true });
  await installCua(job, { folder });
  const bin = join(folder, 'cua');
  rmSync(link, { force: true });
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(bin, link);
  const r = await runProcess({ bin: link, args: ['--version'], env: process.env, timeoutMs: 60_000 });
  const version = parseCuaVersion(r.stdout);
  if (r.code !== 0 || version !== CUA_VERSION) throw new Error(`cua --version: ${(r.stderr || r.stdout).trim().slice(-300)}`);
  console.log(`Cua ${version}: ${link} → ${bin}`);
}

async function main(argv: string[]): Promise<number> {
  const [voiceDir, cuaDir, cuaLink, ...rest] = argv;
  if (!voiceDir || !cuaDir || !cuaLink || rest.length || ![voiceDir, cuaDir, cuaLink].every(isAbsolute)) {
    console.error('Usage: node --import tsx scripts/docker/offline.ts <voice folder> <Cua folder> <Cua link> (absolute paths)');
    return 2;
  }
  if (existsSync(cuaLink) && !lstatSync(cuaLink).isSymbolicLink()) {
    console.error(`${cuaLink} is there already, and not a link: another cua`);
    return 1;
  }
  const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'relay-offline-'));
  try {
    await withLang('en', async () => {
      await installVoice(voiceDir, scratch);
      await installCuaProgram(cuaDir, cuaLink);
    });
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

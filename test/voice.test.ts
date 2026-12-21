import { findOnPath } from '../src/server/executable';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VOICE_MAX_SECONDS } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { HttpError } from '../src/server/errors';
import { Hub } from '../src/server/hub';
import { withLang } from '../src/server/i18n';
import { Orchestrator } from '../src/server/orchestrator';
import type { SpawnOptions, SpawnResult } from '../src/server/process';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import {
  ENGINE_BASE_URL,
  ENGINE_BUILDS,
  ENGINE_TAG,
  MACOS_ENGINE_BASE_URL,
  MODEL_BASE_URL,
  MODEL_FILES,
  VoiceService,
  cleanTranscript,
  engineUrl,
  modelUrl,
  recommendedModel,
  resolveCloudApi,
  selectEngineInstaller,
  wavSeconds,
  whisperLanguage,
  type VoiceHost,
} from '../src/server/voice';
import { encodeWav } from '../src/web/voice';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-voice-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const MODEL_BYTES = Buffer.from('fake ggml model '.repeat(64));
const ENGINE_BYTES = Buffer.from('fake engine archive');
const REAL_SMALL = { ...MODEL_FILES.small };
const REAL_BUILD = { ...ENGINE_BUILDS['linux-x64']! };

/** `seconds` of silence as 16 kHz mono WAV. */
const wav = (seconds: number) => Buffer.from(encodeWav(new Float32Array(Math.round(16_000 * seconds))));

function result(code: number | null, stdout = '', stderr = ''): SpawnResult {
  const bytes = Buffer.from(stdout);
  return {
    code,
    signal: null,
    stdout,
    stdoutBytes: bytes,
    stdoutTruncated: false,
    stdoutSize: bytes.length,
    stderr,
    aborted: false,
    timedOut: false,
  };
}

interface FakeOptions {
  /** Body served for the small model (default: the bytes the pinned checksum expects). */
  modelBody?: () => BodyInit;
  /** whisper-server exits right away instead of serving. */
  serverExits?: boolean;
  text?: string;
  /** What `brew install` does (default: nothing). */
  onBrew?: () => void;
}

/** A computer without network or real processes: downloads, tar, brew and whisper-server are faked. */
function fakeHost(dir: string, over: Partial<VoiceHost> = {}, opts: FakeOptions = {}) {
  const calls: SpawnOptions[] = [];
  const urls: string[] = [];
  const forms: FormData[] = [];
  let serving = false;
  const run = async (o: SpawnOptions): Promise<SpawnResult> => {
    calls.push(o);
    if (o.bin === 'tar') {
      const server = join(o.args[o.args.indexOf('-C') + 1]!, REAL_BUILD.server);
      mkdirSync(dirname(server), { recursive: true });
      writeFileSync(server, '');
      return result(0);
    }
    if (o.args[0] === 'install') {
      opts.onBrew?.();
      return result(0, '==> Pouring whisper.cpp');
    }
    if (o.args[0] === '--help') return result(0, '', 'usage: whisper-server [options]');
    if (o.args.includes('--model')) {
      if (opts.serverExits) return result(1, '', 'error: failed to load model');
      serving = true;
      await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
      serving = false;
      return { ...result(null), aborted: true };
    }
    return result(0);
  };
  const fetchFake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (url === engineUrl(ENGINE_BUILDS['linux-x64']!)) return new Response(ENGINE_BYTES);
    if (url === modelUrl('small')) return new Response(opts.modelBody ? opts.modelBody() : MODEL_BYTES);
    if (url.endsWith('/health')) {
      if (!serving) throw new TypeError('fetch failed');
      return Response.json({ status: 'ok' });
    }
    if (url.endsWith('/inference')) {
      forms.push(init!.body as FormData);
      return Response.json({ text: opts.text ?? ' 你好 世界\n[BLANK_AUDIO]' });
    }
    return new Response('not found', { status: 404 });
  };
  const host: Partial<VoiceHost> = {
    platform: 'linux',
    arch: 'x64',
    env: { PATH: join(dir, 'bin') },
    dir,
    publicDir: join(dir, 'public'),
    fetch: fetchFake as typeof fetch,
    run,
    freePort: async () => 54321,
    freeBytes: () => 1e12,
    brewDirs: [],
    ...over,
  };
  return { host, calls, urls, forms };
}

async function settle(svc: VoiceService) {
  for (let i = 0; i < 500; i++) {
    const job = svc.status().job;
    if (job && job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the install did not finish');
}

async function until(check: () => boolean) {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error('timed out');
}

let n = 0;
let dir: string;
let settings: SettingsStore;
const services: VoiceService[] = [];
function service(host: Partial<VoiceHost>): VoiceService {
  const svc = new VoiceService(settings, host);
  services.push(svc);
  return svc;
}

beforeEach(() => {
  dir = join(root, `voice-${++n}`);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  settings = new SettingsStore(openDatabase(':memory:'));
  // Fake downloads, with checksums that match them.
  MODEL_FILES.small = { ...REAL_SMALL, size: MODEL_BYTES.length, sha256: sha(MODEL_BYTES) };
  ENGINE_BUILDS['linux-x64'] = { ...REAL_BUILD, size: ENGINE_BYTES.length, sha256: sha(ENGINE_BYTES) };
});

afterEach(() => {
  for (const s of services.splice(0)) s.shutdown();
  MODEL_FILES.small = REAL_SMALL;
  ENGINE_BUILDS['linux-x64'] = REAL_BUILD;
});

describe('voice helpers', () => {
  it('pins every download to a version and a SHA-256', () => {
    for (const m of [
      REAL_SMALL,
      MODEL_FILES['large-v3-turbo-q5_0'],
      MODEL_FILES['distil-large-v3.5'],
      MODEL_FILES.base,
      MODEL_FILES['large-v3-turbo'],
      MODEL_FILES['large-v3-q5_0'],
    ]) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.size).toBeGreaterThan(1e8);
      expect(m.repoUrl).toMatch(/^https:\/\/huggingface\.co\//);
    }
    expect(modelUrl('base')).toMatch(/^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/ggml-base\.bin$/);
    expect(modelUrl('distil-large-v3.5')).toMatch(
      /^https:\/\/huggingface\.co\/distil-whisper\/distil-large-v3\.5-ggml\/resolve\/[0-9a-f]{40}\/ggml-model\.bin$/,
    );
    expect(modelUrl('base', 'http://mirror.lan/whisper')).toBe('http://mirror.lan/whisper/ggml-base.bin');
    expect(modelUrl('distil-large-v3.5', 'http://mirror.lan/whisper')).toBe('http://mirror.lan/whisper/ggml-distil-large-v3.5.bin');
    expect(engineUrl(REAL_BUILD, 'http://mirror.lan/whisper')).toBe(`http://mirror.lan/whisper/${REAL_BUILD.asset}`);
    const macSample = {
      asset: 'whisper-bin-macos-arm64.tar.gz',
      size: 2_000_000,
      sha256: 'a'.repeat(64),
      server: 'whisper-bin-macos-arm64/whisper-server',
      downloadUrl: `${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`,
      accel: 'metal' as const,
    };
    expect(engineUrl(macSample)).toBe(`${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`);
    expect(engineUrl(macSample, ENGINE_BASE_URL)).toBe(`${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`);
    expect(engineUrl(macSample, 'http://mirror.lan/whisper/')).toBe('http://mirror.lan/whisper/whisper-bin-macos-arm64.tar.gz');
    for (const b of [REAL_BUILD, ENGINE_BUILDS['linux-arm64']!, ENGINE_BUILDS['win32-x64']!, ENGINE_BUILDS['win32-arm64']!]) {
      expect(b.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(engineUrl(b)).toBe(`https://github.com/ggml-org/whisper.cpp/releases/download/${ENGINE_TAG}/${b.asset}`);
    }
  });

  it('selects prebuilt download over Homebrew and falls back to Homebrew only on macOS', () => {
    expect(selectEngineInstaller('darwin', true, false)).toBe('download');
    expect(selectEngineInstaller('darwin', true, true)).toBe('download');
    expect(selectEngineInstaller('darwin', false, true)).toBe('homebrew');
    expect(selectEngineInstaller('darwin', false, false)).toBe('none');
    expect(selectEngineInstaller('linux', true, false)).toBe('download');
    expect(selectEngineInstaller('linux', false, true)).toBe('none');
    expect(selectEngineInstaller('win32', false, true)).toBe('none');
  });

  it('keeps .github/workflows/whisper-macos.yml aligned with ENGINE_TAG, Metal static build and non-latest publishing', () => {
    const wf = readFileSync('.github/workflows/whisper-macos.yml', 'utf8');
    expect(wf).toContain(`default: '${ENGINE_TAG}'`);
    expect(MACOS_ENGINE_BASE_URL).toBe(`https://github.com/Agentic-System-Lab/harness-relay/releases/download/whisper-${ENGINE_TAG}`);
    expect(wf).toContain('persist-credentials: false');
    expect(wf).toContain('-DBUILD_SHARED_LIBS=OFF');
    expect(wf).toContain('-DGGML_METAL=ON');
    expect(wf).toContain('-DGGML_METAL_EMBED_LIBRARY=ON');
    expect(wf).toContain('-DGGML_OPENMP=OFF');
    expect(wf).toContain('-DGGML_NATIVE=OFF');
    expect(wf).toContain('otool -L');
    expect(wf).toContain('/System/Library/Frameworks/Metal.framework/');
    expect(wf).toContain('__ggml_metallib');
    expect(wf).toContain('codesign --verify --strict');
    expect(wf).toContain('--request-path');
    expect(wf).toContain('--public');
    expect(wf).toContain('--latest=false');
    expect(wf).toContain('ALLOW_CLOBBER');
    expect(wf).toContain("github.ref == 'refs/heads/main'");
  });

  it('recommends the large model only where it runs on the GPU', () => {
    expect(recommendedModel('darwin', 'arm64')).toBe('large-v3-turbo-q5_0');
    expect(recommendedModel('darwin', 'x64')).toBe('small');
    expect(recommendedModel('linux', 'x64')).toBe('small');
    expect(recommendedModel('win32', 'x64')).toBe('small');
  });

  it('asks for Chinese in Traditional characters, or English, following the UI language', () => {
    expect(whisperLanguage('follow', 'zh-TW')).toEqual({ language: 'zh', prompt: expect.stringContaining('繁體') });
    expect(whisperLanguage('follow', 'en')).toEqual({ language: 'en' });
    expect(whisperLanguage('zh', 'en')).toEqual({ language: 'zh', prompt: expect.stringContaining('繁體') });
    expect(whisperLanguage('en', 'zh-TW')).toEqual({ language: 'en' });
    expect(whisperLanguage('auto', 'zh-TW')).toEqual({ language: 'auto' });
    expect(whisperLanguage('auto', 'en')).toEqual({ language: 'auto' });
    expect(whisperLanguage('follow', 'zh-TW', 'distil-large-v3.5')).toEqual({ language: 'en' });
    expect(whisperLanguage('zh', 'zh-TW', 'distil-large-v3.5')).toEqual({ language: 'en' });
    expect(whisperLanguage('auto', 'zh-TW', 'distil-large-v3.5')).toEqual({ language: 'en' });
  });

  it('cleans up what Whisper heard', () => {
    expect(cleanTranscript(' 你好 世界\n[BLANK_AUDIO]')).toBe('你好世界');
    expect(cleanTranscript(' Hello world\n how are you ')).toBe('Hello world how are you');
    expect(cleanTranscript('把 React 元件拆開')).toBe('把 React 元件拆開');
    expect(cleanTranscript('(音樂)\n第一段。\n第二段')).toBe('第一段。第二段');
    expect(cleanTranscript('[Music]')).toBe('');
  });

  it('finds commands on PATH, with PATHEXT on Windows', () => {
    const files = new Set(['/a/whisper-server', 'C:\\w\\whisper-server.EXE', '/brew/brew']);
    const isFile = (p: string) => files.has(p);
    expect(findOnPath('whisper-server', { PATH: '/x:/a' }, 'linux', [], isFile)).toBe('/a/whisper-server');
    expect(findOnPath('whisper-server', { Path: 'C:\\w', PATHEXT: '.COM;.EXE' }, 'win32', [], isFile)).toBe('C:\\w\\whisper-server.EXE');
    expect(findOnPath('brew', { PATH: '/x' }, 'darwin', ['/brew'], isFile)).toBe('/brew/brew');
    expect(findOnPath('brew', { PATH: '/x' }, 'darwin', [], isFile)).toBeUndefined();
  });

  it('reads the length of a WAV recording', () => {
    expect(wavSeconds(wav(2))).toBeCloseTo(2, 5);
    expect(wavSeconds(Buffer.from('not a wav file at all, but long enough to have a header'))).toBeUndefined();
    expect(wavSeconds(Buffer.alloc(10))).toBeUndefined();
  });
});

describe('VoiceService', () => {
  it('starts with nothing installed and the model suggested for the computer', () => {
    const s = service(fakeHost(dir).host).status();
    expect(s.ready).toBe(false);
    expect(s.engine).toMatchObject({ installed: false, installer: 'download', downloadSize: ENGINE_BYTES.length });
    expect(s.dir).toBe(dir);
    expect(s.model).toBe('small');
    expect(s.models.map((m) => m.id)).toEqual(['small', 'large-v3-turbo-q5_0', 'distil-large-v3.5']);
    expect(s.models.find((m) => m.id === 'distil-large-v3.5')?.englishOnly).toBe(true);
    expect(s.models.every((m) => !m.downloaded && !m.legacy)).toBe(true);
    expect(s.models.find((m) => m.recommended)?.id).toBe('small');
    expect(s.server).toBe('stopped');
    expect(existsSync(join(dir, 'models'))).toBe(false); // nothing is written until asked
  });

  it('installs the engine and the model in the background, then transcribes on 127.0.0.1 behind a secret path', async () => {
    const f = fakeHost(dir);
    const svc = service(f.host);
    const started = svc.install('small');
    expect(started.job).toMatchObject({ state: 'running', steps: ['engine', 'model', 'check'], model: 'small' });

    const job = await settle(svc);
    expect(job.state).toBe('success');
    expect(job.log).toContain('tar -xf');
    const s = svc.status();
    expect(s.ready).toBe(true);
    expect(s.engine).toMatchObject({ installed: true, source: 'relay', version: ENGINE_TAG, accel: 'cpu' });
    expect(s.models.find((m) => m.id === 'small')?.downloaded).toBe(true);
    expect(s.server).toBe('running'); // started by the check, so the first use is quick
    expect(settings.voice.model).toBe('small');
    expect(readdirSync(join(dir, 'engine'))).toEqual([ENGINE_TAG]); // the archive is gone

    const server = f.calls.find((c) => c.args.includes('--model'))!;
    expect(server.args).toEqual(expect.arrayContaining(['--host', '127.0.0.1', '--port', '54321']));
    const prefix = server.args[server.args.indexOf('--request-path') + 1]!;
    expect(prefix).toMatch(/^\/[0-9a-f]{32}$/);

    const text = await withLang('zh-TW', () => svc.transcribe(wav(1)));
    expect(text).toBe('你好世界');
    expect(f.urls.at(-1)).toBe(`http://127.0.0.1:54321${prefix}/inference`);
    const form = f.forms[0]!;
    expect(form.get('language')).toBe('auto');
    expect(form.get('prompt')).toBeNull();
    expect(form.get('file')).toBeInstanceOf(Blob);
    // Only one engine process for several requests.
    await svc.transcribe(wav(1));
    expect(f.calls.filter((c) => c.args.includes('--model'))).toHaveLength(1);
  });

  it('throws away a download whose SHA-256 does not match, and says so in the viewer’s language', async () => {
    const svc = service(fakeHost(dir, {}, { modelBody: () => Buffer.alloc(MODEL_BYTES.length, 1) }).host);
    svc.install('small');
    expect((await settle(svc)).state).toBe('failed');
    expect(withLang('en', () => svc.status().job?.error)).toContain('SHA-256');
    expect(withLang('zh-TW', () => svc.status().job?.error)).toContain('已刪除');
    expect(readdirSync(join(dir, 'models'))).toEqual([]);
    expect(svc.status().ready).toBe(false);
  });

  it('cancels a download and leaves nothing half-written', async () => {
    const svc = service(fakeHost(dir, {}, { modelBody: () => new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(10)) }) }).host);
    svc.install('small');
    await until(() => svc.status().job?.step === 'model' && svc.status().job?.received === 10);
    expect(() => svc.install('small')).toThrow(HttpError); // one install at a time
    svc.cancel();
    expect((await settle(svc)).state).toBe('cancelled');
    expect(readdirSync(join(dir, 'models'))).toEqual([]);
    expect(() => svc.cancel()).toThrow(HttpError);
  });

  it('checks the disk has room first', () => {
    const svc = service(fakeHost(dir, { freeBytes: () => 1000 }).host);
    expect(() => withLang('en', () => svc.install('small'))).toThrow(/Not enough disk space/);
    expect(svc.status().job).toBeUndefined();
  });

  it('needs Homebrew on macOS when no prebuilt build is configured', () => {
    const svc = service(fakeHost(dir, { platform: 'darwin', arch: 'arm64' }).host);
    const s = withLang('en', () => svc.status());
    expect(s.engine).toMatchObject({ installed: false, installer: 'none', accel: 'metal' });
    expect(s.engine.installerNote).toContain('Homebrew');
    expect(s.model).toBe('large-v3-turbo-q5_0');
    expect(() => svc.install('small')).toThrow(HttpError);
  });

  it('downloads the prebuilt Metal engine on macOS without Homebrew, preferring it over Homebrew', async () => {
    const macBuild = {
      asset: 'whisper-bin-macos-arm64.tar.gz',
      size: ENGINE_BYTES.length,
      sha256: sha(ENGINE_BYTES),
      server: 'whisper-bin-macos-arm64/whisper-server',
      downloadUrl: `${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`,
      accel: 'metal' as const,
    };
    const prevMac = ENGINE_BUILDS['darwin-arm64'];
    ENGINE_BUILDS['darwin-arm64'] = macBuild;
    try {
      // Plant a fake `brew` executable on PATH to actually prove prebuilt download wins over Homebrew.
      const brewBinDir = join(dir, 'bin');
      writeFileSync(join(brewBinDir, 'brew'), '');
      const f = fakeHost(dir, { platform: 'darwin', arch: 'arm64', brewDirs: [brewBinDir] });
      const origRun = f.host.run!;
      f.host.run = async (o) => {
        if (o.bin === 'tar') {
          f.calls.push(o);
          const server = join(o.args[o.args.indexOf('-C') + 1]!, macBuild.server);
          mkdirSync(dirname(server), { recursive: true });
          writeFileSync(server, '');
          return result(0);
        }
        return origRun(o);
      };
      const origFetch = f.host.fetch!;
      f.host.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === macBuild.downloadUrl) {
          f.urls.push(url);
          return new Response(ENGINE_BYTES);
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const svc = service(f.host);
      expect(svc.status().engine).toMatchObject({
        installed: false,
        installer: 'download',
        downloadSize: ENGINE_BYTES.length,
        accel: 'metal',
      });
      svc.install('small');
      expect((await settle(svc)).state).toBe('success');
      expect(f.urls).toContain(macBuild.downloadUrl);
      expect(f.calls.some((c) => c.args[0] === 'install')).toBe(false);
      expect(svc.status().engine).toMatchObject({
        installed: true,
        source: 'relay',
        version: ENGINE_TAG,
        accel: 'metal',
      });

      // Custom RELAY_VOICE_ENGINE_BASE_URL mirror overrides macOS downloadUrl, and ownDir=false uninstall
      // removes Harness Relay's macOS engine & model while preserving unrelated files in RELAY_VOICE_DIR.
      const mirrorDir = join(root, `voice-${++n}`);
      mkdirSync(join(mirrorDir, 'bin'), { recursive: true });
      writeFileSync(join(mirrorDir, 'keep.txt'), 'user file');
      const mirrorBase = 'http://mirror.lan/whisper';
      const mf = fakeHost(mirrorDir, { platform: 'darwin', arch: 'arm64', engineBaseUrl: mirrorBase, ownDir: false });
      const mOrigRun = mf.host.run!;
      mf.host.run = async (o) => {
        if (o.bin === 'tar') {
          mf.calls.push(o);
          const server = join(o.args[o.args.indexOf('-C') + 1]!, macBuild.server);
          mkdirSync(dirname(server), { recursive: true });
          writeFileSync(server, '');
          return result(0);
        }
        return mOrigRun(o);
      };
      const mOrigFetch = mf.host.fetch!;
      mf.host.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${mirrorBase}/${macBuild.asset}`) {
          mf.urls.push(url);
          return new Response(ENGINE_BYTES);
        }
        return mOrigFetch(input, init);
      }) as typeof fetch;
      const mSvc = service(mf.host);
      mSvc.install('small');
      expect((await settle(mSvc)).state).toBe('success');
      expect(mf.urls).toContain(`${mirrorBase}/${macBuild.asset}`);
      await mSvc.uninstall();
      expect(existsSync(join(mirrorDir, 'engine', ENGINE_TAG))).toBe(false);
      expect(existsSync(join(mirrorDir, 'keep.txt'))).toBe(true);
      expect(mSvc.status().engine.installed).toBe(false);

      // Existing Homebrew whisper-server on PATH is reused as-is even when darwin-arm64 prebuilt is configured.
      if (process.platform !== 'win32') {
        const reuseDir = join(root, `voice-${++n}`);
        mkdirSync(join(reuseDir, 'bin'), { recursive: true });
        const cellar = join(reuseDir, 'Cellar', 'whisper-cpp', '1.9.5', 'bin', 'whisper-server');
        mkdirSync(dirname(cellar), { recursive: true });
        writeFileSync(cellar, '');
        symlinkSync(cellar, join(reuseDir, 'bin', 'whisper-server'));
        const reuseSvc = service(fakeHost(reuseDir, { platform: 'darwin', arch: 'arm64' }).host);
        expect(reuseSvc.status().engine).toMatchObject({
          installed: true,
          source: 'homebrew',
          version: '1.9.5',
          accel: 'metal',
        });
      }
    } finally {
      if (prevMac) ENGINE_BUILDS['darwin-arm64'] = prevMac;
      else delete ENGINE_BUILDS['darwin-arm64'];
    }
  });

  it('reports system accel accurately for custom paths on Linux and Intel macOS', () => {
    const custom = join(dir, 'custom-whisper-server');
    writeFileSync(custom, '');
    const linuxSvc = service(fakeHost(dir, { platform: 'linux', arch: 'x64' }).host);
    expect(linuxSvc.update({ bin: custom }).engine).toMatchObject({ installed: true, source: 'custom', accel: 'unknown' });
    const intelMacSvc = service(fakeHost(dir, { platform: 'darwin', arch: 'x64' }).host);
    expect(intelMacSvc.status().engine).toMatchObject({ installed: true, source: 'custom', accel: 'unknown' });
  });

  // A macOS PATH (`:` between folders) cannot hold this system's folders on Windows (`C:\…`).
  it.skipIf(process.platform === 'win32')('installs the engine with Homebrew on macOS', async () => {
    writeFileSync(join(dir, 'bin', 'brew'), '');
    // brew links bin/whisper-server to the Cellar.
    const cellar = join(dir, 'Cellar', 'whisper-cpp', '1.9.5', 'bin', 'whisper-server');
    const onBrew = () => {
      mkdirSync(dirname(cellar), { recursive: true });
      writeFileSync(cellar, '');
      symlinkSync(cellar, join(dir, 'bin', 'whisper-server'));
    };
    const f = fakeHost(dir, { platform: 'darwin', arch: 'arm64' }, { onBrew });
    const svc = service(f.host);
    expect(svc.status().engine.installer).toBe('homebrew');
    svc.install('small');
    expect((await settle(svc)).state).toBe('success');
    const brew = f.calls.find((c) => c.args[0] === 'install')!;
    expect(brew.bin).toBe(join(dir, 'bin', 'brew'));
    expect(brew.args).toEqual(['install', 'whisper-cpp']);
    expect(brew.env.HOMEBREW_NO_AUTO_UPDATE).toBe('1');
    expect(svc.status().engine).toMatchObject({ installed: true, source: 'homebrew', version: '1.9.5', accel: 'metal' });
  });

  it('uses a whisper-server set in Settings, and says when it is missing', () => {
    const svc = service(fakeHost(dir).host);
    svc.update({ bin: join(dir, 'nope', 'whisper-server') });
    expect(svc.status().engine.problem).toContain(join(dir, 'nope', 'whisper-server'));
    expect(() => svc.install('small')).toThrow(HttpError);
    const custom = join(dir, 'my-whisper-server');
    writeFileSync(custom, '');
    expect(svc.update({ bin: custom }).engine).toMatchObject({ installed: true, source: 'custom', path: custom });
  });

  it('reports an engine that does not start', async () => {
    const svc = service(fakeHost(dir, {}, { serverExits: true }).host);
    svc.install('small');
    const job = await settle(svc);
    expect(job.state).toBe('failed');
    expect(job.error).toContain('failed to load model');
    await expect(svc.transcribe(wav(1))).rejects.toMatchObject({ status: 503 });
  });

  it('rejects recordings it cannot use', async () => {
    const svc = service(fakeHost(dir).host);
    await expect(svc.transcribe(Buffer.from('hello'))).rejects.toMatchObject({ status: 400 });
    await expect(svc.transcribe(wav(VOICE_MAX_SECONDS + 10))).rejects.toMatchObject({ status: 400 });
    await expect(svc.transcribe(wav(1))).rejects.toMatchObject({ status: 409 }); // not installed
  });

  it('switches and deletes models, and removes everything it downloaded', async () => {
    const svc = service(fakeHost(dir).host);
    svc.install('small');
    await settle(svc);
    expect(svc.status().server).toBe('running');

    // Another model: the running engine has the old one loaded, so it stops.
    let s = svc.update({ model: 'large-v3-turbo-q5_0' });
    expect(s).toMatchObject({ model: 'large-v3-turbo-q5_0', ready: false, server: 'stopped' });
    s = svc.update({ model: 'small' });
    expect(s.ready).toBe(true);

    s = svc.deleteModel('small');
    expect(s.ready).toBe(false);
    expect(s.models.find((m) => m.id === 'small')?.downloaded).toBe(false);

    await svc.uninstall();
    expect(existsSync(dir)).toBe(false);
    expect(svc.status()).toMatchObject({ ready: false, job: undefined });
  });

  it('keeps previously downloaded legacy models usable and removable, hides absent ones, and rejects fresh installs', async () => {
    const realBase = { ...MODEL_FILES.base };
    MODEL_FILES.base = { ...realBase, size: MODEL_BYTES.length, sha256: sha(MODEL_BYTES) };
    try {
      const f = fakeHost(dir);
      const svc = service(f.host);

      // Absent legacy model: hidden from status, rejected for fresh install or selection.
      expect(svc.status().models.some((m) => m.id === 'base')).toBe(false);
      expect(() => svc.install('base')).toThrow(HttpError);
      expect(() => svc.update({ model: 'base' })).toThrow(HttpError);

      // Put a previously downloaded legacy model on disk and select it (as an upgraded user would have).
      mkdirSync(join(dir, 'models'), { recursive: true });
      writeFileSync(join(dir, 'models', MODEL_FILES.base.file), MODEL_BYTES);
      settings.setVoice({ model: 'base' });
      svc.install('base');
      expect((await settle(svc)).state).toBe('success');

      const ready = svc.status();
      expect(ready.ready).toBe(true);
      expect(ready.model).toBe('base');
      expect(ready.models.find((m) => m.id === 'base')).toMatchObject({ id: 'base', downloaded: true, legacy: true });
      expect(await withLang('zh-TW', () => svc.transcribe(wav(1)))).toBe('你好世界');

      // Deleting the active legacy model hides it again and falls back to an active model.
      const afterDelete = svc.deleteModel('base');
      expect(afterDelete.models.some((m) => m.id === 'base')).toBe(false);
      expect(afterDelete.model).toBe('small');
      expect(afterDelete.ready).toBe(false);
      expect(settings.voice.model).toBe('small');
    } finally {
      MODEL_FILES.base = realBase;
    }
  });

  it('forces English transcription when Distil-Whisper is active, even in a zh-TW UI', async () => {
    const realDistil = { ...MODEL_FILES['distil-large-v3.5'] };
    MODEL_FILES['distil-large-v3.5'] = { ...realDistil, size: MODEL_BYTES.length, sha256: sha(MODEL_BYTES) };
    try {
      const f = fakeHost(dir);
      const origFetch = f.host.fetch!;
      f.host.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === modelUrl('distil-large-v3.5')) return new Response(MODEL_BYTES);
        return origFetch(input, init);
      }) as typeof fetch;
      const svc = service(f.host);
      svc.install('distil-large-v3.5');
      expect((await settle(svc)).state).toBe('success');
      await withLang('zh-TW', () => svc.transcribe(wav(1)));
      const form = f.forms.at(-1)!;
      expect(form.get('language')).toBe('en');
      expect(form.get('prompt')).toBeNull();
    } finally {
      MODEL_FILES['distil-large-v3.5'] = realDistil;
    }
  });

  it('downloads from the folders RELAY_VOICE_MODEL_BASE_URL and RELAY_VOICE_ENGINE_BASE_URL name, checked all the same', async () => {
    const f = fakeHost(dir);
    const mirror = { modelBaseUrl: 'http://mirror.lan/whisper/models', engineBaseUrl: 'http://mirror.lan/whisper/engine' };
    const asked: string[] = [];
    // The mirror serves what the usual places serve.
    const fetchMirror = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push(url);
      return f.host.fetch!(url.replace(mirror.modelBaseUrl, MODEL_BASE_URL).replace(mirror.engineBaseUrl, ENGINE_BASE_URL), init);
    }) as typeof fetch;
    const svc = service({ ...f.host, ...mirror, fetch: fetchMirror });
    svc.install('small');
    const job = await settle(svc);
    expect(job.state).toBe('success');
    const engine = `http://mirror.lan/whisper/engine/${ENGINE_BUILDS['linux-x64']!.asset}`;
    const model = `http://mirror.lan/whisper/models/${MODEL_FILES.small.file}`;
    expect(asked).toEqual(expect.arrayContaining([engine, model]));
    expect(job.log).toContain(engine);
    expect(job.log).toContain(model);

    // A mirror that serves other bytes is caught by the pinned SHA-256.
    await svc.uninstall();
    const other = fakeHost(dir, {}, { modelBody: () => Buffer.alloc(MODEL_BYTES.length, 1) });
    const bad = service({
      ...other.host,
      ...mirror,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        other.host.fetch!(
          String(input).replace(mirror.modelBaseUrl, MODEL_BASE_URL).replace(mirror.engineBaseUrl, ENGINE_BASE_URL),
          init,
        )) as typeof fetch,
    });
    bad.install('small');
    expect((await settle(bad)).state).toBe('failed');
    expect(bad.status().models.find((m) => m.id === 'small')?.downloaded).toBe(false);
  });

  it("removes only what it put in a folder RELAY_VOICE_DIR names, and serves no folder of the user's", async () => {
    // The user's own files in the folder, a public one among them.
    mkdirSync(join(dir, 'public'));
    writeFileSync(join(dir, 'public', 'index.html'), 'mine');
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    const publicDir = join(root, `voice-public-${n}`);
    const f = fakeHost(dir, { ownDir: false, publicDir });
    const svc = service(f.host);
    svc.install('small');
    expect((await settle(svc)).state).toBe('success');
    writeFileSync(join(dir, 'models', 'my-model.bin'), 'mine');
    writeFileSync(join(dir, 'models', MODEL_FILES.base.file), 'legacy');
    mkdirSync(join(dir, 'engine', 'b1234'));
    // The engine serves an empty folder of Harness Relay's own.
    const server = f.calls.find((c) => c.args.includes('--model'))!;
    expect(server.args[server.args.indexOf('--public') + 1]).toBe(publicDir);
    expect(readdirSync(publicDir)).toEqual([]);

    await svc.uninstall();
    expect(readdirSync(join(dir, 'public'))).toEqual(['index.html']);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
    expect(readdirSync(join(dir, 'models'))).toEqual(['my-model.bin']);
    expect(readdirSync(join(dir, 'engine'))).toEqual(['b1234']);
    expect(existsSync(publicDir)).toBe(false);
    expect(svc.status()).toMatchObject({ ready: false, job: undefined });

    // With nothing else there, the folder goes too.
    for (const p of ['public', 'notes.txt', 'models/my-model.bin', 'engine/b1234', 'bin']) rmSync(join(dir, p), { recursive: true });
    await svc.uninstall();
    expect(existsSync(dir)).toBe(false);
  });

  it('uses the files that come with the installation (RELAY_VOICE_PROVIDED), and never downloads, removes or writes anything there', async () => {
    // The image's folder: this version's engine and the small model, as an install lays them out.
    const engine = join(dir, 'engine', ENGINE_TAG, REAL_BUILD.server);
    mkdirSync(dirname(engine), { recursive: true });
    writeFileSync(engine, '');
    mkdirSync(join(dir, 'models'));
    writeFileSync(join(dir, 'models', MODEL_FILES.small.file), MODEL_BYTES);
    const listing = () => (readdirSync(dir, { recursive: true }) as string[]).sort();
    const before = listing();
    const publicDir = join(root, `voice-public-${n}`);
    const f = fakeHost(dir, { ownDir: false, publicDir, provided: true });
    const svc = service(f.host);

    const s = svc.status();
    expect(s).toMatchObject({ provided: true, ready: true, model: 'small', engine: { installed: true, source: 'relay' } });
    expect(s.models.find((m) => m.id === 'small')?.downloaded).toBe(true);
    expect(s.models.find((m) => m.id === 'large-v3-turbo-q5_0')?.downloaded).toBe(false);
    expect(s.diarization?.provided).toBe(true);

    // Each refused before it changes anything, in the viewer's language.
    const refused = { status: 409, message: expect.stringContaining('RELAY_VOICE_PROVIDED') };
    for (const attempt of [
      (): unknown => svc.install('small'),
      () => svc.install('large-v3-turbo-q5_0'),
      () => svc.deleteModel('small'),
      () => svc.cancel(),
      () => svc.diarization.install(),
    ])
      expect(() => withLang('en', attempt)).toThrow(expect.objectContaining(refused));
    expect(() => withLang('zh-TW', () => svc.deleteModel('small'))).toThrow(
      expect.objectContaining({ message: expect.stringContaining('附帶') }),
    );
    await expect(withLang('en', () => svc.uninstall())).rejects.toMatchObject(refused);

    // It transcribes with them, the engine serving a folder of the data folder's.
    expect(await svc.transcribe(wav(1))).toBe('你好世界');
    const server = f.calls.find((c) => c.args.includes('--model'))!;
    expect(server.bin).toBe(engine);
    expect(server.args[server.args.indexOf('--model') + 1]).toBe(join(dir, 'models', MODEL_FILES.small.file));
    expect(server.args[server.args.indexOf('--public') + 1]).toBe(publicDir);
    // Choosing another model they include is a setting, not a download.
    expect(svc.update({ model: 'large-v3-turbo-q5_0' })).toMatchObject({ model: 'large-v3-turbo-q5_0', ready: false });

    expect(listing()).toEqual(before);
    expect(f.urls.filter((u) => !u.startsWith('http://127.0.0.1:54321/'))).toEqual([]);
  });
});

describe('voice settings', () => {
  it('are kept in the database', () => {
    const db = openDatabase(':memory:');
    new SettingsStore(db).setVoice({
      mode: 'cloud',
      cloudBackend: 'groq',
      cloudModel: 'whisper-large-v3-turbo',
      cloudApi: 'chat-audio',
      model: 'base',
      language: 'en',
      bin: ' /opt/w/whisper-server ',
    });
    expect(new SettingsStore(db).voice).toEqual({
      mode: 'cloud',
      cloudBackend: 'groq',
      cloudModel: 'whisper-large-v3-turbo',
      cloudApi: 'chat-audio',
      model: 'base',
      language: 'en',
      bin: '/opt/w/whisper-server',
      diarization: false,
    });
    db.prepare("UPDATE app_settings SET value = ? WHERE key = 'voice'").run(
      '{"mode":"mars","cloudApi":"soap","model":"huge","language":"xx"}',
    );
    expect(new SettingsStore(db).voice).toEqual({
      mode: 'local',
      cloudBackend: 'openai',
      cloudModel: 'gpt-4o-mini-transcribe',
      cloudApi: 'auto',
      model: undefined,
      language: 'auto',
      bin: '',
      diarization: false,
    });
  });

  it('resolves Whisper vs multimodal chat-audio API format cleanly', () => {
    expect(resolveCloudApi('auto', 'gpt-4o-mini-transcribe')).toBe('transcriptions');
    expect(resolveCloudApi('auto', 'whisper-large-v3-turbo', 'https://api.groq.com/openai/v1')).toBe('transcriptions');
    expect(resolveCloudApi('auto', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai')).toBe('chat-audio');
    expect(resolveCloudApi('auto', 'google/gemini-2.5-flash', 'https://openrouter.ai/api/v1')).toBe('chat-audio');
    expect(resolveCloudApi('auto', 'gpt-4o-audio-preview')).toBe('chat-audio');
    expect(resolveCloudApi('transcriptions', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'transcriptions',
    );
    expect(resolveCloudApi('chat-audio', 'whisper-1')).toBe('chat-audio');
  });

  it('transcribes through OpenAI, Groq (/audio/transcriptions) and Gemini (/chat/completions input_audio)', async () => {
    const db = openDatabase(':memory:');
    const s = new SettingsStore(db);
    const seen: {
      url: string;
      auth: string | null;
      model: unknown;
      language?: unknown;
      audioFormat?: unknown;
    }[] = [];
    const cloudFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith('/chat/completions')) {
        const payload = JSON.parse(String(init?.body)) as {
          model: string;
          messages: { content: { type: string; input_audio?: { format: string; data: string } }[] }[];
        };
        const audioPart = payload.messages[0]?.content.find((p) => p.type === 'input_audio');
        seen.push({
          url,
          auth: headers.get('authorization'),
          model: payload.model,
          audioFormat: audioPart?.input_audio?.format,
        });
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Gemini transcript' } }] }), { status: 200 });
      }
      const form = init?.body as FormData;
      seen.push({
        url,
        auth: headers.get('authorization'),
        model: form.get('model'),
        language: form.get('language'),
      });
      return new Response(JSON.stringify({ text: 'Cloud transcript' }), { status: 200 });
    };
    const svc = new VoiceService(s, { ...fakeHost(dir).host, fetch: cloudFetch });

    // Cloud mode without OpenAI key is not ready.
    const notReady = svc.update({ mode: 'cloud', language: 'auto' });
    expect(notReady.mode).toBe('cloud');
    expect(notReady.ready).toBe(false);
    expect(notReady.cloud.problem).toBeTruthy();

    // Adding OpenAI key in Model connections makes cloud mode ready immediately.
    s.backends.setApiKey('openai', 'sk-test-openai');
    expect(svc.status().ready).toBe(true);
    expect(await svc.transcribe(wav(1))).toBe('Cloud transcript');
    expect(seen[0]).toEqual({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      auth: 'Bearer sk-test-openai',
      model: 'gpt-4o-mini-transcribe',
      language: null,
    });

    // Adding and selecting a custom OpenAI-compatible endpoint (e.g. Groq) switches URL and model.
    s.backends.putEndpoint('groq', {
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-test',
      models: ['whisper-large-v3-turbo'],
    });
    const groqStatus = svc.update({ cloudBackend: 'groq', language: 'zh' });
    expect(groqStatus.ready).toBe(true);
    expect(groqStatus.cloud.model).toBe('whisper-large-v3-turbo');
    expect(groqStatus.cloud.resolvedApi).toBe('transcriptions');
    expect(await svc.transcribe(wav(1))).toBe('Cloud transcript');
    expect(seen[1]).toEqual({
      url: 'https://api.groq.com/openai/v1/audio/transcriptions',
      auth: 'Bearer gsk-test',
      model: 'whisper-large-v3-turbo',
      language: 'zh',
    });

    // Adding and selecting Google AI Studio (Gemini) auto-switches to /chat/completions + input_audio.
    s.backends.putEndpoint('gemini', {
      name: 'Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'AIza-test',
      models: ['gemini-2.5-flash'],
    });
    const geminiStatus = svc.update({ cloudBackend: 'gemini', language: 'zh' });
    expect(geminiStatus.ready).toBe(true);
    expect(geminiStatus.cloud.model).toBe('gemini-2.5-flash');
    expect(geminiStatus.cloud.resolvedApi).toBe('chat-audio');
    expect(await svc.transcribe(wav(1))).toBe('Gemini transcript');
    expect(seen[2]).toEqual({
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      auth: 'Bearer AIza-test',
      model: 'gemini-2.5-flash',
      audioFormat: 'wav',
    });

    // prepare() is a no-op in cloud mode (never spawns local whisper-server)
    expect(() => svc.prepare()).not.toThrow();

    // Empty cloudModel makes cloud mode not ready
    const noModel = svc.update({ cloudModel: '' });
    expect(noModel.ready).toBe(false);
    expect(noModel.cloud.problem).toBeTruthy();

    // Deleted custom endpoint reports cloud.problem and rejects transcription with 503
    svc.update({ cloudBackend: 'gemini', cloudModel: 'gemini-2.5-flash' });
    s.backends.deleteEndpoint('gemini');
    expect(svc.status().ready).toBe(false);
    expect(svc.status().cloud.problem).toBeTruthy();
    await expect(svc.transcribe(wav(1))).rejects.toMatchObject({ status: 503 });
  });

  it('parses multimodal array content and fails cleanly on upstream errors or non-JSON 200 responses', async () => {
    const db = openDatabase(':memory:');
    const s = new SettingsStore(db);
    s.backends.putEndpoint('mm', {
      name: 'MM',
      baseUrl: 'https://openrouter.ai/api/v1/',
      apiKey: 'or-key',
      models: ['google/gemini-2.5-flash'],
    });
    let nextResponse: () => Response = () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  { type: 'text', text: 'Part one ' },
                  { type: 'text', text: 'Part two' },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    const svc = new VoiceService(s, {
      ...fakeHost(dir).host,
      fetch: async () => nextResponse(),
    });
    svc.update({ mode: 'cloud', cloudBackend: 'mm', cloudModel: 'google/gemini-2.5-flash' });
    expect(await svc.transcribe(wav(1))).toBe('Part one Part two');

    // Non-JSON 200 HTML response (e.g., proxy/captive portal) must error with 503, never return ''
    nextResponse = () => new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    await expect(svc.transcribe(wav(1))).rejects.toMatchObject({ status: 503 });

    // Upstream JSON error object and plain-text 500
    nextResponse = () => new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 });
    await expect(svc.transcribe(wav(1))).rejects.toThrow(/quota exceeded/);
    nextResponse = () => new Response('bad gateway', { status: 502 });
    await expect(svc.transcribe(wav(1))).rejects.toThrow(/bad gateway/);
  });
});

describe('voice HTTP API', () => {
  const HOST = { host: '127.0.0.1:8787' };
  const json = (method: string, body: unknown) => ({
    method,
    headers: { ...HOST, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  function app(host = fakeHost(dir).host) {
    const db = openDatabase(':memory:');
    settings = new SettingsStore(db);
    const store = new Store(db);
    const hub = new Hub();
    const voice = service(host);
    return createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator: new Orchestrator(store, hub, settings),
      providers: new ProviderService(settings),
      voice,
    });
  }

  it('refuses every install, cancel and removal of the files that come with the installation', async () => {
    const a = app(fakeHost(dir, { ownDir: false, publicDir: join(root, `voice-public-http-${n}`), provided: true }).host);
    const listing = () => (readdirSync(dir, { recursive: true }) as string[]).sort();
    const before = listing();
    for (const [method, path, body] of [
      ['POST', '/api/voice/install', { model: 'small' }],
      ['DELETE', '/api/voice/install'],
      ['DELETE', '/api/voice/models/small'],
      ['DELETE', '/api/voice'],
      ['POST', '/api/voice/diarization/install'],
      ['DELETE', '/api/voice/diarization/install'],
      ['DELETE', '/api/voice/diarization'],
    ] as const) {
      const req = json(method, body ?? {});
      const res = await a.request(path, { ...req, headers: { ...req.headers, 'x-relay-lang': 'en' } });
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(await res.json(), `${method} ${path}`).toMatchObject({ error: expect.stringContaining('RELAY_VOICE_PROVIDED') });
    }
    expect(listing()).toEqual(before);
    expect(await (await a.request('/api/voice', { headers: HOST })).json()).toMatchObject({ provided: true });
  });

  it('reports the status and validates settings', async () => {
    const a = app();
    const res = await a.request('/api/voice', { headers: HOST });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ready: false, model: 'small', language: 'auto' });
    expect((await a.request('/api/voice/settings', json('PUT', { language: 'klingon' }))).status).toBe(400);
    expect((await a.request('/api/voice/settings', json('PUT', { model: 'huge' }))).status).toBe(400);
    expect((await a.request('/api/voice/settings', json('PUT', { mode: 'quantum' }))).status).toBe(400);
    expect((await a.request('/api/voice/settings', json('PUT', { cloudApi: 'grpc' }))).status).toBe(400);
    const ok = await a.request('/api/voice/settings', json('PUT', { language: 'en' }));
    expect(await ok.json()).toMatchObject({ language: 'en' });
    expect((await a.request('/api/voice/install', json('POST', { model: 'huge' }))).status).toBe(400);
    expect((await a.request('/api/voice/install', json('DELETE', {}))).status).toBe(409);
  });

  it('installs, then transcribes JSON uploads only', async () => {
    const a = app();
    const audio = wav(1).toString('base64');
    expect((await a.request('/api/voice/transcribe', json('POST', { audio }))).status).toBe(409);
    const plain = await a.request('/api/voice/transcribe', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'text/plain' },
      body: audio,
    });
    expect(plain.status).toBe(415);
    expect((await a.request('/api/voice/transcribe', json('POST', { audio: 42 }))).status).toBe(400);

    const started = await a.request('/api/voice/install', json('POST', { model: 'small' }));
    expect(await started.json()).toMatchObject({ job: { state: 'running' } });
    await until(() => services.at(-1)!.status().job?.state === 'success');
    // Installing local voice warms up whisper-server automatically.
    await until(() => services.at(-1)!.status().server === 'running');
    let diarPrepareCalls = 0;
    const diar = services.at(-1)!.diarization;
    const origPrepare = diar.prepare.bind(diar);
    diar.prepare = () => {
      diarPrepareCalls += 1;
      origPrepare();
    };
    expect((await a.request('/api/voice/prepare', json('POST', {}))).status).toBe(200);
    expect(diarPrepareCalls).toBe(0);
    expect((await a.request('/api/voice/prepare', json('POST', { diarization: true }))).status).toBe(200);
    expect(diarPrepareCalls).toBe(1);
    const res = await a.request('/api/voice/transcribe', json('POST', { audio }));
    expect(await res.json()).toEqual({ text: '你好世界' });
    expect((await a.request('/api/voice/models/small', json('DELETE', {}))).status).toBe(200);
    expect((await a.request('/api/voice', json('DELETE', {}))).status).toBe(200);
  });
});

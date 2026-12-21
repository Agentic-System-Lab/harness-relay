import { createHash } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { freemem, totalmem } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BACKEND_LIMITS,
  OLLAMA_ENDPOINT_ID,
  OLLAMA_PRESET_MODELS,
  type OllamaConnectedModel,
  type OllamaLocalModel,
  type OllamaMemoryInfo,
  type OllamaOpStatus,
  type OllamaRuntimeSource,
  type OllamaStatusView,
  type TokenLimits,
} from '../shared/types';
import { OLLAMA_PINNED_VERSION } from '../shared/toolVersions';
import { validContext } from '../shared/modelLimits';
import {
  computeEffectiveMemoryBudget,
  estimateMemoryFromModelName,
  estimateRuntimeMemoryBytes,
  evaluateMemoryFit,
  formatMemoryBytes,
  mergeConnectedOllamaModels,
  ollamaDisconnectAllowed,
  ollamaInstallGate,
  ollamaMayCommitConnect,
  ollamaMayPublishInstall,
  ollamaMayWarmup,
  ollamaPrepareGate,
  ollamaUninstallGate,
  removeConnectedOllamaModel,
  sameOllamaModel,
  validOllamaModelName,
} from '../shared/ollama';
import { HttpError } from './errors';
import { BREW_DIRS, findOnPath, isProgram } from './executable';
import { t } from './i18n';
import { portableInstallEnv, publishPortableDirectory, systemArchiveTool } from './portableInstall';
import { capture, runProcess } from './process';
import { isLoopbackHost, relayPorts } from './relaySandbox';
import { DATA_DIR, type SettingsStore } from './settings';

/*
 * One-click managed Ollama installer/uninstaller and quick-connect model manager.
 *
 * Security & correctness invariants (formally modeled in `bend/ollama.bend` and cross-checked in
 * `test/bend-verify.test.ts`):
 * - All child processes run through `src/server/process.ts` (never raw shell interpolation), so
 *   every managed `ollama serve` daemon and archive helper is tracked and killed on shutdown.
 * - One-click install downloads a pinned official Ollama release over HTTPS only, verifies its
 *   exact SHA-256 digest on the fly before extraction, probes `<bin> --version`, and publishes
 *   atomically into `<dataDir>/ollama/runtime/<OLLAMA_RELEASE_TAG>`.
 * - Uninstall ONLY deletes Harness Relay's own `<dataDir>/ollama` folder (after verifying
 *   symlink-free containment inside `dataDir`), NEVER touches a system-installed Ollama, and
 *   refuses while any install/prepare/uninstall operation is running.
 * - Single-flight preparation lock: at most ONE model preparation (or install/uninstall) can run
 *   at a time; a second request fails immediately with HTTP 409 Conflict and zero side effects.
 * - Memory sufficiency check: enforced pre-flight (catalog / local tag / param-size heuristic),
 *   mid-pull (aborting immediately if weight blob total exceeds host memory budget), and post-pull
 *   (exact `/api/tags` size) BEFORE warm-up.
 * - Warm-up confirmation: every model must complete a lightweight warm-up generation request
 *   (`/api/generate`, `num_predict: 1`) before it is committed to `ModelBackendStore`.
 * - Multiple models: connecting a model preserves all previously connected Ollama models on the
 *   managed endpoint (`ollama`, or `ollama-local` if `ollama` points to a remote host).
 */

export const OLLAMA_VERSION = OLLAMA_PINNED_VERSION;
export const OLLAMA_RELEASE_TAG = `v${OLLAMA_VERSION}`;
const OLLAMA_RELEASE_BASE = `https://github.com/ollama/ollama/releases/download/${OLLAMA_RELEASE_TAG}`;
const DEFAULT_SYSTEM_OLLAMA_URL = 'http://127.0.0.1:11434';
const ALT_OLLAMA_ENDPOINT_ID = 'ollama-local';

export const OLLAMA_ASSET_TARGETS = ['darwin', 'linux-x64', 'linux-x64-rocm', 'linux-arm64', 'win32-x64', 'win32-arm64'] as const;
export type OllamaAssetTarget = (typeof OLLAMA_ASSET_TARGETS)[number];

export interface OllamaReleaseAsset {
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
  sha256: string;
  size: number;
  url: string;
}

// Verified official checksums from:
// https://github.com/ollama/ollama/releases/download/v0.40.24/sha256sum.txt
export const OLLAMA_ASSETS: Record<OllamaAssetTarget, Omit<OllamaReleaseAsset, 'url'>> = {
  darwin: {
    filename: 'ollama-darwin.tgz',
    archive: 'tgz',
    sha256: 'c80e7b0e96d5ba001f5c3a46c4d9eab36274c8a108c1523d093f68d0550a8eb1',
    size: 195_073_699,
  },
  'linux-x64': {
    filename: 'ollama-linux-amd64.tar.zst',
    archive: 'tar.zst',
    sha256: '0c19ca9dd31b1c942442ddbe2eb901a9961ee55d127e3d0828f34cb4beef2245',
    size: 1_727_167_319,
  },
  'linux-x64-rocm': {
    filename: 'ollama-linux-amd64-rocm.tar.zst',
    archive: 'tar.zst',
    sha256: 'bf9e8b80f536ad40a653a9bb02179c094f804831aa5f364e1dd6817028d17a46',
    size: 1_086_132_695,
  },
  'linux-arm64': {
    filename: 'ollama-linux-arm64.tar.zst',
    archive: 'tar.zst',
    sha256: 'd80d0c87e7b4a279982629c5df4e77f7b2c472ce95a587711e62218c915e375b',
    size: 1_795_222_095,
  },
  'win32-x64': {
    filename: 'ollama-windows-amd64.zip',
    archive: 'zip',
    sha256: 'facd06d85ff7375a14e8f32a0b32295357a8325500090b7768ab3d3b05dbda7d',
    size: 1_784_363_396,
  },
  'win32-arm64': {
    filename: 'ollama-windows-arm64.zip',
    archive: 'zip',
    sha256: 'e10e01b07c6d50cd744e3e4c8d0cd9e03ffc0b5e4c3c0ef810d82c6f072b7e6e',
    size: 461_115_271,
  },
};

/** Selects the pinned official Ollama release archive(s) for the host platform, architecture, and GPU.
 * On Linux x64 ROCm hosts, the ROCm archive is a library overlay unpacked on top of the base Linux x64 archive. */
export function selectOllamaAssets(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  rocm = false,
): OllamaReleaseAsset[] {
  const keys: OllamaAssetTarget[] = [];
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) keys.push('darwin');
  else if (platform === 'linux' && arch === 'x64') {
    keys.push('linux-x64');
    if (rocm) keys.push('linux-x64-rocm');
  } else if (platform === 'linux' && arch === 'arm64') keys.push('linux-arm64');
  else if (platform === 'win32' && arch === 'x64') keys.push('win32-x64');
  else if (platform === 'win32' && arch === 'arm64') keys.push('win32-arm64');
  return keys.map((key) => {
    const entry = OLLAMA_ASSETS[key];
    return { ...entry, url: `${OLLAMA_RELEASE_BASE}/${entry.filename}` };
  });
}

/** Selects the primary pinned official Ollama release archive for the host platform and architecture. */
export function selectOllamaAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  rocm = false,
): OllamaReleaseAsset | undefined {
  return selectOllamaAssets(platform, arch, rocm)[0];
}

/** Parses macOS `vm_stat` output to estimate reclaimable available RAM in bytes. */
export function parseMacVmStat(stdout: string): number | undefined {
  const pageMatch = /page size of (\d+) bytes/i.exec(stdout);
  const pageSize = pageMatch ? Number(pageMatch[1]) : 16384;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return undefined;
  const count = (label: string): number => {
    const re = new RegExp(`^Pages ${label}:\\s+(\\d+)\\.`, 'mi');
    const m = re.exec(stdout);
    return m ? Number(m[1]) : 0;
  };
  const pages = count('free') + count('inactive') + count('speculative') + count('purgeable');
  return pages > 0 ? pages * pageSize : undefined;
}

/** Parses Linux `/proc/meminfo` for `MemAvailable` (in bytes). */
export function parseLinuxMemAvailable(content: string): number | undefined {
  const m = /^MemAvailable:\s+(\d+)\s+kB/im.exec(content);
  if (!m) return undefined;
  const kb = Number(m[1]);
  return Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined;
}

/** Parses `nvidia-smi --query-gpu=memory.total,memory.free --format=csv,noheader,nounits` (MiB). */
export function parseNvidiaMemory(stdout: string): { totalBytes: number; freeBytes: number } | undefined {
  let totalMib = 0;
  let freeMib = 0;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(',').map((s) => Number(s.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0]! > 0 && parts[1]! >= 0) {
      totalMib += parts[0]!;
      freeMib += parts[1]!;
    }
  }
  if (totalMib <= 0) return undefined;
  const mib = 1024 * 1024;
  return { totalBytes: Math.round(totalMib * mib), freeBytes: Math.round(freeMib * mib) };
}

/** Parses a loopback `OLLAMA_HOST` override into an `http://...` base URL (never a non-loopback host). */
export function loopbackOllamaUrl(raw: string | undefined): string | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const normalized = /^https?:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    if (u.username || u.password || u.search || u.hash) return undefined;
    if (!isLoopbackHost(u.hostname)) return undefined;
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (relayPorts().includes(port)) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** True iff `target` is strictly inside `root` without traversing a symlink at `target`. */
export function isStrictlyInsideDir(root: string, target: string): boolean {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  const lexRel = relative(absRoot, absTarget);
  if (!lexRel || lexRel === '.' || lexRel.startsWith('..') || isAbsolute(lexRel)) return false;
  const stat = lstatSync(absTarget, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return false;
  if (!existsSync(absRoot)) return true;
  const realRoot = realpathSync(absRoot);
  if (stat) {
    const realTarget = realpathSync(absTarget);
    const realRel = relative(realRoot, realTarget);
    if (!realRel || realRel === '.' || realRel.startsWith('..') || isAbsolute(realRel)) return false;
  } else {
    const parent = dirname(absTarget);
    if (existsSync(parent)) {
      const realParent = realpathSync(parent);
      const parentRel = relative(realRoot, realParent);
      if (parentRel.startsWith('..') || isAbsolute(parentRel)) return false;
    }
  }
  return true;
}

function findBinaryRecursive(dir: string, targetName: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name === targetName) return full;
    if (entry.isDirectory()) {
      const nested = findBinaryRecursive(full, targetName);
      if (nested) return nested;
    }
  }
  return undefined;
}

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function isLoopbackEndpointUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/** Extracts context length (tokens) from Ollama `POST /api/show` JSON if valid. */
export function parseOllamaShowContext(data: unknown): number | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const obj = data as Record<string, unknown>;
  // Explicit num_ctx in parameters overrides model training context length.
  if (typeof obj.parameters === 'string') {
    const m = /^\s*num_ctx\s+(\d+)/im.exec(obj.parameters);
    if (m) {
      const n = Number(m[1]);
      if (validContext(n)) return n;
    }
  }
  const info = obj.model_info && typeof obj.model_info === 'object' ? (obj.model_info as Record<string, unknown>) : undefined;
  if (info) {
    for (const [k, v] of Object.entries(info)) {
      if (k.endsWith('.context_length') && typeof v === 'number' && validContext(v)) {
        return v;
      }
    }
  }
  return undefined;
}

export interface RawHostMemory {
  totalRamBytes: number;
  availableRamBytes: number;
  unifiedMemory: boolean;
  gpuVramTotalBytes?: number;
  gpuVramFreeBytes?: number;
  gpuName?: string;
}

interface OllamaTagEntry {
  name: string;
  size: number;
  details?: { parameter_size?: string; quantization_level?: string };
}

interface OllamaPsEntry {
  name?: string;
  model?: string;
  size?: number;
  size_vram?: number;
}

export interface OllamaManagerDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  freePort?: () => Promise<number>;
  findSystemBinary?: () => string | undefined;
  probeHostMemory?: () => Promise<RawHostMemory>;
  selectAsset?: (platform: NodeJS.Platform, arch: string, rocm: boolean) => OllamaReleaseAsset | undefined;
  selectAssets?: (platform: NodeJS.Platform, arch: string, rocm: boolean) => OllamaReleaseAsset[];
  downloadAndVerify?: (
    asset: OllamaReleaseAsset,
    dest: string,
    signal: AbortSignal,
    onProgress: (received: number, total: number) => void,
  ) => Promise<boolean>;
  extractArchive?: (archivePath: string, type: OllamaReleaseAsset['archive'], destDir: string, signal: AbortSignal) => Promise<void>;
  probeBinary?: (bin: string) => Promise<string | undefined>;
  startDaemon?: (
    bin: string,
    host: string,
    modelsDir: string | undefined,
    signal: AbortSignal,
    onExit: () => void,
  ) => { stop: () => void; stderrTail: () => string };
  pollIntervalMs?: number;
  warmupTimeoutMs?: number;
}

function defaultFindSystemOllama(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const extra =
    platform === 'darwin'
      ? [...BREW_DIRS, '/Applications/Ollama.app/Contents/Resources']
      : platform === 'win32' && env.LOCALAPPDATA
        ? [win32.join(env.LOCALAPPDATA, 'Programs', 'Ollama')]
        : [];
  return findOnPath('ollama', env, platform, extra);
}

async function defaultProbeHostMemory(platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv): Promise<RawHostMemory> {
  const totalRamBytes = totalmem();
  let availableRamBytes = freemem();
  const unifiedMemory = platform === 'darwin' && arch === 'arm64';

  if (platform === 'darwin') {
    try {
      const res = await capture('/usr/bin/vm_stat', [], portableInstallEnv(env), { timeoutMs: 2500 });
      if (res.code === 0) {
        const parsed = parseMacVmStat(res.stdout);
        if (parsed !== undefined) availableRamBytes = Math.min(totalRamBytes, parsed);
      }
    } catch {
      /* fallback to freemem */
    }
  } else if (platform === 'linux') {
    try {
      const parsed = parseLinuxMemAvailable(readFileSync('/proc/meminfo', 'utf8'));
      if (parsed !== undefined) availableRamBytes = Math.min(totalRamBytes, parsed);
    } catch {
      /* fallback to freemem */
    }
  }

  let gpuVramTotalBytes: number | undefined;
  let gpuVramFreeBytes: number | undefined;
  let gpuName: string | undefined;

  if (platform !== 'darwin') {
    try {
      const smi = findOnPath('nvidia-smi', env, platform);
      if (smi) {
        const res = await capture(smi, ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'], portableInstallEnv(env), {
          timeoutMs: 3000,
        });
        if (res.code === 0) {
          const parsed = parseNvidiaMemory(res.stdout);
          if (parsed) {
            gpuVramTotalBytes = parsed.totalBytes;
            gpuVramFreeBytes = parsed.freeBytes;
            gpuName = 'NVIDIA GPU';
          }
        }
      }
    } catch {
      /* no NVIDIA GPU */
    }
  }

  return {
    totalRamBytes,
    availableRamBytes,
    unifiedMemory,
    ...(gpuVramTotalBytes !== undefined ? { gpuVramTotalBytes, gpuVramFreeBytes, gpuName } : {}),
  };
}

async function fetchHttpsOnly(url: string, signal: AbortSignal, fetchFn: typeof fetch): Promise<Response> {
  let current = url;
  const MAX_REDIRECTS = 5;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      throw new Error('Ollama download URL is invalid');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error(hop === 0 ? 'Ollama download URL must use HTTPS' : 'Ollama download redirected off HTTPS');
    }
    const res = await fetchFn(current, { redirect: 'manual', signal });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      void res.body?.cancel().catch(() => undefined);
      if (!loc) throw new Error(`HTTP ${res.status} without Location`);
      current = new URL(loc, parsed).toString();
      continue;
    }
    if (res.url && !res.url.startsWith('https://')) {
      void res.body?.cancel().catch(() => undefined);
      throw new Error('Ollama download redirected off HTTPS');
    }
    return res;
  }
  throw new Error('Ollama download exceeded redirect limit');
}

async function defaultDownloadAndVerify(
  asset: OllamaReleaseAsset,
  dest: string,
  signal: AbortSignal,
  onProgress: (received: number, total: number) => void,
  fetchFn: typeof fetch,
): Promise<boolean> {
  if (!asset.url.startsWith('https://')) {
    throw new Error('Ollama download URL must use HTTPS');
  }
  const stall = new AbortController();
  const STALL_MS = 180_000;
  let timer = setTimeout(() => stall.abort(new Error('Download stalled')), STALL_MS);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(new Error('Download stalled')), STALL_MS);
  };
  const combined = AbortSignal.any([signal, stall.signal]);
  try {
    const res = await fetchHttpsOnly(asset.url, combined, fetchFn);
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const contentLength = Number(res.headers.get('content-length') ?? 0);
    const maxBytes = asset.size > 0 ? asset.size : Number.MAX_SAFE_INTEGER;
    if (contentLength > maxBytes) {
      void res.body.cancel().catch(() => undefined);
      throw new Error('Ollama archive exceeded expected size');
    }
    const total = contentLength || asset.size;
    const hash = createHash('sha256');
    let received = 0;
    let lastEmit = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bump();
        received += chunk.length;
        if (received > maxBytes) {
          cb(new Error('Ollama archive exceeded expected size'));
          return;
        }
        hash.update(chunk);
        const now = Date.now();
        if (now - lastEmit >= 150 || (total > 0 && received >= total)) {
          lastEmit = now;
          onProgress(received, total);
        }
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), meter, createWriteStream(dest), {
      signal: combined,
    });
    onProgress(received, total || received);
    return hash.digest('hex') === asset.sha256;
  } finally {
    clearTimeout(timer);
  }
}

const EXTRACT_ZIP_PS = `$ErrorActionPreference = 'Stop'
Expand-Archive -LiteralPath $env:RELAY_ARCHIVE -DestinationPath $env:RELAY_DEST -Force`;

async function defaultExtractArchive(
  archivePath: string,
  archiveType: OllamaReleaseAsset['archive'],
  destDir: string,
  signal: AbortSignal,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const cleanEnv = portableInstallEnv(env);
  const tarBin = (platform === process.platform ? systemArchiveTool('tar') : undefined) ?? findOnPath('tar', env, platform);
  let res;
  if (archiveType === 'tgz') {
    if (!tarBin) throw new Error('Archive tool not found: tar');
    res = await runProcess({ bin: tarBin, args: ['-xzf', archivePath, '-C', destDir], env: cleanEnv, signal, timeoutMs: 300_000 });
  } else if (archiveType === 'tar.zst') {
    if (!tarBin) throw new Error('Archive tool not found: tar');
    res = await runProcess({ bin: tarBin, args: ['--zstd', '-xf', archivePath, '-C', destDir], env: cleanEnv, signal, timeoutMs: 300_000 });
  } else if (platform === 'win32') {
    if (tarBin) {
      res = await runProcess({ bin: tarBin, args: ['-xf', archivePath, '-C', destDir], env: cleanEnv, signal, timeoutMs: 300_000 });
    } else {
      const root = env.SystemRoot || env.SYSTEMROOT || env.WINDIR || 'C:\\Windows';
      const system32 = win32.join(root, 'System32');
      const shell = win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      res = await runProcess({
        bin: shell,
        args: ['-NoProfile', '-NonInteractive'],
        cwd: system32,
        env: { ...cleanEnv, SYSTEMROOT: root, WINDIR: root, RELAY_ARCHIVE: archivePath, RELAY_DEST: destDir },
        stdin: EXTRACT_ZIP_PS,
        signal,
        timeoutMs: 300_000,
      });
    }
  } else {
    const unzipBin = (platform === process.platform ? systemArchiveTool('unzip') : undefined) ?? findOnPath('unzip', env, platform);
    if (!unzipBin) throw new Error('Archive tool not found: unzip');
    res = await runProcess({ bin: unzipBin, args: ['-o', archivePath, '-d', destDir], env: cleanEnv, signal, timeoutMs: 300_000 });
  }
  if (res.aborted) throw new Error('Cancelled');
  if (res.code !== 0) throw new Error(res.stderr.trim().slice(-240) || `Archive extraction failed (exit ${res.code})`);
}

async function defaultProbeBinary(bin: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (!isProgram(bin)) return undefined;
  try {
    const res = await capture(bin, ['--version'], portableInstallEnv(env), { timeoutMs: 5_000 });
    if (res.code !== 0) return undefined;
    const out = `${res.stdout} ${res.stderr}`;
    const m = /version(?:\s+is)?\s+v?(\d+\.\d+\.\d+[\w.-]*)/i.exec(out) ?? /\bv?(\d+\.\d+\.\d+)\b/.exec(out);
    return m ? m[1] : 'installed';
  } catch {
    return undefined;
  }
}

function defaultStartDaemon(
  bin: string,
  host: string,
  modelsDir: string | undefined,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onExit: () => void,
): { stop: () => void; stderrTail: () => string } {
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal.addEventListener('abort', stop, { once: true });
  const stderrChunks: string[] = [];
  const daemonEnv: NodeJS.ProcessEnv = {
    ...portableInstallEnv(env),
    OLLAMA_HOST: host,
    ...(modelsDir !== undefined ? { OLLAMA_MODELS: modelsDir } : env.OLLAMA_MODELS ? { OLLAMA_MODELS: env.OLLAMA_MODELS } : {}),
  };
  void runProcess({
    bin,
    args: ['serve'],
    env: daemonEnv,
    signal: ac.signal,
    maxCapture: 4096,
    maxStderrCapture: 8192,
    onStderrLine: (line) => {
      if (stderrChunks.length < 30) stderrChunks.push(line);
      else {
        stderrChunks.shift();
        stderrChunks.push(line);
      }
    },
  })
    .catch(() => undefined)
    .finally(() => {
      signal.removeEventListener('abort', stop);
      onExit();
    });
  return {
    stop,
    stderrTail: () => stderrChunks.join('\n').trim().slice(-240),
  };
}

/**
 * Streams `POST /api/pull` over `node:http` / `node:https` with an inactivity stall timer and live
 * weight-size memory enforcement so an oversized model download is aborted immediately on the first large blob.
 */
function streamOllamaPull(
  baseUrl: string,
  model: string,
  memoryBudgetBytes: number,
  signal: AbortSignal,
  onProgress: (ratio: number | undefined, detail: string) => void,
  customFetch?: typeof fetch,
): Promise<void> {
  // When a custom fetch is injected in unit tests (without a real loopback socket), use streaming fetch.
  if (customFetch) {
    return streamOllamaPullWithFetch(baseUrl, model, memoryBudgetBytes, signal, onProgress, customFetch);
  }
  return new Promise((resolvePull, rejectPull) => {
    const target = new URL('/api/pull', baseUrl);
    const payload = JSON.stringify({ model, stream: true });
    const STALL_MS = 300_000;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const bump = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        req.destroy();
        finish(() => rejectPull(new Error(t().ollamaPullStalled)));
      }, STALL_MS);
    };
    const onAbort = () => {
      req.destroy();
      finish(() => rejectPull(new Error(t().ollamaCancelled)));
    };
    const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = reqFn(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        bump();
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          let errBody = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (errBody.length < 300) errBody += chunk;
          });
          res.on('end', () =>
            finish(() => rejectPull(new Error(`Ollama /api/pull HTTP ${status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`))),
          );
          res.on('error', (err) => finish(() => rejectPull(err)));
          return;
        }
        let buf = '';
        const largeLayers = new Map<string, { completed: number; total: number }>();
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          bump();
          buf += chunk;
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const err = handlePullLine(line, largeLayers, memoryBudgetBytes, onProgress);
              if (err) {
                req.destroy();
                finish(() => rejectPull(err));
                return;
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        res.on('end', () => {
          if (!res.complete) {
            finish(() => rejectPull(new Error('Ollama /api/pull stream terminated unexpectedly')));
            return;
          }
          if (buf.trim()) {
            const err = handlePullLine(buf.trim(), largeLayers, memoryBudgetBytes, onProgress);
            if (err) {
              finish(() => rejectPull(err));
              return;
            }
          }
          finish(() => resolvePull());
        });
        res.on('error', (err) => finish(() => rejectPull(err)));
      },
    );
    req.on('error', (err) => finish(() => rejectPull(err)));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    bump();
    req.end(payload);
  });
}

async function streamOllamaPullWithFetch(
  baseUrl: string,
  model: string,
  memoryBudgetBytes: number,
  signal: AbortSignal,
  onProgress: (ratio: number | undefined, detail: string) => void,
  fetchFn: typeof fetch,
): Promise<void> {
  const res = await fetchFn(`${baseUrl}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Ollama /api/pull HTTP ${res.status}${body ? `: ${body.slice(0, 160)}` : ''}`);
  }
  const largeLayers = new Map<string, { completed: number; total: number }>();
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            const err = handlePullLine(line, largeLayers, memoryBudgetBytes, onProgress);
            if (err) {
              await reader.cancel().catch(() => undefined);
              throw err;
            }
          }
          nl = buf.indexOf('\n');
        }
      }
      buf += decoder.decode();
      if (buf.trim()) {
        const err = handlePullLine(buf.trim(), largeLayers, memoryBudgetBytes, onProgress);
        if (err) throw err;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  const text = await res.text();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const err = handlePullLine(line, largeLayers, memoryBudgetBytes, onProgress);
    if (err) throw err;
  }
}

function handlePullLine(
  line: string,
  largeLayers: Map<string, { completed: number; total: number }>,
  memoryBudgetBytes: number,
  onProgress: (ratio: number | undefined, detail: string) => void,
): Error | undefined {
  let ev: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
  try {
    ev = JSON.parse(line) as typeof ev;
  } catch {
    return undefined;
  }
  if (ev.error) return new Error(ev.error);
  if (typeof ev.total === 'number' && ev.total > 0 && typeof ev.completed === 'number') {
    const completed = Math.min(ev.total, Math.max(0, ev.completed));
    if (ev.total >= 1_000_000) {
      const key = ev.digest || `${ev.status ?? 'blob'}:${ev.total}`;
      largeLayers.set(key, { completed, total: ev.total });
      let sumDone = 0;
      let sumTotal = 0;
      for (const layer of largeLayers.values()) {
        sumDone += layer.completed;
        sumTotal += layer.total;
      }
      // Mid-pull memory guard: abort immediately if cumulative model weight blobs exceed host memory.
      const requiredBytes = estimateRuntimeMemoryBytes(sumTotal);
      if (evaluateMemoryFit(requiredBytes, memoryBudgetBytes) === 'insufficient') {
        return new Error(t().ollamaInsufficientMemory(formatMemoryBytes(requiredBytes), formatMemoryBytes(memoryBudgetBytes)));
      }
      const ratio = sumTotal > 0 ? Math.min(1, sumDone / sumTotal) : 0;
      onProgress(ratio, `${formatMemoryBytes(sumDone)} / ${formatMemoryBytes(sumTotal)}`);
    } else {
      onProgress(undefined, `${formatMemoryBytes(completed)} / ${formatMemoryBytes(ev.total)}`);
    }
  } else if (ev.status) {
    onProgress(undefined, ev.status);
  }
  return undefined;
}

/**
 * Manages Harness Relay's local Ollama runtime (one-click install/uninstall, daemon lifecycle) and
 * single-flight model preparation (memory check → pull → post-pull memory check → warm-up → save).
 */
export class OllamaManager {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;
  private readonly customFetch: typeof fetch | undefined;
  private readonly freePortFn: () => Promise<number>;
  private readonly findSystemBinFn: () => string | undefined;
  private readonly probeHostMemoryFn: () => Promise<RawHostMemory>;
  private readonly selectAssetsFn: (platform: NodeJS.Platform, arch: string, rocm: boolean) => OllamaReleaseAsset[];
  private readonly downloadAndVerifyFn: NonNullable<OllamaManagerDeps['downloadAndVerify']>;
  private readonly extractArchiveFn: NonNullable<OllamaManagerDeps['extractArchive']>;
  private readonly probeBinaryFn: (bin: string) => Promise<string | undefined>;
  private readonly startDaemonFn: NonNullable<OllamaManagerDeps['startDaemon']>;
  private readonly pollIntervalMs: number;
  private readonly warmupTimeoutMs: number;

  private opState: OllamaOpStatus = { op: 'idle' };
  private activeAbort: AbortController | undefined;
  private restoreAbort: AbortController | undefined;
  private runId = 0;
  private daemon: { url: string; bin: string; managed: boolean; stop: () => void; exited: Promise<void> } | undefined;
  private warmupLatencies = new Map<string, number>();

  constructor(
    private readonly dataDir = DATA_DIR,
    deps: OllamaManagerDeps = {},
  ) {
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.env = deps.env ?? process.env;
    this.customFetch = deps.fetch;
    this.fetchFn = deps.fetch ?? fetch;
    this.freePortFn = deps.freePort ?? findFreePort;
    this.findSystemBinFn = deps.findSystemBinary ?? (() => defaultFindSystemOllama(this.env, this.platform));
    this.probeHostMemoryFn = deps.probeHostMemory ?? (() => defaultProbeHostMemory(this.platform, this.arch, this.env));
    this.selectAssetsFn =
      deps.selectAssets ??
      (deps.selectAsset
        ? (p, a, r) => {
            const single = deps.selectAsset!(p, a, r);
            return single ? [single] : [];
          }
        : selectOllamaAssets);
    this.downloadAndVerifyFn =
      deps.downloadAndVerify ?? ((asset, dest, sig, onProg) => defaultDownloadAndVerify(asset, dest, sig, onProg, this.fetchFn));
    this.extractArchiveFn =
      deps.extractArchive ?? ((archive, type, dest, sig) => defaultExtractArchive(archive, type, dest, sig, this.platform, this.env));
    this.probeBinaryFn = deps.probeBinary ?? ((bin) => defaultProbeBinary(bin, this.env));
    this.startDaemonFn =
      deps.startDaemon ?? ((bin, host, modelsDir, sig, onExit) => defaultStartDaemon(bin, host, modelsDir, this.env, sig, onExit));
    this.pollIntervalMs = deps.pollIntervalMs ?? 300;
    this.warmupTimeoutMs = deps.warmupTimeoutMs ?? 120_000;
  }

  private setOp(myRun: number, next: OllamaOpStatus): void {
    if (this.runId !== myRun) return;
    this.opState = next;
  }

  private findWarmupLatency(model: string): number | undefined {
    for (const [k, v] of this.warmupLatencies) {
      if (sameOllamaModel(k, model)) return v;
    }
    return undefined;
  }

  private setWarmupLatency(model: string, ms: number): void {
    for (const k of [...this.warmupLatencies.keys()]) {
      if (sameOllamaModel(k, model)) this.warmupLatencies.delete(k);
    }
    this.warmupLatencies.set(model, ms);
  }

  private clearWarmupLatency(model: string): void {
    for (const k of [...this.warmupLatencies.keys()]) {
      if (sameOllamaModel(k, model)) this.warmupLatencies.delete(k);
    }
  }

  private rootDir(): string {
    return join(this.dataDir, 'ollama');
  }

  private runtimeRoot(): string {
    return join(this.rootDir(), 'runtime');
  }

  private modelsDir(): string {
    return join(this.rootDir(), 'models');
  }

  private markerFile(): string {
    return join(this.rootDir(), 'managed.json');
  }

  private managedBinary(): string | undefined {
    const targetName = this.platform === 'win32' ? 'ollama.exe' : 'ollama';
    const current = findBinaryRecursive(join(this.runtimeRoot(), OLLAMA_RELEASE_TAG), targetName);
    if (current) return current;
    return findBinaryRecursive(this.runtimeRoot(), targetName);
  }

  private isRocmHost(): boolean {
    return this.platform === 'linux' && existsSync('/dev/kfd') && !findOnPath('nvidia-smi', this.env, this.platform);
  }

  /** Number of active operations (0 or 1), used by desktop auto-update busy check. */
  running(): number {
    return this.opState.op === 'idle' ? 0 : 1;
  }

  /** Resolves the endpoint ID in ModelBackendStore (`ollama`, unless `ollama` points to a non-loopback host). */
  endpointIdFor(settings: SettingsStore): string {
    const existing = settings.backends.view().endpoints.find((e) => e.id === OLLAMA_ENDPOINT_ID);
    if (existing && !isLoopbackEndpointUrl(existing.baseUrl)) return ALT_OLLAMA_ENDPOINT_ID;
    return OLLAMA_ENDPOINT_ID;
  }

  private async probeVersionAt(baseUrl: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const timeout = AbortSignal.timeout(1500);
      const res = await this.fetchFn(`${baseUrl}/api/version`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) return undefined;
      const body = (await res.json().catch(() => ({}))) as { version?: unknown };
      return typeof body.version === 'string' && body.version.trim() ? body.version.trim() : 'running';
    } catch {
      return undefined;
    }
  }

  private async fetchLocalTags(baseUrl: string, signal?: AbortSignal): Promise<OllamaTagEntry[]> {
    try {
      const timeout = AbortSignal.timeout(4000);
      const res = await this.fetchFn(`${baseUrl}/api/tags`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) return [];
      const body = (await res.json().catch(() => ({}))) as { models?: unknown };
      if (!Array.isArray(body.models)) return [];
      const out: OllamaTagEntry[] = [];
      for (const item of body.models) {
        if (!item || typeof item !== 'object') continue;
        const m = item as Record<string, unknown>;
        const name = typeof m.name === 'string' ? m.name.trim() : typeof m.model === 'string' ? m.model.trim() : '';
        const size = typeof m.size === 'number' && Number.isFinite(m.size) && m.size >= 0 ? m.size : 0;
        if (!name || !validOllamaModelName(name)) continue;
        const rawDetails = m.details && typeof m.details === 'object' ? (m.details as Record<string, unknown>) : undefined;
        out.push({
          name,
          size,
          ...(rawDetails
            ? {
                details: {
                  ...(typeof rawDetails.parameter_size === 'string' ? { parameter_size: rawDetails.parameter_size } : {}),
                  ...(typeof rawDetails.quantization_level === 'string' ? { quantization_level: rawDetails.quantization_level } : {}),
                },
              }
            : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async fetchEvictableBytes(baseUrl: string | undefined, excludeModel?: string, signal?: AbortSignal): Promise<number> {
    if (!baseUrl) return 0;
    try {
      const timeout = AbortSignal.timeout(2000);
      const res = await this.fetchFn(`${baseUrl}/api/ps`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) return 0;
      const body = (await res.json().catch(() => ({}))) as { models?: unknown };
      if (!Array.isArray(body.models)) return 0;
      let sum = 0;
      for (const item of body.models as OllamaPsEntry[]) {
        const name = item?.name || item?.model || '';
        if (excludeModel && name && sameOllamaModel(name, excludeModel)) continue;
        const sz = typeof item?.size === 'number' && Number.isFinite(item.size) && item.size > 0 ? item.size : 0;
        sum += sz;
      }
      return sum;
    } catch {
      return 0;
    }
  }

  private async fetchShowContext(baseUrl: string, model: string, signal?: AbortSignal): Promise<number | undefined> {
    try {
      const timeout = AbortSignal.timeout(4000);
      const res = await this.fetchFn(`${baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) return undefined;
      return parseOllamaShowContext(await res.json().catch(() => undefined));
    } catch {
      return undefined;
    }
  }

  private async detectRuntime(): Promise<{
    source: OllamaRuntimeSource;
    running: boolean;
    url?: string;
    version?: string;
    bin?: string;
    managedInstalled: boolean;
  }> {
    const managedBin = this.managedBinary();
    const managedInstalled = Boolean(managedBin);

    // 1. Our own managed daemon, if running and healthy.
    if (this.daemon) {
      const ver = await this.probeVersionAt(this.daemon.url);
      if (ver) {
        return {
          source: this.daemon.managed ? 'managed' : 'system',
          running: true,
          url: this.daemon.url,
          version: ver,
          bin: this.daemon.bin,
          managedInstalled,
        };
      }
    }

    // 2. Existing system Ollama daemon on loopback (OLLAMA_HOST if loopback, else 127.0.0.1:11434).
    const sysUrl = loopbackOllamaUrl(this.env.OLLAMA_HOST) ?? DEFAULT_SYSTEM_OLLAMA_URL;
    const sysVer = await this.probeVersionAt(sysUrl);
    if (sysVer) {
      return {
        source: 'system',
        running: true,
        url: sysUrl,
        version: sysVer,
        bin: this.findSystemBinFn() ?? managedBin,
        managedInstalled,
      };
    }

    // 3. Managed binary installed on disk (daemon not started yet).
    if (managedBin) {
      const ver = await this.probeBinaryFn(managedBin);
      return {
        source: 'managed',
        running: false,
        version: ver,
        bin: managedBin,
        managedInstalled: true,
      };
    }

    // 4. System binary installed on PATH / Applications (daemon not started yet).
    const sysBin = this.findSystemBinFn();
    if (sysBin) {
      const ver = await this.probeBinaryFn(sysBin);
      return {
        source: 'system',
        running: false,
        version: ver,
        bin: sysBin,
        managedInstalled: false,
      };
    }

    return { source: 'none', running: false, managedInstalled: false };
  }

  private buildMemoryInfo(raw: RawHostMemory, evictableOllamaBytes: number): OllamaMemoryInfo {
    const effectiveBudgetBytes = computeEffectiveMemoryBudget({
      totalRamBytes: raw.totalRamBytes,
      availableRamBytes: raw.availableRamBytes,
      unifiedMemory: raw.unifiedMemory,
      gpuVramTotalBytes: raw.gpuVramTotalBytes,
      gpuVramFreeBytes: raw.gpuVramFreeBytes,
      evictableOllamaBytes,
    });
    const label = raw.unifiedMemory
      ? `Apple Silicon · ${formatMemoryBytes(raw.totalRamBytes)}`
      : raw.gpuVramTotalBytes
        ? `${raw.gpuName ?? 'GPU'} · ${formatMemoryBytes(raw.gpuVramTotalBytes)} VRAM / ${formatMemoryBytes(raw.totalRamBytes)} RAM`
        : `CPU · ${formatMemoryBytes(raw.totalRamBytes)} RAM`;
    return {
      totalRamBytes: raw.totalRamBytes,
      availableRamBytes: raw.availableRamBytes,
      ...(raw.gpuVramTotalBytes !== undefined ? { gpuVramTotalBytes: raw.gpuVramTotalBytes } : {}),
      ...(raw.gpuVramFreeBytes !== undefined ? { gpuVramFreeBytes: raw.gpuVramFreeBytes } : {}),
      unifiedMemory: raw.unifiedMemory,
      evictableOllamaBytes,
      effectiveBudgetBytes,
      label,
    };
  }

  /** Full status snapshot for `GET /api/backends/ollama`. */
  async status(settings: SettingsStore): Promise<OllamaStatusView> {
    const [rt, rawMem] = await Promise.all([this.detectRuntime(), this.probeHostMemoryFn()]);
    const [evictable, tags] = await Promise.all([
      this.fetchEvictableBytes(rt.running ? rt.url : undefined),
      rt.running && rt.url ? this.fetchLocalTags(rt.url) : Promise.resolve([]),
    ]);
    const memory = this.buildMemoryInfo(rawMem, evictable);
    const endpointId = this.endpointIdFor(settings);
    const endpoint = settings.backends.view().endpoints.find((e) => e.id === endpointId);
    const connectedList = endpoint?.models ?? [];

    const localModels: OllamaLocalModel[] = tags.map((tag) => {
      const requiredMemoryBytes = estimateRuntimeMemoryBytes(tag.size);
      return {
        name: tag.name,
        sizeBytes: tag.size,
        ...(tag.details?.parameter_size ? { parameterSize: tag.details.parameter_size } : {}),
        ...(tag.details?.quantization_level ? { quantization: tag.details.quantization_level } : {}),
        requiredMemoryBytes,
        fit: evaluateMemoryFit(requiredMemoryBytes, memory.effectiveBudgetBytes),
        connected: connectedList.some((m) => sameOllamaModel(m, tag.name)),
      };
    });

    const connectedModels: OllamaConnectedModel[] = connectedList.map((name) => {
      const local = tags.find((tag) => sameOllamaModel(tag.name, name));
      const warmupMs = this.findWarmupLatency(name);
      const lim = endpoint?.limits && Object.hasOwn(endpoint.limits, name) ? endpoint.limits[name] : undefined;
      const contextWindow = lim?.context ?? lim?.reported?.context;
      return {
        name,
        ...(warmupMs !== undefined ? { warmupMs } : {}),
        ...(local ? { sizeBytes: local.size } : {}),
        ...(contextWindow ? { contextWindow } : {}),
      };
    });

    const presets = OLLAMA_PRESET_MODELS.map((preset) => {
      const local = tags.find((tag) => sameOllamaModel(tag.name, preset.id));
      const reqMem = local ? estimateRuntimeMemoryBytes(local.size) : preset.minMemoryBytes;
      return {
        ...preset,
        fit: evaluateMemoryFit(reqMem, memory.effectiveBudgetBytes),
        downloaded: Boolean(local),
        connected: connectedList.some((m) => sameOllamaModel(m, preset.id)),
      };
    });

    const canInstall = this.selectAssetsFn(this.platform, this.arch, this.isRocmHost()).length > 0;

    return {
      runtime: {
        source: rt.source,
        ...(rt.version ? { version: rt.version } : {}),
        running: rt.running,
        ...(rt.url ? { url: rt.url } : {}),
        managedInstalled: rt.managedInstalled,
        canInstall,
        endpointId,
      },
      memory,
      connectedModels,
      localModels,
      presets,
      operation: { ...this.opState },
    };
  }

  private async ensureDaemonRunning(bin: string, managed: boolean, signal: AbortSignal): Promise<{ url: string; version: string }> {
    if (this.daemon) {
      const ver = await this.probeVersionAt(this.daemon.url, signal);
      if (ver) return { url: this.daemon.url, version: ver };
      this.daemon.stop();
      this.daemon = undefined;
    }

    // If a system Ollama daemon is already listening on loopback and we aren't forcing our managed binary, reuse it.
    if (!managed) {
      const sysUrl = loopbackOllamaUrl(this.env.OLLAMA_HOST) ?? DEFAULT_SYSTEM_OLLAMA_URL;
      const sysVer = await this.probeVersionAt(sysUrl, signal);
      if (sysVer) return { url: sysUrl, version: sysVer };
    }

    const modelsDir = managed ? this.modelsDir() : undefined;
    if (modelsDir) mkdirSync(modelsDir, { recursive: true, mode: 0o700 });
    const port = await this.freePortFn();
    if (signal.aborted) throw new Error(t().ollamaCancelled);
    const host = `127.0.0.1:${port}`;
    const url = `http://${host}`;

    let resolveExit!: () => void;
    const exited = new Promise<void>((r) => {
      resolveExit = r;
    });
    const daemonCtrl = new AbortController();
    const handle = this.startDaemonFn(bin, host, modelsDir, daemonCtrl.signal, () => {
      if (this.daemon?.url === url) this.daemon = undefined;
      resolveExit();
    });
    const entry = {
      url,
      bin,
      managed,
      stop: () => {
        daemonCtrl.abort();
        handle.stop();
      },
      exited,
    };
    this.daemon = entry;

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (signal.aborted) {
        entry.stop();
        if (this.daemon === entry) this.daemon = undefined;
        throw new Error(t().ollamaCancelled);
      }
      const ver = await this.probeVersionAt(url, signal);
      if (ver) return { url, version: ver };
      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }

    entry.stop();
    if (this.daemon === entry) this.daemon = undefined;
    const tail = handle.stderrTail();
    throw new Error(tail ? `${t().ollamaStartTimeout}: ${tail}` : t().ollamaStartTimeout);
  }

  /**
   * Starts a one-click managed Ollama installation into `<dataDir>/ollama/runtime/<tag>`.
   * Enforces the single-flight lock (`409` if busy) and explicit user initiation.
   */
  async startInstall(settings: SettingsStore, userInitiated = true): Promise<OllamaStatusView> {
    const assets = this.selectAssetsFn(this.platform, this.arch, this.isRocmHost());
    const gate = ollamaInstallGate(this.opState.op, userInitiated, assets.length > 0);
    if (gate === 'refused-not-user') throw new HttpError(403, t().ollamaUserOnly);
    if (gate === 'refused-busy') throw new HttpError(409, t().ollamaBusy);
    if (gate === 'refused-unsupported' || !assets.length) {
      throw new HttpError(400, t().ollamaUnsupportedPlatform(`${this.platform}/${this.arch}`));
    }

    const myRun = ++this.runId;
    const ac = new AbortController();
    this.activeAbort = ac;
    this.setOp(myRun, {
      op: 'installing',
      progress: 2,
      message: t().ollamaDownloading(OLLAMA_RELEASE_TAG),
    });

    void this.runInstall(myRun, assets, ac.signal)
      .catch((err: unknown) => {
        this.setOp(myRun, {
          op: 'idle',
          error: (err as Error).message.slice(0, 400),
        });
      })
      .finally(() => {
        if (this.activeAbort === ac) this.activeAbort = undefined;
      });

    return this.status(settings);
  }

  private async runInstall(myRun: number, assets: readonly OllamaReleaseAsset[], signal: AbortSignal): Promise<void> {
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
    const root = this.rootDir();
    const targetDir = join(this.runtimeRoot(), OLLAMA_RELEASE_TAG);
    const tempDir = join(root, `.install-${myRun}-${Date.now()}`);
    const stagedDir = join(tempDir, 'staged');
    mkdirSync(tempDir, { recursive: true, mode: 0o700 });

    try {
      const grandTotal = assets.reduce((sum, a) => sum + (a.size || 0), 0);
      let completedBefore = 0;
      let allVerified = true;
      const downloaded: { asset: OllamaReleaseAsset; path: string }[] = [];

      for (const asset of assets) {
        if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
        const archivePath = join(tempDir, asset.filename);
        const verified = await this.downloadAndVerifyFn(asset, archivePath, signal, (received, total) => {
          if (this.runId !== myRun || signal.aborted) return;
          const combinedReceived = completedBefore + received;
          const combinedTotal = grandTotal > 0 ? grandTotal : total || asset.size;
          const pct = combinedTotal > 0 ? Math.min(78, Math.max(4, Math.round(4 + (combinedReceived / combinedTotal) * 74))) : 40;
          this.setOp(myRun, {
            op: 'installing',
            progress: pct,
            message: `${t().ollamaDownloading(OLLAMA_RELEASE_TAG)} (${formatMemoryBytes(combinedReceived)} / ${formatMemoryBytes(combinedTotal)})`,
          });
        });
        if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
        if (!verified) {
          allVerified = false;
          throw new Error(t().ollamaChecksumMismatch);
        }
        completedBefore += asset.size || 0;
        downloaded.push({ asset, path: archivePath });
      }

      this.setOp(myRun, { op: 'installing', progress: 82, message: t().ollamaExtracting });
      for (const { asset, path } of downloaded) {
        if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
        await this.extractArchiveFn(path, asset.archive, stagedDir, signal);
      }
      if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

      const targetName = this.platform === 'win32' ? 'ollama.exe' : 'ollama';
      const stagedBin = findBinaryRecursive(stagedDir, targetName);
      if (!stagedBin) throw new Error(t().ollamaBinaryMissing);
      if (this.platform !== 'win32') chmodSync(stagedBin, 0o755);

      const probedVersion = await this.probeBinaryFn(stagedBin);
      if (!ollamaMayPublishInstall(allVerified, Boolean(probedVersion), this.runId === myRun && !signal.aborted)) {
        throw new Error(signal.aborted || this.runId !== myRun ? t().ollamaCancelled : t().ollamaProbeFailed);
      }

      mkdirSync(this.runtimeRoot(), { recursive: true, mode: 0o700 });
      await publishPortableDirectory(stagedDir, targetDir, signal);
      if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
      writeFileSync(this.markerFile(), JSON.stringify({ version: OLLAMA_RELEASE_TAG, installedAt: Date.now() }), 'utf8');

      const publishedBin = findBinaryRecursive(targetDir, targetName);
      if (!publishedBin) throw new Error(t().ollamaBinaryMissing);

      this.setOp(myRun, { op: 'installing', progress: 92, message: t().ollamaStarting });
      await this.ensureDaemonRunning(publishedBin, true, signal);
      if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

      this.setOp(myRun, {
        op: 'idle',
        progress: 100,
        message: t().ollamaInstalled(OLLAMA_RELEASE_TAG),
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  /**
   * Removes Harness Relay's managed Ollama runtime and models (`<dataDir>/ollama`).
   * Never deletes a system-installed Ollama, refuses while busy, and removes the managed endpoint.
   */
  async uninstall(settings: SettingsStore, onBackendsChanged: () => void): Promise<OllamaStatusView> {
    const root = this.rootDir();
    const managedInstalled = Boolean(this.managedBinary() || existsSync(this.markerFile()));
    const inside = isStrictlyInsideDir(this.dataDir, root);
    const gate = ollamaUninstallGate(this.opState.op, managedInstalled, inside);
    if (gate === 'refused-busy') throw new HttpError(409, t().ollamaBusy);
    if (gate === 'refused-system') throw new HttpError(400, t().ollamaUninstallNotManaged);
    if (gate === 'refused-outside-data') throw new HttpError(400, t().ollamaUninstallUnsafePath);

    this.restoreAbort?.abort();
    this.restoreAbort = undefined;
    this.opState = { op: 'uninstalling', message: t().ollamaRemoving };
    try {
      if (this.daemon?.managed) {
        const prev = this.daemon;
        this.daemon = undefined;
        prev.stop();
        await Promise.race([prev.exited, new Promise((r) => setTimeout(r, 2000))]);
      }
      if (existsSync(root) && isStrictlyInsideDir(this.dataDir, root)) {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      }
      this.warmupLatencies.clear();

      // Remove the managed local endpoint if it exists and points to loopback.
      const endpointId = this.endpointIdFor(settings);
      const ep = settings.backends.view().endpoints.find((e) => e.id === endpointId);
      if (ep && isLoopbackEndpointUrl(ep.baseUrl)) {
        settings.backends.deleteEndpoint(endpointId);
        onBackendsChanged();
      }
      this.opState = { op: 'idle', message: t().ollamaRemoved };
    } catch (err) {
      this.opState = { op: 'idle', error: (err as Error).message.slice(0, 400) };
      throw err;
    }

    return this.status(settings);
  }

  /**
   * Starts preparing ONE local Ollama model (memory check → pull if needed → post-pull memory check
   * → warm-up → connect). Enforces the single-flight lock synchronously before any async step.
   */
  async prepareModel(rawModel: string, settings: SettingsStore, onBackendsChanged: () => void): Promise<OllamaStatusView> {
    const model = rawModel.trim();
    const nameValid = validOllamaModelName(model);

    // 1. Synchronous single-flight check before any async probe so concurrent requests cannot race.
    if (this.opState.op !== 'idle') {
      throw new HttpError(409, t().ollamaBusy);
    }

    // Acquire lock immediately while validating runtime & memory pre-flight; release cleanly on early refusal or error.
    const myRun = ++this.runId;
    const ac = new AbortController();
    this.activeAbort = ac;
    this.setOp(myRun, {
      op: 'preparing',
      stage: 'checking-memory',
      model,
      progress: 5,
      message: t().ollamaCheckingMemory(model),
    });

    const releaseEarly = (err: unknown): never => {
      if (this.runId === myRun) {
        this.opState = { op: 'idle' };
      }
      if (this.activeAbort === ac) this.activeAbort = undefined;
      throw err;
    };

    let rt: Awaited<ReturnType<OllamaManager['detectRuntime']>>;
    try {
      const [detected, rawMem] = await Promise.all([this.detectRuntime(), this.probeHostMemoryFn()]);
      if (this.runId !== myRun || ac.signal.aborted) {
        if (this.activeAbort === ac) this.activeAbort = undefined;
        return this.status(settings);
      }
      rt = detected;
      const runtimeReady = rt.source !== 'none';
      const endpointId = this.endpointIdFor(settings);
      const existingEndpoint = settings.backends.view().endpoints.find((e) => e.id === endpointId);
      const existingModels = existingEndpoint?.models ?? [];
      const alreadyConnected = existingModels.some((m) => sameOllamaModel(m, model));
      const atModelLimit = !alreadyConnected && existingModels.length >= BACKEND_LIMITS.maxModels;

      const [evictable, tags] = await Promise.all([
        this.fetchEvictableBytes(rt.running ? rt.url : undefined, model, ac.signal),
        rt.running && rt.url ? this.fetchLocalTags(rt.url, ac.signal) : Promise.resolve([]),
      ]);
      if (this.runId !== myRun || ac.signal.aborted) {
        if (this.activeAbort === ac) this.activeAbort = undefined;
        return this.status(settings);
      }
      const memory = this.buildMemoryInfo(rawMem, evictable);
      const localTag = tags.find((tag) => sameOllamaModel(tag.name, model));
      const preflightRequired = localTag ? estimateRuntimeMemoryBytes(localTag.size) : estimateMemoryFromModelName(model);
      const preflightFit = evaluateMemoryFit(preflightRequired, memory.effectiveBudgetBytes);

      const gate = ollamaPrepareGate({
        op: 'idle', // lock already verified & held by `myRun`
        runtimeReady,
        modelNameValid: nameValid,
        atModelLimit,
        memorySufficient: preflightFit !== 'insufficient',
      });

      if (gate === 'refused-no-runtime') releaseEarly(new HttpError(400, t().ollamaNotInstalled));
      if (gate === 'refused-invalid-model') releaseEarly(new HttpError(400, t().ollamaInvalidModel(model)));
      if (gate === 'refused-model-limit') releaseEarly(new HttpError(400, t().ollamaModelLimit(BACKEND_LIMITS.maxModels)));
      if (gate === 'refused-insufficient-memory') {
        releaseEarly(
          new HttpError(
            400,
            t().ollamaInsufficientMemory(formatMemoryBytes(preflightRequired ?? 0), formatMemoryBytes(memory.effectiveBudgetBytes)),
          ),
        );
      }
    } catch (err) {
      releaseEarly(err);
    }

    if (this.runId !== myRun || ac.signal.aborted) {
      if (this.activeAbort === ac) this.activeAbort = undefined;
      return this.status(settings);
    }

    // Launch background preparation (pull -> post-pull memory check -> warm-up -> commit).
    void this.runPrepare(myRun, model, rt!, settings, onBackendsChanged, ac.signal)
      .catch((err: unknown) => {
        this.setOp(myRun, {
          op: 'idle',
          model,
          error: (err as Error).message.slice(0, 400),
        });
      })
      .finally(() => {
        if (this.activeAbort === ac) this.activeAbort = undefined;
      });

    return this.status(settings);
  }

  private async runPrepare(
    myRun: number,
    model: string,
    rt: Awaited<ReturnType<OllamaManager['detectRuntime']>>,
    settings: SettingsStore,
    onBackendsChanged: () => void,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

    // 1. Ensure Ollama daemon is running.
    let baseUrl = rt.running ? rt.url : undefined;
    if (!baseUrl) {
      if (!rt.bin) throw new Error(t().ollamaNotInstalled);
      this.setOp(myRun, {
        op: 'preparing',
        stage: 'checking-memory',
        model,
        progress: 10,
        message: t().ollamaStarting,
      });
      const started = await this.ensureDaemonRunning(rt.bin, rt.source === 'managed', signal);
      baseUrl = started.url;
    }
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

    // 2. Refresh memory budget & local tags on the running daemon.
    const [rawMem, evictable, tagsBefore] = await Promise.all([
      this.probeHostMemoryFn(),
      this.fetchEvictableBytes(baseUrl, model, signal),
      this.fetchLocalTags(baseUrl, signal),
    ]);
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
    const memory = this.buildMemoryInfo(rawMem, evictable);
    let localTag = tagsBefore.find((tag) => sameOllamaModel(tag.name, model));

    // 3. Pull model if not yet downloaded (with mid-pull live memory guard).
    if (!localTag) {
      this.setOp(myRun, {
        op: 'preparing',
        stage: 'pulling',
        model,
        progress: 15,
        message: t().ollamaPulling(model),
      });
      let lastPct = 15;
      await streamOllamaPull(
        baseUrl,
        model,
        memory.effectiveBudgetBytes,
        signal,
        (ratio, detail) => {
          if (this.runId !== myRun || signal.aborted) return;
          const pct = ratio !== undefined ? Math.min(78, Math.max(15, Math.round(15 + ratio * 63))) : lastPct;
          lastPct = pct;
          this.setOp(myRun, {
            op: 'preparing',
            stage: 'pulling',
            model,
            progress: pct,
            message: `${t().ollamaPulling(model)} ${detail}`,
          });
        },
        this.customFetch,
      );
      if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);
    }

    // 4. Post-pull verification & definitive exact-size memory check BEFORE warm-up.
    this.setOp(myRun, {
      op: 'preparing',
      stage: 'verifying',
      model,
      progress: 82,
      message: t().ollamaVerifyingMemory(model),
    });
    const [tagsAfter, freshRawMem, freshEvictable] = await Promise.all([
      this.fetchLocalTags(baseUrl, signal),
      this.probeHostMemoryFn(),
      this.fetchEvictableBytes(baseUrl, model, signal),
    ]);
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

    localTag = tagsAfter.find((tag) => sameOllamaModel(tag.name, model));
    const presentLocally = Boolean(localTag);
    const freshMemory = this.buildMemoryInfo(freshRawMem, freshEvictable);
    const exactRequired = localTag ? estimateRuntimeMemoryBytes(localTag.size) : 0;
    const postPullMemoryOk =
      presentLocally && (exactRequired <= 0 || evaluateMemoryFit(exactRequired, freshMemory.effectiveBudgetBytes) !== 'insufficient');

    if (!presentLocally) {
      throw new Error(t().ollamaModelNotFoundAfterPull(model));
    }
    if (!ollamaMayWarmup(presentLocally, postPullMemoryOk, this.runId === myRun && !signal.aborted)) {
      if (signal.aborted || this.runId !== myRun) throw new Error(t().ollamaCancelled);
      throw new Error(t().ollamaInsufficientMemory(formatMemoryBytes(exactRequired), formatMemoryBytes(freshMemory.effectiveBudgetBytes)));
    }

    // 5. Run warm-up inference so weights load into memory and readiness is confirmed.
    this.setOp(myRun, {
      op: 'preparing',
      stage: 'warming-up',
      model,
      progress: 90,
      message: t().ollamaWarmingUp(model),
    });
    const warmupMs = await this.warmUpModel(baseUrl, model, signal);
    const warmupSucceeded = warmupMs !== undefined;
    if (!ollamaMayCommitConnect(presentLocally, postPullMemoryOk, warmupSucceeded, this.runId === myRun && !signal.aborted)) {
      throw new Error(signal.aborted || this.runId !== myRun ? t().ollamaCancelled : t().ollamaWarmupFailed(model, 'no response'));
    }

    // 6. Best-effort context window discovery from `/api/show`.
    const reportedCtx = await this.fetchShowContext(baseUrl, model, signal);
    if (this.runId !== myRun || signal.aborted) throw new Error(t().ollamaCancelled);

    // 7. Commit to ModelBackendStore, preserving all previously connected Ollama models!
    const endpointId = this.endpointIdFor(settings);
    const existing = settings.backends.view().endpoints.find((e) => e.id === endpointId);
    const nextModels = mergeConnectedOllamaModels(existing?.models ?? [], model);
    const canonical = nextModels.find((m) => sameOllamaModel(m, model)) ?? model;
    const reportedLimits: Record<string, TokenLimits> = {};
    if (existing?.limits) {
      for (const m of nextModels) {
        const rep = Object.hasOwn(existing.limits, m) ? existing.limits[m]?.reported : undefined;
        if (rep?.context || rep?.output) reportedLimits[m] = { ...rep };
      }
    }
    if (reportedCtx) reportedLimits[canonical] = { context: reportedCtx };

    settings.backends.putEndpoint(
      endpointId,
      {
        name: existing?.name || 'Ollama',
        baseUrl: `${baseUrl}/v1`,
        models: nextModels,
      },
      Object.keys(reportedLimits).length ? reportedLimits : undefined,
    );
    onBackendsChanged();
    this.setWarmupLatency(canonical, warmupMs);

    this.setOp(myRun, {
      op: 'idle',
      model: canonical,
      progress: 100,
      warmupMs,
      message: t().ollamaConnected(canonical, warmupMs),
    });
  }

  private async warmUpModel(baseUrl: string, model: string, signal: AbortSignal): Promise<number> {
    const start = Date.now();
    const timeout = AbortSignal.timeout(this.warmupTimeoutMs);
    let res: Response;
    try {
      res = await this.fetchFn(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: 'hi',
          stream: false,
          options: { num_predict: 1 },
          keep_alive: '5m',
        }),
        signal: AbortSignal.any([signal, timeout]),
      });
    } catch (err) {
      if (signal.aborted) throw new Error(t().ollamaCancelled);
      throw new Error(t().ollamaWarmupFailed(model, (err as Error).message));
    }
    const raw = await res.text().catch(() => '');
    let parsed: { error?: unknown; done?: unknown } | undefined;
    try {
      parsed = JSON.parse(raw) as { error?: unknown; done?: unknown };
    } catch {
      /* handled below */
    }
    if (!res.ok) {
      const detail = typeof parsed?.error === 'string' ? parsed.error : `HTTP ${res.status}`;
      throw new Error(t().ollamaWarmupFailed(model, detail));
    }
    if (typeof parsed?.error === 'string' && parsed.error) {
      throw new Error(t().ollamaWarmupFailed(model, parsed.error));
    }
    if (!parsed || parsed.done !== true) {
      throw new Error(t().ollamaWarmupFailed(model, 'unexpected response'));
    }
    return Math.max(1, Date.now() - start);
  }

  /** Disconnects a single connected Ollama model while keeping any other connected Ollama models. */
  async disconnectModel(rawModel: string, settings: SettingsStore, onBackendsChanged: () => void): Promise<OllamaStatusView> {
    const model = rawModel.trim();
    if (!validOllamaModelName(model)) throw new HttpError(400, t().ollamaInvalidModel(model));
    if (!ollamaDisconnectAllowed(this.opState.op, this.opState.model, model)) {
      throw new HttpError(409, t().ollamaBusy);
    }

    const endpointId = this.endpointIdFor(settings);
    const existing = settings.backends.view().endpoints.find((e) => e.id === endpointId);
    if (!existing || !existing.models.some((m) => sameOllamaModel(m, model))) {
      throw new HttpError(404, t().ollamaModelNotConnected(model));
    }

    const remaining = removeConnectedOllamaModel(existing.models, model);
    if (remaining.length === 0) {
      settings.backends.deleteEndpoint(endpointId);
    } else {
      settings.backends.putEndpoint(endpointId, {
        name: existing.name,
        baseUrl: existing.baseUrl,
        models: remaining,
      });
    }
    this.clearWarmupLatency(model);
    onBackendsChanged();
    return this.status(settings);
  }

  /** Cancels any in-flight install or model preparation and releases the single-flight lock. */
  async cancel(settings: SettingsStore): Promise<OllamaStatusView> {
    if (this.opState.op === 'installing' || this.opState.op === 'preparing') {
      this.runId++;
      this.activeAbort?.abort();
      this.activeAbort = undefined;
      this.opState = { op: 'idle', message: t().ollamaCancelled };
    }
    return this.status(settings);
  }

  /**
   * On server startup, reconnects or restarts the local `ollama serve` daemon using ONLY the binary
   * already on disk (never downloads anything over the network), updating the saved loopback `ollama`
   * endpoint URL if the port changed while preserving reported context limits.
   */
  async restore(settings: SettingsStore, onBackendsChanged: () => void): Promise<boolean> {
    const endpointId = this.endpointIdFor(settings);
    const ep = settings.backends.view().endpoints.find((e) => e.id === endpointId);
    if (!ep || !ep.models.length || !isLoopbackEndpointUrl(ep.baseUrl)) return false;

    const ac = new AbortController();
    this.restoreAbort = ac;

    const applyRestoredUrl = (nextBase: string) => {
      if (ac.signal.aborted || this.opState.op !== 'idle') return;
      const latest = settings.backends.view().endpoints.find((e) => e.id === endpointId);
      if (!latest || !latest.models.length || !isLoopbackEndpointUrl(latest.baseUrl)) return;
      const nextUrl = `${nextBase}/v1`;
      if (nextUrl === latest.baseUrl) return;
      const reportedLimits: Record<string, TokenLimits> = {};
      if (latest.limits) {
        for (const m of latest.models) {
          const rep = Object.hasOwn(latest.limits, m) ? latest.limits[m]?.reported : undefined;
          if (rep?.context || rep?.output) reportedLimits[m] = { ...rep };
        }
      }
      settings.backends.putEndpoint(
        endpointId,
        {
          name: latest.name,
          baseUrl: nextUrl,
          models: latest.models,
        },
        Object.keys(reportedLimits).length ? reportedLimits : undefined,
      );
      onBackendsChanged();
    };

    try {
      // 1. Check if the saved loopback URL is already serving Ollama (system Ollama or surviving daemon).
      const savedBase = ep.baseUrl.replace(/\/v1\/?$/, '');
      if (await this.probeVersionAt(savedBase, ac.signal)) return true;

      // 2. If a managed binary exists on disk, start it.
      const managedBin = this.managedBinary();
      if (managedBin) {
        const started = await this.ensureDaemonRunning(managedBin, true, ac.signal);
        applyRestoredUrl(started.url);
        return true;
      }

      // 3. Otherwise, check default system Ollama loopback URL or restart system Ollama binary.
      const sysUrl = loopbackOllamaUrl(this.env.OLLAMA_HOST) ?? DEFAULT_SYSTEM_OLLAMA_URL;
      if (sysUrl !== savedBase && (await this.probeVersionAt(sysUrl, ac.signal))) {
        applyRestoredUrl(sysUrl);
        return true;
      }
      const sysBin = this.findSystemBinFn();
      if (!sysBin) return false;
      const started = await this.ensureDaemonRunning(sysBin, false, ac.signal);
      applyRestoredUrl(started.url);
      return true;
    } catch (err) {
      if (!ac.signal.aborted) console.warn('[ollama] auto-restore failed:', (err as Error).message);
      return false;
    } finally {
      if (this.restoreAbort === ac) this.restoreAbort = undefined;
    }
  }

  /** Stops any in-flight operation and managed `ollama serve` daemon on server shutdown. */
  stop(): void {
    this.runId++;
    this.activeAbort?.abort();
    this.activeAbort = undefined;
    this.restoreAbort?.abort();
    this.restoreAbort = undefined;
    if (this.daemon) {
      this.daemon.stop();
      this.daemon = undefined;
    }
    this.opState = { op: 'idle' };
  }
}

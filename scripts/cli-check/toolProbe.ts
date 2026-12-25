/**
 * Layer 2 real-binary contract probes for non-agent external tools (`cua`, `ollama`, `whisper`,
 * `sherpa`, `ollaya`, `gh`, `pwsh`) — requiring no GPU, no VM, and no sign-in, runnable on Linux
 * and macOS CI or locally.
 *
 * Each tool probe verifies:
 *   1. Version output format matches Harness Relay's parser (where applicable).
 *   2. Required CLI flags and subcommands used by Harness Relay still appear in `--help`.
 *   3. Lightweight live runtime contracts where cheap and hermetic:
 *      - `ollama`: boots `ollama serve` on a loopback ephemeral port in a scratch `OLLAMA_MODELS`
 *        dir and checks `/api/version`, `/api/tags`, `/api/ps`, and `/v1/models` JSON shapes.
 *      - `pwsh`: executes `-NoProfile -NonInteractive -Command "$PSVersionTable.PSVersion.ToString()"`.
 *   4. Shape diff (`flags` + `results`) against a recorded baseline (`--against`) or saved fixture
 *      (`test/fixtures/cli-check/tools/<tool>.json`), flagging removed flags or contract breaks.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChildProcess } from 'node:child_process';
import { CUA_VERSION } from '../../src/server/computer/release';
import {
  GITHUB_CLI_VERSION,
  OLLAMA_PINNED_VERSION,
  OLLAYA_PINNED_TAG,
  POWERSHELL_VERSION,
  SHERPA_RELEASE_TAG,
  WHISPER_ENGINE_TAG,
} from '../../src/shared/toolVersions';
import { escapeRegExp } from '../../src/shared/search';
import type { Arch, Os } from './obtain';
import { thisSystem } from './obtain';
import { describeDiff, diffShapes, flagsOf, pathsOf, sameShape, type Shape } from './shape';
import { EXTERNAL_TOOLS, type ExternalTool } from './tools';
import type { Fetch } from './versions';

export interface ToolCheck {
  ok: boolean;
  what: string;
}

export interface ToolProbeResult {
  tool: ExternalTool;
  version?: string;
  checks: ToolCheck[];
  shape: Shape;
  facts: string[];
}

export interface ToolContract {
  label: string;
  /** Default command name on PATH when `--bin` is omitted. */
  defaultBin: string;
  /** Version args (omit if the binary has no `--version` flag, e.g. `whisper-server` / `sherpa`). */
  versionArgs?: string[];
  /** Extracts a version string from `--version` stdout/stderr. */
  parseVersion?: (output: string) => string | undefined;
  /** Help invocations whose combined output supplies flags and subcommands. */
  helpArgs: string[][];
  /** CLI flags Harness Relay passes that must appear in the combined `--help` text. */
  requiredFlags: string[];
  /** Subcommand tokens Harness Relay invokes that must appear in `--help` text. */
  requiredSubcommands: string[];
}

export const TOOL_CONTRACTS: Record<ExternalTool, ToolContract> = {
  cua: {
    label: 'Cua',
    defaultBin: 'cua',
    versionArgs: ['--version'],
    parseVersion: (out) => /^cua (\d+\.\d+\.\d+)/m.exec(out)?.[1],
    helpArgs: [['--help'], ['sb', '--help'], ['mcp', '--help']],
    requiredFlags: ['--version'],
    requiredSubcommands: ['sb', 'mcp'],
  },
  ollama: {
    label: 'Ollama',
    defaultBin: 'ollama',
    versionArgs: ['--version'],
    parseVersion: (out) => /(?:client\s+version\s+is\s+|ollama\s+version\s+is\s+|v?)(\d+\.\d+\.\d+)/i.exec(out)?.[1],
    helpArgs: [['--help'], ['serve', '--help'], ['pull', '--help']],
    requiredFlags: ['--version'],
    requiredSubcommands: ['serve', 'pull'],
  },
  whisper: {
    label: 'whisper.cpp (whisper-server)',
    defaultBin: 'whisper-server',
    helpArgs: [['--help']],
    requiredFlags: ['--model', '--host', '--port', '--request-path', '--public', '--threads', '--no-timestamps', '--suppress-nst'],
    requiredSubcommands: [],
  },
  sherpa: {
    label: 'sherpa-onnx (speaker diarization & local TTS)',
    defaultBin: 'sherpa-onnx-offline-speaker-diarization',
    helpArgs: [['--help']],
    requiredFlags: [
      '--print-args',
      '--clustering.cluster-threshold',
      '--segmentation.num-threads',
      '--embedding.num-threads',
      '--segmentation.pyannote-model',
      '--embedding.model',
    ],
    requiredSubcommands: [],
  },
  ollaya: {
    label: 'ollaya',
    defaultBin: 'ollaya',
    versionArgs: ['--version'],
    parseVersion: (out) => /(\d+\.\d+\.\d+)/.exec(out)?.[1],
    helpArgs: [['--help'], ['serve', '--help']],
    requiredFlags: ['--version'],
    requiredSubcommands: ['serve'],
  },
  gh: {
    label: 'GitHub CLI (gh)',
    defaultBin: 'gh',
    versionArgs: ['--version'],
    parseVersion: (out) => /gh version (\d+\.\d+\.\d+)/.exec(out)?.[1],
    helpArgs: [['--help'], ['gist', '--help'], ['api', '--help'], ['auth', '--help']],
    requiredFlags: ['--version'],
    requiredSubcommands: ['auth', 'api', 'gist'],
  },
  pwsh: {
    label: 'PowerShell (pwsh)',
    defaultBin: 'pwsh',
    versionArgs: ['--version'],
    parseVersion: (out) => /PowerShell (\d+\.\d+\.\d+)/i.exec(out)?.[1] ?? /(\d+\.\d+\.\d+)/.exec(out)?.[1],
    helpArgs: [['--help']],
    requiredFlags: ['-NoProfile', '-NonInteractive', '-Command'],
    requiredSubcommands: [],
  },
};

/** Required flags for the sibling `sherpa-onnx-offline-tts` binary used by local neural voice output (`src/server/tts.ts`). */
export const SHERPA_TTS_REQUIRED_FLAGS = [
  '--kokoro-model',
  '--kokoro-voices',
  '--kokoro-tokens',
  '--kokoro-data-dir',
  '--kokoro-dict-dir',
  '--kokoro-lexicon',
  '--tts-rule-fsts',
  '--kokoro-length-scale',
  '--num-threads',
  '--sid',
  '--output-filename',
] as const;

/** Pure contract verifier for `sherpa-onnx-offline-tts --help` (sibling binary in the TTS-enabled `sherpa-onnx` archive). */
export function evaluateSherpaTtsContract(helpText: string): {
  checks: ToolCheck[];
  results: Record<string, string[]>;
  flags: string[];
} {
  const flags = toolFlagsOf(helpText, 'sherpa');
  const flagSet = new Set(flags);
  const hasFlag = (flag: string) => flagSet.has(flag) || helpText.includes(flag);
  const checks: ToolCheck[] = [
    {
      ok: helpText.trim().length > 0,
      what:
        helpText.trim().length > 0
          ? `sherpa-onnx-offline-tts --help produced output (${flags.length} flags)`
          : 'sherpa-onnx-offline-tts --help produced no output',
    },
  ];
  for (const flag of SHERPA_TTS_REQUIRED_FLAGS) {
    const found = hasFlag(flag);
    checks.push({
      ok: found,
      what: found ? `TTS required flag ${flag} present` : `TTS required flag ${flag} missing from sherpa-onnx-offline-tts --help`,
    });
  }
  return {
    checks,
    results: {
      'tts:sherpa-onnx-offline-tts': SHERPA_TTS_REQUIRED_FLAGS.map((f) => `flag:${f}=${hasFlag(f) ? 'ok' : 'missing'}`).sort(),
    },
    flags,
  };
}

/** Pinned version string for any `ExternalTool`. */
export function checkedToolVersion(tool: ExternalTool): string {
  switch (tool) {
    case 'cua':
      return CUA_VERSION;
    case 'ollama':
      return OLLAMA_PINNED_VERSION;
    case 'whisper':
      return WHISPER_ENGINE_TAG;
    case 'sherpa':
      return SHERPA_RELEASE_TAG;
    case 'ollaya':
      return OLLAYA_PINNED_TAG;
    case 'gh':
      return GITHUB_CLI_VERSION;
    case 'pwsh':
      return POWERSHELL_VERSION;
  }
}

/**
 * Extracts flags (`--foo`, `--foo.bar`) from help output, extending `flagsOf` with dotted flags (sherpa-onnx)
 * and, for PowerShell (`pwsh`), single-dash named flags (`-NoProfile`, `-NonInteractive`, `-Command`, …).
 */
export function toolFlagsOf(helpText: string, tool?: ExternalTool): string[] {
  const base = new Set(flagsOf(helpText));
  const re = /(?:^|[\s,([])(--[a-z][a-z0-9._-]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(helpText))) {
    const f = m[1]!.replace(/[.,]+$/, '');
    if (f.length > 2) base.add(f);
  }
  if (tool === 'pwsh') {
    const psRe = /(?:^|[\s|([])(-[A-Z][A-Za-z0-9]+)/g;
    while ((m = psRe.exec(helpText))) base.add(m[1]!);
  }
  return [...base].sort();
}

/** Pure contract verifier: evaluates `--version` + `--help` text and builds a comparable `Shape`. */
export function evaluateToolContract(
  tool: ExternalTool,
  versionOutput: string | undefined,
  helpText: string,
  extra?: { checks?: ToolCheck[]; results?: Record<string, string[]>; flags?: string[] },
): ToolProbeResult {
  const contract = TOOL_CONTRACTS[tool];
  const checks: ToolCheck[] = [];
  const facts: string[] = [];
  let version: string | undefined;

  if (contract.versionArgs && contract.parseVersion) {
    version = versionOutput ? contract.parseVersion(versionOutput) : undefined;
    checks.push({
      ok: Boolean(version),
      what: version
        ? `version parsed as ${version}`
        : `version output did not match parser (${(versionOutput ?? 'empty').trim().slice(0, 120)})`,
    });
    facts.push(`version: ${version ?? '?'}`);
  }

  const baseFlags = toolFlagsOf(helpText, tool);
  const flagSet = new Set(baseFlags);
  const helpLower = helpText.toLowerCase();

  checks.push({
    ok: helpText.trim().length > 0,
    what: helpText.trim().length > 0 ? `--help produced output (${baseFlags.length} flags)` : '--help produced no output',
  });
  facts.push(`flags: ${baseFlags.length}`);

  const hasFlag = (flag: string) =>
    flagSet.has(flag) || helpText.includes(flag) || (tool === 'pwsh' && helpLower.includes(flag.toLowerCase()));

  for (const flag of contract.requiredFlags) {
    const found = hasFlag(flag);
    checks.push({
      ok: found,
      what: found ? `required flag ${flag} present` : `required flag ${flag} missing from --help`,
    });
  }

  for (const sub of contract.requiredSubcommands) {
    const re = new RegExp(`(?:^|\\s)${escapeRegExp(sub)}(?:\\s|:|$)`, 'm');
    const found = re.test(helpLower);
    checks.push({
      ok: found,
      what: found ? `required subcommand '${sub}' present` : `required subcommand '${sub}' missing from --help`,
    });
  }

  if (extra?.checks) checks.push(...extra.checks);

  const flags = extra?.flags?.length ? [...new Set([...baseFlags, ...extra.flags])].sort() : baseFlags;

  const results: Record<string, string[]> = {
    contract: [
      `fact:version=${version ? 'read' : contract.versionArgs ? 'missing' : 'n/a'}`,
      ...contract.requiredFlags.map((f) => `flag:${f}=${hasFlag(f) ? 'ok' : 'missing'}`),
      ...contract.requiredSubcommands.map(
        (s) => `sub:${s}=${new RegExp(`(?:^|\\s)${escapeRegExp(s)}(?:\\s|:|$)`, 'm').test(helpLower) ? 'ok' : 'missing'}`,
      ),
    ].sort(),
    ...(extra?.results ?? {}),
  };

  return {
    tool,
    ...(version ? { version } : {}),
    checks,
    shape: { kinds: {}, flags, results },
    facts,
  };
}

/**
 * Probes a running Ollama HTTP server on `baseUrl` (zero models needed): verifies `/api/version`,
 * `/api/tags`, `/api/ps`, and OpenAI-compatible `/v1/models` response contracts and returns shapes.
 */
export async function probeOllamaServer(
  baseUrl: string,
  fetchImpl: Fetch = fetch,
): Promise<{ checks: ToolCheck[]; results: Record<string, string[]>; serverVersion?: string }> {
  const checks: ToolCheck[] = [];
  const results: Record<string, string[]> = {};
  let serverVersion: string | undefined;

  const getJson = async (path: string): Promise<{ status: number; json?: unknown; error?: string }> => {
    try {
      const res = await fetchImpl(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      if (!res.ok) return { status: res.status, error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
      return { status: res.status, json: JSON.parse(text) };
    } catch (err) {
      return { status: 0, error: (err as Error).message };
    }
  };

  // 1. GET /api/version -> { version: string }
  const ver = await getJson('/api/version');
  const verObj = ver.json && typeof ver.json === 'object' ? (ver.json as Record<string, unknown>) : undefined;
  serverVersion = typeof verObj?.version === 'string' && verObj.version ? verObj.version : undefined;
  checks.push({
    ok: Boolean(serverVersion),
    what: serverVersion ? `GET /api/version returned ${serverVersion}` : `GET /api/version failed (${ver.error ?? 'missing version'})`,
  });
  results['http:/api/version'] = [...pathsOf(ver.json ?? {})].sort();

  // 2. GET /api/tags -> { models: array }
  const tags = await getJson('/api/tags');
  const tagsOk = Boolean(tags.json && typeof tags.json === 'object' && Array.isArray((tags.json as Record<string, unknown>).models));
  checks.push({
    ok: tagsOk,
    what: tagsOk ? 'GET /api/tags returned { models: [] }' : `GET /api/tags contract failed (${tags.error ?? 'missing models array'})`,
  });
  results['http:/api/tags'] = [...pathsOf(tags.json ?? {})].sort();

  // 3. GET /api/ps -> { models: array }
  const ps = await getJson('/api/ps');
  const psOk = Boolean(ps.json && typeof ps.json === 'object' && Array.isArray((ps.json as Record<string, unknown>).models));
  checks.push({
    ok: psOk,
    what: psOk ? 'GET /api/ps returned { models: [] }' : `GET /api/ps contract failed (${ps.error ?? 'missing models array'})`,
  });
  results['http:/api/ps'] = [...pathsOf(ps.json ?? {})].sort();

  // 4. GET /v1/models -> { object: 'list', data: array }
  const v1 = await getJson('/v1/models');
  const v1Obj = v1.json && typeof v1.json === 'object' ? (v1.json as Record<string, unknown>) : undefined;
  const v1Ok = Boolean(v1Obj && Array.isArray(v1Obj.data));
  checks.push({
    ok: v1Ok,
    what: v1Ok ? 'GET /v1/models returned OpenAI model list' : `GET /v1/models contract failed (${v1.error ?? 'missing data array'})`,
  });
  results['http:/v1/models'] = [...pathsOf(v1.json ?? {})].sort();

  return { checks, results, ...(serverVersion ? { serverVersion } : {}) };
}

async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function cleanToolEnv(scratchDir: string): NodeJS.ProcessEnv {
  const home = join(scratchDir, 'home');
  const xdg = join(scratchDir, 'xdg');
  mkdirSync(home, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    XDG_CONFIG_HOME: join(xdg, 'config'),
    XDG_DATA_HOME: join(xdg, 'data'),
    XDG_CACHE_HOME: join(xdg, 'cache'),
    TMPDIR: scratchDir,
    LANG: 'en_US.UTF-8',
  };
}

/** Runs the full Layer 2 real-binary probe for an `ExternalTool`. */
export async function probeExternalTool(tool: ExternalTool, bin: string, scratchDir?: string): Promise<ToolProbeResult> {
  const { capture, runProcess } = await import('../../src/server/process');
  const ownScratch = !scratchDir;
  const dir = scratchDir ?? mkdtempSync(join(tmpdir(), `relay-tool-probe-${tool}-`));
  let env = cleanToolEnv(dir);
  if (tool === 'sherpa' && bin.includes('/')) {
    const libDir = join(dirname(bin), '..', 'lib');
    if (existsSync(libDir)) {
      const libKey = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
      env = { ...env, [libKey]: libDir };
    }
  }
  const contract = TOOL_CONTRACTS[tool];
  try {
    let versionOut: string | undefined;
    if (contract.versionArgs) {
      const r = await capture(bin, contract.versionArgs, env, { timeoutMs: 20_000 });
      versionOut = `${r.stdout}\n${r.stderr}`;
    }
    const helpParts: string[] = [];
    for (const args of contract.helpArgs) {
      const r = await capture(bin, args, env, { timeoutMs: 20_000 });
      helpParts.push(r.stdout, r.stderr);
    }
    const helpText = helpParts.join('\n');

    const extraChecks: ToolCheck[] = [];
    const extraResults: Record<string, string[]> = {};
    const extraFlags: string[] = [];

    if (tool === 'ollama') {
      const port = await freeLoopbackPort();
      const host = `127.0.0.1:${port}`;
      const modelsDir = join(dir, 'ollama-models');
      mkdirSync(modelsDir, { recursive: true });
      const stop = new AbortController();
      let child: ChildProcess | undefined;
      const serveDone = runProcess({
        bin,
        args: ['serve'],
        cwd: dir,
        env: { ...env, OLLAMA_HOST: host, OLLAMA_MODELS: modelsDir, OLLAMA_NOPRUNE: '1' },
        signal: stop.signal,
        timeoutMs: 60_000,
        onSpawn: (c) => (child = c),
      }).catch(() => undefined);
      try {
        const baseUrl = `http://${host}`;
        const deadline = Date.now() + 25_000;
        let ready = false;
        while (Date.now() < deadline) {
          try {
            const r = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(1500) });
            if (r.ok) {
              ready = true;
              break;
            }
          } catch {
            /* starting */
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        if (!ready) {
          extraChecks.push({ ok: false, what: 'ollama serve did not become ready on loopback within 25s' });
        } else {
          const httpProbe = await probeOllamaServer(baseUrl);
          extraChecks.push(...httpProbe.checks);
          Object.assign(extraResults, httpProbe.results);
        }
      } finally {
        stop.abort();
        child?.kill('SIGTERM');
        await serveDone;
      }
    } else if (tool === 'sherpa') {
      const ttsBin = bin.includes('/') ? join(dirname(bin), 'sherpa-onnx-offline-tts') : 'sherpa-onnx-offline-tts';
      if (bin.includes('/') && !existsSync(ttsBin)) {
        extraChecks.push({ ok: false, what: `sibling TTS binary missing: ${ttsBin}` });
        extraResults['tts:sherpa-onnx-offline-tts'] = ['fact:binary=missing'];
      } else {
        const r = await capture(ttsBin, ['--help'], env, { timeoutMs: 20_000 });
        const ttsEval = evaluateSherpaTtsContract(`${r.stdout}\n${r.stderr}`);
        extraChecks.push(...ttsEval.checks);
        Object.assign(extraResults, ttsEval.results);
        extraFlags.push(...ttsEval.flags);
      }
    } else if (tool === 'pwsh') {
      const r = await capture(bin, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], env, {
        timeoutMs: 20_000,
      });
      const ok = r.code === 0 && /^\d+\.\d+\.\d+/.test(r.stdout.trim());
      extraChecks.push({
        ok,
        what: ok
          ? `non-interactive execution succeeded (${r.stdout.trim()})`
          : `non-interactive execution failed (code ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 120)})`,
      });
      extraResults['exec:pwsh'] = [`fact:nonInteractive=${ok ? 'ok' : 'fail'}`];
    }

    return evaluateToolContract(tool, versionOut, helpText, { checks: extraChecks, results: extraResults, flags: extraFlags });
  } finally {
    if (ownScratch) rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Obtaining official tool binaries (for CI & local comparison)

export interface ToolArtifact {
  url: string;
  format: 'tar.gz' | 'tar.bz2' | 'tar.zst' | 'zip';
  /** Relative path or basename of the executable inside the extracted archive. */
  bin: string;
}

/** Where official release archives live for each external tool on Linux/macOS (`x64`/`arm64`). */
export function toolArtifactFor(tool: ExternalTool, version: string, os: Os, arch: Arch): ToolArtifact {
  const bare = version.replace(/^v/, '');
  const vtag = version.startsWith('v') ? version : `v${version}`;
  switch (tool) {
    case 'cua':
      return {
        url: `https://github.com/trycua/cua/releases/download/cua-sdk-v${bare}/cua-cli-${bare}-${os}-${arch}.tar.gz`,
        format: 'tar.gz',
        bin: 'cua',
      };
    case 'ollama':
      if (os === 'darwin') {
        return {
          url: `https://github.com/ollama/ollama/releases/download/${vtag}/ollama-darwin.tgz`,
          format: 'tar.gz',
          bin: 'ollama',
        };
      }
      return {
        url: `https://github.com/ollama/ollama/releases/download/${vtag}/ollama-linux-${arch === 'x64' ? 'amd64' : 'arm64'}.tar.zst`,
        format: 'tar.zst',
        bin: 'ollama',
      };
    case 'whisper':
      if (os === 'darwin' && arch === 'arm64') {
        return {
          url: `https://github.com/Agentic-System-Lab/harness-relay/releases/download/whisper-${version}/whisper-bin-macos-arm64.tar.gz`,
          format: 'tar.gz',
          bin: 'whisper-server',
        };
      }
      if (os === 'linux') {
        return {
          url: `https://github.com/ggml-org/whisper.cpp/releases/download/${version}/whisper-bin-ubuntu-${arch}.tar.gz`,
          format: 'tar.gz',
          bin: 'whisper-server',
        };
      }
      throw new Error(`whisper has no prebuilt archive for ${os}/${arch}`);
    case 'sherpa': {
      // Use the TTS-enabled shared archive so Layer 2 probes both `sherpa-onnx-offline-speaker-diarization`
      // and `sherpa-onnx-offline-tts` from a single download.
      const asset =
        os === 'darwin'
          ? `sherpa-onnx-${vtag}-osx-${arch}-shared.tar.bz2`
          : arch === 'x64'
            ? `sherpa-onnx-${vtag}-linux-x64-shared.tar.bz2`
            : `sherpa-onnx-${vtag}-linux-aarch64-shared-cpu.tar.bz2`;
      return {
        url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/${vtag}/${asset}`,
        format: 'tar.bz2',
        bin: 'sherpa-onnx-offline-speaker-diarization',
      };
    }
    case 'ollaya':
      if (os === 'darwin' && arch === 'arm64') {
        return {
          url: `https://github.com/ollaya-dev/ollaya/releases/download/${vtag}/ollaya-darwin-arm64.tgz`,
          format: 'tar.gz',
          bin: 'ollaya',
        };
      }
      if (os === 'linux') {
        return {
          url: `https://github.com/ollaya-dev/ollaya/releases/download/${vtag}/ollaya-linux-${arch === 'x64' ? 'amd64' : 'arm64'}.tar.zst`,
          format: 'tar.zst',
          bin: 'ollaya',
        };
      }
      throw new Error(`ollaya has no prebuilt archive for ${os}/${arch}`);
    case 'gh': {
      const target = `${os === 'darwin' ? 'macOS' : 'linux'}_${arch === 'x64' ? 'amd64' : 'arm64'}`;
      const ext = os === 'linux' ? 'tar.gz' : 'zip';
      return {
        url: `https://github.com/cli/cli/releases/download/${vtag}/gh_${bare}_${target}.${ext}`,
        format: ext,
        bin: 'gh',
      };
    }
    case 'pwsh': {
      const target = `${os === 'darwin' ? 'osx' : 'linux'}-${arch}`;
      return {
        url: `https://github.com/PowerShell/PowerShell/releases/download/${vtag}/powershell-${bare}-${target}.tar.gz`,
        format: 'tar.gz',
        bin: 'pwsh',
      };
    }
  }
}

function findExecutableRecursive(dir: string, name: string): string | undefined {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isFile() && e.name === name) return full;
    if (e.isDirectory()) {
      const found = findExecutableRecursive(full, name);
      if (found) return found;
    }
  }
  return undefined;
}

/** Downloads and unpacks `tool` at `version` into `dir` (optional SHA-256 verification), returning the binary path. */
export async function obtainTool(
  tool: ExternalTool,
  version: string,
  dir: string,
  sys = thisSystem(),
  fetchImpl: Fetch = fetch,
  expectedSha256?: string,
): Promise<string> {
  const { runProcess } = await import('../../src/server/process');
  const art = toolArtifactFor(tool, version, sys.os, sys.arch);
  mkdirSync(dir, { recursive: true });
  const res = await fetchImpl(art.url, {
    headers: { 'user-agent': 'harness-relay-cli-check' },
    redirect: 'follow',
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!res.ok) throw new Error(`${art.url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (expectedSha256) {
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== expectedSha256.toLowerCase()) throw new Error(`${art.url}: SHA-256 mismatch (expected ${expectedSha256}, got ${got})`);
  }
  const archive = join(dir, `archive.${art.format}`);
  writeFileSync(archive, bytes);
  const out = join(dir, 'x');
  mkdirSync(out, { recursive: true });
  const extractArgs =
    art.format === 'tar.gz'
      ? ['tar', '-xzf', archive, '-C', out]
      : art.format === 'tar.bz2'
        ? ['tar', '-xjf', archive, '-C', out]
        : art.format === 'tar.zst'
          ? ['tar', '--zstd', '-xf', archive, '-C', out]
          : ['unzip', '-q', archive, '-d', out];
  const r = await runProcess({ bin: extractArgs[0]!, args: extractArgs.slice(1), cwd: dir, env: process.env, timeoutMs: 5 * 60_000 });
  if (r.code !== 0) throw new Error(`${extractArgs[0]} failed: ${(r.stderr || r.stdout).trim().slice(-400)}`);
  const found = findExecutableRecursive(out, art.bin);
  if (!found || !existsSync(found) || !statSync(found).isFile()) throw new Error(`${tool} ${version}: no program named ${art.bin}`);
  chmodSync(found, 0o755);
  if (tool === 'sherpa') {
    const ttsSibling = join(dirname(found), 'sherpa-onnx-offline-tts');
    if (existsSync(ttsSibling) && statSync(ttsSibling).isFile()) chmodSync(ttsSibling, 0o755);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Recording, comparing, and reporting tool shapes

export interface RecordedToolProbe {
  tool: ExternalTool;
  version: string;
  shape: Shape;
  failures: number;
}

export const TOOL_SHAPES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'cli-check', 'tools');

export function toolShapeFile(tool: ExternalTool): string {
  return join(TOOL_SHAPES_DIR, `${tool}.json`);
}

export function loadToolShape(tool: ExternalTool): RecordedToolProbe | undefined {
  const f = toolShapeFile(tool);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as RecordedToolProbe) : undefined;
}

export function readRecordedTool(file: string, tool: ExternalTool): RecordedToolProbe {
  const r = JSON.parse(readFileSync(file, 'utf8')) as RecordedToolProbe;
  if (r.tool !== tool) throw new Error(`${file} was recorded for ${r.tool}, not ${tool}`);
  return r;
}

/** Formats a tool probe run, compares its shape against `against` (or saved fixture), and returns exit code (0 clean, 1 findings). */
export function formatToolProbeReport(
  probe: ToolProbeResult,
  opts: { accept?: boolean; against?: RecordedToolProbe; record?: string } = {},
): { exit: number; lines: string[] } {
  const lines: string[] = [];
  const label = TOOL_CONTRACTS[probe.tool].label;
  lines.push(`== 2. ${label}: lightweight real-binary probe`);
  for (const f of probe.facts) lines.push(`  ${f}`);
  let failures = 0;
  for (const c of probe.checks) {
    lines.push(`  ${c.ok ? '✓' : 'FAIL'} ${c.what}`);
    if (!c.ok) failures++;
  }
  if (opts.record) {
    const rec: RecordedToolProbe = {
      tool: probe.tool,
      version: probe.version ?? checkedToolVersion(probe.tool),
      shape: probe.shape,
      failures,
    };
    mkdirSync(dirname(opts.record), { recursive: true });
    writeFileSync(opts.record, JSON.stringify(rec, null, 2) + '\n');
    lines.push(`  recorded into ${opts.record}`);
    return { exit: failures ? 1 : 0, lines };
  }
  const saved = opts.against ?? loadToolShape(probe.tool);
  let changed = false;
  lines.push('  shape:');
  if (!saved) {
    changed = true;
    lines.push(`    probe: none saved yet (--accept on ${checkedToolVersion(probe.tool)} saves it)`);
  } else {
    const d = diffShapes(saved.shape, probe.shape);
    if (!sameShape(d)) changed = true;
    lines.push(`    probe: ${sameShape(d) ? `same as ${saved.version}` : `differs from ${saved.version}:`}`);
    for (const l of describeDiff(d)) lines.push(`      ${l}`);
  }
  if (opts.accept && !opts.against && failures === 0) {
    const f = toolShapeFile(probe.tool);
    mkdirSync(dirname(f), { recursive: true });
    const out: RecordedToolProbe = {
      tool: probe.tool,
      version: probe.version ?? checkedToolVersion(probe.tool),
      shape: probe.shape,
      failures: 0,
    };
    writeFileSync(f, JSON.stringify(out, null, 2) + '\n');
    lines.push(`    saved: ${f}`);
  }
  return { exit: failures || changed ? 1 : 0, lines };
}

export function isExternalTool(v: string): v is ExternalTool {
  return (EXTERNAL_TOOLS as readonly string[]).includes(v);
}

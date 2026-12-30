import { splitAsk } from './ask';
import { withoutHandoffBlocks } from './handoffs';
import { withoutPolicyHandoff } from './policyHandoff';
import { withoutMemoryBlocks } from './memory';
import { withoutScheduleBlocks } from './scheduleProposal';
import { withoutStepsTail } from './steps';
import { withoutTaskBlocks } from './task';
import { withoutProgressTail } from './tracking';
import {
  PROVIDER_SHORT_NAME,
  TTS_MAX_CHARS,
  TTS_OPENAI_VOICES,
  isBuiltinProvider,
  providerLabel,
  type ChatMessage,
  type Lang,
  type MessagePart,
  type Provider,
  type TtsCudaMemorySource,
  type TtsCudaWheelTag,
  type TtsEngineMode,
  type TtsLocalBackendId,
  type TtsLocalBackendPref,
  type TtsSpeechDepth,
} from './types';
import { withoutGenerativeUiStreaming } from './ui';

/*
 * Pure voice-output (TTS) speech script builder, secret scrubber, chunker, speaker-voice mapper,
 * and formally verified safety gates (mirrored in `bend/voice_output.bend`, `LAWS.bend`, `PROOF.bend`).
 */

// --- 1. Formally verified gates (mirror `bend/voice_output.bend`) ------------

export type SpokenLayer = 'act' | 'secret-act' | 'thinking' | 'know' | 'detail';

/** Mirrors `tts_segment_spoken` in `bend/voice_output.bend`. */
export function ttsSegmentSpoken(layer: SpokenLayer, depth: TtsSpeechDepth): boolean {
  if (layer === 'secret-act' || layer === 'thinking') return false;
  if (layer === 'act' || layer === 'know') return true;
  return depth === 'full';
}

/** Mirrors `tts_cloud_may_send` in `bend/voice_output.bend`. */
export function ttsCloudMaySend(o: {
  mode: TtsEngineMode;
  backendReady: boolean;
  hasText: boolean;
  withinLimit: boolean;
  hasSecret: boolean;
  fromSecretCard: boolean;
}): boolean {
  return o.mode === 'cloud' && o.backendReady && o.hasText && o.withinLimit && !o.hasSecret && !o.fromSecretCard;
}

export type TtsInstallOutcome = 'allow' | 'refuse-provided' | 'refuse-busy' | 'refuse-unsupported';

/** Mirrors `tts_install_gate` in `bend/voice_output.bend`. */
export function ttsInstallGate(o: { provided: boolean; busy: boolean; supported: boolean }): TtsInstallOutcome {
  if (o.provided) return 'refuse-provided';
  if (o.busy) return 'refuse-busy';
  if (!o.supported) return 'refuse-unsupported';
  return 'allow';
}

/** Mirrors `tts_install_may_publish` in `bend/voice_output.bend`. */
export function ttsInstallMayPublish(o: {
  downloadOk: boolean;
  sha256Ok: boolean;
  extractOk: boolean;
  probeOk: boolean;
  notCancelled: boolean;
}): boolean {
  return o.downloadOk && o.sha256Ok && o.extractOk && o.probeOk && o.notCancelled;
}

/** Mirrors `tts_may_autoplay` in `bend/voice_output.bend`. */
export function ttsMayAutoPlay(o: {
  autoRead: boolean;
  fromAgent: boolean;
  finished: boolean;
  notPassOnly: boolean;
  hasText: boolean;
  captureActive: boolean;
}): boolean {
  return o.autoRead && o.fromAgent && o.finished && o.notPassOnly && o.hasText && !o.captureActive;
}

/** Companion gate for live streaming speech while an agent message is still streaming. */
export function ttsMayStreamPlay(o: { streamRead: boolean; fromAgent: boolean; hasText: boolean; captureActive: boolean }): boolean {
  return o.streamRead && o.fromAgent && o.hasText && !o.captureActive;
}

export type PlaybackOnCapture = 'pause' | 'noop';

/** Mirrors `tts_playback_on_capture` in `bend/voice_output.bend`. */
export function ttsPlaybackOnCapture(ttsActive: boolean, captureStarting: boolean): PlaybackOnCapture {
  return ttsActive && captureStarting ? 'pause' : 'noop';
}

export type BriefingRoute = 'llm' | 'digest' | 'empty';

/** Mirrors `tts_briefing_route` in `bend/voice_output.bend`. */
export function ttsBriefingRoute(o: { hasContent: boolean; modelReady: boolean; secretsScrubbed: boolean }): BriefingRoute {
  if (!o.hasContent) return 'empty';
  if (o.modelReady && o.secretsScrubbed) return 'llm';
  return 'digest';
}

/** Mirrors `tts_warmup_should_run` in `bend/voice_output.bend`. */
export function ttsWarmupShouldRun(o: {
  mode: TtsEngineMode;
  localReady: boolean;
  installing: boolean;
  alreadyWarming: boolean;
  warmFresh: boolean;
  force: boolean;
}): boolean {
  if (o.mode !== 'local' || !o.localReady || o.installing) return false;
  return o.force || (!o.alreadyWarming && !o.warmFresh);
}

export type TtsLocalExecRoute = 'worker' | 'cli';

/**
 * Mirrors `tts_local_exec_route` in `bend/voice_output.bend`.
 * Uses the resident C API worker only when running Harness Relay's pinned sherpa-onnx shared build
 * (ABI-matched), its C API shared library and Python runtime exist, and the worker has not been
 * marked unhealthy for the current engine/model; otherwise falls back cleanly to the CLI binary.
 */
export function ttsLocalExecRoute(o: {
  relayEngine: boolean;
  hasLib: boolean;
  hasPython: boolean;
  workerHealthy: boolean;
}): TtsLocalExecRoute {
  return o.relayEngine && o.hasLib && o.hasPython && o.workerHealthy ? 'worker' : 'cli';
}

export type TtsLocalFailureKind = 'ok' | 'cancelled' | 'timeout' | 'failed';

/**
 * Mirrors `tts_local_failure_kind` in `bend/voice_output.bend`.
 * Ensures synthesis timeouts are never misreported as generic stderr output (such as benign OOV warnings).
 */
export function ttsLocalFailureKind(o: { aborted: boolean; timedOut: boolean; exitOk: boolean; hasOutput: boolean }): TtsLocalFailureKind {
  if (o.aborted) return 'cancelled';
  if (o.timedOut) return 'timeout';
  if (o.exitOk && o.hasOutput) return 'ok';
  return 'failed';
}

/**
 * Mirrors `tts_select_local_backend` in `bend/voice_output.bend`.
 * Selects the effective local neural TTS backend across Apple Silicon (Metal/MLX), Linux/Windows
 * NVIDIA CUDA (`qwen-cuda`), and universal CPU (`sherpa-cpu`).
 */
export function ttsSelectLocalBackend(o: {
  pref: TtsLocalBackendPref;
  isAppleSilicon: boolean;
  hasLinuxCuda: boolean;
  mlxInstalled: boolean;
  cudaInstalled: boolean;
  cpuInstalled: boolean;
  hasMlxPython: boolean;
}): TtsLocalBackendId {
  if (o.pref === 'sherpa-cpu') return 'sherpa-cpu';
  if (o.pref === 'mlx-metal') {
    return o.isAppleSilicon && (o.mlxInstalled || o.hasMlxPython) ? 'mlx-metal' : 'sherpa-cpu';
  }
  if (o.pref === 'qwen-cuda') {
    return o.hasLinuxCuda ? 'qwen-cuda' : 'sherpa-cpu';
  }
  if (o.isAppleSilicon && o.mlxInstalled) return 'mlx-metal';
  if (o.hasLinuxCuda && o.cudaInstalled) return 'qwen-cuda';
  if (o.cpuInstalled) return 'sherpa-cpu';
  if (o.hasLinuxCuda) return 'qwen-cuda';
  if (o.isAppleSilicon && o.hasMlxPython) return 'mlx-metal';
  return 'sherpa-cpu';
}

/**
 * Mirrors `tts_cuda_platform_supported` in `bend/voice_output.bend`.
 * PyTorch publishes official CUDA wheels for Linux x64, Linux arm64 (e.g. DGX Spark / GB10 / Grace / Jetson),
 * and Windows x64 — never macOS or Windows arm64.
 */
export function ttsCudaPlatformSupported(platform: string, arch: string): boolean {
  return (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) || (platform === 'win32' && arch === 'x64');
}

/**
 * Mirrors `tts_cuda_wheel_tag` in `bend/voice_output.bend`.
 * Maps platform, architecture, and driver-reported max CUDA version to the newest compatible
 * PyTorch CUDA wheel index tag. Linux arm64 (`aarch64`) only has official CUDA wheels from `cu126` onward.
 */
export function ttsResolveCudaWheelTag(platform: string, arch: string, major: number, minor = 0): TtsCudaWheelTag | undefined {
  if (!ttsCudaPlatformSupported(platform, arch)) return undefined;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || major < 12 || minor < 0) return undefined;
  if (major >= 13) return 'cu130';
  if (major === 12 && minor >= 8) return 'cu128';
  if (major === 12 && minor >= 6) return 'cu126';
  if (arch === 'arm64') return undefined;
  if (major === 12 && minor >= 4) return 'cu124';
  if (major === 12 && minor >= 1) return 'cu121';
  return undefined;
}

/**
 * Mirrors `tts_cuda_memory_source` in `bend/voice_output.bend`.
 * Chooses how CUDA memory capacity is measured:
 * - Discrete VRAM reported by `nvidia-smi` always takes precedence (including discrete GPUs on Linux arm64).
 * - Unified-memory Linux arm64 NVIDIA SoCs (e.g. GB10 / DGX Spark, Jetson) where `nvidia-smi` reports `[N/A]`
 *   fall back to host unified memory.
 * - Discrete x64 systems with unavailable VRAM never treat host RAM as GPU VRAM (`unknown`).
 */
export function ttsCudaMemorySource(platform: string, arch: string, hasDiscreteVram: boolean, unifiedMemory: boolean): TtsCudaMemorySource {
  if (hasDiscreteVram) return 'discrete-vram';
  if (platform === 'linux' && arch === 'arm64' && unifiedMemory) return 'unified-ram';
  return 'unknown';
}

// --- 2. Secret detection & scrubbing -----------------------------------------

/** Linear-time scanner for PEM private keys (including truncated/unclosed blocks without an END line). */
function findPemPrivateKeyEnd(text: string, start: number, privKeyIdx: number): number {
  if (privKeyIdx < start + 11) return -1;
  // Validate only uppercase ASCII, digits, and spaces between `-----BEGIN ` and `PRIVATE KEY-----`
  // (newlines and `-` fail immediately on the first invalid byte, keeping scanning strictly O(N)).
  for (let i = start + 11; i < privKeyIdx; i++) {
    const ch = text.charCodeAt(i);
    if (!((ch >= 65 && ch <= 90) || (ch >= 48 && ch <= 57) || ch === 32)) return -1;
  }
  const afterHeader = privKeyIdx + 'PRIVATE KEY-----'.length;
  const endMarker = text.indexOf('-----END ', afterHeader);
  if (endMarker >= 0) {
    const endKey = text.indexOf('PRIVATE KEY-----', endMarker + 9);
    if (endKey >= 0) return endKey + 'PRIVATE KEY-----'.length;
  }
  // Truncated or streamed PEM block without footer: redact to end of text.
  return text.length;
}

function containsPemPrivateKey(text: string): boolean {
  let privKeyIdx = text.indexOf('PRIVATE KEY-----');
  if (privKeyIdx < 0) return false;
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf('-----BEGIN ', pos);
    if (idx < 0) return false;
    while (privKeyIdx >= 0 && privKeyIdx < idx + 11) {
      privKeyIdx = text.indexOf('PRIVATE KEY-----', privKeyIdx + 1);
    }
    if (privKeyIdx < 0) return false;
    if (findPemPrivateKeyEnd(text, idx, privKeyIdx) >= 0) return true;
    pos = idx + 11;
  }
  return false;
}

function scrubPemPrivateKeys(text: string, placeholder: string): string {
  if (!text.includes('-----BEGIN ')) return text;
  let privKeyIdx = text.indexOf('PRIVATE KEY-----');
  if (privKeyIdx < 0) return text;
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf('-----BEGIN ', pos);
    if (idx < 0) {
      out += text.slice(pos);
      break;
    }
    while (privKeyIdx >= 0 && privKeyIdx < idx + 11) {
      privKeyIdx = text.indexOf('PRIVATE KEY-----', privKeyIdx + 1);
    }
    if (privKeyIdx < 0) {
      out += text.slice(pos);
      break;
    }
    const end = findPemPrivateKeyEnd(text, idx, privKeyIdx);
    if (end >= 0) {
      out += text.slice(pos, idx) + placeholder;
      pos = end;
    } else {
      out += text.slice(pos, idx + 11);
      pos = idx + 11;
    }
  }
  return out;
}

/** Linear-time removal of both closed `<secret ...>...</secret>` and unclosed `<secret ...>` tails. */
function scrubSecretTags(text: string): string {
  const lower = text.toLowerCase();
  if (!lower.includes('<secret')) return text;
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf('<secret', pos);
    if (idx < 0) {
      out += text.slice(pos);
      break;
    }
    const nextCh = lower[idx + 7];
    const boundary =
      nextCh === undefined || nextCh === '>' || nextCh === '/' || nextCh === ' ' || nextCh === '\t' || nextCh === '\n' || nextCh === '\r';
    if (!boundary) {
      out += text.slice(pos, idx + 7);
      pos = idx + 7;
      continue;
    }
    out += text.slice(pos, idx);
    const closeTag = lower.indexOf('</secret>', idx + 7);
    if (closeTag >= 0) {
      pos = closeTag + '</secret>'.length;
    } else {
      // Unclosed `<secret ...>` tag: drop to end so partial/streamed secret contents never leak.
      pos = text.length;
    }
  }
  return out;
}

/** High-entropy provider keys, auth headers, and URL passwords (aligned with `src/server/redact.ts`). */
const KEY_TOKEN_RE =
  /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{20,})\b/g;
const AUTH_HEADER_RE = /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_PASSWORD_RE = /(\/\/[^/\s:@]+:)[^@\s/]+@/g;

/** Returns true if `text` contains any unmasked credential-like pattern, PEM private key, or raw `<secret>` tag. */
export function containsLikelySecret(text: string): boolean {
  if (/<secret(?:[\s/>]|$)/i.test(text)) return true;
  if (containsPemPrivateKey(text)) return true;
  KEY_TOKEN_RE.lastIndex = 0;
  if (KEY_TOKEN_RE.test(text)) return true;
  AUTH_HEADER_RE.lastIndex = 0;
  if (AUTH_HEADER_RE.test(text)) return true;
  URL_PASSWORD_RE.lastIndex = 0;
  if (URL_PASSWORD_RE.test(text)) return true;
  return false;
}

/** Replaces any secret-like patterns with a safe spoken placeholder in linear O(N) time. */
export function scrubSecretsForSpeech(text: string, lang: Lang): string {
  const placeholder = lang === 'zh-TW' ? '（已隱藏機密內容）' : '(redacted secret)';
  let out = scrubSecretTags(text);
  out = scrubPemPrivateKeys(out, placeholder);
  KEY_TOKEN_RE.lastIndex = 0;
  out = out.replace(KEY_TOKEN_RE, placeholder);
  AUTH_HEADER_RE.lastIndex = 0;
  out = out.replace(AUTH_HEADER_RE, placeholder);
  URL_PASSWORD_RE.lastIndex = 0;
  out = out.replace(URL_PASSWORD_RE, `$1${placeholder}@`);
  return out;
}

// --- 3. Markdown to natural spoken prose -------------------------------------

const CJK_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu;
const LATIN_RE = /[A-Za-z]/g;

/** Detects whether a spoken chunk is predominantly Chinese or English. */
export function detectTextLang(text: string, fallback: Lang): Lang {
  const cjk = text.match(CJK_RE)?.length ?? 0;
  const latin = text.match(LATIN_RE)?.length ?? 0;
  if (cjk >= 4 && cjk * 2 >= latin) return 'zh-TW';
  if (latin >= 12 && cjk === 0) return 'en';
  return fallback;
}

const CODE_LANG_NAMES: Record<string, { zh: string; en: string }> = {
  ts: { zh: 'TypeScript', en: 'TypeScript' },
  tsx: { zh: 'TypeScript', en: 'TypeScript' },
  typescript: { zh: 'TypeScript', en: 'TypeScript' },
  js: { zh: 'JavaScript', en: 'JavaScript' },
  jsx: { zh: 'JavaScript', en: 'JavaScript' },
  javascript: { zh: 'JavaScript', en: 'JavaScript' },
  py: { zh: 'Python', en: 'Python' },
  python: { zh: 'Python', en: 'Python' },
  sh: { zh: '終端機指令', en: 'shell' },
  bash: { zh: '終端機指令', en: 'shell' },
  zsh: { zh: '終端機指令', en: 'shell' },
  json: { zh: 'JSON', en: 'JSON' },
  yaml: { zh: 'YAML', en: 'YAML' },
  yml: { zh: 'YAML', en: 'YAML' },
  sql: { zh: 'SQL', en: 'SQL' },
  html: { zh: 'HTML', en: 'HTML' },
  css: { zh: 'CSS', en: 'CSS' },
  go: { zh: 'Go', en: 'Go' },
  rs: { zh: 'Rust', en: 'Rust' },
  rust: { zh: 'Rust', en: 'Rust' },
  diff: { zh: '程式碼差異', en: 'diff' },
};

function describeCodeBlock(info: string, body: string, lang: Lang): string {
  const tag = info.trim().toLowerCase().split(/\s+/)[0] ?? '';
  const lines = body.split('\n').filter((l) => l.trim().length > 0).length;
  if (tag === 'mermaid')
    return lang === 'zh-TW' ? '這裡附了一張流程圖，請看畫面。' : 'There is a diagram here; see the screen for details.';
  if (tag === 'math' || tag === 'latex') return lang === 'zh-TW' ? '這裡附了一條數學式。' : 'There is a math equation here.';
  if (tag === 'diff')
    return lang === 'zh-TW'
      ? `這裡附了一段程式碼修改差異，共 ${lines} 行，細節請看畫面。`
      : `There is a code diff of ${lines} lines here; see the screen for details.`;
  const named = CODE_LANG_NAMES[tag];
  if (named) {
    return lang === 'zh-TW'
      ? `這裡附了一段 ${named.zh} 程式碼，共 ${lines} 行。`
      : `There is a ${named.en} code block of ${lines} lines here.`;
  }
  return lang === 'zh-TW'
    ? lines > 0
      ? `這裡附了一段程式碼，共 ${lines} 行。`
      : '這裡附了一段程式碼。'
    : lines > 0
      ? `There is a code block of ${lines} lines here.`
      : 'There is a code block here.';
}

/** Linear-time fenced code block replacement (handles both closed and unclosed trailing fences). */
function replaceFencedCodeBlocks(text: string, lang: Lang): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    let lead = 0;
    while (lead < line.length && lead < 3 && line[lead] === ' ') lead++;
    const fenceCh = line[lead];
    if (fenceCh === '`' || fenceCh === '~') {
      let end = lead;
      while (end < line.length && line[end] === fenceCh) end++;
      const fenceLen = end - lead;
      if (fenceLen >= 3) {
        const info = line.slice(end);
        // Backtick info strings cannot contain backticks in CommonMark.
        if (fenceCh !== '`' || !info.includes('`')) {
          const bodyLines: string[] = [];
          i++;
          while (i < lines.length) {
            const cur = lines[i]!;
            let cLead = 0;
            while (cLead < cur.length && cLead < 3 && cur[cLead] === ' ') cLead++;
            let cEnd = cLead;
            while (cEnd < cur.length && cur[cEnd] === fenceCh) cEnd++;
            if (cEnd - cLead >= fenceLen && cur.slice(cEnd).trim().length === 0) {
              i++;
              break;
            }
            bodyLines.push(cur);
            i++;
          }
          out.push(describeCodeBlock(info, bodyLines.join('\n'), lang));
          continue;
        }
      }
    }
    out.push(line);
    i++;
  }
  return out.join('\n');
}

/** Linear-time display math replacement for `$$...$$` and `\[...\]` blocks. */
function replaceDisplayMath(text: string, lang: Lang): string {
  const mathNote = lang === 'zh-TW' ? '這裡附了一條數學式。' : 'There is a math equation here.';
  let s = text;
  if (s.includes('$$')) {
    let out = '';
    let pos = 0;
    while (pos < s.length) {
      const open = s.indexOf('$$', pos);
      if (open < 0) {
        out += s.slice(pos);
        break;
      }
      const close = s.indexOf('$$', open + 2);
      if (close < 0) {
        out += s.slice(pos);
        break;
      }
      out += `${s.slice(pos, open)}\n${mathNote}\n`;
      pos = close + 2;
    }
    s = out;
  }
  if (s.includes('\\[') && s.includes('\\]')) {
    const lines = s.split('\n');
    const out: string[] = [];
    let i = 0;
    let noMoreClose = false;
    while (i < lines.length) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!noMoreClose && trimmed.startsWith('\\[')) {
        if (trimmed.endsWith('\\]') && trimmed.length >= 4) {
          out.push(mathNote);
          i++;
          continue;
        }
        let close = -1;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j]!.trim().endsWith('\\]')) {
            close = j;
            break;
          }
        }
        if (close >= 0) {
          out.push(mathNote);
          i = close + 1;
          continue;
        }
        noMoreClose = true;
      }
      out.push(line);
      i++;
    }
    s = out.join('\n');
  }
  return s;
}

/** Linear-time Markdown table separator check (zero regex backtracking). */
function isTableSeparatorLine(line: string): boolean {
  let trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('--')) return false;
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells = trimmed.split('|');
  if (cells.length < 2) return false;
  for (const raw of cells) {
    const cell = raw.trim();
    if (cell.length < 2) return false;
    let start = 0;
    let end = cell.length;
    if (cell[start] === ':') start++;
    if (end > start && cell[end - 1] === ':') end--;
    if (end - start < 2) return false;
    for (let k = start; k < end; k++) {
      if (cell[k] !== '-') return false;
    }
  }
  return true;
}

/** Replaces Markdown pipe tables with a concise spoken summary. */
function replaceMarkdownTables(text: string, lang: Lang): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && isTableSeparatorLine(next)) {
      const cols = line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean).length;
      let rows = 0;
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim().length > 0) {
        rows++;
        i++;
      }
      out.push(
        lang === 'zh-TW'
          ? `這裡附了一張 ${cols || 2} 欄、${rows} 列的表格，細節請看畫面。`
          : `There is a table with ${cols || 2} columns and ${rows} rows here; see the screen for details.`,
      );
      continue;
    }
    out.push(line);
    i++;
  }
  return out.join('\n');
}

/** Linear-time Markdown image & link replacement (`![alt](url)` and `[label](url)`). */
function replaceMarkdownLinks(text: string, lang: Lang): string {
  if (!text.includes('[')) return text;
  let out = '';
  let pos = 0;
  let noCloseParenUntil = -1;
  while (pos < text.length) {
    const open = text.indexOf('[', pos);
    if (open < 0) {
      out += text.slice(pos);
      break;
    }
    const isImage = open > pos && text[open - 1] === '!';
    const startIdx = isImage ? open - 1 : open;
    // Scan single-line label without nested `[` so repeated `[` stays strictly O(N).
    let closeBracket = -1;
    for (let i = open + 1; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\n' || ch === '[') break;
      if (ch === ']') {
        closeBracket = i;
        break;
      }
    }
    if (closeBracket >= 0 && text[closeBracket + 1] === '(') {
      const urlStart = closeBracket + 2;
      let closeParen = -1;
      if (urlStart >= noCloseParenUntil) {
        let endIdx = text.length;
        for (let j = urlStart; j < text.length; j++) {
          const ch = text[j];
          if (ch === '\n') {
            endIdx = j;
            break;
          }
          if (ch === ')') {
            closeParen = j;
            break;
          }
        }
        if (closeParen < 0) noCloseParenUntil = endIdx + 1;
      }
      if (closeParen >= 0) {
        const label = text.slice(open + 1, closeBracket);
        if (isImage) {
          out += text.slice(pos, startIdx) + (label.trim() ? label.trim() : lang === 'zh-TW' ? '圖片' : 'image');
          pos = closeParen + 1;
          continue;
        }
        if (label.length > 0) {
          out += text.slice(pos, open) + label;
          pos = closeParen + 1;
          continue;
        }
      }
    }
    out += text.slice(pos, open + 1);
    pos = open + 1;
  }
  return out;
}

/** Linear-time inline paired delimiter stripping (`**`, `__`, `~~`, `` ` ``) per line. */
function stripInlineDelimiter(text: string, delim: string): string {
  if (!text.includes(delim)) return text;
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    if (!line.includes(delim)) continue;
    let out = '';
    let pos = 0;
    while (pos < line.length) {
      const open = line.indexOf(delim, pos);
      if (open < 0) {
        out += line.slice(pos);
        break;
      }
      const close = line.indexOf(delim, open + delim.length);
      if (close < 0) {
        out += line.slice(pos);
        break;
      }
      const inner = line.slice(open + delim.length, close);
      if (inner.length === 0) {
        out += line.slice(pos, open + delim.length);
        pos = open + delim.length;
        continue;
      }
      out += line.slice(pos, open) + inner;
      pos = close + delim.length;
    }
    lines[li] = out;
  }
  return lines.join('\n');
}

/** Linear-time single-char emphasis stripping (`*word*` or `_word_`) respecting word boundaries. */
function stripSingleEmphasis(text: string, mark: '*' | '_'): string {
  if (!text.includes(mark)) return text;
  const isWordChar = (ch: string | undefined): boolean => Boolean(ch && /[\p{L}\p{N}_]/u.test(ch));
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    if (!line.includes(mark)) continue;
    let out = '';
    let pos = 0;
    while (pos < line.length) {
      const open = line.indexOf(mark, pos);
      if (open < 0) {
        out += line.slice(pos);
        break;
      }
      const prev = open > 0 ? line[open - 1] : undefined;
      const next = line[open + 1];
      if (!next || /\s/.test(next) || next === mark || isWordChar(prev)) {
        out += line.slice(pos, open + 1);
        pos = open + 1;
        continue;
      }
      const close = line.indexOf(mark, open + 1);
      if (close < 0) {
        out += line.slice(pos);
        break;
      }
      const after = line[close + 1];
      const beforeClose = line[close - 1];
      if (isWordChar(after) || (beforeClose && /\s/.test(beforeClose))) {
        out += line.slice(pos, open + 1);
        pos = open + 1;
        continue;
      }
      out += line.slice(pos, open) + line.slice(open + 1, close);
      pos = close + 1;
    }
    lines[li] = out;
  }
  return lines.join('\n');
}

/**
 * Single-pass linear-time HTML tag stripper for spoken prose.
 * Replaces any `<tag ...>` or `</tag>` with a space boundary (avoiding word gluing and preventing
 * nested tag reconstruction such as `<sc<script>ript>` from forming `<script>`), with zero regex backtracking.
 */
function stripHtmlTagsForSpeech(text: string): string {
  if (!text.includes('<')) return text;
  const isAsciiLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '<') {
      let j = i + 1;
      if (j < text.length && text[j] === '/') j++;
      if (j < text.length && isAsciiLetter(text.charCodeAt(j))) {
        // Scan forward until matching `>`, stopping if another `<` or newline appears.
        let close = -1;
        for (let k = j + 1; k < text.length; k++) {
          const ch = text[k];
          if (ch === '<' || ch === '\n') break;
          if (ch === '>') {
            close = k;
            break;
          }
        }
        if (close >= 0) {
          out += ' ';
          i = close + 1;
          continue;
        }
      }
    }
    out += text[i]!;
    i++;
  }
  return out;
}

/** Shortens bare URLs to their hostname so TTS never spells out query strings or hashes. */
function shortenBareUrls(text: string): string {
  return text.replace(/https?:\/\/([^\s/)"'<>]+)(?:\/[^\s)"'<>]*)?/g, (_, host: string) => host.replace(/^www\./, ''));
}

/** Shortens deep absolute or multi-segment file paths to their basename for smooth listening. */
function shortenDeepPaths(text: string): string {
  return text.replace(/(?:\/[\w.@+-]+){3,}(?:\/([\w.@+-]+))/g, '$1');
}

/** Strips all Harness Relay internal XML control blocks and [ASK_USER] / [PASS] markers from raw prose. */
export function stripRelayControlBlocks(markdown: string): string {
  let s = markdown;
  s = withoutHandoffBlocks(s);
  s = withoutPolicyHandoff(s, { partial: true });
  s = withoutStepsTail(s);
  s = withoutMemoryBlocks(s);
  s = withoutTaskBlocks(s);
  s = withoutProgressTail(s);
  s = withoutScheduleBlocks(s);
  s = withoutGenerativeUiStreaming(s).text;
  s = splitAsk(s).text;
  s = s.replace(/^[ \t]*\[PASS\][ \t]*$/gm, '');
  return s;
}

/**
 * Converts technical Markdown into clean, natural spoken prose in strictly linear O(N) time.
 * Replaces code blocks, tables, math, URLs, and deep paths with listener-friendly equivalents,
 * strips all internal relay blocks and HTML tags, and scrubs secret-like patterns.
 */
export function markdownToSpoken(markdown: string, lang: Lang): string {
  if (!markdown.trim()) return '';
  let s = stripRelayControlBlocks(markdown);
  s = scrubSecretsForSpeech(s, lang);

  // Replace fenced code blocks first so their contents are never parsed as Markdown or tables.
  s = replaceFencedCodeBlocks(s, lang);

  // Display math blocks (`$$...$$` or `\[...\]`)
  s = replaceDisplayMath(s, lang);

  // Tables
  s = replaceMarkdownTables(s, lang);

  // Images and links: keep readable label
  s = replaceMarkdownLinks(s, lang);

  // Bare URLs and deep file paths
  s = shortenBareUrls(s);
  s = shortenDeepPaths(s);

  // Headings, blockquotes, horizontal rules, list bullets
  s = s.replace(/^ {0,3}[-*_]{3,}[ \t]*$/gm, '');
  s = s.replace(/^ {0,3}#{1,6}[ \t]+(.+)$/gm, (_m, heading: string) => {
    const trimmed = heading.trim();
    const endsPunct = /[。！？.!?:：]$/.test(trimmed);
    return endsPunct ? trimmed : `${trimmed}${lang === 'zh-TW' ? '。' : '.'}`;
  });
  s = s.replace(/^ {0,3}>[ \t]?/gm, '');
  s = s.replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/gm, '');

  // Inline code, emphasis, strikethrough, HTML tags (all linear-time)
  s = stripInlineDelimiter(s, '`');
  s = s.replace(/`+/g, '');
  s = stripInlineDelimiter(s, '~~');
  s = stripInlineDelimiter(s, '**');
  s = stripInlineDelimiter(s, '__');
  s = stripSingleEmphasis(s, '*');
  s = stripSingleEmphasis(s, '_');
  s = stripHtmlTagsForSpeech(s);

  // Final secret pass & whitespace normalization
  s = scrubSecretsForSpeech(s, lang);
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

// --- 4. Sentence chunker & Kokoro text normalizer ----------------------------

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** Linear-time scanner expanding `<num>%` and standalone `%` without regex backtracking on long digit runs. */
function expandPercentagesForKokoro(text: string, isZh: boolean): string {
  if (!text.includes('%')) return text;
  let out = '';
  let copied = 0;
  let idx = text.indexOf('%');
  while (idx >= 0) {
    let start = idx;
    let sawDot = false;
    while (start > copied) {
      const code = text.charCodeAt(start - 1);
      if (isAsciiDigit(code)) {
        start--;
      } else if (code === 46 && !sawDot && start - 1 > copied && isAsciiDigit(text.charCodeAt(start - 2))) {
        sawDot = true;
        start--;
      } else {
        break;
      }
    }
    if (start < idx) {
      const num = text.slice(start, idx);
      out += text.slice(copied, start) + (isZh ? `百分之${num}` : `${num} percent`);
    } else {
      out += text.slice(copied, idx) + (isZh ? '百分比' : 'percent');
    }
    copied = idx + 1;
    idx = text.indexOf('%', copied);
  }
  return out + text.slice(copied);
}

/** Linear-time scanner expanding `<num>～<num>` / `<num>~<num>` ranges without regex backtracking. */
function expandTildeRangesForKokoro(text: string, isZh: boolean): string {
  if (!text.includes('～') && !text.includes('~')) return text;
  const sep = isZh ? '到' : ' to ';
  let out = '';
  let copied = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '～' && ch !== '~') continue;
    let leftEnd = i;
    if (leftEnd > copied && (text[leftEnd - 1] === ' ' || text[leftEnd - 1] === '\t')) leftEnd--;
    let leftStart = leftEnd;
    let leftDot = false;
    while (leftStart > copied) {
      const code = text.charCodeAt(leftStart - 1);
      if (isAsciiDigit(code)) leftStart--;
      else if (code === 46 && !leftDot && leftStart - 1 > copied && isAsciiDigit(text.charCodeAt(leftStart - 2))) {
        leftDot = true;
        leftStart--;
      } else break;
    }
    let rightStart = i + 1;
    if (rightStart < text.length && (text[rightStart] === ' ' || text[rightStart] === '\t')) rightStart++;
    let rightEnd = rightStart;
    let rightDot = false;
    while (rightEnd < text.length) {
      const code = text.charCodeAt(rightEnd);
      if (isAsciiDigit(code)) rightEnd++;
      else if (code === 46 && !rightDot && rightEnd + 1 < text.length && isAsciiDigit(text.charCodeAt(rightEnd + 1))) {
        rightDot = true;
        rightEnd++;
      } else break;
    }
    if (leftStart < leftEnd && rightStart < rightEnd) {
      out += text.slice(copied, leftStart) + text.slice(leftStart, leftEnd) + sep + text.slice(rightStart, rightEnd);
      copied = rightEnd;
      i = rightEnd - 1;
    }
  }
  return out + text.slice(copied);
}

/**
 * Normalizes punctuation and symbols that Kokoro v1.1's lexicon/tokens do not include
 * (`「」『』《》【】（）—–·～~%@&#+=`) into speakable equivalents in strictly linear O(N) time,
 * preventing OOV stderr noise and letting percentages/ranges be read aloud naturally.
 */
export function normalizeForKokoro(text: string, lang: Lang): string {
  const isZh = lang === 'zh-TW';
  let s = expandPercentagesForKokoro(text, isZh);
  s = expandTildeRangesForKokoro(s, isZh);
  // Collapse horizontal whitespace first in O(N) so multi-character space-padded operators stay O(N).
  s = s.replace(/[ \t]+/g, ' ');
  // Map Traditional Chinese brackets/quotes to ASCII/Western quotes present in Kokoro tokens.txt.
  s = s.replace(/[「『《【]/g, '“');
  s = s.replace(/[」』》】]/g, '”');
  s = s.replace(/（/g, '(');
  s = s.replace(/）/g, ')');
  // Map dashes/tildes/middle dots and standalone symbols that trigger OOV warnings.
  s = s.replace(/[—–～~]/g, isZh ? '，' : ', ');
  s = s.replace(/(^|[\s(“(])@([A-Za-z0-9_.-]+)/g, '$1$2');
  s = s.replace(/ ?& ?/g, isZh ? '和' : ' and ');
  s = s.replace(/[·#+=]/g, ' ');
  s = s.replaceAll(' / ', ' ');
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export interface TtsChunkBudget {
  maxChars: number;
  firstMaxChars: number;
  /** Progressive per-chunk character ceilings `[chunk0, chunk1, chunk2, ...]` before settling at `maxChars`. */
  ramp: readonly number[];
}

/**
 * Computes progressive chunk character budgets by engine mode and text script.
 * Server-backed neural modes (`local` / `cloud`) use a smooth ramp (`[42, 26, 36, 50, 72]` CJK,
 * `[96, 68, 96, 136, 180]` Latin) calibrated for autoregressive GPU TTS (RTF ~0.6–0.75 on Qwen3-TTS 0.6B):
 * even when chunk 0 is just a ~26-char speaker intro (~4.5s audio), chunk 1 (≤26 chars, ~3.1s synth) finishes
 * before the intro ends, and each subsequent chunk builds a larger playback buffer cushion for zero inter-chunk gaps.
 */
export function ttsChunkLimits(mode: TtsEngineMode, text: string, lang: Lang): TtsChunkBudget {
  if (mode === 'browser') return { maxChars: 240, firstMaxChars: 240, ramp: [240] };
  const effective = detectTextLang(text, lang);
  if (effective === 'zh-TW') return { maxChars: 72, firstMaxChars: 42, ramp: [42, 26, 36, 50, 72] };
  return { maxChars: 180, firstMaxChars: 96, ramp: [96, 68, 96, 136, 180] };
}

function splitLongSegment(segment: string, cap: number): string[] {
  const out: string[] = [];
  const clauses = segment.split(/(?<=[，、,])\s*/);
  let cur = '';
  for (const c of clauses) {
    if (!c) continue;
    if (cur && cur.length + c.length + 1 > cap) {
      out.push(cur.trim());
      cur = c;
    } else {
      cur = cur ? `${cur} ${c}` : c;
    }
    while (cur.length > cap) {
      out.push(cur.slice(0, cap).trim());
      cur = cur.slice(cap).trim();
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Splits prose into natural chunks up to `maxChars` (with an optional tighter `firstMaxChars` budget
 * or a progressive `ramp` array `[chunk0, chunk1, ...]` so speech begins quickly and never stalls
 * after a short speaker intro).
 */
export function splitIntoSpeechChunks(text: string, maxChars = 120, firstMaxChars = maxChars, ramp?: readonly number[]): string[] {
  const limit = Math.max(24, Math.min(maxChars, TTS_MAX_CHARS));
  const firstLimit = Math.max(24, Math.min(firstMaxChars, limit));
  const clean = text.trim();
  if (!clean) return [];
  const paragraphs = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const rawSentences: string[] = [];
  for (const para of paragraphs) {
    // Split after CJK sentence-end punctuation or Latin sentence-end + whitespace.
    const parts = para.split(/(?<=[。！？；])|(?<=[.!?;])\s+/);
    for (const part of parts) {
      const s = part.trim();
      if (s) rawSentences.push(s);
    }
  }
  const chunks: string[] = [];
  let buf = '';
  const activeLimit = (): number => {
    if (ramp && ramp.length > 0) {
      const raw = ramp[Math.min(chunks.length, ramp.length - 1)]!;
      return Math.max(24, Math.min(raw, TTS_MAX_CHARS));
    }
    return chunks.length === 0 ? firstLimit : limit;
  };
  const appendPiece = (piece: string): void => {
    const curLimit = activeLimit();
    if (!buf) {
      if (piece.length <= curLimit) {
        buf = piece;
      } else {
        for (const sub of splitLongSegment(piece, curLimit)) {
          appendPiece(sub);
        }
      }
      return;
    }
    if (buf.length + piece.length + 1 <= curLimit) {
      buf = `${buf} ${piece}`;
      return;
    }
    chunks.push(buf);
    buf = '';
    const nextLimit = activeLimit();
    if (piece.length <= nextLimit) {
      buf = piece;
    } else {
      for (const sub of splitLongSegment(piece, nextLimit)) {
        appendPiece(sub);
      }
    }
  };

  for (const raw of rawSentences) {
    const cap = activeLimit();
    const pieces = raw.length <= cap ? [raw] : splitLongSegment(raw, cap);
    for (const s of pieces) {
      appendPiece(s);
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

// --- 5. Deterministic multi-speaker voice assignment -------------------------

/** Distinct Mandarin/bilingual Kokoro v1.1 speaker IDs (female & male zh voices: zf_078..zm_031). */
export const KOKORO_ZH_SPEAKER_IDS = [45, 50, 56, 61, 48, 53, 64, 70] as const;

/** Distinct English Kokoro v1.1 speaker IDs (`0=af_maple`, `1=af_sol`, `2=bf_vale`). */
export const KOKORO_EN_SPEAKER_IDS = [0, 1, 2] as const;

/**
 * Unambiguous Mainland-to-Taiwan Traditional Chinese tech/assistant term map for spoken output.
 * Longest keys first so compound terms (`配置文件`, `環境變量`, `正則表達式`, etc.) match before shorter ones.
 * Avoids ambiguous single words like `文件` or `項目` that have valid distinct meanings in Taiwan.
 */
const ZH_TW_SPEECH_TERMS: readonly (readonly [string, string])[] = [
  ['正則表達式', '正規表達式'],
  ['環境變量', '環境變數'],
  ['配置文件', '設定檔'],
  ['文件夾', '資料夾'],
  ['數據庫', '資料庫'],
  ['服務器', '伺服器'],
  ['客戶端', '用戶端'],
  ['命令行', '指令列'],
  ['源代碼', '原始碼'],
  ['二進制', '二進位'],
  ['字符串', '字串'],
  ['返回值', '回傳值'],
  ['默認值', '預設值'],
  ['彈出窗口', '彈出視窗'],
  ['硬盤', '硬碟'],
  ['內存', '記憶體'],
  ['默認', '預設'],
  ['視頻', '影片'],
  ['軟件', '軟體'],
  ['硬件', '硬體'],
  ['代碼', '程式碼'],
  ['網絡', '網路'],
  ['數據', '資料'],
  ['緩存', '快取'],
  ['鏈接', '連結'],
  ['加載', '載入'],
  ['構建', '建置'],
  ['異步', '非同步'],
  ['變量', '變數'],
  ['常量', '常數'],
  ['數組', '陣列'],
  ['調試', '除錯'],
  ['優化', '最佳化'],
  ['兼容', '相容'],
  ['交互', '互動'],
  ['反饋', '回饋'],
  ['信息', '資訊'],
  ['插件', '外掛'],
  ['線程', '執行緒'],
  ['進程', '行程'],
  ['鼠標', '滑鼠'],
  ['屏幕', '螢幕'],
  ['質量', '品質'],
  ['卸載', '解除安裝'],
  ['模塊', '模組'],
  ['組件', '元件'],
  ['調用', '呼叫'],
  ['用戶', '使用者'],
  ['支持', '支援'],
  ['打印', '印出'],
  ['彈窗', '彈出視窗'],
  ['並發', '並行'],
  ['遞歸', '遞迴'],
  ['循環', '迴圈'],
  ['函數', '函式'],
  ['對象', '物件'],
  ['接口', '介面'],
  ['集群', '叢集'],
  ['鏡像', '映像檔'],
  ['報錯', '錯誤'],
  ['激活', '啟用'],
  ['刷新', '重新整理'],
];
const ZH_TW_SPEECH_MAP = new Map<string, string>(ZH_TW_SPEECH_TERMS);
const ZH_TW_SPEECH_RE = new RegExp(ZH_TW_SPEECH_TERMS.map(([k]) => k).join('|'), 'g');

/** Normalizes unambiguous Mainland tech phrasing to Taiwan Traditional Chinese (`zh-TW`) for natural spoken output in O(N) time. */
export function normalizeZhTwTermsForSpeech(text: string): string {
  if (!text) return text;
  ZH_TW_SPEECH_RE.lastIndex = 0;
  return text.replace(ZH_TW_SPEECH_RE, (m) => ZH_TW_SPEECH_MAP.get(m) ?? m);
}

/**
 * Built-in neutral multilingual speakers for Qwen3-TTS preset voices (retained as a deterministic
 * fallback identifier; GPU local synthesis uses Qwen3-TTS-12Hz-0.6B-Base zero-shot voice cloning).
 */
export const QWEN3_TTS_ZH_VOICES = ['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden'] as const;

/** Built-in English-primary speakers for Qwen3-TTS fallback mapping. */
export const QWEN3_TTS_EN_VOICES = ['Ryan', 'Aiden', 'Vivian', 'Serena', 'Uncle_Fu'] as const;

/** Deterministically maps a speaker to a Qwen3-TTS speaker name matching the detected language. */
export function assignQwenTtsVoice(speakerKey: string, roster: readonly string[], lang: Lang, distinct: boolean): string {
  const pool = lang === 'zh-TW' ? QWEN3_TTS_ZH_VOICES : QWEN3_TTS_EN_VOICES;
  return assignSpeakerVoice(speakerKey, roster, pool, distinct, pool[0]);
}

function stableHash(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministically maps a speaker key to a voice from `pool`, keeping roster members distinct when possible. */
export function assignSpeakerVoice<T>(
  speakerKey: string,
  roster: readonly string[],
  pool: readonly T[],
  distinct: boolean,
  defaultVoice?: T,
): T {
  if (!distinct || pool.length === 0) return defaultVoice ?? pool[0]!;
  const idx = roster.indexOf(speakerKey);
  if (idx >= 0) return pool[idx % pool.length]!;
  return pool[stableHash(speakerKey) % pool.length]!;
}

/** Picks an OpenAI / OpenAI-compatible voice name for a speaker. */
export function assignCloudVoice(speakerKey: string, roster: readonly string[], defaultVoice: string, distinct: boolean): string {
  if (!distinct) return defaultVoice || TTS_OPENAI_VOICES[0];
  const ordered = [defaultVoice, ...TTS_OPENAI_VOICES.filter((v) => v !== defaultVoice)].filter(Boolean);
  return assignSpeakerVoice(speakerKey, roster, ordered, true, defaultVoice);
}

/** Picks a Kokoro v1.1 numeric speaker ID for a speaker & language. */
export function assignKokoroSpeakerId(speakerKey: string, roster: readonly string[], lang: Lang, distinct: boolean): number {
  const pool = lang === 'zh-TW' ? KOKORO_ZH_SPEAKER_IDS : KOKORO_EN_SPEAKER_IDS;
  return assignSpeakerVoice(speakerKey, roster, pool, distinct, pool[0]);
}

// --- 6. Message & Round Digest utterance extraction --------------------------

export interface SpeechUtterance {
  id: string;
  messageId?: string;
  speakerKey: string;
  speakerName: string;
  provider?: string;
  kind: 'answer' | 'action' | 'digest' | 'briefing';
  text: string;
  fromSecretCard?: boolean;
}

function isPassOnlyText(text: string): boolean {
  const cleaned = stripRelayControlBlocks(text).trim();
  return cleaned.length === 0 || /^\[PASS\]$/i.test(cleaned);
}

function summarizePartForSpeech(part: MessagePart, speakerName: string, lang: Lang): { layer: SpokenLayer; text: string } | undefined {
  switch (part.type) {
    case 'text':
      return undefined; // Handled separately with answer-index layering
    case 'approval':
      if (part.status === 'pending') {
        const what = part.tool || part.kind;
        return {
          layer: 'act',
          text:
            lang === 'zh-TW'
              ? `${speakerName} 請求執行 ${what}，需要你決定。`
              : `${speakerName} is requesting permission for ${what} and needs your decision.`,
        };
      }
      return undefined;
    case 'outbox':
      if (part.status === 'pending') {
        if (part.preview.toolRequest) {
          return {
            layer: 'act',
            text:
              lang === 'zh-TW'
                ? `${speakerName} 建議「${part.title}」，等你確認。`
                : `${speakerName} suggested ${part.title} and is waiting for your decision.`,
          };
        }
        return {
          layer: 'act',
          text:
            lang === 'zh-TW'
              ? `${speakerName} 準備好「${part.title}」，等你確認送出。`
              : `${speakerName} prepared ${part.title} and is waiting for your confirmation.`,
        };
      }
      return undefined;
    case 'handover':
      if (part.status === 'pending' || part.status === 'active') {
        return {
          layer: 'act',
          text: lang === 'zh-TW' ? `${speakerName} 請你接手瀏覽器操作。` : `${speakerName} is asking you to take over in the browser.`,
        };
      }
      return undefined;
    case 'steps':
      return {
        layer: 'act',
        text:
          lang === 'zh-TW'
            ? `${speakerName} 整理了 ${part.items.length} 個步驟，等你確認。`
            : `${speakerName} prepared ${part.items.length} steps for you to review.`,
      };
    case 'interactive':
      return {
        layer: 'act',
        text:
          lang === 'zh-TW'
            ? `${speakerName} 提供了一個互動指令${part.reason ? `（${part.reason}）` : ''}供你執行。`
            : `${speakerName} provided an interactive command${part.reason ? ` (${part.reason})` : ''} for you to run.`,
      };
    case 'schedule': {
      const label = (part.proposal.goal || part.proposal.text).slice(0, 48);
      return {
        layer: 'act',
        text:
          lang === 'zh-TW'
            ? `${speakerName} 提議建立排程「${label}」，等你確認。`
            : `${speakerName} proposed a schedule for ${label} and is waiting for confirmation.`,
      };
    }
    case 'member-handoff': {
      if (part.status === 'switched' && part.chosen) {
        return {
          layer: 'know',
          text: lang === 'zh-TW' ? `已將問題轉交給 ${part.chosen.name}。` : `Handed off the question to ${part.chosen.name}.`,
        };
      }
      if (part.status === 'dismissed') return undefined;
      const names = part.options.map((o) => o.name).join(lang === 'zh-TW' ? '、' : ', ');
      return {
        layer: 'act',
        text:
          lang === 'zh-TW'
            ? `${speakerName} 因模型政策限制無法完成，你可以切換給其他成員${names ? `（${names}）` : ''}繼續處理。`
            : `${speakerName} could not complete this due to model policy; you can switch to another member${names ? ` (${names})` : ''}.`,
      };
    }
    case 'command': {
      const label = part.proposal.name || 'command';
      return {
        layer: 'act',
        text: lang === 'zh-TW' ? `${speakerName} 提供了一個固定指令「${label}」。` : `${speakerName} provided a fixed command, ${label}.`,
      };
    }
    case 'secrets':
      // Secret cards are classified as `secret-act` so `ttsSegmentSpoken` ALWAYS excludes their values.
      return { layer: 'secret-act', text: '' };
    case 'job':
      return {
        layer: 'know',
        text: lang === 'zh-TW' ? `背景工作「${part.name}」目前狀態：${part.status}。` : `Background job ${part.name} is ${part.status}.`,
      };
    case 'thinking':
      // Raw reasoning traces are never read aloud in any depth (`tts_thinking_never_spoken`).
      return { layer: 'thinking', text: '' };
    case 'tool':
      return {
        layer: 'detail',
        text: lang === 'zh-TW' ? `執行了 ${part.name}。` : `Ran ${part.name}.`,
      };
    default:
      return undefined;
  }
}

export type SpeakableMessage = Pick<
  ChatMessage,
  'id' | 'author' | 'parts' | 'status' | 'error' | 'agentName' | 'provider' | 'changes' | 'review'
>;

/**
 * Builds a concise spoken introduction naming which provider/member plays the role and the role's name
 * before reading the reply body (e.g. "這是由 Anthropic Claude Code 扮演的角色，諧音冷梗手。").
 */
export function formatSpeakerIntro(opts: { speakerName: string; provider?: string; lang: Lang }): string {
  const cleanName = opts.speakerName.trim().replace(/^@+/, '');
  const rawProvider = opts.provider?.trim();
  const providerName = rawProvider ? providerLabel(rawProvider as Provider) : '';
  if (!cleanName && !providerName) return '';
  const shortName = rawProvider && isBuiltinProvider(rawProvider) ? PROVIDER_SHORT_NAME[rawProvider] : '';
  const lower = cleanName.toLowerCase();
  const same = Boolean(
    cleanName && providerName && (lower === providerName.toLowerCase() || (shortName && lower === shortName.toLowerCase())),
  );
  if (opts.lang === 'zh-TW') {
    if (providerName && cleanName && !same) return `這是由 ${providerName} 扮演的角色，${cleanName}。`;
    return `這是 ${providerName || cleanName}。`;
  }
  if (providerName && cleanName && !same) return `This is ${cleanName}, played by ${providerName}.`;
  return `This is ${providerName || cleanName}.`;
}

/**
 * Extracts spoken utterances from a single chat message, respecting Focus Reading's
 * `act` / `know` / `detail` layering and `ttsSegmentSpoken()` safety rules.
 */
export function extractMessageSpeech(
  msg: SpeakableMessage,
  opts: { lang: Lang; depth: TtsSpeechDepth; speakerName?: string; leadLabel?: string; includeSpeakerIntro?: boolean },
): SpeechUtterance[] {
  const { lang, depth } = opts;
  const speakerName =
    opts.speakerName ??
    (msg.author.kind === 'agent'
      ? msg.agentName || msg.author.agentId
      : msg.author.kind === 'system'
        ? opts.leadLabel || (lang === 'zh-TW' ? '首席成員' : 'Lead member')
        : lang === 'zh-TW'
          ? '你'
          : 'You');
  const speakerKey = msg.author.kind === 'agent' ? msg.author.agentId : msg.author.kind === 'system' ? '__lead__' : '__user__';
  const provider = msg.provider ?? msg.review?.lead?.provider;

  // Identify the reply's final answer text index (first text after last tool/thinking/plan, else last text).
  let lastWork = -1;
  for (let i = 0; i < msg.parts.length; i++) {
    const t = msg.parts[i]!.type;
    if (t === 'tool' || t === 'thinking' || t === 'plan') lastWork = i;
  }
  let answerPartIdx = -1;
  for (let i = lastWork + 1; i < msg.parts.length; i++) {
    if (msg.parts[i]!.type === 'text' && !isPassOnlyText((msg.parts[i] as { text: string }).text)) {
      answerPartIdx = i;
      break;
    }
  }
  if (answerPartIdx < 0) {
    for (let i = msg.parts.length - 1; i >= 0; i--) {
      if (msg.parts[i]!.type === 'text' && !isPassOnlyText((msg.parts[i] as { text: string }).text)) {
        answerPartIdx = i;
        break;
      }
    }
  }

  const utterances: SpeechUtterance[] = [];
  const answerTexts: string[] = [];
  const detailTexts: string[] = [];
  const actionTexts: string[] = [];

  for (let i = 0; i < msg.parts.length; i++) {
    const p = msg.parts[i]!;
    if (p.type === 'text') {
      if (isPassOnlyText(p.text)) continue;
      const isAnswer = i >= answerPartIdx && answerPartIdx >= 0;
      const layer: SpokenLayer = isAnswer ? 'know' : 'detail';
      if (!ttsSegmentSpoken(layer, depth)) continue;
      const spoken = markdownToSpoken(p.text, lang);
      if (!spoken) continue;
      if (isAnswer) answerTexts.push(spoken);
      else detailTexts.push(spoken);
    } else {
      const summary = summarizePartForSpeech(p, speakerName, lang);
      if (!summary) continue;
      if (!ttsSegmentSpoken(summary.layer, depth)) continue;
      if (!summary.text.trim()) continue;
      if (summary.layer === 'act') actionTexts.push(summary.text);
      else if (summary.layer === 'know') answerTexts.push(summary.text);
      else detailTexts.push(summary.text);
    }
  }

  // Lead review message summary
  if (msg.review?.summary && ttsSegmentSpoken('know', depth)) {
    const spoken = markdownToSpoken(msg.review.summary, lang);
    if (spoken) answerTexts.push(spoken);
  }

  // Note changed files briefly if present
  const changedFiles = msg.changes?.reduce((sum, c) => sum + c.files.length, 0) ?? 0;
  if (changedFiles > 0 && ttsSegmentSpoken('know', depth)) {
    const fileNote =
      lang === 'zh-TW' ? `另外修改了 ${changedFiles} 個檔案。` : `Also modified ${changedFiles} file${changedFiles === 1 ? '' : 's'}.`;
    answerTexts.push(fileNote);
  }

  // In full mode, read detail notes before the conclusion (chronological); in focus mode they are omitted.
  const combinedMain = [...detailTexts, ...answerTexts].join('\n').trim();
  if (combinedMain) {
    utterances.push({
      id: `${msg.id}:answer`,
      messageId: msg.id,
      speakerKey,
      speakerName,
      provider,
      kind: 'answer',
      text: combinedMain,
    });
  }

  if (actionTexts.length > 0) {
    utterances.push({
      id: `${msg.id}:action`,
      messageId: msg.id,
      speakerKey,
      speakerName,
      provider,
      kind: 'action',
      text: actionTexts.join('\n'),
    });
  }

  if (msg.status === 'error' && msg.error) {
    const errText =
      lang === 'zh-TW'
        ? `${speakerName} 回覆時發生錯誤：${scrubSecretsForSpeech(msg.error, lang)}`
        : `${speakerName} encountered an error: ${scrubSecretsForSpeech(msg.error, lang)}`;
    utterances.push({
      id: `${msg.id}:error`,
      messageId: msg.id,
      speakerKey,
      speakerName,
      provider,
      kind: 'action',
      text: errText,
    });
  }

  if (opts.includeSpeakerIntro !== false && utterances.length > 0 && (msg.author.kind === 'agent' || Boolean(msg.review))) {
    const intro = formatSpeakerIntro({ speakerName, provider, lang });
    if (intro) {
      utterances[0] = { ...utterances[0]!, text: `${intro}\n${utterances[0]!.text}` };
    }
  }

  return utterances;
}

/** Incremental cursor tracking how much of a streaming message has already been emitted to TTS. */
export interface StreamSpeechCursor {
  textOffsets: Record<number, number>;
  emittedParts: Set<number>;
  flushed: boolean;
}

export function createStreamSpeechCursor(): StreamSpeechCursor {
  return { textOffsets: {}, emittedParts: new Set(), flushed: false };
}

const STREAM_CLOSERS = new Set(['」', '』', '”', '’', '）', ')', '》', '】', '"', "'"]);
const STREAM_CJK_ENDS = new Set(['。', '！', '？', '；']);
const STREAM_CJK_SOFT = new Set(['，', '、', '：']);
const STREAM_CONTROL_TAGS = new Set(['secret', 'command', 'ui', 'steps', 'task', 'memory', 'schedule', 'handoff', 'progress']);

function fencePrefix(trimmed: string): { ch: '`' | '~'; len: number; info: string } | undefined {
  const first = trimmed[0];
  if (first !== '`' && first !== '~') return undefined;
  let len = 0;
  while (len < trimmed.length && trimmed[len] === first) len++;
  if (len < 3) return undefined;
  const info = trimmed.slice(len);
  // CommonMark: backtick info strings cannot contain backticks (prevents inline ```foo``` false positives).
  if (first === '`' && info.includes('`')) return undefined;
  return { ch: first, len, info };
}

function isTableLikeLine(trimmed: string): boolean {
  return trimmed.startsWith('|') || (trimmed.endsWith('|') && trimmed.includes('|'));
}

/** O(1)-amortized check for a numbered list marker (`^\s*\d+\.`) on a single line; returns the `.` index in `slice` or -1. */
function orderedListDotIndex(slice: string, lineStart: number, lineEnd: number): number {
  let k = lineStart;
  while (k < lineEnd && (slice[k] === ' ' || slice[k] === '\t')) k++;
  const digitStart = k;
  while (k < lineEnd && k - digitStart < 6 && slice[k]! >= '0' && slice[k]! <= '9') k++;
  if (k > digitStart && k < lineEnd && slice[k] === '.') return k;
  return -1;
}

/** Matches an opening or closing Relay XML control tag at `slice[idx]` (which must be `'<'`). */
function scanControlTagAt(
  slice: string,
  idx: number,
  limit: number,
): { kind: 'open' | 'close' | 'self'; tag: string; end: number } | undefined {
  let k = idx + 1;
  if (k >= limit) return undefined;
  const isClose = slice[k] === '/';
  if (isClose) k++;
  const nameStart = k;
  while (k < limit && k - nameStart < 16) {
    const c = slice.charCodeAt(k);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) k++;
    else break;
  }
  if (k === nameStart) return undefined;
  const tag = slice.slice(nameStart, k).toLowerCase();
  if (!STREAM_CONTROL_TAGS.has(tag)) return undefined;
  if (k < limit) {
    const sep = slice[k]!;
    if (sep !== '>' && sep !== '/' && sep !== ' ' && sep !== '\t' && sep !== '\n' && sep !== '\r') return undefined;
  }
  // Find the tag's closing `>` within a bounded header window (or hold as unclosed if incomplete).
  const closeGt = slice.indexOf('>', k);
  if (closeGt === -1 || closeGt >= limit) {
    return { kind: isClose ? 'close' : 'open', tag, end: limit };
  }
  if (isClose) return { kind: 'close', tag, end: closeGt + 1 };
  let beforeGt = closeGt - 1;
  while (beforeGt >= k && (slice[beforeGt] === ' ' || slice[beforeGt] === '\t')) beforeGt--;
  if (slice[beforeGt] === '/') return { kind: 'self', tag, end: closeGt + 1 };
  return { kind: 'open', tag, end: closeGt + 1 };
}

function isPemBeginLine(trimmed: string): boolean {
  return trimmed.startsWith('-----BEGIN ') && trimmed.includes('PRIVATE KEY-----');
}

function isPemEndLine(trimmed: string): boolean {
  return trimmed.startsWith('-----END ') && trimmed.includes('PRIVATE KEY-----');
}

/**
 * Extracts newly completed, speakable sentence(s) from a streaming Markdown text buffer without
 * splitting inside unclosed fenced code blocks, Relay XML control tags (`<secret>`, `<command>`,
 * `<ui>`, etc.), PEM private keys, display math (`$$` / `\[`), Markdown tables, or partial `[PASS]`
 * tokens. Strictly O(N) linear-time scan from `prevOffset` (invariant: `prevOffset` is always
 * outside any open block).
 */
export function extractStreamingTextDelta(
  rawText: string,
  prevOffset: number,
  opts: { lang: Lang; flush?: boolean },
): { text: string; nextOffset: number } {
  const start = Math.max(0, Math.min(prevOffset, rawText.length));
  if (start >= rawText.length) return { text: '', nextOffset: start };

  if (opts.flush) {
    if (start === 0 && isPassOnlyText(rawText)) return { text: '', nextOffset: rawText.length };
    const spoken = markdownToSpoken(rawText.slice(start), opts.lang);
    return { text: spoken, nextOffset: rawText.length };
  }

  // Hold back while the start of the message could still turn out to be `[PASS]`.
  if (start === 0) {
    const lead = rawText.trimStart();
    if (lead.length > 0 && lead.length <= 6 && '[PASS]'.startsWith(lead.toUpperCase())) {
      return { text: '', nextOffset: 0 };
    }
  }

  const slice = rawText.slice(start);
  const effectiveLang = detectTextLang(slice, opts.lang);
  const minChars = effectiveLang === 'zh-TW' ? 8 : 20;
  const softMax = effectiveLang === 'zh-TW' ? 52 : 120;

  let fenceChar: '`' | '~' | '' = '';
  let fenceLen = 0;
  let openXmlTag = '';
  let inPem = false;
  let mathCloser: '$$' | '\\]' | '' = '';
  let inTable = false;
  let lastSafeBoundary = 0;
  let nonWsSinceBoundary = 0;

  const advanceBoundary = (next: number) => {
    if (next > lastSafeBoundary) {
      lastSafeBoundary = next;
      nonWsSinceBoundary = 0;
    }
  };

  let pos = 0;
  while (pos < slice.length) {
    const nl = slice.indexOf('\n', pos);
    const hasNewline = nl !== -1;
    const lineEnd = hasNewline ? nl : slice.length;
    const afterLine = hasNewline ? nl + 1 : slice.length;
    const line = slice.slice(pos, lineEnd);
    const trimmed = line.trim();

    // 1. Inside an unclosed fenced code block
    if (fenceChar) {
      if (hasNewline) {
        const fp = fencePrefix(trimmed);
        if (fp && fp.ch === fenceChar && fp.len >= fenceLen && trimmed.length === fp.len) {
          fenceChar = '';
          fenceLen = 0;
          if (!openXmlTag && !inPem && !mathCloser) advanceBoundary(afterLine);
        }
      }
      pos = afterLine;
      continue;
    }

    // 2. Inside an unclosed PEM private key block
    if (inPem) {
      if (hasNewline && isPemEndLine(trimmed)) {
        inPem = false;
        if (!openXmlTag && !mathCloser) advanceBoundary(afterLine);
      }
      pos = afterLine;
      continue;
    }
    if (!openXmlTag && !mathCloser && isPemBeginLine(trimmed)) {
      if (inTable) {
        inTable = false;
        advanceBoundary(pos);
      }
      inPem = true;
      pos = afterLine;
      continue;
    }

    // 3. Fenced code block opener, pipe tables, blank lines & headings (only outside XML/math blocks)
    if (!openXmlTag && !mathCloser) {
      const openFence = fencePrefix(line.trimStart());
      if (openFence) {
        if (inTable) {
          inTable = false;
          advanceBoundary(pos);
        }
        fenceChar = openFence.ch;
        fenceLen = openFence.len;
        pos = afterLine;
        continue;
      }

      if (isTableLikeLine(trimmed)) {
        inTable = true;
        pos = afterLine;
        continue;
      }
      if (inTable) {
        inTable = false;
        advanceBoundary(pos);
      }

      if (trimmed === '') {
        if (hasNewline && pos > 0) advanceBoundary(afterLine);
        pos = afterLine;
        continue;
      }

      if (hasNewline && trimmed.startsWith('#')) {
        advanceBoundary(afterLine);
        pos = afterLine;
        continue;
      }
    }

    // 4. Character scan on the current line (tracks XML control blocks, display math, and sentence endings in O(N)).
    const listDot = !openXmlTag && !mathCloser ? orderedListDotIndex(slice, pos, lineEnd) : -1;
    for (let j = pos; j < lineEnd; j++) {
      const ch = slice[j]!;

      // Inside an open Relay XML control tag (`<secret>...</secret>`, `<ui>...</ui>`, etc.)
      if (openXmlTag) {
        if (ch === '<' && slice[j + 1] === '/') {
          const tagInfo = scanControlTagAt(slice, j, slice.length);
          if (tagInfo && tagInfo.kind === 'close' && tagInfo.tag === openXmlTag && tagInfo.end <= slice.length) {
            if (slice[tagInfo.end - 1] === '>') {
              openXmlTag = '';
              advanceBoundary(tagInfo.end);
              j = tagInfo.end - 1;
              continue;
            }
          }
        }
        continue;
      }

      // Inside display math (`$$...$$` or `\[...\]`)
      if (mathCloser) {
        if (mathCloser === '$$' && ch === '$' && j + 1 < lineEnd && slice[j + 1] === '$') {
          mathCloser = '';
          j++;
          continue;
        }
        if (mathCloser === '\\]' && ch === '\\' && j + 1 < lineEnd && slice[j + 1] === ']') {
          mathCloser = '';
          j++;
          continue;
        }
        continue;
      }

      // Check for Relay XML control tag opener
      if (ch === '<') {
        const tagInfo = scanControlTagAt(slice, j, slice.length);
        if (tagInfo) {
          if (tagInfo.kind === 'open') {
            openXmlTag = tagInfo.tag;
            j = Math.min(lineEnd, tagInfo.end) - 1;
            continue;
          }
          if (tagInfo.kind === 'self') {
            j = Math.min(lineEnd, tagInfo.end) - 1;
            continue;
          }
        }
      }

      // Check for display math opener
      if (ch === '$' && j + 1 < lineEnd && slice[j + 1] === '$') {
        mathCloser = '$$';
        j++;
        continue;
      }
      if (ch === '\\' && j + 1 < lineEnd && slice[j + 1] === '[') {
        mathCloser = '\\]';
        j++;
        continue;
      }

      if (ch !== ' ' && ch !== '\t' && ch !== '\r') nonWsSinceBoundary++;

      let isEnd = false;
      if (STREAM_CJK_ENDS.has(ch)) {
        isEnd = true;
      } else if ((ch === '.' || ch === '!' || ch === '?') && j + 1 < slice.length && /\s/.test(slice[j + 1]!)) {
        if (j !== listDot) isEnd = true;
      } else if (j - lastSafeBoundary >= softMax) {
        if (STREAM_CJK_SOFT.has(ch) || ((ch === ',' || ch === ';') && j + 1 < slice.length && slice[j + 1] === ' ')) {
          isEnd = true;
        }
      }
      if (isEnd) {
        let endIdx = j + 1;
        while (endIdx < lineEnd && STREAM_CLOSERS.has(slice[endIdx]!)) {
          nonWsSinceBoundary++;
          endIdx++;
        }
        if (nonWsSinceBoundary >= (STREAM_CJK_ENDS.has(ch) ? 4 : minChars)) {
          advanceBoundary(endIdx);
        }
        j = endIdx - 1;
      }
    }

    pos = afterLine;
  }

  if (lastSafeBoundary <= 0) return { text: '', nextOffset: start };
  const spoken = markdownToSpoken(slice.slice(0, lastSafeBoundary), opts.lang);
  return { text: spoken, nextOffset: start + lastSafeBoundary };
}

/**
 * Extracts newly ready spoken segments from a live streaming (or just-finished) agent message,
 * respecting `focus` vs `full` speech depth via `ttsSegmentSpoken()` and never speaking secret cards
 * or raw thinking traces. Mutates `cursor` in place so each sentence/part is emitted at most once.
 */
export function extractStreamingMessageDelta(
  msg: SpeakableMessage,
  cursor: StreamSpeechCursor,
  opts: { lang: Lang; depth: TtsSpeechDepth; speakerName?: string; leadLabel?: string; finished?: boolean },
): string[] {
  const { lang, depth } = opts;
  const finished = Boolean(opts.finished || msg.status === 'done' || msg.status === 'error');
  const speakerName =
    opts.speakerName ??
    (msg.author.kind === 'agent'
      ? msg.agentName || msg.author.agentId
      : msg.author.kind === 'system'
        ? opts.leadLabel || (lang === 'zh-TW' ? '首席成員' : 'Lead member')
        : lang === 'zh-TW'
          ? '你'
          : 'You');
  const out: string[] = [];

  for (let i = 0; i < msg.parts.length; i++) {
    const p = msg.parts[i]!;
    if (p.type === 'text') {
      const isActiveTail = i === msg.parts.length - 1 && !finished;
      const prev = cursor.textOffsets[i] ?? 0;
      const delta = extractStreamingTextDelta(p.text, prev, { lang, flush: !isActiveTail });
      cursor.textOffsets[i] = delta.nextOffset;
      if (delta.text) out.push(delta.text);
    } else {
      if (cursor.emittedParts.has(i)) continue;
      // Wait for tool parts to complete before summarizing them in `full` mode.
      if (p.type === 'tool' && p.status === 'running' && !finished) continue;
      cursor.emittedParts.add(i);
      const summary = summarizePartForSpeech(p, speakerName, lang);
      if (!summary || !summary.text.trim()) continue;
      if (!ttsSegmentSpoken(summary.layer, depth)) continue;
      out.push(summary.text.trim());
    }
  }

  if (finished && !cursor.flushed) {
    cursor.flushed = true;
    if (msg.review?.summary && ttsSegmentSpoken('know', depth)) {
      const spoken = markdownToSpoken(msg.review.summary, lang);
      if (spoken) out.push(spoken);
    }
    const changedFiles = msg.changes?.reduce((sum, c) => sum + c.files.length, 0) ?? 0;
    if (changedFiles > 0 && ttsSegmentSpoken('know', depth)) {
      out.push(
        lang === 'zh-TW' ? `另外修改了 ${changedFiles} 個檔案。` : `Also modified ${changedFiles} file${changedFiles === 1 ? '' : 's'}.`,
      );
    }
    if (msg.status === 'error' && msg.error) {
      out.push(
        lang === 'zh-TW'
          ? `${speakerName} 回覆時發生錯誤：${scrubSecretsForSpeech(msg.error, lang)}`
          : `${speakerName} encountered an error: ${scrubSecretsForSpeech(msg.error, lang)}`,
      );
    }
  }

  return out;
}

/** Whether a message is eligible for hands-free auto-read (checked against `ttsMayAutoPlay`). */
export function messageHasSpeakableReply(msg: SpeakableMessage, lang: Lang, depth: TtsSpeechDepth): boolean {
  if (msg.author.kind !== 'agent') return false;
  if (msg.status !== 'done' && msg.status !== 'error') return false;
  return extractMessageSpeech(msg, { lang, depth }).length > 0;
}

/** Builds a deterministic spoken round digest script (used by FocusDigest "Listen" and as Phase 3 briefing fallback). */
export function buildRoundDigestScript(opts: {
  lang: Lang;
  needs: readonly string[];
  reviewSummary?: string;
  memberLines: readonly { name: string; text: string }[];
}): string {
  const { lang, needs, reviewSummary, memberLines } = opts;
  const parts: string[] = [];
  if (needs.length > 0) {
    const header =
      lang === 'zh-TW'
        ? `目前有 ${needs.length} 件事需要你處理。`
        : `There ${needs.length === 1 ? 'is 1 item' : `are ${needs.length} items`} that need your attention.`;
    parts.push(`${header} ${needs.map((n) => scrubSecretsForSpeech(n, lang)).join(lang === 'zh-TW' ? '；' : '. ')}`);
  }
  if (reviewSummary?.trim()) {
    const clean = markdownToSpoken(reviewSummary, lang);
    if (clean) {
      parts.push(lang === 'zh-TW' ? `首席成員審閱摘要：${clean}` : `Lead member review summary: ${clean}`);
    }
  }
  if (memberLines.length > 0) {
    for (const m of memberLines) {
      const clean = markdownToSpoken(m.text, lang);
      if (clean) {
        parts.push(lang === 'zh-TW' ? `${m.name} 說：${clean}` : `${m.name} says: ${clean}`);
      }
    }
  }
  return parts.join('\n');
}

/**
 * Extracts the latest round of a conversation into a secret-scrubbed, bounded text payload
 * for Phase 3 LLM oral briefing generation (or rule-based fallback).
 */
export function buildOralBriefingContext(
  messages: readonly ChatMessage[],
  lang: Lang,
  maxChars = 12_000,
): {
  promptContext: string;
  fallbackScript: string;
  hasContent: boolean;
  secretsScrubbed: boolean;
} {
  // Find the latest user message that started a round (non-queued).
  let startIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author.kind === 'user' && !m.queued) {
      startIdx = i;
      break;
    }
  }
  const roundMsgs = startIdx >= 0 ? messages.slice(startIdx) : messages.slice(-6);
  const questionMsg = startIdx >= 0 ? messages[startIdx] : undefined;
  const questionText =
    questionMsg?.parts
      .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
      .map((p) => markdownToSpoken(p.text, lang))
      .join(' ')
      .slice(0, 600) ?? '';

  const needs: string[] = [];
  const memberLines: { name: string; text: string }[] = [];
  let reviewSummary: string | undefined;
  const blocks: string[] = [];

  if (questionText) blocks.push(`User request: ${questionText}`);

  for (const m of roundMsgs) {
    if (m.author.kind === 'user') continue;
    if (m.status === 'streaming') continue;
    const utterances = extractMessageSpeech(m, { lang, depth: 'focus', includeSpeakerIntro: false });
    for (const u of utterances) {
      if (u.kind === 'action') {
        needs.push(u.text);
        blocks.push(`[Needs user] ${u.text}`);
      } else if (m.author.kind === 'system' && m.review) {
        reviewSummary = u.text;
        blocks.push(`[Lead review] ${u.text}`);
      } else if (m.author.kind === 'agent') {
        const firstLine = u.text.split(/\n/)[0]?.slice(0, 220) ?? u.text.slice(0, 220);
        memberLines.push({ name: u.speakerName, text: firstLine });
        blocks.push(`[Member ${u.speakerName}] ${u.text.slice(0, 2000)}`);
      }
    }
  }

  const rawContext = blocks.join('\n\n').slice(0, maxChars);
  const promptContext = scrubSecretsForSpeech(rawContext, lang);
  const fallbackScript = buildRoundDigestScript({ lang, needs, reviewSummary, memberLines });
  const hasContent = Boolean(fallbackScript.trim() || blocks.length > (questionText ? 1 : 0));
  const secretsScrubbed = !containsLikelySecret(promptContext);

  return { promptContext, fallbackScript, hasContent, secretsScrubbed };
}

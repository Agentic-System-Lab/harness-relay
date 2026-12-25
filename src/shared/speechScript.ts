import { splitAsk } from './ask';
import { withoutHandoffBlocks } from './handoffs';
import { withoutMemoryBlocks } from './memory';
import { withoutScheduleBlocks } from './scheduleProposal';
import { withoutStepsTail } from './steps';
import { withoutTaskBlocks } from './task';
import { withoutProgressTail } from './tracking';
import {
  TTS_MAX_CHARS,
  TTS_OPENAI_VOICES,
  type ChatMessage,
  type Lang,
  type MessagePart,
  type TtsEngineMode,
  type TtsSpeechDepth,
} from './types';
import { withoutGenerativeUiStreaming } from './ui';

/*
 * Pure voice-output (TTS) speech script builder, secret scrubber, chunker, speaker-voice mapper,
 * and formally verified safety gates (mirrored in `bend/voice_output.bend`, `LAWS.bend`, `PROOF.bend`).
 */

// --- 1. Formally verified gates (mirror `bend/voice_output.bend`) ------------

export type SpokenLayer = 'act' | 'secret-act' | 'know' | 'detail';

/** Mirrors `tts_segment_spoken` in `bend/voice_output.bend`. */
export function ttsSegmentSpoken(layer: SpokenLayer, depth: TtsSpeechDepth): boolean {
  if (layer === 'secret-act') return false;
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

// --- 2. Secret detection & scrubbing -----------------------------------------

/** Patterns that look like high-entropy API keys, tokens or PEM private keys. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{24,}\b/gi,
];

/** Returns true if `text` contains any unmasked credential-like pattern or raw `<secret>` tag. */
export function containsLikelySecret(text: string): boolean {
  if (/<secret\b/i.test(text)) return true;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  return false;
}

/** Replaces any secret-like patterns with a safe spoken placeholder. */
export function scrubSecretsForSpeech(text: string, lang: Lang): string {
  const placeholder = lang === 'zh-TW' ? '（已隱藏機密內容）' : '(redacted secret)';
  let out = text.replace(/<secret\b[^>]*>[\s\S]*?<\/secret>/gi, '');
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, placeholder);
  }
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

/** Replaces Markdown pipe tables with a concise spoken summary. */
function replaceMarkdownTables(text: string, lang: Lang): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(next)) {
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
  s = withoutStepsTail(s);
  s = withoutMemoryBlocks(s);
  s = withoutTaskBlocks(s);
  s = withoutProgressTail(s);
  s = withoutScheduleBlocks(s);
  s = withoutGenerativeUiStreaming(s).text;
  s = splitAsk(s).text;
  s = s.replace(/^\s*\[PASS\]\s*$/gm, '');
  return s;
}

/**
 * Converts technical Markdown into clean, natural spoken prose.
 * Replaces code blocks, tables, math, URLs, and deep paths with listener-friendly equivalents,
 * strips all internal relay blocks, and scrubs secret-like patterns.
 */
export function markdownToSpoken(markdown: string, lang: Lang): string {
  if (!markdown.trim()) return '';
  let s = stripRelayControlBlocks(markdown);
  s = scrubSecretsForSpeech(s, lang);

  // Replace fenced code blocks first so their contents are never parsed as Markdown or tables.
  s = s.replace(/^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm, (_m, _fence, info: string, body: string) => {
    return `\n${describeCodeBlock(info, body, lang)}\n`;
  });
  // Unclosed trailing fence (e.g., partial stream or truncated reply)
  s = s.replace(/^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*)$/gm, (_m, _fence, info: string, body: string) => {
    return `\n${describeCodeBlock(info, body, lang)}\n`;
  });

  // Display math blocks (`$$...$$` or `\[...\]`)
  const mathNote = lang === 'zh-TW' ? '這裡附了一條數學式。' : 'There is a math equation here.';
  s = s.replace(/\$\$[\s\S]*?\$\$/g, `\n${mathNote}\n`);
  s = s.replace(/^\\\[[\s\S]*?\\\]$/gm, `\n${mathNote}\n`);

  // Tables
  s = replaceMarkdownTables(s, lang);

  // Images and links: keep readable label
  s = s.replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, (_, alt: string) => (alt.trim() ? alt.trim() : lang === 'zh-TW' ? '圖片' : 'image'));
  s = s.replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1');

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

  // Inline code, emphasis, strikethrough, HTML tags
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/`+/g, '');
  s = s.replace(/~~([^\n~]+)~~/g, '$1');
  s = s.replace(/\*\*([^\n*]+)\*\*/g, '$1');
  s = s.replace(/(?<![\p{L}\p{N}_])__([^\n_]+)__(?![\p{L}\p{N}_])/gu, '$1');
  s = s.replace(/(?<![\w*])\*([^\s*][^\n*]*?)\*(?![\w*])/g, '$1');
  s = s.replace(/(?<![\p{L}\p{N}_])_([^\s_][^\n_]*?)_(?![\p{L}\p{N}_])/gu, '$1');
  s = s.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?>/g, '');

  // Final secret pass & whitespace normalization
  s = scrubSecretsForSpeech(s, lang);
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

// --- 4. Sentence chunker for low-latency streaming playback ------------------

/** Splits prose into natural chunks up to `maxChars` so chunk 1 plays immediately while chunk 2 prefetches. */
export function splitIntoSpeechChunks(text: string, maxChars = 240): string[] {
  const limit = Math.max(40, Math.min(maxChars, TTS_MAX_CHARS));
  const clean = text.trim();
  if (!clean) return [];
  const paragraphs = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const sentences: string[] = [];
  for (const para of paragraphs) {
    // Split after CJK sentence-end punctuation or Latin sentence-end + whitespace.
    const parts = para.split(/(?<=[。！？；])|(?<=[.!?;])\s+/);
    for (const part of parts) {
      const s = part.trim();
      if (!s) continue;
      if (s.length <= limit) {
        sentences.push(s);
      } else {
        // Long sentence without period: split on commas/clauses, then hard-split if still over limit.
        const clauses = s.split(/(?<=[，、,])\s*/);
        let cur = '';
        for (const c of clauses) {
          if (!c) continue;
          if (cur && cur.length + c.length + 1 > limit) {
            sentences.push(cur.trim());
            cur = c;
          } else {
            cur = cur ? `${cur} ${c}` : c;
          }
          while (cur.length > limit) {
            sentences.push(cur.slice(0, limit).trim());
            cur = cur.slice(limit).trim();
          }
        }
        if (cur.trim()) sentences.push(cur.trim());
      }
    }
  }
  // Pack tiny adjacent sentences together up to `limit` for natural cadence without excessive API requests.
  const chunks: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (!buf) {
      buf = s;
    } else if (buf.length + s.length + 1 <= limit) {
      buf = `${buf} ${s}`;
    } else {
      chunks.push(buf);
      buf = s;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

// --- 5. Deterministic multi-speaker voice assignment -------------------------

/** Distinct Mandarin/bilingual Kokoro v1.1 speaker IDs (female & male zh + bilingual voices). */
export const KOKORO_ZH_SPEAKER_IDS = [45, 50, 56, 61, 48, 53, 64, 70] as const;

/** Distinct English Kokoro v1.1 speaker IDs (American & British female/male voices). */
export const KOKORO_EN_SPEAKER_IDS = [0, 3, 11, 14, 17, 21, 25, 29] as const;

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
      return part.text.trim()
        ? {
            layer: 'detail',
            text: markdownToSpoken(part.text, lang),
          }
        : undefined;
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
 * Extracts spoken utterances from a single chat message, respecting Focus Reading's
 * `act` / `know` / `detail` layering and `ttsSegmentSpoken()` safety rules.
 */
export function extractMessageSpeech(
  msg: SpeakableMessage,
  opts: { lang: Lang; depth: TtsSpeechDepth; speakerName?: string; leadLabel?: string },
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
  const provider = msg.provider;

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

  return utterances;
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
    const utterances = extractMessageSpeech(m, { lang, depth: 'focus' });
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

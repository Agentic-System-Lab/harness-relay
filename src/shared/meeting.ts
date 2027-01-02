// Pure meeting-notes helpers shared by the server and the web client (no DOM or Node imports).

import {
  LANGS,
  MEETING_LIMITS,
  type ChatMessage,
  type Lang,
  type MeetingSegment,
  type MeetingSummaryRunner,
  type MeetingSummaryTemplate,
  type MeetingView,
  type TranscriptFileError,
  type TranscriptUploadResult,
} from './types';
import { replaceLinks } from './links';

/** Formats a millisecond offset as `MM:SS`, or `H:MM:SS` once an hour has passed. */
export function formatMeetingTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Parses `MM:SS` or `H:MM:SS` into milliseconds, or undefined when invalid. */
export function parseMeetingTime(text: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = m[3] !== undefined ? Number(m[3]) : undefined;
  if (c !== undefined) {
    if (b >= 60 || c >= 60) return undefined;
    return (a * 3600 + b * 60 + c) * 1000;
  }
  if (b >= 60) return undefined;
  return (a * 60 + b) * 1000;
}

/** Label shown for a segment's speaker (platform speaker name when imported, diarized `speaker:<n>`, else Me / Others). */
export function segmentSpeakerLabel(seg: Pick<MeetingSegment, 'stream' | 'speaker'>, lang: Lang): string {
  const raw = seg.speaker?.trim();
  if (raw) {
    const m = /^speaker:(\d+)$/.exec(raw);
    if (m) {
      if (lang === 'zh-TW') return seg.stream === 'me' ? `講者 ${m[1]}` : `對方 ${m[1]}`;
      return `Speaker ${m[1]}`;
    }
    return raw;
  }
  if (lang === 'zh-TW') return seg.stream === 'me' ? '我' : '對方';
  return seg.stream === 'me' ? 'Me' : 'Others';
}

/** Formats one transcript segment line with timestamp, speaker and optional star marker. */
export function formatSegmentLine(seg: MeetingSegment, lang: Lang): string {
  const time = formatMeetingTime(seg.startMs);
  if (seg.gap) {
    const end = formatMeetingTime(seg.endMs);
    return lang === 'zh-TW' ? `[${time}–${end}] （轉寫落後，這段已略過）` : `[${time}–${end}] (transcription fell behind; gap)`;
  }
  const star = seg.starred ? '★ ' : '';
  return `[${time}] ${star}${segmentSpeakerLabel(seg, lang)}: ${seg.text}`;
}

/**
 * Formats transcript segments after `sinceSeq` (exclusive) within `maxChars`. Keeps the newest lines
 * when the range exceeds `maxChars` and marks `truncated: true`.
 */
export function formatTranscriptWindow(
  segments: readonly MeetingSegment[],
  options: { sinceSeq?: number; maxChars?: number; lang?: Lang } = {},
): { text: string; truncated: boolean; count: number } {
  const { sinceSeq = -1, maxChars = MEETING_LIMITS.maxTranscriptPromptChars, lang = 'en' } = options;
  const fresh = segments.filter((s) => s.seq > sinceSeq);
  if (!fresh.length) return { text: '', truncated: false, count: 0 };
  const lines = fresh.map((s) => formatSegmentLine(s, lang));
  let total = 0;
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    const add = line.length + (kept.length ? 1 : 0);
    if (kept.length > 0 && total + add > maxChars) {
      return { text: kept.reverse().join('\n'), truncated: true, count: kept.length };
    }
    kept.push(line);
    total += add;
  }
  return { text: kept.reverse().join('\n'), truncated: false, count: kept.length };
}

const MENTION_PATTERN =
  /[？?]|(?:下週|明天|期限|截止|麻煩你|你覺得|請問|決定|待辦|負責人|action item|follow[- ]?up|deadline|can you|could you|what do you think)/i;

/** Lightweight heuristic marking transcript segments likely asking a question or naming a follow-up. */
export function segmentLooksActionable(seg: Pick<MeetingSegment, 'stream' | 'text' | 'gap'>): boolean {
  if (seg.gap || seg.stream === 'me') return false;
  return MENTION_PATTERN.test(seg.text);
}

/** Bilingual transparency notices users can paste into a call's chat (local transcription). */
export const MEETING_NOTICE_TEXT: Record<Lang, string> = {
  'zh-TW': '我正在本機使用會議筆記工具整理摘要與待辦，音訊不離開我的電腦，會後會分享摘要給大家。',
  en: 'I am taking local meeting notes on my computer (audio stays on device) and will share the summary and action items afterwards.',
};

/** Transparency notice matching the active speech engine (local vs. cloud service). */
export function meetingNoticeText(lang: Lang, cloudLabel?: string): string {
  if (!cloudLabel) return MEETING_NOTICE_TEXT[lang];
  return lang === 'zh-TW'
    ? `我正在使用會議筆記工具整理摘要與待辦（語音透過 ${cloudLabel} 轉寫），會後會分享摘要給大家。`
    : `I am taking meeting notes to capture a summary and action items (speech transcribed via ${cloudLabel}) and will share the notes afterwards.`;
}

/**
 * `Name: text`: the spaces after the colon taken all at once (`(?=(\s*))\2`), since giving them back one at a time
 * to `.+`, which cannot pass a line break, could only fail again: tried every way, a line of spaces before a line
 * break took the square of its length.
 */
const SPEAKER = /^([^:：]{1,40})[:：](?=(\s*))\2(.+)$/;

/** File extensions accepted when uploading a meeting transcript file. */
export const MEETING_IMPORT_EXTENSIONS = ['.vtt', '.srt', '.txt', '.md'] as const;

/** Value for `<input type="file" accept=…>` when uploading a transcript file. */
export const MEETING_IMPORT_ACCEPT = '.vtt,.srt,.txt,.md,text/vtt,text/plain,text/markdown,application/x-subrip';

const MEETING_IMPORT_MIME_TYPES = new Set([
  'text/vtt',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/x-subrip',
  'application/subrip',
]);

/**
 * Whether a file's name (or MIME type when the file has no extension) is a supported plain-text
 * transcript format (`.vtt`, `.srt`, `.txt`, `.md`). Dotfiles (e.g. `.env`) are always rejected.
 */
export function isTranscriptFileType(name: string, mimeType = ''): boolean {
  const trimmed = name.trim();
  const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const lower = (sep >= 0 ? trimmed.slice(sep + 1) : trimmed).toLowerCase();
  if (!lower || lower.startsWith('.')) return false;
  if (MEETING_IMPORT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  // A filename with an explicit extension that is not in the supported list (e.g. `.pdf`, `.mp3`, `.docx`) is rejected.
  const dot = lower.lastIndexOf('.');
  if (dot > 0 && dot < lower.length - 1) return false;
  const mime = mimeType.split(';', 1)[0]!.trim().toLowerCase();
  return MEETING_IMPORT_MIME_TYPES.has(mime);
}

/** Checks file name, MIME type and byte size before reading an uploaded transcript file into memory. */
export function validateTranscriptFileMeta(file: {
  name: string;
  size: number;
  type?: string;
}): Exclude<TranscriptFileError, 'binary' | 'multiple-files' | 'read-failed'> | null {
  if (!isTranscriptFileType(file.name, file.type)) return 'unsupported-type';
  if (!Number.isFinite(file.size) || file.size < 0 || file.size > MEETING_LIMITS.maxImportBytes) return 'too-large';
  if (file.size === 0) return 'empty';
  return null;
}

/** Decodes uploaded transcript bytes as UTF-16 (when BOM-marked) or UTF-8, stripping any leading BOM. */
export function decodeTranscriptBytes(bytes: Uint8Array): string {
  let text: string;
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes);
  } else if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(bytes);
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  return text.replace(/^\uFEFF/, '');
}

/**
 * Validates and decodes an uploaded transcript file (metadata + raw bytes).
 * Mirrors `transcript_upload_gate` in `bend/features.bend`.
 */
export function validateTranscriptUpload(file: { name: string; size: number; type?: string }, bytes: Uint8Array): TranscriptUploadResult {
  if (!isTranscriptFileType(file.name, file.type)) return { ok: false, reason: 'unsupported-type' };
  if (
    !Number.isFinite(file.size) ||
    file.size < 0 ||
    file.size > MEETING_LIMITS.maxImportBytes ||
    bytes.byteLength > MEETING_LIMITS.maxImportBytes
  ) {
    return { ok: false, reason: 'too-large' };
  }
  if (file.size === 0 || bytes.byteLength === 0) return { ok: false, reason: 'empty' };
  const text = decodeTranscriptBytes(bytes);
  if (text.includes('\u0000')) return { ok: false, reason: 'binary' };
  if (text.length > MEETING_LIMITS.maxImportChars) return { ok: false, reason: 'too-large' };
  const segments = parseImportedTranscript(text);
  if (!segments.length) return { ok: false, reason: 'empty' };
  return { ok: true, text, segmentCount: segments.length };
}

/** True when `text` consists solely of a WebVTT header and optional metadata/NOTE/STYLE/REGION blocks with no cues. */
function isHeaderOnlyWebVtt(text: string): boolean {
  const blocks = text.split(/\n{2,}/);
  const firstLines = blocks[0]!
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!firstLines.length || !/^WEBVTT(?:[ \t]|$)/i.test(firstLines[0]!)) return false;
  for (let i = 1; i < blocks.length; i++) {
    const first = blocks[i]!.trimStart();
    if (!first) continue;
    if (!/^(?:NOTE|STYLE|REGION)(?:[ \t\n]|$)/i.test(first)) return false;
  }
  return true;
}

/**
 * Parses pasted or uploaded plain text, WebVTT or SRT into structured segments for post-meeting import.
 */
export function parseImportedTranscript(
  raw: string,
): Array<{ stream: 'me' | 'them'; speaker?: string; startMs: number; endMs: number; text: string }> {
  const text = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!text) return [];
  const out: Array<{ stream: 'me' | 'them'; speaker?: string; startMs: number; endMs: number; text: string }> = [];

  // WebVTT / SRT cues
  const cueRe = /(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})/;
  if (cueRe.test(text)) {
    const blocks = text.split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const timeIdx = lines.findIndex((l) => cueRe.test(l));
      if (timeIdx < 0) continue;
      const m = cueRe.exec(lines[timeIdx]!)!;
      const startMs = (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + Number(m[4]);
      const endMs = (Number(m[5] ?? 0) * 3600 + Number(m[6]) * 60 + Number(m[7])) * 1000 + Number(m[8]);
      const body = lines
        .slice(timeIdx + 1)
        .join(' ')
        .trim();
      if (!body) continue;
      // VTT voice tag `<v Name>text</v>` (or `<v.class Name>text</v>`) or `Name: text`
      // One space, then the name (trimmed after): `\s+` before it tried each way of sharing the spaces with the name.
      const vTag = /^<v(?:\.[^>.\s]+)*\s([^>]+)>([\s\S]*?)(?:<\/v>)?$/i.exec(body);
      if (vTag) {
        const spoken = vTag[2]!.trim();
        if (!spoken) continue;
        const sp = vTag[1]!.trim();
        const stream = sp === '我' || sp.toLowerCase() === 'me' ? 'me' : 'them';
        out.push({ stream, speaker: stream === 'me' || !sp ? undefined : sp, startMs, endMs, text: spoken });
        continue;
      }
      const colon = SPEAKER.exec(body);
      if (colon) {
        const sp = colon[1]!.trim();
        const stream = sp === '我' || sp.toLowerCase() === 'me' ? 'me' : 'them';
        out.push({ stream, speaker: stream === 'me' ? undefined : sp, startMs, endMs, text: colon[3]!.trim() });
      } else {
        out.push({ stream: 'them', startMs, endMs, text: body });
      }
    }
    return out;
  }

  if (isHeaderOnlyWebVtt(text)) return [];

  // Line-by-line plain text with optional `[MM:SS]` and `Speaker: text`
  let cursorMs = 0;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let rest = line;
    let startMs = cursorMs;
    const ts = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?(?=(\s*))\2(.+)$/.exec(rest);
    if (ts) {
      const parsed = parseMeetingTime(ts[1]!);
      if (parsed !== undefined) {
        startMs = parsed;
        rest = ts[3]!.trim();
      }
    }
    const colon = SPEAKER.exec(rest);
    let speaker: string | undefined;
    let stream: 'me' | 'them' = 'them';
    if (colon) {
      const sp = colon[1]!.trim();
      if (sp === '我' || sp.toLowerCase() === 'me') stream = 'me';
      else speaker = sp;
      rest = colon[3]!.trim();
    }
    if (!rest) continue;
    const endMs = startMs + 5_000;
    out.push({ stream, speaker, startMs, endMs, text: rest });
    cursorMs = endMs;
  }
  return out;
}

const DEFAULT_MEETING_TITLES = new Set(['', '會議筆記', 'meeting notes']);
const GENERIC_SUMMARY_HEADINGS = new Set([
  '會議筆記',
  '會議紀錄',
  '會議紀要',
  '會議摘要',
  '一頁重點摘要',
  '重點摘要',
  '決策紀錄',
  '會後跟進摘要',
  'meeting notes',
  'meeting summary',
  'summary',
  'key takeaways',
  'decision log',
  'follow-up summary',
  'overview',
]);

/** Whether a conversation/meeting title is still the untouched default meeting title. */
export function isDefaultMeetingTitle(title: string | undefined): boolean {
  return DEFAULT_MEETING_TITLES.has((title ?? '').trim().toLowerCase());
}

/**
 * A heading without a summary word at its end and the spaces and separator before it (`… — Meeting Summary`): what
 * `/\s*[:：\-—|｜]?\s*(?:會議紀錄|會議紀要|會議摘要|Meeting\s+Summary|Meeting\s+Notes)$/i` took out, in linear time.
 * That expression tried every way of sharing a run of spaces between its two `\s*`, from each of them.
 */
function withoutSummaryWord(heading: string): string {
  const word = /(?:會議紀錄|會議紀要|會議摘要|Meeting\s+Summary|Meeting\s+Notes)$/i.exec(heading);
  if (!word) return heading;
  let start = word.index;
  const space = (i: number) => i > 0 && /\s/.test(heading[i - 1]!);
  while (space(start)) start--;
  if (start > 0 && ':：-—|｜'.includes(heading[start - 1]!)) start--;
  while (space(start)) start--;
  return heading.slice(0, start);
}

/**
 * Extracts a concise, specific meeting title from an AI-generated summary reply (first Markdown
 * heading or standalone bold title line), returning `undefined` when only generic headings appear.
 */
export function extractMeetingSummaryTitle(replyText: string): string | undefined {
  const headingMatches = [...replyText.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]!.trim());
  if (!headingMatches.length) {
    const bold = replyText.match(/^\*\*([^*\n]{4,80})\*\*\s*$/m);
    if (bold) headingMatches.push(bold[1]!.trim());
  }
  for (const raw of headingMatches) {
    let cleaned = withoutSummaryWord(
      replaceLinks(raw, (_link, words) => words, { image: false, empty: false })
        .replace(/[*_`~]/g, '')
        // Spaces before a time only from where they start: tried from each of a run of them, its square.
        .replace(/(?:(?<!\s)\s+)?\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/g, ' ')
        .replace(/^(?:會議紀錄|會議紀要|會議摘要|會議筆記|Meeting\s+Summary|Meeting\s+Notes|Summary)\s*[:：\-—|｜]\s*/i, ''),
    )
      // Quotes at the start, then at the end from where they start (from each of a run of them, its square).
      .replace(/^["'「『【]+/, '')
      .replace(/(?<!["'」』】])["'」』】]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2) continue;
    if (GENERIC_SUMMARY_HEADINGS.has(cleaned.toLowerCase())) continue;
    if (cleaned.length > 60) cleaned = cleaned.slice(0, 59).trimEnd() + '…';
    return cleaned;
  }
  return undefined;
}

/**
 * The title a meeting summary's run gives its chat, from the finished member replies after the summary
 * request: the latest one that opens with a `#` heading, as the summary prompt asks, else the latest one
 * with a title of its own anywhere (`extractMeetingSummaryTitle`). A last member who only comments (under
 * a `## …` of its own, say) or passes leaves the summary's heading to the one before it.
 */
export function meetingSummaryTitleFrom(messages: readonly ChatMessage[]): string | undefined {
  const replies = messages
    .filter((m) => m.author.kind === 'agent' && m.status === 'done')
    .map((m) =>
      m.parts
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
    .reverse();
  const opensWithHeading = (text: string) => /^#[ \t]+\S/.test(text);
  for (const text of replies.filter(opensWithHeading)) {
    const title = extractMeetingSummaryTitle(text);
    if (title) return title;
  }
  for (const text of replies) {
    const title = extractMeetingSummaryTitle(text);
    if (title) return title;
  }
  return undefined;
}

/**
 * The first line of a summary prompt, in each language: what asks for the summary, and what
 * `isMeetingSummaryRequest()` knows it by, wherever the request went (the queue, a team designed for it).
 */
const SUMMARY_OPENING: Record<Lang, { before: string; between: string; after: string; untitled: string }> = {
  'zh-TW': { before: '請整理這場「', between: '」（時長 ', after: '）的會議紀錄。', untitled: '會議筆記' },
  en: { before: 'Please summarize this meeting "', between: '" (duration ', after: ').', untitled: 'Meeting notes' },
};

function summaryOpening(lang: Lang, title: string, elapsedMs: number): string {
  const o = SUMMARY_OPENING[lang];
  // On one line, whatever the title holds, so that the request is known by its first line.
  const name = title.replace(/\s+/g, ' ').trim() || o.untitled;
  return `${o.before}${name}${o.between}${formatMeetingTime(elapsedMs)}${o.after}`;
}

/** Whether a message is End & summarize's request (`buildMeetingSummaryPrompt()`), in either language, by its first line. */
export function isMeetingSummaryRequest(text: string): boolean {
  const first = text.trimStart().split('\n', 1)[0]!.trimEnd();
  return LANGS.some((lang) => {
    const o = SUMMARY_OPENING[lang];
    return first.startsWith(o.before) && first.endsWith(o.after) && first.lastIndexOf(o.between) >= o.before.length;
  });
}

/** The summary formats End & summarize offers, in the order its dialog lists them: Auto-detect, the default, first. */
export const MEETING_SUMMARY_TEMPLATES: readonly MeetingSummaryTemplate[] = ['auto', 'onepage', 'decisions', 'client'];

/** A summary format from a request body: one of `MEETING_SUMMARY_TEMPLATES`, else the default, Auto-detect. */
export function meetingSummaryTemplate(value: unknown): MeetingSummaryTemplate {
  return MEETING_SUMMARY_TEMPLATES.find((t) => t === value) ?? 'auto';
}

/**
 * Normalizes optional additional summary instructions from a request body: line endings normalized,
 * trimmed, and bounded to `MEETING_LIMITS.maxSummaryInstructionsChars`, or undefined when missing/blank.
 */
export function meetingSummaryInstructions(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  const bounded =
    normalized.length > MEETING_LIMITS.maxSummaryInstructionsChars
      ? normalized.slice(0, MEETING_LIMITS.maxSummaryInstructionsChars).replace(/[\uD800-\uDBFF]$/u, '')
      : normalized;
  const cleaned = bounded.trim();
  return cleaned || undefined;
}

/** What each summary format asks for, in the summary prompt's language; `auto` leaves the format to the members. */
const FORMAT_NOTES: Record<Lang, Record<MeetingSummaryTemplate, string>> = {
  'zh-TW': {
    auto: '請根據目前已知的資訊（會議標題、背景、我的速記與逐字稿）判斷這場會議最適合哪種整理格式（例如一頁摘要、決策紀錄、客戶跟進、專案進度、訪談紀錄或課程筆記），並在摘要開頭（有標題時放在標題之後）用一句話說明選了哪種格式、為什麼。',
    onepage: '請整理成「一頁重點摘要、關鍵決定、待辦事項（負責人／事項／期限）」。',
    decisions: '請聚焦在「決策紀錄、理由、風險與未決事項」。',
    client: '請寫成「可直接寄給客戶的會後跟進摘要、確認事項與下一步」。',
  },
  en: {
    auto: 'Choose the format that fits this meeting best from what is known so far (its title, context, my scratch notes and the transcript), such as a one-page summary, a decision log, a client follow-up, a project status update, interview notes or study notes, and open the summary (after its heading, if it has one) with one line saying which format you chose and why.',
    onepage: 'Produce a one-page summary with key takeaways, decisions and action items (owner, task, due date).',
    decisions: 'Focus on a decision log: decisions made, rationale, risks and open questions.',
    client: 'Write it as a client follow-up summary with confirmed points and clear next steps.',
  },
};

/** Builds the post-meeting synthesis prompt sent when the user clicks "End & summarize". */
export function buildMeetingSummaryPrompt(
  meeting: Pick<MeetingView, 'title' | 'context' | 'notes' | 'segments' | 'elapsedMs'>,
  options: { runner?: MeetingSummaryRunner; template?: MeetingSummaryTemplate; instructions?: string; lang: Lang },
): string {
  const { template = 'auto', lang } = options;
  const extra = meetingSummaryInstructions(options.instructions);
  const starred = meeting.segments.filter((s) => s.starred && !s.gap);
  const needsTitle = isDefaultMeetingTitle(meeting.title);
  const team = options.runner !== 'lead';
  if (lang === 'zh-TW') {
    const lines = [
      summaryOpening('zh-TW', meeting.title, meeting.elapsedMs),
      FORMAT_NOTES['zh-TW'][template],
      ...(template === 'auto' && team ? ['若已有成員先選定格式，請沿用同一種。'] : []),
      ...(extra ? [extra.includes('\n') ? `其他整理需求：\n${extra}` : `其他整理需求：${extra}`] : []),
      '規則：',
      ...(needsTitle ? ['- 請在回覆第一行以 `# <簡短具體的會議主題>`（15 字以內）作為主標題。'] : []),
      '- 若我有寫「我的速記」，請以我的速記為結構骨架，再用逐字稿補齊細節與原話佐證。',
      '- 每條關鍵決定與待辦事項末尾，請用方括號標上逐字稿時間戳（例如 `[03:42]`），方便我點一下就跳回原話查證。',
      '- 若此對話可修改檔案，請在資料夾存成一份乾淨的 Markdown 會議摘要檔；若有設定郵件或訊息工具且需要通知與會者，請提出待確認草稿（不要省略收件人與主旨）。',
    ];
    if (starred.length) {
      lines.push(`- 請特別納入我標記的 ${starred.length} 則重點段落。`);
    }
    return lines.join('\n');
  }
  const lines = [
    summaryOpening('en', meeting.title, meeting.elapsedMs),
    FORMAT_NOTES.en[template],
    ...(template === 'auto' && team ? ['If another member already chose a format, keep to the same one.'] : []),
    ...(extra ? [extra.includes('\n') ? `Additional instructions:\n${extra}` : `Additional instructions: ${extra}`] : []),
    'Rules:',
    ...(needsTitle ? ['- Start the reply with a concise `# <Specific meeting topic>` heading (under 10 words).'] : []),
    '- If I wrote personal scratch notes, use them as the structural backbone and enrich them with details and verbatim evidence from the transcript.',
    '- Append a bracketed timestamp (e.g. `[03:42]`) to each key decision and action item so I can click to verify the exact quote.',
    '- When this conversation can edit files, save a clean Markdown summary file in the folder; if mail or messaging tools are available to share with attendees, propose a draft for my confirmation.',
  ];
  if (starred.length) {
    lines.push(`- Give special weight to the ${starred.length} starred key segments.`);
  }
  return lines.join('\n');
}

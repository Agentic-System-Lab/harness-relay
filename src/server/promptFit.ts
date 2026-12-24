/**
 * Tail-preserving byte-budget fitting for agent CLIs with hard per-prompt byte caps:
 * - Antigravity (`agy`): truncates rendered user messages at 192,000 UTF-8 bytes from the tail
 *   (`<truncated N bytes>`), dropping the newest messages and turn cue.
 * - OpenHands (`openhands acp`): Python's `asyncio.StreamReader.readuntil()` rejects any single
 *   JSON-RPC stdin line over 65,536 UTF-8 bytes (`ValueError: Separator is found, but chunk is
 *   longer than limit`), hanging the turn.
 *
 * Main conversation turns first compact older messages into `<carry_over_snapshot>` via
 * `compactHistoryToBytes()` (`src/server/continueAsNew.ts`). `fitPromptToBytes()` is the adapter-
 * level last-resort safeguard so oversized single messages, resumed-session briefings, steering
 * messages, side follow-ups, and lead runs never exceed the CLI's cap and always preserve the
 * newest tail (latest messages, fixed-command output, user request, and turn cue).
 */

/** How a CLI measures its per-prompt byte cap: raw UTF-8 bytes, or JSON-string-encoded UTF-8 bytes. */
export type PromptByteEncoding = 'utf8' | 'json-utf8';

/**
 * Exact byte length of `text` inside a prompt payload (additive across concatenated chunks):
 * - `'utf8'`: raw UTF-8 byte length.
 * - `'json-utf8'`: UTF-8 byte length of the JSON-escaped string contents (without outer quotes).
 */
export function promptContentByteLength(text: string, encoding: PromptByteEncoding = 'utf8'): number {
  if (!text) return 0;
  return encoding === 'json-utf8' ? Buffer.byteLength(JSON.stringify(text), 'utf8') - 2 : Buffer.byteLength(text, 'utf8');
}

/**
 * Exact byte length of `text` as transmitted: raw UTF-8 bytes for `'utf8'`, or full `JSON.stringify(text)`
 * UTF-8 bytes (including outer quotes and escape sequences) for `'json-utf8'`.
 */
export function promptByteLength(text: string, encoding: PromptByteEncoding = 'utf8'): number {
  return encoding === 'json-utf8' ? Buffer.byteLength(JSON.stringify(text), 'utf8') : Buffer.byteLength(text, 'utf8');
}

/** Byte cost of one UTF-16 code unit (or surrogate pair) in `encoding`, matching Node's UTF-8 / JSON.stringify. */
function charByteCost(code: number, isPair: boolean, encoding: PromptByteEncoding): number {
  if (isPair) return 4;
  if (encoding === 'json-utf8') {
    // JSON.stringify escapes `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t` as 2 bytes,
    // other control chars < 0x20 as `\u00xx` (6 bytes), and lone surrogates as `\udxxx` (6 bytes).
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x0c || code === 0x0a || code === 0x0d || code === 0x09) return 2;
    if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) return 6;
  }
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  return 3;
}

/**
 * Longest suffix of `text` whose `promptContentByteLength(..., encoding)` is at most `maxContentBytes`,
 * never splitting a multi-byte UTF-8 sequence or a UTF-16 surrogate pair.
 */
function sliceTailContentBytes(text: string, maxContentBytes: number, encoding: PromptByteEncoding): string {
  if (maxContentBytes <= 0 || !text) return '';
  let bytes = 0;
  let i = text.length;
  while (i > 0) {
    const code = text.charCodeAt(i - 1);
    const isPair = code >= 0xdc00 && code <= 0xdfff && i >= 2 && text.charCodeAt(i - 2) >= 0xd800 && text.charCodeAt(i - 2) <= 0xdbff;
    const step = isPair ? 2 : 1;
    const cost = charByteCost(code, isPair, encoding);
    if (bytes + cost > maxContentBytes) break;
    bytes += cost;
    i -= step;
  }
  return text.slice(i);
}

/**
 * Leading `<harness-relay-briefing>` and/or `<carry_over_snapshot>` prefix of `text` to keep intact
 * when trimming an oversized prompt, bounded to at most `maxHeadBytes` content bytes so the newest
 * tail keeps most of the budget.
 */
function preservedPromptHead(text: string, maxHeadBytes: number, encoding: PromptByteEncoding): string {
  let end = 0;
  const briefingClose = '</harness-relay-briefing>';
  if (text.startsWith('<harness-relay-briefing>\n')) {
    const idx = text.indexOf(briefingClose);
    if (idx >= 0) {
      let next = idx + briefingClose.length;
      while (next < text.length && text[next] === '\n') next++;
      if (promptContentByteLength(text.slice(0, next), encoding) <= maxHeadBytes) end = next;
    }
  }
  const rest = text.slice(end);
  const firstNl = rest.indexOf('\n');
  // A genuine `<carry_over_snapshot>` from `buildTurnPrompt()` appears only at the start of `rest`
  // or right after the 1-line chat header — never inside `<chat>` user text.
  const snapOpen = rest.startsWith('<carry_over_snapshot ')
    ? 0
    : firstNl >= 0 && rest.startsWith('<carry_over_snapshot ', firstNl + 1)
      ? firstNl + 1
      : -1;
  const snapClose = '</carry_over_snapshot>';
  if (snapOpen >= 0 && snapOpen <= 200) {
    const idx = rest.indexOf(snapClose, snapOpen);
    if (idx >= 0) {
      let next = end + idx + snapClose.length;
      if (text[next] === '\n') next++;
      if (promptContentByteLength(text.slice(0, next), encoding) <= maxHeadBytes) end = next;
    }
  }
  return end > 0 ? text.slice(0, end) : '';
}

/**
 * Fits `text` within `maxBytes` (in `encoding`, default `'utf8'`) while preserving the newest tail
 * (latest messages, fixed-command output, user request, and turn cue) and any compact leading
 * briefing or `<carry_over_snapshot>` prefix.
 */
export function fitPromptToBytes(text: string, maxBytes: number, opts: { encoding?: PromptByteEncoding; label?: string } = {}): string {
  const encoding = opts.encoding ?? 'utf8';
  const label = opts.label ?? 'the CLI';
  if (promptByteLength(text, encoding) <= maxBytes) return text;
  const outerQuotes = encoding === 'json-utf8' ? 2 : 0;
  const maxContentBytes = maxBytes - outerQuotes;
  if (maxContentBytes <= 0) return '';
  const totalContentBytes = promptContentByteLength(text, encoding);
  const head = preservedPromptHead(text, Math.floor(maxContentBytes * 0.35), encoding);
  const headBytes = head ? promptContentByteLength(head, encoding) : 0;
  const rest = head ? text.slice(head.length) : text;
  const restBytes = totalContentBytes - headBytes;
  const makeNotice = (omitted: number) =>
    `[Harness Relay: omitted ${omitted} earlier bytes to stay within ${label}'s prompt size limit; the newest messages and current turn instructions follow.]\n`;
  // Reserve worst-case digit width (`restBytes`) so the final string never exceeds `maxBytes`.
  const noticeReserve = promptContentByteLength(makeNotice(restBytes), encoding);
  const tailBudget = maxContentBytes - headBytes - noticeReserve;
  if (tailBudget <= 0) return sliceTailContentBytes(text, maxContentBytes, encoding);
  let tail = sliceTailContentBytes(rest, tailBudget, encoding);
  // Prefer starting on a clean line boundary when one is nearby and costs little of the tail.
  if (tail.length < rest.length) {
    const nl = tail.indexOf('\n');
    if (nl >= 0 && nl < 256 && nl + 1 < tail.length && tail.length - (nl + 1) >= Math.floor(tail.length / 2)) {
      tail = tail.slice(nl + 1);
    }
  }
  const omitted = Math.max(0, restBytes - promptContentByteLength(tail, encoding));
  return `${head}${makeNotice(omitted)}${tail}`;
}

import { linkWords, replaceLinks } from './links';
import { findMentions, mentionsInMarkdown } from './mentions';
import { STEPS_LIMITS, type ChatMessage, type MessagePart, type StepItem, type StepsPart, type StepsWords } from './types';

/*
 * Steps only the user can take outside Harness Relay ("do this, then come back"): a sign-in, a
 * developer console, a payment, a device. An agent ends its reply with one block on lines of its own,
 * one step per line, Markdown links allowed:
 *
 *   <steps>
 *   1. Open [the developer console](https://developers.example.com/apps) and create an app.
 *   2. Turn on the Threads API under Use cases.
 *   </steps>
 *
 * The block is taken out of the reply's text, and the chat shows the steps as a card instead, a box to
 * tick for each; the reply asks the user, as one that ends with `ASK_TOKEN` does, and their answer is
 * an ordinary message that says which steps they did (`stepsAnswerText()`).
 *
 * Read tolerantly: numbers or bullets before the steps (`1.`, `1)`, `-`, `- [ ]`, `1、`), lines that go
 * on a step (an unmarked line, or a deeper bullet, under a marked one), Markdown emphasis or a backtick
 * around the tags on their own lines, the first step on the opening tag's line, the closing tag at the
 * end of the last step's line, a code fence that holds the block alone and ends the reply, or no closing
 * tag at all when the block's first line is a numbered or bulleted step (it then runs to the end of the
 * reply). Text after a closed block stays in the reply.
 *
 * Only what is plainly a block is taken: the opening tag starts a line and is followed on it by nothing
 * or a step's number or bullet (not prose that names the tag); a closing tag inside inline code does not
 * close it; a block among other code, in a fence that does not end the reply (an example of the syntax),
 * one that runs across a fence, one with no step, more than `STEPS_LIMITS.steps` steps or more than
 * `STEPS_LIMITS.blockChars` characters stays as text, as it was written. Pure, shared by the server and
 * the UI.
 */

/** A fence line: up to three spaces, then three or more backticks or tildes (in group 1). */
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** A line that opens a block: the tag at its start (after up to three spaces and Markdown marks), and what follows it (group 1). */
const OPEN = /^[ \t]{0,3}[*_`]{0,3}<steps(?:\s[^>\n]*)?>[*_`]{0,3}(.*)$/i;
/** A line that is only the closing tag, with the Markdown marks around it. */
const CLOSE_LINE = /^[ \t]*[*_`]{0,3}<\/steps\s*>[*_`]{0,3}[ \t]*$/i;
/** The closing tag at the end of a step's line. */
const CLOSE_END = /[*_]{0,3}<\/steps\s*>[*_]{0,3}[ \t]*$/i;
/**
 * The ask marker: a reply with steps asks already, so a marker among them is no step's words. Tried only where a run
 * of marks starts, in linear time (`ASK_AT_END` in `./ask`).
 */
const ASK = /(?<![*_`])[*_`]*\[ASK_USER\][*_`]*/gi;
/** A step's number or bullet at the start of its line. */
const MARKER =
  /^(?:\d{1,3}[.)]|\(\d{1,3}\)|[-*+•])(?:[ \t]+|$)|^\d{1,3}[、．:：][ \t]*|^(?:step|步驟)[ \t]*\d{1,3}[ \t]*[.:：)、][ \t]*|^第[ \t]*\d{1,3}[ \t]*步[ \t]*[.:：、]?[ \t]*/i;
/** A task box after the marker (`- [ ] …`): the user ticks the card's box instead. */
const TASK_BOX = /^\[[ xX]\][ \t]+/;

const blank = (line: string) => !line.trim();

/**
 * A line with its inline code spans blanked out (the same length, so that positions still hold): as Markdown reads
 * them, a run of backticks to the next run of as many. In linear time: each run is looked up once, by its length (a
 * regular expression that looked for the closing run from every backtick took minutes on a line of them).
 */
function withoutInlineCode(line: string): string {
  const runs = Array.from(line.matchAll(/`+/g), (m) => ({ start: m.index, end: m.index + m[0].length }));
  // For each length, the runs of that length, in order, and how far through them the search has gone.
  const byLength = new Map<number, { at: number; runs: number[] }>();
  runs.forEach((r, i) => {
    const len = r.end - r.start;
    const same = byLength.get(len) ?? { at: 0, runs: [] };
    same.runs.push(i);
    byLength.set(len, same);
  });
  let out = '';
  let copied = 0;
  for (let i = 0; i < runs.length;) {
    const open = runs[i]!;
    const same = byLength.get(open.end - open.start)!;
    while (same.at < same.runs.length && same.runs[same.at]! <= i) same.at++;
    const closing = same.runs[same.at];
    if (closing === undefined) {
      i++;
      continue;
    }
    const end = runs[closing]!.end;
    out += line.slice(copied, open.start) + ' '.repeat(end - open.start);
    copied = end;
    i = closing + 1;
  }
  return out + line.slice(copied);
}

/** Where a line closes a block (the text before it is the block's): the closing tag alone on it, or at its end outside inline code. */
function closeOf(line: string): number | undefined {
  if (CLOSE_LINE.test(line)) return 0;
  const m = CLOSE_END.exec(withoutInlineCode(line));
  return m ? m.index : undefined;
}

/** Whether a line (without its indentation) starts with a step's number or bullet. */
const isMarked = (line: string) => MARKER.test(line.replace(ASK, '').trim());

/** How far in a line starts, a tab counting four. */
const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;

/** The line that closes the fence opened by `mark` at `at`, or `lines.length` when none does. */
function fenceClose(lines: readonly string[], at: number, mark: string): number {
  for (let i = at + 1; i < lines.length; i++) {
    const m = FENCE.exec(lines[i]!);
    if (m && m[1]![0] === mark[0] && m[1]!.length >= mark.length && blank(lines[i]!.trim().slice(m[1]!.length))) return i;
  }
  return lines.length;
}

/**
 * The block whose opening tag starts line `at`, read up to line `stop` (not included): its lines and
 * where it ends. Undefined when the line opens none (prose follows the tag on it), the block runs across
 * a fence or into another opening tag, or it never closes and its first line is not a numbered or
 * bulleted step.
 */
function readBlock(lines: readonly string[], at: number, stop: number): { end: number; body: string[] } | undefined {
  const open = OPEN.exec(lines[at]!);
  if (!open) return undefined;
  const first = open[1]!;
  if (!blank(first) && !isMarked(first) && closeOf(first) !== 0) return undefined;
  const body: string[] = [];
  for (let j = at; j < stop; j++) {
    const line = j === at ? first : lines[j]!;
    if (j > at && (FENCE.test(line) || OPEN.test(line))) return undefined;
    const close = closeOf(line);
    if (close !== undefined) {
      body.push(line.slice(0, close));
      return { end: j, body };
    }
    body.push(line);
  }
  const opening = body.find((l) => !blank(l.replace(ASK, '')));
  return opening !== undefined && isMarked(opening) ? { end: stop - 1, body } : undefined;
}

/**
 * A block's lines as steps: each marked line starts one (all of them, when none is marked); an unmarked
 * line, or a marked one indented deeper than the steps' own markers, goes on the step before it.
 */
function stepsOf(body: readonly string[]): string[] {
  const lines = body.map((l) => l.replace(ASK, '').trimEnd()).filter((l) => !blank(l));
  const marks = lines.map((l) => MARKER.exec(l.trim()));
  const marked = lines.filter((_, i) => marks[i]);
  const base = marked.length ? Math.min(...marked.map(indentOf)) : 0;
  const steps: string[] = [];
  lines.forEach((line, i) => {
    const mark = marks[i];
    const own = marked.length === 0 || (mark !== null && indentOf(line) <= base + 1);
    const text = line.trim();
    if (own || steps.length === 0) {
      const words = (mark ? text.slice(mark[0].length) : text).replace(TASK_BOX, '').trim();
      if (words) steps.push(words);
    } else {
      steps[steps.length - 1] += `\n${text}`;
    }
  });
  return steps;
}

/**
 * A reply's text without its steps block, and the steps (`steps` absent when it has none, or one that
 * stays text: see the top of this file). The last block of the reply counts.
 */
export function splitSteps(text: string): { text: string; steps?: string[] } {
  if (!/<steps\b/i.test(text)) return { text };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // The reply's last line that is not blank, found once (looking at every line after each fence took the square of
  // the reply's length on a reply of fences).
  let lastFilled = lines.length - 1;
  while (lastFilled >= 0 && blank(lines[lastFilled]!)) lastFilled--;
  let found: { start: number; end: number; body: string[] } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(lines[i]!);
    if (fence) {
      // Code, unless the fence holds a block and nothing else and ends the reply (an agent that wrapped
      // its block): then the block, fence and all. One with more after it is an example of the syntax.
      const close = fenceClose(lines, i, fence[1]!);
      let inner = i + 1;
      while (inner < close && blank(lines[inner]!)) inner++;
      const ends = close < lines.length && lastFilled <= close;
      const block = ends && inner < close ? readBlock(lines, inner, close) : undefined;
      if (block && lines.slice(block.end + 1, close).every(blank)) found = { start: i, end: close, body: block.body };
      i = close;
      continue;
    }
    const block = readBlock(lines, i, lines.length);
    if (block) {
      found = { start: i, end: block.end, body: block.body };
      i = block.end;
    }
  }
  if (!found) return { text };
  const steps = stepsOf(found.body);
  if (!steps.length || steps.length > STEPS_LIMITS.steps || found.body.join('\n').length > STEPS_LIMITS.blockChars) return { text };
  const before = lines.slice(0, found.start).join('\n').trimEnd();
  const after = lines
    .slice(found.end + 1)
    .join('\n')
    .trim();
  return { text: [before, after].filter(Boolean).join('\n\n'), steps };
}

/** The opening tag still being typed at the end of a reply that streams (`<ste`, `<steps title="…`). */
const OPEN_TYPED = /^[ \t]{0,3}[*_`]{0,3}<s(?:t(?:e(?:p(?:s(?:\s[^>\n]*)?)?)?)?)?$/i;

/**
 * A reply's text while it streams: without a steps block that has begun at a line's start (finished or
 * not; an opening tag followed by nothing or a step, as `splitSteps()` takes one), and the code fence it
 * may be in, which come out once the reply ends.
 */
export function withoutStepsTail(text: string): string {
  if (!text.includes('<')) return text;
  const lines = text.split('\n');
  let cut = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const open = OPEN.exec(lines[i]!);
    const opens = open ? blank(open[1]!) || isMarked(open[1]!) : i === lines.length - 1 && OPEN_TYPED.test(lines[i]!);
    if (opens) {
      cut = i;
      break;
    }
  }
  if (cut < 0) return text;
  if (cut > 0 && FENCE.test(lines[cut - 1]!)) cut--;
  return lines.slice(0, cut).join('\n').trimEnd();
}

/** A message's steps card, when it has one. */
export function stepsOfMessage(m: Pick<ChatMessage, 'parts'>): StepsPart | undefined {
  return m.parts.find((p): p is StepsPart => p.type === 'steps');
}

/** The steps as agents read them in the chat: the block the agent wrote, one numbered step a line. */
export function stepsBlock(items: readonly StepItem[]): string {
  return `<steps>\n${items.map((s, i) => `${i + 1}. ${indented(s.text)}`).join('\n')}\n</steps>`;
}

/** A step's later lines indented, so that they stay in its numbered item. */
const indented = (text: string) => text.replace(/\n/g, '\n   ');

const blankOut = (m: string) => ' '.repeat(m.length);

/**
 * A Markdown text with what is not prose for mentions blanked out, the same length: code (inline or
 * fenced with backticks), links and images, bare URLs.
 */
const proseOnly = (text: string) =>
  replaceLinks(blankCodeSpans(text), blankOut, { lineBreaks: false }).replace(/<?https?:\/\/[^\s>]+>?/g, blankOut);

/**
 * `text` with its code spans blanked out as `text.replace(/(`+)[\s\S]*?\1/g, blankOut)` does, in linear time: from a
 * run of backticks, the most of them that a later run as long closes, or else half the run, closed by its other half.
 * That expression looked for each length's closing to the end of the text, so a long run took the square of its length.
 */
function blankCodeSpans(text: string): string {
  const runs = Array.from(text.matchAll(/`+/g), (m) => ({ start: m.index, end: m.index + m[0].length }));
  // The longest run from each one on.
  const longest = runs.map((r) => r.end - r.start);
  for (let i = longest.length - 2; i >= 0; i--) longest[i] = Math.max(longest[i]!, longest[i + 1]!);
  let out = '';
  let copied = 0;
  let next = 0; // the first run after the one read
  let start = -1; // the run read, or what a closing left of one
  let end = -1;
  for (;;) {
    if (start < 0) {
      if (next >= runs.length) break;
      ({ start, end } = runs[next++]!);
    }
    const length = end - start;
    const later = next < runs.length ? longest[next]! : 0;
    const half = Math.floor(length / 2);
    const k = later >= length ? length : later > half ? later : half;
    if (k === 0) break; // a backtick with none after it
    let closed: number;
    let left = -1;
    let leftEnd = -1;
    if (later <= half) {
      // Closed within the run: no later run is as long as more than half of it.
      closed = start + 2 * k;
      if (closed < end) [left, leftEnd] = [closed, end];
    } else {
      while (runs[next]!.end - runs[next]!.start < k) next++;
      const closing = runs[next++]!;
      closed = closing.start + k;
      if (closed < closing.end) [left, leftEnd] = [closed, closing.end];
    }
    out += text.slice(copied, start) + ' '.repeat(closed - start);
    copied = closed;
    [start, end] = [left, leftEnd];
  }
  return out + text.slice(copied);
}

/**
 * `text` with the @ of each mention of `names` in its prose taken out (never in code or links): words
 * quoted from an agent address no one.
 */
export function unmention(text: string, names: readonly string[]): string {
  if (!text.includes('@') || !mentionsInMarkdown(text, [...names]).length) return text;
  let out = '';
  let last = 0;
  for (const m of findMentions(proseOnly(text), [...names])) {
    out += text.slice(last, m.start) + text.slice(m.start + 1, m.end);
    last = m.end;
  }
  return out + text.slice(last);
}

const SPACE = /\s/;

/**
 * Whether a run of `*` and `_` is emphasis to leave out of a step's words, by the characters before and after it: one
 * that opens a word after a space or the start (a single mark before a space stays, as in `a * b`), or one that closes
 * a word before a space, the end or punctuation. What `/(^|\s)[*_]+(?=\S)|(?<=\S)[*_]+(?=\s|$|[.,;:!?。，、！？])/g`
 * left out, decided once for each run: that expression tried every mark of a run again to its end, which took seconds
 * on a long run of them.
 */
function emphasisMarks(length: number, before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || SPACE.test(before)) return length > 1 || (after !== undefined && !SPACE.test(after));
  return after === undefined || SPACE.test(after) || '.,;:!?。，、！？'.includes(after);
}

/** A step in a few plain words: links' words, no Markdown marks, on one line, cut short at `max` characters. */
export function plainStep(text: string, max = 120): string {
  const plain = linkWords(text)
    .replace(/`+|\*\*|__|~~/g, '')
    .replace(/[*_]+/g, (run, at: number, all: string) => (emphasisMarks(run.length, all[at - 1], all[at + run.length]) ? '' : run))
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/**
 * The user's answer to a steps card, as their message says it: how it went, each step marked done, not
 * done or where they are stuck, and their note. Each step is named in a few plain words of the agent's
 * (`plainStep()`: no links, code or formatting of its, on one line), since the message is the user's: the
 * agent has its steps whole, and its teammates read them in its reply. Mentions in those words lose their
 * @, so that the answer goes to the agent that asked (named in `agent`), as an answer to its question would.
 */
export function stepsAnswerText(
  o: { agent: string; items: readonly StepItem[]; stuckAt?: number; note?: string; names: readonly string[] },
  w: StepsWords,
): string {
  const stuck = o.stuckAt !== undefined && o.stuckAt >= 0 && o.stuckAt < o.items.length ? o.stuckAt : undefined;
  const done = o.items.filter((s, i) => s.done && i !== stuck).length;
  const lines = o.items.map((s, i) => {
    const mark = i === stuck ? w.stuck : s.done ? w.done : w.notDone;
    return `${i + 1}. [${mark}] ${unmention(plainStep(s.text), o.names)}`;
  });
  const note = o.note?.trim();
  const summary = w.summary({ agent: o.agent, done, total: o.items.length, ...(stuck !== undefined ? { stuckAt: stuck + 1 } : {}) });
  return [summary, lines.join('\n'), note ? `${w.note}${note}` : ''].filter(Boolean).join('\n\n');
}

import {
  TASK_CARD_STATUSES,
  type TaskBlockKind,
  type TaskCardStatus,
  type TaskPartAction,
  type TaskStrayWhy,
  type TaskUndone,
} from './types';

/*
 * Task groups (docs/architecture.md, "Task groups"): the agents of a task's threads write to the task in
 * blocks on lines of their own in their replies,
 *
 *   <task-message to="Thread title">a message for that thread (or to="all", every other thread)</task-message>
 *   <task-card status="doing" notes="what it involves">a new card on the board, on this thread</task-card>
 *   <task-card id="c_…" status="done"/>            (or with a new title between the tags, or new notes="…")
 *   <task-purpose>what this thread is for in the task</task-purpose>
 *
 * The blocks are taken out of the reply's text, the chat shows what they did as a card instead, and the
 * server applies them. As with long-term memory's blocks (`src/shared/memory.ts`), only what is plainly a
 * block is taken (`takeBlocks()`): it starts a line (indented at most three spaces), only other blocks follow it on
 * its last line, it is not in a code fence, it does not run across a fence and holds no other task tag outside code.
 * The chat shows raw HTML as text (`Markdown.tsx` has no HTML), so a comment hides nothing: a block in one is taken.
 *
 * Anything else stays as text; and every opening task tag left in the text is a stray, which the server says was not
 * applied and asks its writer to write again (`applyTaskOps()`), unless it is certainly code as the chat's Markdown
 * reads it (`certainCode()`): a block meant as one is never lost unsaid. Where the reading is not certain, the tag is
 * a stray all the same, so that an error goes the way of saying too much: a tag only mentioned costs its writer a
 * `[PASS]`, after which its line goes. In time linear in the reply. Pure, shared by the server and the UI.
 */

/** What one block asks. `to`, `thread`: a thread's title or id as the agent wrote it (`all`: every thread; `user`: the project user; `none`: nobody). */
export type TaskOp =
  | { kind: 'message'; text: string; to?: string }
  | { kind: 'card'; id?: string; title: string; status?: TaskCardStatus; thread?: string; notes?: string }
  | { kind: 'purpose'; text: string }
  /** `<task-share>`: the chat's folder shared with the project's (docs/architecture.md, "Project folders"), what changed and why. */
  | { kind: 'share'; text: string }
  /**
   * A block's opening tag not taken as a block, nor certainly code (`certainCode()`): in a list, a quote or a sentence,
   * split across lines, not closed, text after its closing tag, a code fence or another task tag in it, in a fence that
   * never closes. Left in the text; never applied, said so, and asked for again (`malformed`); `why`, when it shows
   * what was wrong. A message's address and a card's id, as far as its tag goes on its line.
   */
  | { kind: 'stray'; block: TaskBlockKind; to?: string; id?: string; why?: TaskStrayWhy };

const TAGS = ['task-message', 'task-card', 'task-purpose', 'task-share'] as const;
type Tag = (typeof TAGS)[number];

/** A fence's opening or closing line: three or more backticks or tildes, indented at most three spaces or tabs. */
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/**
 * A line that opens a fence (`FENCE`), and its mark; none when a backtick fence's info string holds a backtick
 * (```` ```npm test``` ```` is a code span on a line of its own, as Markdown reads it).
 */
function fenceOf(line: string): string | undefined {
  const m = FENCE.exec(line);
  if (!m) return undefined;
  if (m[1]![0] === '`' && line.includes('`', m[0].length)) return undefined;
  return m[1];
}
/** A line in a text that opens a fence (`fenceOf()`): one a block must not run across. */
const FENCE_LINE = /(?:^|\n)[ \t]{0,3}(?:`{3,}[^`\n]*(?=\n|$)|~{3,})/;
/**
 * A block's opening tag, its attributes in group 2 (a quoted value may hold a `>`: a card's notes). A block is one by
 * its shape alone, however long: one longer than its limit is still the agent's, which the server refuses whole and
 * says so (`applyTaskOps()`), never left as text nor cut.
 */
const OPEN = /<(task-message|task-card|task-purpose|task-share)(?=[\s/>])((?:[^>"'\n]|"[^"\n]*"|'[^'\n]*')*)>/iy;

/**
 * A block's opening tag anywhere, its attributes so far in group 2 (it may go on on the next line, and ends before a `<`
 * outside quotes, where another tag may start): one meant as a block, which is a stray when it is not taken as one. Its
 * name ends as a block's does (`<task-messages>` is none).
 */
const STRAY_TAG = /<(task-message|task-card|task-purpose|task-share)(?=[\s/>]|$)((?:[^<>"'\n]|"[^"\n]*"|'[^'\n]*')*)/gi;
/** Any opening task tag, its name ended as a block's is. */
const TASK_TAG = /<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;
/** An opening task tag starting a line: a block's, or one meant as a block. */
const LINE_TASK_TAG = /(?:^|\n)[ \t]{0,3}<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;

/**
 * A value of the attributes of an opening tag, quoted or not, read in order so that what a quoted value
 * says (`notes="… status=done …"`) is never taken for an attribute of its own.
 */
function attr(attrs: string, name: 'to' | 'id' | 'status' | 'thread' | 'notes'): string | undefined {
  // A name starts a word only (no name tried from inside a long one), so that reading a tag is linear in its text.
  for (const m of attrs.matchAll(/(?<![\w-])([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g)) {
    if (m[1]!.toLowerCase() !== name) continue;
    return (m[2] ?? m[3] ?? m[4] ?? '').trim() || undefined;
  }
  return undefined;
}

/** A card's column as an agent may write it. */
export function cardStatusOf(value: string | undefined): TaskCardStatus | undefined {
  const v = value?.toLowerCase().replace(/[\s_-]+/g, '');
  if (!v) return undefined;
  if ((TASK_CARD_STATUSES as readonly string[]).includes(v)) return v as TaskCardStatus;
  if (v === 'inprogress' || v === 'doing' || v === 'working' || v === 'started' || v === 'active') return 'doing';
  if (v === 'done' || v === 'complete' || v === 'completed' || v === 'finished' || v === 'closed') return 'done';
  if (v === 'blocked' || v === 'stuck' || v === 'waiting' || v === 'onhold') return 'blocked';
  if (v === 'todo' || v === 'open' || v === 'new' || v === 'backlog' || v === 'pending') return 'todo';
  return undefined;
}

/** Where the current line ends (its `\n`, or the end of `text`). */
const lineEnd = (text: string, pos: number) => {
  const nl = text.indexOf('\n', pos);
  return nl < 0 ? text.length : nl;
};

/**
 * Where each tag's next closing tag is, as last found (`from` searched, `at` found, -1 for none; `end` past it): a later
 * search from before `at` finds the same one, and none is found after a search that found none, so that each part of a
 * reply is searched once.
 */
type Closes = Map<Tag, { from: number; at: number; end: number }>;

/** The closing tag of `tag` at or after `from` (its start and end), or none: through `closes`. */
function closeOf(text: string, tag: Tag, from: number, closes: Closes): { at: number; end: number } | undefined {
  const last = closes.get(tag);
  if (last && from >= last.from && (last.at < 0 || from <= last.at)) return last.at < 0 ? undefined : last;
  const close = new RegExp(`</${tag}\\s*>`, 'gi');
  close.lastIndex = from;
  const m = close.exec(text);
  const found = m ? { from, at: m.index, end: close.lastIndex } : { from, at: -1, end: -1 };
  closes.set(tag, found);
  return m ? found : undefined;
}

/** The block whose opening tag is at `pos`, and where it ends; undefined when there is none. */
function blockAt(text: string, pos: number, closes: Closes): { op: TaskOp; end: number } | undefined {
  OPEN.lastIndex = pos;
  const open = OPEN.exec(text);
  if (!open) return undefined;
  const tag = open[1]!.toLowerCase() as Tag;
  let attrs = open[2] ?? '';
  const afterOpen = OPEN.lastIndex;
  const selfClosed = /\/\s*$/.test(attrs);
  if (selfClosed) attrs = attrs.replace(/\/\s*$/, '');
  const card = (title: string): TaskOp => {
    const id = attr(attrs, 'id');
    const status = cardStatusOf(attr(attrs, 'status'));
    const thread = attr(attrs, 'thread');
    const notes = attr(attrs, 'notes');
    return {
      kind: 'card',
      title,
      ...(id ? { id } : {}),
      ...(status ? { status } : {}),
      ...(thread ? { thread } : {}),
      ...(notes ? { notes } : {}),
    };
  };
  // Only a card's change can close itself (`<task-card id="c_…" status="done"/>`).
  if (selfClosed) return tag === 'task-card' && attr(attrs, 'id') ? { op: card(''), end: afterOpen } : undefined;
  const m = closeOf(text, tag, afterOpen, closes);
  if (!m) return undefined;
  const body = text.slice(afterOpen, m.at);
  // An unfinished block before another one (found first, without reading the body whole), or one that runs across
  // code: not the task's. A task tag it only mentions, in a code span, is its text.
  if (LINE_TASK_TAG.test(body) || FENCE_LINE.test(body)) return undefined;
  if (TASK_TAG.test(body) && outsideCode(body, new RegExp(TASK_TAG.source, 'gi'))) return undefined;
  const value = body.trim();
  const op: TaskOp =
    tag === 'task-message'
      ? { kind: 'message', text: value, ...(attr(attrs, 'to') ? { to: attr(attrs, 'to') } : {}) }
      : tag === 'task-card'
        ? card(value)
        : tag === 'task-share'
          ? { kind: 'share', text: value }
          : { kind: 'purpose', text: value };
  return { op, end: m.end };
}

/**
 * The blocks that start the line at `pos` (after at most three spaces) and end a line, one after
 * another, and where that line's break is; undefined when the line is not blocks alone.
 */
function blocksAt(text: string, pos: number, closes: Closes): { ops: TaskOp[]; end: number } | undefined {
  const indent = /^[ \t]*/.exec(text.slice(pos, pos + 8))![0];
  if (indent.replace(/\t/g, '    ').length > 3) return undefined;
  const ops: TaskOp[] = [];
  let p = pos + indent.length;
  for (;;) {
    const block = blockAt(text, p, closes);
    if (!block) return undefined;
    ops.push(block.op);
    p = block.end;
    while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
    if (p >= text.length || text[p] === '\n') return { ops, end: p };
  }
}

/**
 * Where the fence opened by `mark` on the line ending at `end` closes: after its closing line (indented at most three
 * spaces or tabs, as `FENCE`); none when no line closes it.
 */
function fenceEnd(text: string, end: number, mark: string): number | undefined {
  let pos = end < text.length ? end + 1 : text.length;
  while (pos < text.length) {
    const e = lineEnd(text, pos);
    if (closesFence(text.slice(pos, e), mark)) return e < text.length ? e + 1 : text.length;
    pos = e < text.length ? e + 1 : text.length;
  }
  return undefined;
}

/** Whether `line` closes a fence opened by `mark`: as many of its character or more, and nothing else. */
function closesFence(line: string, mark: string): boolean {
  const m = FENCE.exec(line);
  return Boolean(m && m[1]![0] === mark[0] && m[1]!.length >= mark.length && !line.slice(m[0].length).trim());
}

/** How far a line is indented, a tab to the next multiple of four columns. */
function indentOf(line: string): number {
  let width = 0;
  for (const c of line) {
    if (c === ' ') width++;
    else if (c === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** What starts a line inside its containers: quote markers, list items' markers, footnote labels, and the spaces after them. */
const CONTAINER = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)|\[\^[^\]\n]+\]:))*[ \t]*/;
/** A line that starts a list item or a footnote (in a quote too): lines indented after it may be its own. */
const ITEM = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)|\[\^[^\]\n]+\]:)/;
/** A heading's line and a thematic break: a block of one line. */
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/** What a heading's line holds after its containers' markers (`CONTAINER`): one in a list or a quote may be a heading. */
const HEADING_CONTENT = /^#{1,6}(?:[ \t]|$)/;
const THEMATIC = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/**
 * Whether a paragraph's line may be indented code (a list item's, a quote's, or at the top level): four columns or a tab
 * before its content or after one of its containers' markers.
 */
function maybeIndentedCode(line: string): boolean {
  return /\t| {4}/.test(CONTAINER.exec(line)![0]);
}
/** A line that may start a block of its own (after any indent): an inline construct running over it is not certain. */
const MAY_START = /[ \t]*(?:[#>*+=_~`<|$:[-]|\d|\\[[(])/y;

/**
 * What closes an HTML block of CommonMark's kinds 1 to 5, which only that ends (a blank line does not). `--!>` ends a
 * comment for a browser but not for CommonMark (the chat's parser): found first, where the block ends is not certain.
 */
type HtmlCloser = { re: RegExp; skip: number };
const RAW_CLOSE: HtmlCloser = { re: /<\/(?:script|pre|style|textarea)>/gi, skip: 1 };
const COMMENT_CLOSE: HtmlCloser = { re: /--!?>/g, skip: 2 };
const PI_CLOSE: HtmlCloser = { re: /\?>/g, skip: 1 };
const CDATA_CLOSE: HtmlCloser = { re: /\]\]>/g, skip: 9 };
const DECL_CLOSE: HtmlCloser = { re: />/g, skip: 2 };

/** The HTML block of kinds 1 to 5 the content of a line opens (after its containers), by what closes it; none for another. */
function htmlCloser(content: string): HtmlCloser | undefined {
  if (/^<(?:script|pre|style|textarea)(?=[\s>]|$)/i.test(content)) return RAW_CLOSE;
  if (content.startsWith('<!--')) return COMMENT_CLOSE;
  if (content.startsWith('<?')) return PI_CLOSE;
  if (content.startsWith('<![CDATA[')) return CDATA_CLOSE;
  if (/^<![A-Za-z]/.test(content)) return DECL_CLOSE;
  return undefined;
}

/**
 * A fence in a block quote: the quote's markers up to its last `>` (`prefix`, which each of its lines repeats), how far the
 * fence is indented in it, and its mark. None where a tab is among them (how far it reaches is not certain).
 */
function quoteFence(line: string): { prefix: string; indent: number; mark: string } | undefined {
  let i = 0;
  let prefixEnd = 0;
  for (;;) {
    let j = i;
    while (j < line.length && j - i < 3 && line[j] === ' ') j++;
    if (line[j] !== '>') break;
    prefixEnd = j + 1;
    i = line[j + 1] === ' ' ? j + 2 : j + 1;
  }
  if (!prefixEnd) return undefined;
  const rest = line.slice(i);
  const indent = /^ */.exec(rest)![0].length;
  if (indent > 3 || rest[indent] === '\t' || line[prefixEnd] === '\t') return undefined;
  const mark = fenceOf(rest);
  return mark ? { prefix: line.slice(0, prefixEnd), indent, mark } : undefined;
}

/**
 * The parts of a text that are certainly code as the chat's Markdown reads it (CommonMark and GFM, `Markdown.tsx`), in
 * order: what no tag in them is shown as one. Only what every reading agrees on: a part it is not sure of is left out,
 * so that a tag there is a stray (said so) rather than lost unsaid. Line by line:
 *
 * - a fence (indented at most three spaces) to its closing line; where a list item or a footnote may hold it (where
 *   their content begins is not known), only to a closing line as indented as it, and a line less indented or a closing
 *   one indented otherwise ends all that is certain, as a fence that never closes does;
 * - a fence in a block quote no list item may hold, while its lines carry the same markers (a line spelling them
 *   otherwise ends all that is certain);
 * - indented code at the top level: four columns in, after a blank line, a heading, a thematic break or code, and before
 *   it nothing that a list item or a footnote may still hold;
 * - in a paragraph (lines between those and blank lines, a heading at the top level a paragraph of its own line), its
 *   code spans (`spansIn()`).
 *
 * Raw HTML and math are not read as Markdown, and the chat shows raw HTML as text, comments too: from a line whose
 * content starts with a tag (`<` and a letter, `/`, `!` or `?`), `$$` or `\[`, to a blank line, and for an HTML block that
 * only its closer ends (CommonMark's kinds 1 to 5: `<pre>`, `<!--`…), to that closer too, nothing is certain, nor is
 * anything after one never closed; a fence's line there (which opens or closes a fence where the HTML or math is a
 * paragraph's) ends all that is certain. Linear in the text: each kind of closer is searched once for each part of it.
 *
 * What it does not follow (where a list item's content begins, how a quote's markers are spelled, whether a line is
 * HTML) never makes anything certain: where it could, all after it is left out, so that a fence it reads as opened is
 * never one the chat reads as closed.
 */
function certainCode(text: string): Array<[number, number]> {
  const code: Array<[number, number]> = [];
  const add = (a: number, b: number) => {
    if (b > a) code.push([a, b]);
  };
  const found = new Map<HtmlCloser, { from: number; at: number; end: number }>();
  /** The closer of `c` at or after `from`, as last found (as `Closes`). */
  const closerAt = (c: HtmlCloser, from: number) => {
    const last = found.get(c);
    if (last && from >= last.from && (last.at < 0 || from <= last.at)) return last;
    c.re.lastIndex = from;
    const m = c.re.exec(text);
    // A closer not CommonMark's (`--!>`): as none found, so nothing after it is certain.
    const hit = m && m[0] !== '--!>' ? { from, at: m.index, end: m.index + m[0].length } : { from, at: -1, end: -1 };
    found.set(c, hit);
    return hit;
  };
  let pos = 0;
  // A list item or a footnote may still hold the lines: an indented one is not certainly code.
  let nested = false;
  let prevBlank = true;
  // The line before ended a block (a heading, a thematic break, code, an HTML block): indented code may follow.
  let endsBlock = false;
  // The last line not blank was certainly indented code: more may follow, over blank lines too.
  let indented = false;
  // The paragraph being read (its lines' start and end), read for its spans once it ends.
  let seg = -1;
  let segEnd = -1;
  const endSeg = () => {
    if (seg >= 0) spansIn(text, seg, segEnd, add);
    seg = -1;
  };
  // Raw HTML or math: to its line `until` (an HTML block only a closer ends), and then, unless `real` (one at the top
  // level, which ends right there), to a blank line.
  let region: { until: number; real: boolean } | undefined;
  while (pos < text.length) {
    const end = lineEnd(text, pos);
    const next = end < text.length ? end + 1 : text.length;
    const line = text.slice(pos, end);
    const blank = !line.trim();
    if (region?.real) {
      if (pos < region.until) {
        pos = next;
        continue;
      }
      region = undefined;
      endsBlock = true;
    } else if (region) {
      if (blank && pos >= region.until) region = undefined;
      else {
        // Not read as Markdown here, or read in ways not followed: what may open a list, or an HTML block that runs on.
        if (!blank) {
          if (ITEM.test(line)) nested = true;
          const inner = CONTAINER.exec(line)![0].length;
          // A fence's line: where the HTML or math is a paragraph, it opens or closes a fence, so which is not certain.
          if (/^(?:`{3,}|~{3,})/.test(line.slice(inner))) break;
          const closer = line[inner] === '<' ? htmlCloser(line.slice(inner)) : undefined;
          if (closer) {
            const hit = closerAt(closer, pos + inner + closer.skip);
            if (hit.at < 0) break;
            region.until = Math.max(region.until, lineEnd(text, hit.at));
          }
        }
        pos = next;
        continue;
      }
    }
    if (blank) {
      endSeg();
      prevBlank = true;
      endsBlock = false;
      pos = next;
      continue;
    }
    const width = indentOf(line);
    if (ITEM.test(line)) nested = true;
    else if (prevBlank && width <= 1) nested = false;
    if (width >= 4 && !nested && (prevBlank || endsBlock || indented)) {
      endSeg();
      add(pos, end);
      indented = true;
      prevBlank = false;
      endsBlock = false;
      pos = next;
      continue;
    }
    indented = false;
    const inner = CONTAINER.exec(line)![0].length;
    const content = line.slice(inner);
    if (/^<[A-Za-z/!?]/.test(content) || content.startsWith('$$') || content.startsWith('\\[')) {
      endSeg();
      const closer = content[0] === '<' ? htmlCloser(content) : undefined;
      // No container marker before it, as a block of its own at the top level: CommonMark's block, to its closer.
      const real = Boolean(closer) && !/[^ \t]/.test(line.slice(0, inner)) && width <= 3 && !nested;
      if (closer) {
        const hit = closerAt(closer, pos + inner + closer.skip);
        if (hit.at < 0) break;
        const last = lineEnd(text, hit.at);
        region = { until: real ? last + 1 : last, real };
      } else region = { until: pos, real: false };
      prevBlank = false;
      endsBlock = false;
      pos = next;
      continue;
    }
    const mark = width <= 3 ? fenceOf(line) : undefined;
    // A fence in a quote that a list item may hold: where its lines begin is not followed (they are read as a paragraph's).
    const quoted = mark || nested ? undefined : quoteFence(line);
    if (mark || quoted) {
      endSeg();
      const indent = mark ? width : quoted!.indent;
      const fence = mark ?? quoted!.mark;
      // Where a list item or a footnote may hold it, where their content begins is not known: a closing line as indented as
      // the fence closes it whatever that is; a closing line indented otherwise, or a line less indented than the fence, may
      // close or end it or not.
      const inItem = Boolean(mark) && nested;
      let p = next;
      let stop: number | undefined;
      let closed = false;
      let lost = false;
      while (p < text.length) {
        const e = lineEnd(text, p);
        let l = text.slice(p, e);
        if (quoted) {
          if (!l.startsWith(quoted.prefix) || l[quoted.prefix.length] === '\t') {
            // Another quote's markers, the same spelled otherwise, or a tab after them: how far it reaches is not certain.
            lost = /^ {0,3}>/.test(l);
            // A line not in the quote ends it, and its fence.
            if (!lost) stop = p;
            break;
          }
          l = l.slice(quoted.prefix.length + (l[quoted.prefix.length] === ' ' ? 1 : 0));
        }
        if (closesFence(l.trimStart(), fence)) {
          // A tab before it in a quote: how far in it is depends on the markers' columns, so whether it closes is not certain.
          if (quoted && /^ *\t/.test(l)) {
            lost = true;
            break;
          }
          // Indented in columns, a tab to the next multiple of four (one indented four or more is the fence's own line).
          if (inItem ? indentOf(l) === indent : indentOf(l) <= 3) {
            stop = e < text.length ? e + 1 : text.length;
            closed = true;
            break;
          }
          if (inItem) {
            lost = true;
            break;
          }
        } else if (inItem && l.trim() && indentOf(l) < indent) {
          lost = true;
          break;
        }
        p = e < text.length ? e + 1 : text.length;
      }
      // A quote's fence ends with the text; one that never closes or whose end is not certain, nothing after it is certain.
      if (stop === undefined && quoted && !lost) stop = text.length;
      if (stop === undefined) break;
      // A ```math fence is shown as a formula (`Markdown.tsx`), not as code: a tag in it is shown too.
      const lang = line
        .slice(line.indexOf(fence) + fence.length)
        .trim()
        .split(/\s/)[0];
      if (lang !== 'math') add(pos, stop);
      prevBlank = false;
      indented = false;
      endsBlock = closed && Boolean(mark);
      pos = stop;
      continue;
    }
    // A fence's line not followed as one (after a list item's marker, in a quote spelled otherwise or after a tab, indented
    // where a list item may hold it): the chat may open or close a fence there, so nothing after it is certain. Only one
    // at the top level indented four columns or more is certainly none.
    if (fenceOf(content) && !(width >= 4 && !nested && !/[^ \t]/.test(line.slice(0, inner)))) break;
    prevBlank = false;
    // A heading or a thematic break at the top level ends the paragraph before it, and a heading's spans are its own.
    if (HEADING.test(line) || THEMATIC.test(line)) {
      endSeg();
      spansIn(text, pos, end, add);
      endsBlock = true;
      pos = next;
      continue;
    }
    if (seg < 0) seg = pos;
    segEnd = end;
    endsBlock = false;
    pos = next;
  }
  endSeg();
  return code;
}

/**
 * A paragraph's code spans that are certainly so (`certainCode()`), read from its start: a run of backticks to the next
 * as long (a span goes before a link, so a link's text or destination changes nothing). Reading stops (nothing after is
 * certain) where something could read otherwise: a tag, a comment or an autolink (`<` and a letter, `/`, `!` or `?`), an
 * image (its text is shown as a link's, plain), math (`\(`, `\[`, `$$`, and a `$` where `src/shared/math.ts` may open it:
 * before a non-space, after no digit, a closing `$` after it), a definition (`]:`), a URL holding a backtick (`www.`,
 * `://`, which may take it), an escaped backtick, a span holding a `|` (a table's cell ends there), or one running over a
 * line break where a block or a table's row may start, after a line that may be a heading in a list or a quote, or next
 * to a line that may be indented code (`maybeIndentedCode()`). Linear in the paragraph: its line breaks are walked once,
 * as its spans are, and each URL and the search for a closing `$` too.
 */
function spansIn(text: string, from: number, to: number, add: (a: number, b: number) => void): void {
  const seg = text.slice(from, to);
  const runs = [...seg.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  const byLength = new Map<number, number[]>();
  runs.forEach((r, i) => {
    const same = byLength.get(r.n);
    if (same) same.push(i);
    else byLength.set(r.n, [i]);
  });
  const searched = new Map<number, number>();
  const pipe = seg.indexOf('|');
  // Its line breaks, walked once: the spans read come one after another.
  const breaks = [...seg.matchAll(/\n/g)].map((m) => m.index);
  let nb = 0;
  /**
   * Whether [a, b) runs over a line break where a block or a table's row may start, after a heading's line, or next to a
   * line that may be indented code.
   */
  const crosses = (a: number, b: number) => {
    while (nb < breaks.length && breaks[nb]! < a) nb++;
    if (nb >= breaks.length || breaks[nb]! >= b) return false;
    if (pipe >= 0 && pipe < b) return true;
    for (let j = nb; j < breaks.length && breaks[j]! < b; j++) {
      MAY_START.lastIndex = breaks[j]! + 1;
      if (MAY_START.test(seg)) return true;
      const before = seg.slice(j ? breaks[j - 1]! + 1 : 0, breaks[j]);
      const after = seg.slice(breaks[j]! + 1, j + 1 < breaks.length ? breaks[j + 1] : seg.length);
      if (HEADING_CONTENT.test(before.slice(CONTAINER.exec(before)![0].length))) return true;
      if (maybeIndentedCode(before) || maybeIndentedCode(after)) return true;
    }
    return false;
  };
  // Where the last URL checked ends (none of it a backtick), and the closing `$` last found (-1: none after).
  let urlEnd = 0;
  let dollar: { from: number; at: number } | undefined;
  /** Whether a `$` after `from` may close inline math: after a non-space, before no digit (as `src/shared/math.ts`). */
  const closingDollar = (from: number) => {
    if (dollar && from >= dollar.from && (dollar.at < 0 || from <= dollar.at)) return dollar.at >= 0;
    let at = seg.indexOf('$', from);
    while (at >= 0 && (/\s/.test(seg[at - 1] ?? ' ') || /\p{Nd}/u.test(seg[at + 1] ?? ''))) at = seg.indexOf('$', at + 1);
    dollar = { from, at };
    return at >= 0;
  };
  let r = 0;
  let i = 0;
  while (i < seg.length) {
    const c = seg[i]!;
    if (c === '`') {
      while (runs[r]!.at < i) r++;
      const open = runs[r]!;
      const same = byLength.get(open.n)!;
      let k = searched.get(open.n) ?? 0;
      while (k < same.length && same[k]! <= r) k++;
      searched.set(open.n, k);
      // None as long after it: backticks as any text.
      if (k >= same.length) {
        i = open.at + open.n;
        r++;
        continue;
      }
      const close = runs[same[k]!]!;
      if (seg.slice(open.at + open.n, close.at).includes('|') || crosses(open.at, close.at)) return;
      add(from + open.at, from + close.at + close.n);
      i = close.at + close.n;
      r = same[k]! + 1;
      continue;
    }
    if (c === '<' && /[A-Za-z/!?]/.test(seg[i + 1] ?? '')) return;
    if (c === '!' && seg[i + 1] === '[') return;
    if (c === '$') {
      if (seg[i + 1] === '$') return;
      const opens = seg[i + 1] !== undefined && !/\s/.test(seg[i + 1]!) && !/\p{Nd}/u.test(seg[i - 1] ?? '');
      if (opens && closingDollar(i + 2)) return;
    }
    if (c === '\\' && /[[(`]/.test(seg[i + 1] ?? '')) return;
    if (c === ']' && seg[i + 1] === ':') return;
    if (i >= urlEnd && ((c === ':' && seg.startsWith('//', i + 1)) || ((c === 'w' || c === 'W') && /^www\./i.test(seg.slice(i, i + 4))))) {
      let e = i;
      while (e < seg.length && !/[\s<]/.test(seg[e]!)) {
        if (seg[e] === '`') return;
        e++;
      }
      urlEnd = e;
    }
    i++;
  }
}

/** Whether a match of `re` (global) in `text` starts outside its certain code (`certainCode()`). */
function outsideCode(text: string, re: RegExp): boolean {
  const code = certainCode(text);
  let k = 0;
  for (const m of text.matchAll(re)) {
    while (k < code.length && code[k]![1] <= m.index) k++;
    if (!(k < code.length && code[k]![0] <= m.index)) return true;
  }
  return false;
}

/**
 * Whether a block's line on its reply's card says it was not done (`TaskUndone`), so its writer hears why: a block not
 * applied, a message refused, a card not done, a purpose not done but for one the user wrote (theirs stands, and its
 * agents' briefing says so), a share refused or with no project folder to go to (one with nothing to share did all it
 * had to).
 */
export function isUndone(a: TaskPartAction): a is TaskUndone {
  switch (a.kind) {
    case 'unapplied':
      return true;
    case 'message':
      return a.status === 'skipped';
    case 'card':
      return a.skipped !== undefined;
    case 'purpose':
      return a.skipped !== undefined && a.skipped !== 'user';
    case 'share':
      return a.status === 'refused' || (a.status === 'skipped' && a.reason === 'no-folder');
  }
}

/**
 * A reply's task blocks as they are taken (see the top of this file), each with where it was in the text without them
 * (`at`); that text; and where a code fence that never closes begins in it (`unclosed`), everything after its line being
 * its code, a block's lines too. Code is as it always was for this: a fence (its info string holding no backtick).
 * Exported for `test/task-chat-reading.test.ts`, which checks it and `straysIn()` against the chat's own reading.
 */
export function takeBlocks(src: string): { text: string; ops: Array<{ op: TaskOp; at: number }>; unclosed?: number } {
  const ops: Array<{ op: TaskOp; at: number }> = [];
  const closes: Closes = new Map();
  // The text kept, in parts (one string grown and read again would be read whole each time), its length and its end.
  const parts: string[] = [];
  let length = 0;
  let tail = '';
  const keep = (part: string) => {
    if (!part) return;
    parts.push(part);
    length += part.length;
    tail = (tail + part).slice(-2);
  };
  let pos = 0;
  while (pos < src.length) {
    const end = lineEnd(src, pos);
    const next = end < src.length ? end + 1 : src.length;
    const line = src.slice(pos, end);
    const mark = fenceOf(line);
    if (mark) {
      const after = fenceEnd(src, end, mark);
      if (after === undefined) return { text: parts.join('') + src.slice(pos), ops, unclosed: length };
      keep(src.slice(pos, after));
      pos = after;
      continue;
    }
    const run = line.trim() ? blocksAt(src, pos, closes) : undefined;
    if (!run) {
      keep(src.slice(pos, next));
      pos = next;
      continue;
    }
    for (const op of run.ops) ops.push({ op, at: length });
    pos = run.end < src.length ? run.end + 1 : src.length;
    // A block on lines of its own was taken out: the blank line after it goes too when one is before it.
    if (!length || tail === '\n\n') {
      const e = lineEnd(src, pos);
      if (e < src.length && !src.slice(pos, e).trim()) pos = e + 1;
    }
  }
  return { text: parts.join(''), ops };
}

/**
 * The strays in a reply's text without its blocks, each with where it is: every opening task tag there that is not
 * certainly code (`certainCode()`). After the line of a fence that never closes (`unclosed`), that is why. Exported
 * for `test/task-chat-reading.test.ts`, which needs where each stray is.
 */
export function straysIn(text: string, unclosed: number | undefined): Array<{ op: TaskOp; at: number }> {
  if (!/<task-/i.test(text)) return [];
  const code = certainCode(text);
  const strays: Array<{ op: TaskOp; at: number }> = [];
  let k = 0;
  for (const m of text.matchAll(STRAY_TAG)) {
    while (k < code.length && code[k]![1] <= m.index) k++;
    if (k < code.length && code[k]![0] <= m.index) continue;
    const block = m[1]!.toLowerCase().slice('task-'.length) as TaskBlockKind;
    const attrs = m[2] ?? '';
    // Not closed on its line: what follows on the next is not read (an address there neither).
    const closed = text[m.index + m[0].length] === '>';
    const to = block === 'message' ? attr(attrs, 'to') : undefined;
    const id = block === 'card' ? attr(attrs, 'id') : undefined;
    const why: TaskStrayWhy | undefined =
      unclosed !== undefined && m.index >= unclosed
        ? 'unclosed'
        : !closed
          ? 'open'
          : block === 'card' && /\/\s*$/.test(attrs) && !attr(attrs, 'id')
            ? 'no-id'
            : undefined;
    strays.push({ op: { kind: 'stray', block, ...(to ? { to } : {}), ...(id ? { id } : {}), ...(why ? { why } : {}) }, at: m.index });
  }
  return strays;
}

/**
 * The task blocks of a reply, in order, and its text without them (see the top of this file). Every one is taken out
 * of the text: those past `TASK_LIMITS.blocksPerReply` too, which the server does not apply and says so
 * (`applyTaskOps()`). Each opening task tag left in the text that is not certainly code is among the ops as a stray,
 * in its place.
 */
export function splitTask(text: string): { text: string; ops: TaskOp[] } {
  if (!/<task-(?:message|card|purpose|share)/i.test(text)) return { text, ops: [] };
  const src = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const taken = takeBlocks(src);
  const ops: TaskOp[] = [];
  let i = 0;
  // In the reply's order: a block before what followed it.
  for (const stray of straysIn(taken.text, taken.unclosed)) {
    while (i < taken.ops.length && taken.ops[i]!.at <= stray.at) ops.push(taken.ops[i++]!.op);
    ops.push(stray.op);
  }
  while (i < taken.ops.length) ops.push(taken.ops[i++]!.op);
  // Strays alone: the text as it was.
  if (!taken.ops.length) return { text, ops };
  return { text: taken.text.trimEnd(), ops };
}

/**
 * A reply's text while it streams: without its finished task blocks, nor one that has begun at the start
 * of a line (or a tag still being typed there), which the server takes out once the reply ends.
 */
export function withoutTaskBlocks(text: string): string {
  if (!/<(?:t|$)/i.test(text)) return text;
  let rest = text;
  if (/<task-(?:message|card|purpose|share)/i.test(text)) {
    const taken = takeBlocks(text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text);
    if (taken.ops.length) rest = taken.text.trimEnd();
  }
  let last = -1;
  for (const m of rest.matchAll(/(?:^|\n) {0,3}<task-(?:message|card|purpose|share)(?=[\s/>]|$)/gi)) last = m.index;
  if (last >= 0) {
    const tail = rest.slice(last);
    const closed = /<\/task-(?:message|card|purpose|share)\s*>|\/>/i.test(tail);
    if (!closed && !FENCE_LINE.test(tail)) rest = rest.slice(0, last);
  }
  // `<ta`, `<task-mes`… being typed at the start of the last line.
  rest = rest.replace(/(?:^|\n) {0,3}<(?:t(?:a(?:s(?:k(?:-(?:[a-z]{0,7}))?)?)?)?)?$/i, '');
  return rest.trimEnd();
}

/** The words a thread's title or id is matched by: trimmed, case and spaces ignored, quotes and a leading `#` or `@` dropped. */
export function threadKey(value: string): string {
  return value
    .trim()
    .replace(/^["'“”「『#@]+|["'“”」』]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Whether `to` names every thread (`all`, `everyone`, none at all). */
export function toEveryone(to: string | undefined): boolean {
  const k = to === undefined ? '' : threadKey(to);
  return !k || k === 'all' || k === 'everyone' || k === 'everybody' || k === '*' || k === '全部' || k === '所有人';
}

/** The reserved board recipient, a broadcast, or a thread addressed by title or id. */
export function messageTarget(to?: string): 'user' | 'all' | 'thread' {
  if (to?.toLowerCase() === 'user') return 'user';
  return toEveryone(to) ? 'all' : 'thread';
}

/** Whether `thread` names nobody (`none`). */
export function toNobody(thread: string | undefined): boolean {
  const k = thread === undefined ? '' : threadKey(thread);
  return k === 'none' || k === 'nobody' || k === 'unassigned';
}

/**
 * The thread `name` means among `threads` (its id, or its title ignoring case and spaces; a title
 * shared by several means none of them); undefined when it names none.
 */
export function findThread<T extends { id: string; title: string }>(threads: readonly T[], name: string): T | undefined {
  const k = threadKey(name);
  if (!k) return undefined;
  const byId = threads.find((t) => t.id.toLowerCase() === k);
  if (byId) return byId;
  const byTitle = threads.filter((t) => threadKey(t.title) === k);
  return byTitle.length === 1 ? byTitle[0] : undefined;
}

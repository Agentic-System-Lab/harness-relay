import {
  TASK_CARD_STATUSES,
  type TaskBlockKind,
  type TaskCardStatus,
  type TaskMessageHandoff,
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
 * its last line, it is not in a code fence, it does not run across a fence and holds no other task tag outside code;
 * and the chat's Markdown certainly shows it as text where it is (`readCode()`), so that a block an agent showed as an
 * example in code is never applied. The chat shows raw HTML as text (`Markdown.tsx` has no HTML), so a comment hides
 * nothing: a block in one is taken.
 *
 * Anything else stays as text; and every opening task tag left in the text is a stray, which the server says was not
 * applied and asks its writer to write again (`applyTaskOps()`), unless it is certainly code as the chat's Markdown
 * reads it (`certainCode()`): a block meant as one is never lost unsaid. Where the reading is not certain, the tag is
 * a stray all the same, so that an error goes the way of saying too much: a tag only mentioned costs its writer a
 * `[PASS]`, after which its line goes. In time linear in the reply. Pure, shared by the server and the UI.
 */

/** What one block asks. `to`, `thread`: a thread's title or id as the agent wrote it (`all`: every thread; `user`: the project user; `none`: nobody). */
export type TaskOp =
  | {
      kind: 'message';
      text: string;
      to?: string;
      /** Optional structured handoff fields parsed from `<task-message>` attributes (never includes server-only flags or userWords). */
      handoff?: Omit<TaskMessageHandoff, 'artifactVerified' | 'changedFiles' | 'userWords'>;
      /** True when the sender wrote `expect-reply="yes"` (or `"true"` / `"1"`) on `<task-message>`. */
      expectReply?: true;
    }
  | { kind: 'card'; id?: string; title: string; status?: TaskCardStatus; thread?: string; notes?: string }
  | { kind: 'purpose'; text: string }
  /** `<task-share>`: the chat's folder shared with the project's (docs/architecture.md, "Project folders"), what changed and why. */
  | { kind: 'share'; text: string }
  /**
   * A block's opening tag not taken as a block, nor certainly code (`certainCode()`): in a list, a quote or a sentence,
   * split across lines, not closed, text after its closing tag, a code fence or another task tag in it, in a fence that
   * never closes, a block where it is not certainly text (in what may be code: a fence in a list item, a code span or
   * math running on from the line before). Left in the text; never applied, said so, and asked for again (`malformed`);
   * `why`, when it shows what was wrong. A message's address and a card's id, as far as its tag goes on its line.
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
 * A task tag that is CommonMark's raw HTML, an opening one (its attributes' values quoted, unquoted, none) or a closing
 * one, holding no backtick nor `$`: one the chat reads as a tag whole, whatever is in it (`takeBlocks()`).
 */
const TAG_ITSELF =
  /<\/?task-(?:message|card|purpose|share)(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:"[^"`$\n]*"|'[^'`$\n]*'|[^\s"'=<>`$]+))?)*[ \t]*\/?>/gi;

/**
 * A block's opening tag anywhere, its attributes so far in group 2 (it may go on on the next line, and ends before a `<`
 * outside quotes, where another tag may start, and before a quote holding another task tag, which is a stray too): one
 * meant as a block, which is a stray when it is not taken as one. Its name ends as a block's does (`<task-messages>` is
 * none).
 */
const STRAY_TAG =
  /<(task-message|task-card|task-purpose|task-share)(?=[\s/>]|$)((?:[^<>"'\n]|"(?:[^"\n<]|<(?!task-))*"|'(?:[^'\n<]|<(?!task-))*')*)/gi;
/** Any opening task tag, its name ended as a block's is. */
const TASK_TAG = /<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;
/** An opening task tag starting a line: a block's, or one meant as a block. */
const LINE_TASK_TAG = /(?:^|\n)[ \t]{0,3}<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;

/**
 * A value of the attributes of an opening tag, quoted or not, read in order so that what a quoted value
 * says (`notes="… status=done …"`) is never taken for an attribute of its own.
 */
function attr(
  attrs: string,
  name:
    | 'to'
    | 'id'
    | 'status'
    | 'thread'
    | 'notes'
    | 'owner'
    | 'criteria'
    | 'scope'
    | 'open_questions'
    | 'risks'
    | 'artifact'
    | 'version'
    | 'expect-reply'
    | 'expect_reply'
    | 'expectreply',
): string | undefined {
  // A name starts a word only (no name tried from inside a long one), so that reading a tag is linear in its text.
  for (const m of attrs.matchAll(/(?<![\w-])([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g)) {
    if (m[1]!.toLowerCase() !== name) continue;
    return (m[2] ?? m[3] ?? m[4] ?? '').trim() || undefined;
  }
  return undefined;
}

/** Optional structured handoff attributes on `<task-message>`. Never reads verification flags or server-extracted userWords. */
function messageHandoff(attrs: string): Omit<TaskMessageHandoff, 'artifactVerified' | 'changedFiles' | 'userWords'> | undefined {
  const owner = attr(attrs, 'owner');
  const criteria = attr(attrs, 'criteria');
  const scope = attr(attrs, 'scope');
  const openQuestions = attr(attrs, 'open_questions');
  const rawRisks = attr(attrs, 'risks');
  const risks = openQuestions && rawRisks ? `${openQuestions}; ${rawRisks}` : (rawRisks ?? openQuestions);
  const rawArtifact = attr(attrs, 'artifact');
  const rawVersion = attr(attrs, 'version');
  const artifact = rawArtifact && rawVersion ? `${rawArtifact} (${rawVersion})` : (rawArtifact ?? rawVersion);
  if (!owner && !criteria && !scope && !risks && !artifact) return undefined;
  return {
    ...(owner ? { owner } : {}),
    ...(criteria ? { criteria } : {}),
    ...(scope ? { scope } : {}),
    ...(risks ? { risks } : {}),
    ...(artifact ? { artifact } : {}),
  };
}

/** Whether a `<task-message>` opening tag sets `expect-reply="yes"` (or `"true"` / `"1"`). */
function expectsReply(attrs: string): boolean {
  const raw = (attr(attrs, 'expect-reply') ?? attr(attrs, 'expect_reply') ?? attr(attrs, 'expectreply'))?.toLowerCase();
  return raw === 'yes' || raw === 'true' || raw === '1';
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
  const handoff = tag === 'task-message' ? messageHandoff(attrs) : undefined;
  const expectReply = tag === 'task-message' && expectsReply(attrs);
  const op: TaskOp =
    tag === 'task-message'
      ? {
          kind: 'message',
          text: value,
          ...(attr(attrs, 'to') ? { to: attr(attrs, 'to') } : {}),
          ...(handoff ? { handoff } : {}),
          ...(expectReply ? { expectReply: true as const } : {}),
        }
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
function blocksAt(text: string, pos: number, closes: Closes): { ops: Array<{ op: TaskOp; at: number }>; end: number } | undefined {
  const indent = /^[ \t]*/.exec(text.slice(pos, pos + 8))![0];
  if (indent.replace(/\t/g, '    ').length > 3) return undefined;
  const ops: Array<{ op: TaskOp; at: number }> = [];
  let p = pos + indent.length;
  for (;;) {
    const block = blockAt(text, p, closes);
    if (!block) return undefined;
    ops.push({ op: block.op, at: p });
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

/** An HTML block's name (CommonMark's kind 6, micromark's `htmlBlockNames`), as its first tag opens or closes it. */
const HTML_BLOCK_NAME =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \t>]|\/>|$)/i;

/**
 * Whether a line (after its containers' markers) may start an HTML block: one that a closer ends (`htmlCloser()`, kinds
 * 1 to 5), one of a block's name (kind 6), or a tag alone on its line (kind 7, its line ending with `>`). Any other line
 * starting with `<` is a paragraph's, its tag inline.
 */
function htmlBlockMay(content: string): boolean {
  return Boolean(htmlCloser(content)) || HTML_BLOCK_NAME.test(content) || (/^<\/?[A-Za-z]/.test(content) && />[ \t]*$/.test(content));
}

/**
 * CommonMark's inline HTML on one line, whatever it holds: an open tag (its attributes' values unquoted, quoted, none), a
 * closing tag, or an autolink. Never past a `<` (a quoted value holding one is read otherwise), so that trying it at
 * each `<` of a line reads the line once.
 */
const INLINE_HTML =
  /<(?:[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:[^\s"'=<>`]+|'[^'\n<]*'|"[^"\n<]*"))?)*[ \t]*\/?|\/[A-Za-z][A-Za-z0-9-]*[ \t]*|[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/y;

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
  return readCode(text).code;
}

/**
 * Whether a line may only be in a container (a list item, a quote, a footnote): a container's marker before it, or
 * indented four columns or more, where nothing at the top level starts but indented code, which a line at the first
 * column ends.
 */
function onlyContained(line: string): boolean {
  const inner = CONTAINER.exec(line)![0].length;
  return /[^ \t]/.test(line.slice(0, inner)) || indentOf(line) >= 4;
}

/**
 * Where `readCode()` stands while lost: the line before was blank (`blank`); a fence or an HTML block a blank line does
 * not end may be open in a container (`spoiled`, till a line at the first column ends every container); HTML or math a
 * blank line ends may be open (`html`).
 */
interface Lost {
  blank: boolean;
  spoiled: boolean;
  html: boolean;
}

/**
 * Reading on while lost in what only a container holds (`readCode()`), at the line at `pos`: `pos` itself where it follows
 * a blank line and starts at the first column with no `>`, which ends every container (and a blank line ended any
 * paragraph, so it goes on none lazily), so the reading starts afresh there; where to read on from otherwise; undefined
 * where something may have opened at the top level that the reading does not follow (a fence, or an HTML block a blank
 * line does not end). A fence with no container's marker before it is followed where it is one whatever holds it, with
 * nothing open that it may be in: closed by a line indented as it is (`pairedClose()`).
 */
function regained(text: string, pos: number, next: number, line: string, blank: boolean, lost: Lost): number | undefined {
  if (blank) {
    lost.blank = true;
    lost.html = false;
    return next;
  }
  const first = !/^[ \t>]/.test(line);
  if (first && lost.blank) return pos;
  lost.blank = false;
  if (first) lost.spoiled = false;
  const inner = CONTAINER.exec(line)![0].length;
  const content = line.slice(inner);
  const closer = content[0] === '<' ? htmlCloser(content) : undefined;
  const top = indentOf(line) <= 3;
  if (/[^ \t]/.test(line.slice(0, inner))) {
    if (fenceOf(content) || closer) lost.spoiled = true;
  } else {
    const fence = fenceOf(content);
    if (fence) {
      const after = lost.spoiled || lost.html ? undefined : pairedClose(text, next, indentOf(line), fence);
      if (after !== undefined) return after;
      // One that may be at the top level, not followed to its end: nothing after it is certain.
      if (top) return undefined;
      lost.spoiled = true;
      return next;
    }
    if (closer) {
      if (top) return undefined;
      lost.spoiled = true;
    }
  }
  if ((content[0] === '<' && htmlBlockMay(content)) || content.startsWith('$$') || content.startsWith('\\[')) lost.html = true;
  return next;
}

/**
 * Where the line after a fence's closing line starts, the fence indented `indent` columns with its lines from `from`:
 * closed by a line indented as it is, with no line less indented before it nor a closing one indented otherwise, which
 * closes it whatever holds it; undefined otherwise.
 */
function pairedClose(text: string, from: number, indent: number, fence: string): number | undefined {
  for (let p = from; p < text.length;) {
    const e = lineEnd(text, p);
    const l = text.slice(p, e);
    if (closesFence(l.trimStart(), fence)) return indentOf(l) === indent ? (e < text.length ? e + 1 : text.length) : undefined;
    if (l.trim() && indentOf(l) < indent) return undefined;
    p = e < text.length ? e + 1 : text.length;
  }
  return undefined;
}

/** A run of blocks on lines of their own (`takeBlocks()`): where its first line starts, and where the line after it does. */
interface BlockLines {
  start: number;
  next: number;
}

/**
 * `certainCode()`, and which of `blocks` (in order) are certainly text where they are: read as the chat's Markdown reads
 * the reply, each one taken out once found certain (the reading goes on as if its lines were not there). One is where the
 * reading reaches its first line, not inside code, nor HTML or math whose end it does not follow (inside an HTML block
 * at the top level, which the chat shows as it is, it is), and with no paragraph running on into it from a line that may
 * leave code or math open (`lineClosed()`). Past anything the reading does not follow, none is.
 */
function readCode(text: string, blocks: readonly BlockLines[] = []): { code: Array<[number, number]>; sure: Set<number> } {
  const code: Array<[number, number]> = [];
  const sure = new Set<number>();
  // The next of `blocks` not yet reached.
  let b = 0;
  /** The block whose first line starts at `pos`, if any (those passed over are inside what was read otherwise). */
  const blockAtLine = (pos: number) => {
    while (b < blocks.length && blocks[b]!.start < pos) b++;
    return blocks[b]?.start === pos ? blocks[b++] : undefined;
  };
  const add = (a: number, b: number) => {
    if (b > a) code.push([a, b]);
  };
  const found = new Map<HtmlCloser, { from: number; at: number; end: number; none: boolean }>();
  /** The closer of `c` at or after `from`, as last found (as `Closes`). */
  const closerAt = (c: HtmlCloser, from: number) => {
    const last = found.get(c);
    if (last && from >= last.from && (last.at < 0 || from <= last.at)) return last;
    c.re.lastIndex = from;
    const m = c.re.exec(text);
    // A closer not CommonMark's (`--!>`): as none found, so nothing after it is certain. With none at all (`none`), an
    // HTML block at the top level runs to the end.
    const hit = m && m[0] !== '--!>' ? { from, at: m.index, end: m.index + m[0].length, none: false } : { from, at: -1, end: -1, none: !m };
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
  // Nothing open that may run on into the next line as code or math: since a blank line or the end of a block followed,
  // each line that may be a paragraph's leaves nothing open (`lineClosed()`). Where it holds, a block is certainly text.
  let flow = true;
  // `open`: the paragraph may run on past its last line read (into a line not followed), so a `$` there may close math.
  const endSeg = (open = false) => {
    if (seg >= 0) spansIn(text, seg, segEnd, add, open);
    seg = -1;
  };
  // What lies ahead of a paragraph's line, to the next blank line (`lineClosed()`).
  let ahead: Ahead | undefined;
  const aheadAt = (at: number) => (ahead && at < ahead.end ? ahead : (ahead = aheadOf(text, at)));
  // Whether the line at `pos` (its content from `from` to `to`) leaves nothing open, read only while a block is yet to come.
  const noneOpen = (pos: number, from: number, to: number) => b >= blocks.length || lineClosed(text, from, to, () => aheadAt(pos));
  // Raw HTML or math: to its line `until` (an HTML block only a closer ends), and then, unless `real` (one at the top
  // level, which ends right there), to a blank line. `top`: its first line may be at the top level.
  let region: { until: number; real: boolean; top: boolean } | undefined;
  // Lost in something only a container may hold (a list item, a quote, a footnote): read again from the first line after
  // a blank line that starts at its first column with no `>` (`regained()`), which every container ends, so long as
  // nothing that may be at the top level has opened since.
  let lost: Lost | undefined;
  /**
   * Lose track at `line` (the next line at `next`), and where to read on from: only where a container must hold it,
   * undefined otherwise. A fence there closed by a line indented as it is (`pairedClose()`) is closed whatever holds it.
   */
  const lose = (line: string, next: number, inRegion: boolean): number | undefined => {
    if (!onlyContained(line) || (inRegion && region?.top)) return undefined;
    endSeg(true);
    region = undefined;
    lost = { blank: false, spoiled: true, html: inRegion };
    const inner = CONTAINER.exec(line)![0].length;
    const fence = !inRegion && !/[^ \t]/.test(line.slice(0, inner)) ? fenceOf(line.slice(inner)) : undefined;
    const after = fence ? pairedClose(text, next, indentOf(line), fence) : undefined;
    if (after === undefined) return next;
    lost.spoiled = false;
    return after;
  };
  while (pos < text.length) {
    const end = lineEnd(text, pos);
    const next = end < text.length ? end + 1 : text.length;
    const line = text.slice(pos, end);
    const blank = !line.trim();
    if (lost) {
      const step = regained(text, pos, next, line, blank, lost);
      if (step === undefined) break;
      if (step === pos) {
        // Every container ended, nothing at the top level open: read afresh.
        lost = undefined;
        prevBlank = true;
        nested = false;
        endsBlock = false;
        indented = false;
        flow = true;
      } else {
        pos = step;
        continue;
      }
    }
    if (region?.real) {
      if (pos < region.until) {
        // Raw HTML to its closer, shown as it is: a block there is certainly text.
        const block = blockAtLine(pos);
        if (block) sure.add(block.start);
        pos = block ? block.next : next;
        continue;
      }
      region = undefined;
      endsBlock = true;
      flow = true;
    } else if (region) {
      if (blank && pos >= region.until) region = undefined;
      else {
        // Not read as Markdown here, or read in ways not followed: what may open a list, or an HTML block that runs on.
        if (!blank) {
          // An HTML block's lines are shown as they are, a paragraph's as they read: a block is text in both, after lines
          // that leave nothing open.
          const block = blockAtLine(pos);
          if (block && flow) {
            sure.add(block.start);
            pos = block.next;
            continue;
          }
          if (ITEM.test(line)) nested = true;
          const inner = CONTAINER.exec(line)![0].length;
          flow &&= noneOpen(pos, pos + inner, lineEnd(text, pos));
          // A fence's line: where the HTML or math is a paragraph, it opens or closes a fence, so which is not certain.
          if (/^(?:`{3,}|~{3,})/.test(line.slice(inner))) {
            const at = lose(line, next, true);
            if (at === undefined) break;
            pos = at;
            continue;
          }
          const closer = line[inner] === '<' ? htmlCloser(line.slice(inner)) : undefined;
          if (closer) {
            const hit = closerAt(closer, pos + inner + closer.skip);
            if (hit.at < 0) {
              const at = lose(line, next, true);
              if (at === undefined) break;
              pos = at;
              continue;
            }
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
      flow = true;
      pos = next;
      continue;
    }
    const block = blockAtLine(pos);
    if (block && flow) {
      sure.add(block.start);
      pos = block.next;
      continue;
    }
    const width = indentOf(line);
    if (ITEM.test(line)) nested = true;
    else if (prevBlank && width <= 1) nested = false;
    if (width >= 4 && !nested && (prevBlank || endsBlock || indented)) {
      endSeg();
      add(pos, end);
      indented = true;
      flow = true;
      prevBlank = false;
      endsBlock = false;
      pos = next;
      continue;
    }
    indented = false;
    const inner = CONTAINER.exec(line)![0].length;
    const content = line.slice(inner);
    if ((content[0] === '<' && htmlBlockMay(content)) || content.startsWith('$$') || content.startsWith('\\[')) {
      const closer = content[0] === '<' ? htmlCloser(content) : undefined;
      // No container marker before it, as a block of its own at the top level: CommonMark's block, to its closer.
      const real = Boolean(closer) && !/[^ \t]/.test(line.slice(0, inner)) && width <= 3 && !nested;
      // Any other may be the paragraph's next line.
      endSeg(!real);
      if (!real) flow &&= noneOpen(pos, pos + inner, end);
      if (closer) {
        const hit = closerAt(closer, pos + inner + closer.skip);
        if (hit.at < 0 && !(real && hit.none)) {
          const at = lose(line, next, false);
          if (at === undefined) break;
          pos = at;
          continue;
        }
        const last = hit.at < 0 ? text.length : lineEnd(text, hit.at);
        region = { until: real ? last + 1 : last, real, top: !onlyContained(line) };
      } else region = { until: pos, real: false, top: !onlyContained(line) };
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
      let adrift = false;
      while (p < text.length) {
        const e = lineEnd(text, p);
        let l = text.slice(p, e);
        if (quoted) {
          if (!l.startsWith(quoted.prefix) || l[quoted.prefix.length] === '\t') {
            // Another quote's markers, the same spelled otherwise, or a tab after them: how far it reaches is not certain.
            adrift = /^ {0,3}>/.test(l);
            // A line not in the quote ends it, and its fence.
            if (!adrift) stop = p;
            break;
          }
          l = l.slice(quoted.prefix.length + (l[quoted.prefix.length] === ' ' ? 1 : 0));
        }
        if (closesFence(l.trimStart(), fence)) {
          // A tab before it in a quote: how far in it is depends on the markers' columns, so whether it closes is not certain.
          if (quoted && /^ *\t/.test(l)) {
            adrift = true;
            break;
          }
          // Indented in columns, a tab to the next multiple of four (one indented four or more is the fence's own line).
          if (inItem ? indentOf(l) === indent : indentOf(l) <= 3) {
            stop = e < text.length ? e + 1 : text.length;
            closed = true;
            break;
          }
          if (inItem) {
            adrift = true;
            break;
          }
        } else if (inItem && l.trim() && indentOf(l) < indent) {
          adrift = true;
          break;
        }
        p = e < text.length ? e + 1 : text.length;
      }
      // A quote's fence ends with the text; one that never closes or whose end is not certain, nothing after it is certain.
      if (stop === undefined && quoted && !adrift) stop = text.length;
      if (stop === undefined) {
        const at = lose(line, next, false);
        if (at === undefined) break;
        pos = at;
        continue;
      }
      // A ```math fence is shown as a formula (`Markdown.tsx`), not as code: a tag in it is shown too.
      const lang = line
        .slice(line.indexOf(fence) + fence.length)
        .trim()
        .split(/\s/)[0];
      if (lang !== 'math') add(pos, stop);
      prevBlank = false;
      indented = false;
      endsBlock = closed && Boolean(mark);
      // Closed, or ended with its quote: what follows starts afresh.
      flow = true;
      pos = stop;
      continue;
    }
    // A fence's line not followed as one (after a list item's marker, in a quote spelled otherwise or after a tab, indented
    // where a list item may hold it): the chat may open or close a fence there, so nothing after it is certain. Only one
    // at the top level indented four columns or more is certainly none.
    if (fenceOf(content) && !(width >= 4 && !nested && !/[^ \t]/.test(line.slice(0, inner)))) {
      const at = lose(line, next, false);
      if (at === undefined) break;
      pos = at;
      continue;
    }
    prevBlank = false;
    // A heading or a thematic break at the top level ends the paragraph before it, and a heading's spans are its own.
    if (HEADING.test(line) || THEMATIC.test(line)) {
      endSeg();
      spansIn(text, pos, end, add);
      endsBlock = true;
      // A heading's spans end with it; a thematic break's line may be a paragraph's own, lazily (it holds nothing open).
      if (HEADING.test(line)) flow = true;
      pos = next;
      continue;
    }
    if (seg < 0) seg = pos;
    flow &&= noneOpen(pos, pos + inner, end);
    segEnd = end;
    endsBlock = false;
    pos = next;
  }
  // Stopped on a line not followed: the paragraph may run on into it.
  endSeg(pos < text.length);
  return { code, sure };
}

/**
 * From a paragraph's line to the next blank line (`end`, past which no paragraph runs), what may close what the line
 * leaves open: the last run of backticks of each length, each run of `$` (`dollars`, in order), and the last `$$`, `\)`
 * and `\]`. Built once for each stretch between blank lines, so that the reading stays linear.
 */
interface Ahead {
  end: number;
  runs: Map<number, number>;
  dollars: Array<{ at: number; n: number }>;
  double: number;
  paren: number;
  bracket: number;
}

function aheadOf(text: string, from: number): Ahead {
  let end = from;
  while (end < text.length) {
    const e = lineEnd(text, end);
    if (!/[^ \t]/.test(text.slice(end, e))) break;
    end = e < text.length ? e + 1 : text.length;
  }
  const runs = new Map<number, number>();
  const dollars: Ahead['dollars'] = [];
  for (const m of text.slice(from, end).matchAll(/`+|\$+/g)) {
    if (m[0][0] === '$') dollars.push({ at: from + m.index, n: m[0].length });
    else runs.set(m[0].length, from + m.index);
  }
  const stretch = text.slice(from, end);
  const last = (s: string) => {
    const at = stretch.lastIndexOf(s);
    return at >= 0 ? from + at : -1;
  };
  return { end, runs, dollars, double: last('$$'), paren: last('\\)'), bracket: last('\\]') };
}

/**
 * Where math that `$` or `$$` opens (`open`, its length) closes on its `line`, as `src/shared/math.ts` reads it: at the
 * first run of as many after content not all white space, a single `$` also after no white space and before no digit;
 * a single `$` refused by the first `$` after it (`-2`) is none. `-1`: not on its line. A backslash and the character
 * after it go together.
 */
function mathEnd(line: string, from: number, open: number): number {
  let filled = false;
  let afterSpace = false;
  for (let j = from; j < line.length;) {
    const c = line[j]!;
    if (c === '\\') {
      filled = true;
      afterSpace = false;
      j += 2;
      continue;
    }
    if (c === '$') {
      let n = 0;
      while (line[j + n] === '$') n++;
      if (n === open && filled && (open === 2 || (!afterSpace && !/[0-9]/.test(line[j + n] ?? '')))) return j + n;
      if (open === 1) return -2;
      filled = true;
      afterSpace = false;
      j += n;
      continue;
    }
    afterSpace = /\s/.test(c);
    if (!afterSpace) filled = true;
    j++;
  }
  return -1;
}

/**
 * Whether the first `$` after `to` (`ahead`) may close math a single `$` opened before it: it decides, as
 * `src/shared/math.ts` reads it (one on its own after no white space, before no digit), unless a backslash is before it
 * (then one after it may) or before the white space (which it escapes).
 */
function closesAhead(text: string, ahead: Ahead, to: number): boolean {
  let lo = 0;
  let hi = ahead.dollars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ahead.dollars[mid]!.at < to) lo = mid + 1;
    else hi = mid;
  }
  const next = ahead.dollars[lo];
  if (!next) return false;
  const before = text[next.at - 1] ?? ' ';
  return before === '\\' || text[next.at - 2] === '\\' || (next.n === 1 && !/\s/.test(before) && !/[0-9]/.test(text[next.at + 1] ?? ''));
}

/**
 * Whether a paragraph's line (`from` to `to`, after its containers' markers) leaves nothing open that may run on as code
 * or math into what follows it, where a block would be shown as code or math: each run of backticks closed on its line
 * by the next as long, or none as long ahead (`aheadOf`, to the next blank line, read only when needed; with none, a
 * run not closed on its line is open); math (`$`, `$$` and `\(` as `src/shared/math.ts` opens them, `\[`) closed on
 * its line with nothing in it read otherwise, or nothing ahead that may close it; no escaped backtick; HTML or an
 * autolink (`<` and a letter, `/`, `!` or `?`) only with nothing after it on its line that may open code or math (what
 * it holds is no code: it is HTML, or a `<` as it is); no URL (`www.`, `://`) holding a backtick, `$`, `\`, `[` or `]`,
 * which may or may not be a literal autolink; and no link text, image, definition or link title that may run on (more
 * `[` than `]`, a `]:`, a `](` with no `)` on its line or a quote or `(` before it), where a block would be hidden.
 * Linear in the line, its runs paired as `spansIn()` pairs them.
 */
function lineClosed(text: string, from: number, to: number, aheadOf?: () => Ahead): boolean {
  const line = text.slice(from, to);
  // Most lines hold nothing of these.
  if (!/[`$\\<[\]]|:\/\/|www\./i.test(line)) return true;
  let known: Ahead | undefined;
  const ahead = () => (known ??= aheadOf?.());
  const runs: Array<{ at: number; n: number }> = [];
  const byLength = new Map<number, number[]>();
  for (const m of line.matchAll(/`+/g)) {
    const same = byLength.get(m[0].length);
    if (same) same.push(runs.length);
    else byLength.set(m[0].length, [runs.length]);
    runs.push({ at: m.index, n: m[0].length });
  }
  const searched = new Map<number, number>();
  // Where each of these is next, from where it was last looked for: each looked for once a line.
  const found = new Map<RegExp, number>();
  const nextOf = (find: RegExp, at: number) => {
    const known = found.get(find);
    if (known !== undefined && known >= at) return known;
    find.lastIndex = at;
    const m = find.exec(line);
    const where = m ? m.index : line.length;
    found.set(find, where);
    return where;
  };
  let r = 0;
  let brackets = 0;
  for (let i = 0; i < line.length;) {
    const c = line[i]!;
    if (c === '`') {
      while (runs[r]!.at < i) r++;
      const open = runs[r]!;
      const same = byLength.get(open.n)!;
      let k = searched.get(open.n) ?? 0;
      while (k < same.length && same[k]! <= r) k++;
      searched.set(open.n, k);
      if (k < same.length) {
        r = same[k]! + 1;
        i = runs[r - 1]!.at + open.n;
        continue;
      }
      // None as long on its line: one ahead may close it.
      const far = ahead();
      if (!far || (far.runs.get(open.n) ?? -1) >= to) return false;
      r++;
      i += open.n;
      continue;
    }
    if (c === '$') {
      let n = 0;
      while (line[i + n] === '$') n++;
      // No math: three or more, after a digit, a single one before white space.
      if (n > 2 || /\p{Nd}/u.test(text[from + i - 1] ?? '') || (n === 1 && (i + 1 >= line.length || /\s/.test(line[i + 1]!)))) {
        i += n;
        continue;
      }
      const close = mathEnd(line, i + n, n);
      const far = close === -1 ? ahead() : undefined;
      if (close === -1 && (!far || (n === 1 ? closesAhead(text, far, to) : far.double >= to))) return false;
      i = close >= 0 ? close : i + n;
      continue;
    }
    if (c === '\\') {
      const d = line[i + 1] ?? '';
      if (d === '`') return false;
      if (d === '(') {
        // Math or an escaped parenthesis: either way, done with once nothing in it may be read otherwise.
        const close = nextOf(PAREN_CLOSE, i + 2);
        if (close < line.length) {
          if (nextOf(MATH_ODD, i + 2) < close) return false;
          i = close + 2;
          continue;
        }
        const far = ahead();
        if (!far || far.paren >= to) return false;
      }
      // Displayed only where its first `\]` ends a line, which may be this one or one ahead.
      if (d === '[' && (nextOf(BRACKET_CLOSE, i + 2) < line.length || (ahead()?.bracket ?? to) >= to)) return false;
      i += /[!-/:-@[-`{-~]/.test(d) ? 2 : 1;
      continue;
    }
    if (c === '<' && /[A-Za-z/!?]/.test(line[i + 1] ?? '')) {
      // A tag or an autolink: what it holds is no code.
      INLINE_HTML.lastIndex = i;
      if (INLINE_HTML.test(line)) {
        i = INLINE_HTML.lastIndex;
        continue;
      }
      // Anything else to the next `>` on its line (a comment, a tag read otherwise): HTML, or text, which is read on; only
      // with nothing in it read otherwise is which not to matter. With no `>`, a tag running on holds what follows.
      const close = nextOf(GT, i);
      if (close < line.length && nextOf(HTML_ODD, i) < close) return false;
      i++;
      continue;
    }
    if ((c === ':' && line.startsWith('//', i + 1)) || ((c === 'w' || c === 'W') && /^www\./i.test(line.slice(i, i + 4)))) {
      // A literal autolink holds what is in it, or is none (after a `$`, say), so it is read alike either way only with
      // nothing in it that may open code, math or a link's text.
      while (i < line.length && !/[\s<]/.test(line[i]!)) if (/[`$\\[\]]/.test(line[i++]!)) return false;
      continue;
    }
    if (c === '[') brackets++;
    else if (c === ']') {
      if (line[i + 1] === ':') return false;
      // A link's destination and title: none may run on, where a block would be its title. Read on as text (it may be
      // no link), only once nothing in it may hold a closing parenthesis or start a title.
      if (line[i + 1] === '(') {
        const close = nextOf(PAREN, i + 2);
        if (close >= line.length || nextOf(TITLE_ODD, i + 2) < close) return false;
      }
      brackets--;
    }
    i++;
  }
  return brackets <= 0;
}

/**
 * What `lineClosed()` looks for ahead on its line: `\)`, `\]`, `>`, `)`, and what may be read otherwise in math, in HTML,
 * or in a link's destination.
 */
const PAREN_CLOSE = /\\\)/g;
const BRACKET_CLOSE = /\\\]/g;
const GT = />/g;
const PAREN = /\)/g;
const TITLE_ODD = /["'(]/g;
const MATH_ODD = /[`$\\<]/g;
const HTML_ODD = /[`$\\[\]]/g;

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
function spansIn(text: string, from: number, to: number, add: (a: number, b: number) => void, open = false): void {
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
    if (dollar && from >= dollar.from && (dollar.at < 0 || from <= dollar.at)) return dollar.at >= 0 || open;
    let at = seg.indexOf('$', from);
    while (at >= 0 && (/\s/.test(seg[at - 1] ?? ' ') || /\p{Nd}/u.test(seg[at + 1] ?? ''))) at = seg.indexOf('$', at + 1);
    dollar = { from, at };
    // None in the paragraph: one where it may run on may close it.
    return at >= 0 || open;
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
 * (`at`), where its opening tag was in the reply (`from`) and where the line after its last starts (`to`); that text; where a code fence that never closes begins in it (`unclosed`), everything after its line being
 * its code, a block's lines too; and where blocks are left in it that are not certainly text (`doubtful`). Found as they
 * always were (on lines of their own, outside a fence, its info string holding no backtick), a run of them is taken only
 * where the chat's Markdown certainly shows it as text (`readCode()`), several on a line only when nothing in their
 * text may open code or math: never one the agent showed as an example in code. One left is a stray, or code.
 * Exported for `test/task-chat-reading.test.ts`, which checks it and `straysIn()` against the chat's own reading.
 */
export function takeBlocks(src: string): {
  text: string;
  ops: Array<{ op: TaskOp; at: number; from: number; to: number }>;
  unclosed?: number;
  doubtful: Array<[number, number]>;
} {
  const closes: Closes = new Map();
  // The runs of blocks as they always were found, and where a fence that never closes begins.
  const runs: Array<{ start: number; next: number; ops: Array<{ op: TaskOp; at: number }> }> = [];
  let open: number | undefined;
  for (let pos = 0; pos < src.length;) {
    const end = lineEnd(src, pos);
    const line = src.slice(pos, end);
    const mark = fenceOf(line);
    if (mark) {
      const after = fenceEnd(src, end, mark);
      if (after === undefined) {
        open = pos;
        break;
      }
      pos = after;
      continue;
    }
    const run = line.trim() ? blocksAt(src, pos, closes) : undefined;
    const next = (run ? run.end : end) < src.length ? (run ? run.end : end) + 1 : src.length;
    if (run) runs.push({ start: pos, next, ops: run.ops });
    pos = next;
  }
  // Several on a line: their tags as raw HTML, nothing else in their lines that may open code or math (a span closed
  // there may still hold a tag of the next).
  const sure = runs.length
    ? readCode(
        src,
        runs.filter((r) => r.ops.length < 2 || !/[`$\\]/.test(src.slice(r.start, r.next).replace(TAG_ITSELF, ' '))),
      ).sure
    : new Set<number>();
  const ops: Array<{ op: TaskOp; at: number; from: number; to: number }> = [];
  const doubtful: Array<[number, number]> = [];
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
  for (const run of runs) {
    keep(src.slice(pos, run.start));
    pos = run.next;
    if (!sure.has(run.start)) {
      doubtful.push([length, length + run.next - run.start]);
      keep(src.slice(run.start, run.next));
      continue;
    }
    for (const { op, at } of run.ops) ops.push({ op, at: length, from: at, to: run.next });
    // A block on lines of its own was taken out: the blank line after it goes too when one is before it.
    if (!length || tail === '\n\n') {
      const e = lineEnd(src, pos);
      if (e < src.length && !src.slice(pos, e).trim()) pos = e + 1;
    }
  }
  if (open === undefined) {
    keep(src.slice(pos));
    return { text: parts.join(''), ops, doubtful };
  }
  keep(src.slice(pos, open));
  return { text: parts.join('') + src.slice(open), ops, unclosed: length, doubtful };
}

/**
 * The strays in a reply's text without its blocks, each with where it is: every opening task tag there that is not
 * certainly code (`certainCode()`). After the line of a fence that never closes (`unclosed`), that is why; so is a
 * block left where it is not certainly text (`doubtful`, `code`). Exported for `test/task-chat-reading.test.ts`, which
 * needs where each stray is.
 */
export function straysIn(
  text: string,
  unclosed: number | undefined,
  doubtful: ReadonlyArray<readonly [number, number]> = [],
): Array<{ op: TaskOp; at: number }> {
  if (!/<task-/i.test(text)) return [];
  const code = certainCode(text);
  const strays: Array<{ op: TaskOp; at: number }> = [];
  let k = 0;
  let d = 0;
  for (const m of text.matchAll(STRAY_TAG)) {
    while (k < code.length && code[k]![1] <= m.index) k++;
    if (k < code.length && code[k]![0] <= m.index) continue;
    while (d < doubtful.length && doubtful[d]![1] <= m.index) d++;
    const block = m[1]!.toLowerCase().slice('task-'.length) as TaskBlockKind;
    const attrs = m[2] ?? '';
    // Not closed on its line: what follows on the next is not read (an address there neither).
    const closed = text[m.index + m[0].length] === '>';
    const to = block === 'message' ? attr(attrs, 'to') : undefined;
    const id = block === 'card' ? attr(attrs, 'id') : undefined;
    const why: TaskStrayWhy | undefined =
      unclosed !== undefined && m.index >= unclosed
        ? 'unclosed'
        : d < doubtful.length && doubtful[d]![0] <= m.index
          ? 'code'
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
  for (const stray of straysIn(taken.text, taken.unclosed, taken.doubtful)) {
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

/** What `threadKey()` drops at the start of a title or an id, and at its end. */
const KEY_LEADS = new Set(['"', "'", '“', '”', '「', '『', '#', '@']);
const KEY_TRAILS = new Set(['"', "'", '“', '”', '」', '』']);

/**
 * The words a thread's title or id is matched by: trimmed, case and spaces ignored, quotes and a leading `#` or `@`
 * dropped. Read once from each end (a pattern for the quotes at the end tries again from each quote of a run).
 */
export function threadKey(value: string): string {
  const trimmed = value.trim();
  let start = 0;
  while (start < trimmed.length && KEY_LEADS.has(trimmed[start]!)) start++;
  let end = trimmed.length;
  while (end > start && KEY_TRAILS.has(trimmed[end - 1]!)) end--;
  return trimmed.slice(start, end).replace(/\s+/g, ' ').toLowerCase();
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

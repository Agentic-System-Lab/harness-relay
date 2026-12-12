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
 * block is taken: it starts a line (indented at most three spaces), only other blocks follow it on its
 * last line, it is not code (in a fence, indented as code, in an HTML comment), it does not run across a fence and
 * holds no other task tag outside code. Anything else stays as text; but an opening task tag outside code (as
 * Markdown reads the reply: a fence, indented code outside a list, an inline code span, over lines too, an HTML
 * comment) that is not taken, wherever it is (in a list, a quote, a sentence, a list's indented lines, split across
 * lines), is a stray, which the server says was not applied and asks its writer to write again (`applyTaskOps()`):
 * a block meant as one is never lost unsaid. A tag only mentioned goes in backticks. In time linear in the reply.
 * Pure, shared by the server and the UI.
 */

/** What one block asks. `to`, `thread`: a thread's title or id as the agent wrote it (`all`: every thread; `user`: the project user; `none`: nobody). */
export type TaskOp =
  | { kind: 'message'; text: string; to?: string }
  | { kind: 'card'; id?: string; title: string; status?: TaskCardStatus; thread?: string; notes?: string }
  | { kind: 'purpose'; text: string }
  /** `<task-share>`: the chat's folder shared with the project's (docs/architecture.md, "Project folders"), what changed and why. */
  | { kind: 'share'; text: string }
  /**
   * A block's opening tag outside code that was not taken as a block: in a list, a quote or a sentence, split across
   * lines, not closed, text after its closing tag, a code fence or another task tag in it. Left in the text; never
   * applied, said so, and asked for again (`malformed`); `why`, when its tag shows what was wrong.
   */
  | { kind: 'stray'; block: TaskBlockKind; to?: string; why?: TaskStrayWhy };

const TAGS = ['task-message', 'task-card', 'task-purpose', 'task-share'] as const;
type Tag = (typeof TAGS)[number];

/** A fence's opening or closing line: three or more backticks or tildes (indented at most three spaces past its list item's content). */
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
/** A fence line anywhere in a text (one a block must not run across). */
const FENCE_LINE = /(?:^|\n)[ \t]{0,3}(?:`{3,}|~{3,})/;
/**
 * A block's opening tag, its attributes in group 2 (a quoted value may hold a `>`: a card's notes). A block is one by
 * its shape alone, however long: one longer than its limit is still the agent's, which the server refuses whole and
 * says so (`applyTaskOps()`), never left as text nor cut.
 */
const OPEN = /<(task-message|task-card|task-purpose|task-share)(?=[\s/>])((?:[^>"'\n]|"[^"\n]*"|'[^'\n]*')*)>/iy;

/**
 * A block's opening tag anywhere, its attributes so far in group 2 (it may go on on the next line): one meant as a block,
 * which is a stray when it is not taken as one. Its name ends as a block's does (`<task-messages>` is none).
 */
const STRAY_TAG = /<(task-message|task-card|task-purpose|task-share)(?=[\s/>]|$)((?:[^>"'\n]|"[^"\n]*"|'[^'\n]*')*)/gi;
/** Any opening task tag, its name ended as a block's is. */
const TASK_TAG = /<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;
/** An opening task tag starting a line: a block's, or one meant as a block. */
const LINE_TASK_TAG = /(?:^|\n)[ \t]{0,3}<task-(?:message|card|purpose|share)(?=[\s/>]|$)/i;

/**
 * A value of the attributes of an opening tag, quoted or not, read in order so that what a quoted value
 * says (`notes="… status=done …"`) is never taken for an attribute of its own.
 */
function attr(attrs: string, name: 'to' | 'id' | 'status' | 'thread' | 'notes'): string | undefined {
  for (const m of attrs.matchAll(/([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g)) {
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
  if (TASK_TAG.test(body) && TASK_TAG.test(withoutCode(body))) return undefined;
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
 * Where the fence opened by `mark` on the line ending at `end` closes: after its closing line (indented at most `most`), or
 * the end of `text`.
 */
function fenceEnd(text: string, end: number, mark: string, most: number): number {
  let pos = end < text.length ? end + 1 : text.length;
  while (pos < text.length) {
    const e = lineEnd(text, pos);
    const line = text.slice(pos, e);
    const m = FENCE.exec(line);
    if (
      m &&
      indentOf(line).width <= most &&
      m[1]![0] === mark[0] &&
      m[1]!.length >= mark.length &&
      !line.trim().slice(m[1]!.length).trim()
    ) {
      return e < text.length ? e + 1 : text.length;
    }
    pos = e < text.length ? e + 1 : text.length;
  }
  return text.length;
}

/** How far a line is indented, a tab as four spaces, and what indents it. */
function indentOf(line: string): { width: number; lead: string } {
  const lead = /^[ \t]*/.exec(line)![0];
  let width = 0;
  for (const c of lead) width = c === '\t' ? width + 4 - (width % 4) : width + 1;
  return { width, lead };
}

/** A list item's marker and the spaces after it (its content's column, from where the marker starts). */
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?: {1,4}|\t|$)/;
/** A line that starts a block of its own (a heading, a quote, a list item): a paragraph before it ends there. */
const STARTS_BLOCK = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/** `text` blanked with spaces, its line breaks kept. */
const blanked = (text: string) => text.replace(/[^\n]/g, ' ');

/**
 * A text with its code spans and HTML comments blanked out, as Markdown reads them in a paragraph: a run of backticks up
 * to the next run as long (over lines too), a run that none closes being a backtick as any other; `<!--` up to `-->`;
 * whichever starts first. Linear: each run's next one as long is found from where the last search for that length
 * stopped, and the text is searched for a comment's ends once.
 */
function withoutCode(text: string): string {
  if (!text.includes('`') && !text.includes('<!--')) return text;
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  const byLength = new Map<number, number[]>();
  runs.forEach((r, i) => {
    const same = byLength.get(r.n);
    if (same) same.push(i);
    else byLength.set(r.n, [i]);
  });
  const searched = new Map<number, number>();
  let comment = text.indexOf('<!--');
  let out = '';
  let pos = 0;
  let i = 0;
  for (;;) {
    while (i < runs.length && runs[i]!.at < pos) i++;
    if (comment >= 0 && comment < pos) comment = text.indexOf('<!--', pos);
    const runAt = i < runs.length ? runs[i]!.at : Infinity;
    const commentAt = comment >= 0 ? comment : Infinity;
    if (runAt === Infinity && commentAt === Infinity) break;
    if (commentAt < runAt) {
      const end = text.indexOf('-->', commentAt + 4);
      // None closes it: no comment from here on (none after it closes either).
      if (end < 0) {
        comment = -1;
        continue;
      }
      out += text.slice(pos, commentAt) + blanked(text.slice(commentAt, end + 3));
      pos = end + 3;
      continue;
    }
    const open = runs[i]!;
    const same = byLength.get(open.n)!;
    let k = searched.get(open.n) ?? 0;
    while (k < same.length && same[k]! <= i) k++;
    searched.set(open.n, k);
    if (k >= same.length) {
      i++;
      continue;
    }
    const close = runs[same[k]!]!;
    out += text.slice(pos, open.at) + blanked(text.slice(open.at, close.at + close.n));
    pos = close.at + close.n;
    i = same[k]! + 1;
  }
  return out + text.slice(pos);
}

/** The strays a paragraph not taken as blocks holds (see `TaskOp`): each opening task tag in it, outside its code. */
function straysOf(paragraph: string): TaskOp[] {
  if (!/<task-/i.test(paragraph)) return [];
  const text = withoutCode(paragraph);
  return [...text.matchAll(STRAY_TAG)].map((m) => {
    const block = m[1]!.toLowerCase().slice('task-'.length) as TaskBlockKind;
    const attrs = m[2] ?? '';
    // Not closed on its line: what follows is not read, its address neither.
    const closed = text[m.index + m[0].length] === '>';
    const to = block === 'message' ? attr(attrs, 'to') : undefined;
    const why: TaskStrayWhy | undefined = !closed
      ? 'open'
      : block === 'card' && /\/\s*$/.test(attrs) && !attr(attrs, 'id')
        ? 'no-id'
        : undefined;
    return { kind: 'stray', block, ...(to ? { to } : {}), ...(why ? { why } : {}) };
  });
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
 * The task blocks of a reply, in order, and its text without them. Only lines of blocks alone are taken, outside code
 * (see the top of this file). Every one is taken out of the text: those past `TASK_LIMITS.blocksPerReply` too, which
 * the server does not apply and says so (`applyTaskOps()`). An opening task tag outside code that is not taken stays in
 * the text, and is among the ops as a stray, in its place. Code as Markdown reads it: a fence, an HTML comment from a
 * line it starts, a line indented four spaces past its list item's content (or the margin) after a blank line or more
 * such code, and a paragraph's code spans and comments, over its lines.
 */
export function splitTask(text: string): { text: string; ops: TaskOp[] } {
  if (!/<task-(?:message|card|purpose|share)/i.test(text)) return { text, ops: [] };
  const src = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const ops: TaskOp[] = [];
  const closes: Closes = new Map();
  let out = '';
  let pos = 0;
  let inCode = false;
  let prevBlank = true;
  // The content columns of the list items the lines are in, innermost last.
  const lists: number[] = [];
  // The paragraph so far (lines not taken, outside code), read for strays once it ends.
  let paragraph = '';
  const endParagraph = () => {
    if (paragraph) ops.push(...straysOf(paragraph));
    paragraph = '';
  };
  // A region kept as text whole, ending a paragraph: a fence, an HTML comment.
  const keep = (after: number) => {
    endParagraph();
    out += src.slice(pos, after);
    pos = after;
    inCode = false;
    prevBlank = false;
  };
  while (pos < src.length) {
    const end = lineEnd(src, pos);
    const next = end < src.length ? end + 1 : src.length;
    const line = src.slice(pos, end);
    const blank = !line.trim();
    const { width, lead } = indentOf(line);
    const item = blank ? null : LIST_ITEM.exec(line.slice(lead.length));
    // A list item ends at a line less indented than its content after a blank line, or at another item less indented.
    if (!blank && (prevBlank || item)) while (lists.length && width < lists.at(-1)!) lists.pop();
    const margin = (lists.at(-1) ?? 0) + 3;
    const code: boolean = !blank && (prevBlank || inCode) && width > margin;
    const fence = width <= margin ? FENCE.exec(line) : null;
    if (fence) {
      keep(fenceEnd(src, end, fence[1]!, margin));
      continue;
    }
    // An HTML comment from a line it starts: to the end of the line its `-->` is on (the reply's end when none).
    if (width <= margin && line.startsWith('<!--', lead.length)) {
      const close = src.indexOf('-->', pos + lead.length + 4);
      keep(close < 0 ? src.length : Math.min(src.length, lineEnd(src, close + 3) + 1));
      continue;
    }
    if (!blank) inCode = code;
    if (!code && item) lists.push(width + item[0].length);
    const run = !code && !blank ? blocksAt(src, pos, closes) : undefined;
    if (!run) {
      if (blank || code || STARTS_BLOCK.test(line)) endParagraph();
      if (!blank && !code) paragraph += `${line}\n`;
      out += src.slice(pos, next);
      pos = next;
      prevBlank = blank;
      continue;
    }
    endParagraph();
    ops.push(...run.ops);
    pos = run.end < src.length ? run.end + 1 : src.length;
    // A block on lines of its own was taken out: the blank line after it goes too when one is before it.
    if (!out || out.endsWith('\n\n')) {
      const e = lineEnd(src, pos);
      if (e < src.length && !src.slice(pos, e).trim()) pos = e + 1;
    }
    prevBlank = true;
  }
  endParagraph();
  // Strays alone: the text as it was.
  if (ops.every((op) => op.kind === 'stray')) return { text, ops };
  return { text: out.trimEnd(), ops };
}

/**
 * A reply's text while it streams: without its finished task blocks, nor one that has begun at the start
 * of a line (or a tag still being typed there), which the server takes out once the reply ends.
 */
export function withoutTaskBlocks(text: string): string {
  if (!/<(?:t|$)/i.test(text)) return text;
  let rest = splitTask(text).text;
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

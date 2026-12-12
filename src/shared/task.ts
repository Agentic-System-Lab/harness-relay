import { TASK_CARD_STATUSES, type TaskBlockKind, type TaskCardStatus } from './types';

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
 * last line, it is not code (in a fence, or indented as code), it does not run across a fence and holds no
 * other task tag. Anything else stays as text; but a line outside code that starts with a block's opening tag
 * (after a list's or a quote's marker too) and is not taken is a stray, which the server says was not applied
 * and asks its writer to write again (`applyTaskOps()`): a block meant as one is never lost unsaid. Pure,
 * shared by the server and the UI.
 */

/** What one block asks. `to`, `thread`: a thread's title or id as the agent wrote it (`all`: every thread; `user`: the project user; `none`: nobody). */
export type TaskOp =
  | { kind: 'message'; text: string; to?: string }
  | { kind: 'card'; id?: string; title: string; status?: TaskCardStatus; thread?: string; notes?: string }
  | { kind: 'purpose'; text: string }
  /** `<task-share>`: the chat's folder shared with the project's (docs/architecture.md, "Project folders"), what changed and why. */
  | { kind: 'share'; text: string }
  /**
   * A block's opening tag starting a line outside code (after a list's or a quote's marker too) that was not taken as a
   * block: not closed, text after its closing tag, a code fence or another task tag in it, in a list or a quote. Left in
   * the text; never applied, said so, and asked for again (`malformed`).
   */
  | { kind: 'stray'; block: TaskBlockKind; to?: string };

const TAGS = ['task-message', 'task-card', 'task-purpose', 'task-share'] as const;
type Tag = (typeof TAGS)[number];

/** A fence's opening or closing line: three or more backticks or tildes, indented at most three spaces. */
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** A fence line anywhere in a text (one a block must not run across). */
const FENCE_LINE = /(?:^|\n)[ \t]{0,3}(?:`{3,}|~{3,})/;
/**
 * A block's opening tag, its attributes in group 2 (a quoted value may hold a `>`: a card's notes). A block is one by
 * its shape alone, however long: one longer than its limit is still the agent's, which the server refuses whole and
 * says so (`applyTaskOps()`), never left as text nor cut.
 */
const OPEN = /<(task-message|task-card|task-purpose|task-share)\b((?:[^>"'\n]|"[^"\n]*"|'[^'\n]*')*)>/iy;

/**
 * A line that starts with a block's opening tag, after at most three spaces and any list or quote markers: one meant as
 * a block, which is a stray when it is not taken as one.
 */
const STRAY =
  /^[ \t]{0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]?)*<(task-message|task-card|task-purpose|task-share)\b((?:[^>"'\n]|"[^"\n]*"|'[^'\n]*')*)>/i;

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

/** The block whose opening tag is at `pos`, and where it ends; undefined when there is none. */
function blockAt(text: string, pos: number): { op: TaskOp; end: number } | undefined {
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
  const close = new RegExp(`</${tag}\\s*>`, 'gi');
  close.lastIndex = afterOpen;
  const m = close.exec(text);
  if (!m) return undefined;
  const body = text.slice(afterOpen, m.index);
  // An unfinished block before another one, or one that runs across code: not the task's.
  if (/<task-(?:message|card|purpose|share)\b/i.test(body) || FENCE_LINE.test(body)) return undefined;
  const value = body.trim();
  const op: TaskOp =
    tag === 'task-message'
      ? { kind: 'message', text: value, ...(attr(attrs, 'to') ? { to: attr(attrs, 'to') } : {}) }
      : tag === 'task-card'
        ? card(value)
        : tag === 'task-share'
          ? { kind: 'share', text: value }
          : { kind: 'purpose', text: value };
  return { op, end: close.lastIndex };
}

/**
 * The blocks that start the line at `pos` (after at most three spaces) and end a line, one after
 * another, and where that line's break is; undefined when the line is not blocks alone.
 */
function blocksAt(text: string, pos: number): { ops: TaskOp[]; end: number } | undefined {
  const indent = /^[ \t]*/.exec(text.slice(pos, pos + 8))![0];
  if (indent.replace(/\t/g, '    ').length > 3) return undefined;
  const ops: TaskOp[] = [];
  let p = pos + indent.length;
  for (;;) {
    const block = blockAt(text, p);
    if (!block) return undefined;
    ops.push(block.op);
    p = block.end;
    while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
    if (p >= text.length || text[p] === '\n') return { ops, end: p };
  }
}

/** Where the fence opened by `mark` on the line ending at `end` closes: after its closing line, or the end of `text`. */
function fenceEnd(text: string, end: number, mark: string): number {
  let pos = end < text.length ? end + 1 : text.length;
  while (pos < text.length) {
    const e = lineEnd(text, pos);
    const line = text.slice(pos, e);
    const m = FENCE.exec(line);
    if (m && m[1]![0] === mark[0] && m[1]!.length >= mark.length && !line.trim().slice(m[1]!.length).trim()) {
      return e < text.length ? e + 1 : text.length;
    }
    pos = e < text.length ? e + 1 : text.length;
  }
  return text.length;
}

/** A line of indented code: four spaces (or a tab) in, after a blank line or another such line. */
const indentedCode = (line: string) => /^(?: {4}|\t)/.test(line);

/** The stray a line not taken as blocks holds (see `TaskOp`), if it starts with a block's opening tag. */
function strayOf(line: string): TaskOp | undefined {
  const m = STRAY.exec(line);
  if (!m) return undefined;
  const block = m[1]!.toLowerCase().slice('task-'.length) as TaskBlockKind;
  const to = block === 'message' ? attr(m[2] ?? '', 'to') : undefined;
  return { kind: 'stray', block, ...(to ? { to } : {}) };
}

/**
 * The task blocks of a reply, in order, and its text without them. Only lines of blocks alone are taken, outside code
 * (see the top of this file). Every one is taken out of the text: those past `TASK_LIMITS.blocksPerReply` too, which
 * the server does not apply and says so (`applyTaskOps()`). A line outside code that starts with a block's opening tag
 * and is not taken stays in the text, and is among the ops as a stray, in its place.
 */
export function splitTask(text: string): { text: string; ops: TaskOp[] } {
  if (!/<task-(?:message|card|purpose|share)\b/i.test(text)) return { text, ops: [] };
  const src = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const ops: TaskOp[] = [];
  let out = '';
  let pos = 0;
  let inCode = false;
  let prevBlank = true;
  while (pos < src.length) {
    const end = lineEnd(src, pos);
    const next = end < src.length ? end + 1 : src.length;
    const line = src.slice(pos, end);
    const fence = FENCE.exec(line);
    if (fence) {
      const after = fenceEnd(src, end, fence[1]!);
      out += src.slice(pos, after);
      pos = after;
      inCode = false;
      prevBlank = false;
      continue;
    }
    const blank = !line.trim();
    if (!blank && indentedCode(line) && (prevBlank || inCode)) inCode = true;
    else if (!blank) inCode = false;
    const run = !inCode && !blank ? blocksAt(src, pos) : undefined;
    if (!run) {
      const stray = !inCode && !blank ? strayOf(line) : undefined;
      if (stray) ops.push(stray);
      out += src.slice(pos, next);
      pos = next;
      prevBlank = blank;
      continue;
    }
    ops.push(...run.ops);
    pos = run.end < src.length ? run.end + 1 : src.length;
    // A block on lines of its own was taken out: the blank line after it goes too when one is before it.
    if (!out || out.endsWith('\n\n')) {
      const e = lineEnd(src, pos);
      if (e < src.length && !src.slice(pos, e).trim()) pos = e + 1;
    }
    prevBlank = true;
  }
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
  for (const m of rest.matchAll(/(?:^|\n) {0,3}<task-(?:message|card|purpose|share)\b/gi)) last = m.index;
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

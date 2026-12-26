import {
  MEMORY_BASES,
  MEMORY_KINDS,
  MEMORY_LIMITS,
  type MemoryBasis,
  type MemoryKind,
  type MemoryNote,
  type RecalledMemoryNote,
} from './types';

/*
 * Long-term memory: notes that last across conversations (docs/architecture.md, "Long-term memory").
 * An agent saves one with a block on lines of its own in its reply,
 *
 *   <remember scope="everywhere|project" basis="user|checked|inferred">one note</remember>
 *
 * corrects one with the same block and the note's id (`<remember id="m_…">`), and sets one aside with
 * `<forget id="m_…"/>` (or `<forget id="m_…">why</forget>`, on one line). The blocks are taken out of
 * the reply's text, the chat shows them as a card instead, and the server keeps each note as a row of
 * its own, so agents writing at once never overwrite each other's notes.
 *
 * Only what is plainly a block is taken: it starts a line (indented at most three spaces), nothing but
 * other blocks follows it on its last line, it is not code (in a fence, or indented as code) and does
 * not run across a fence. Anything else, an example of the syntax among them, stays as text. Pure,
 * shared by the server and the UI.
 */

/** What one block asks. */
export type MemoryOp =
  | {
      kind: 'remember';
      text: string;
      id?: string;
      scope?: 'everywhere' | 'project' | 'group';
      basis?: MemoryBasis;
      noteKind?: MemoryKind;
      expiresAt?: number;
    }
  | { kind: 'forget'; id: string; reason?: string };

/** What kind of change is attempted on a memory note. */
export type MemoryChangeOp = 'write' | 'correct' | 'archive' | 'pin' | 'unpin';
/** What the unified governance table decides (`memory_change_review` in `bend/features.bend`). */
export type MemoryChangeVerdict = 'apply' | 'review' | 'refuse';

/**
 * Single rule table governing memory writes, corrections, archives, pins, and unpins
 * (`memory_change_review` in `bend/features.bend`):
 * - User actions always apply immediately.
 * - On the user's own note (user-authored or user-pinned), agents/lead can only propose a `correct`
 *   (waits for review); archive, pin, and unpin are refused.
 * - `unpin` is lead-only and exempt from review when demoting a lead pin (`pinnedBy === 'lead'`);
 *   agents are always refused.
 * - `everywhere` (`!cwd`) writes, corrections, archives, and pins ALWAYS wait for user review.
 * - Folder-scoped (`cwd` set) changes follow the `review` switch.
 */
export function memoryChangeReview(o: {
  actor: 'user' | 'agent' | 'lead';
  op: MemoryChangeOp;
  cwd?: string;
  review: boolean;
  usersOwn?: boolean;
  pinnedBy?: 'user' | 'lead';
}): MemoryChangeVerdict {
  if (o.actor === 'user') return 'apply';
  if (o.usersOwn) return o.op === 'correct' ? 'review' : 'refuse';
  if (o.op === 'unpin') return o.actor === 'lead' && o.pinnedBy === 'lead' ? 'apply' : 'refuse';
  if (!o.cwd) return 'review';
  return o.review ? 'review' : 'apply';
}

/**
 * Whether a memory write must enter `pending` status for user approval before taking effect
 * (`memory_needs_review` in `bend/features.bend`): compatibility wrapper over `memoryChangeReview()`.
 */
export function memoryNeedsReview(o: {
  actor: 'user' | 'agent' | 'lead';
  cwd?: string;
  review: boolean;
  replacesUserNote?: boolean;
}): boolean {
  return (
    memoryChangeReview({
      actor: o.actor,
      op: o.replacesUserNote ? 'correct' : 'write',
      cwd: o.cwd,
      review: o.review,
      usersOwn: o.replacesUserNote,
    }) === 'review'
  );
}

/** Whether a note counts toward `MEMORY_LIMITS.maxNotes`: archived notes never occupy capacity. */
export const countsTowardLimit = (n: Pick<MemoryNote, 'state'>): boolean => n.state !== 'archived';

/** Whether an archived note has passed its retention window and may be purged by the system. */
export function archiveExpired(n: Pick<MemoryNote, 'state' | 'archivedAt'>, now: number, days: number): boolean {
  return days > 0 && n.state === 'archived' && n.archivedAt !== undefined && n.archivedAt + days * 86_400_000 <= now;
}

/** A fence's opening or closing line: three or more backticks or tildes, indented at most three spaces. */
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** A fence line anywhere in a text (one a block must not run across). */
const FENCE_LINE = /(?:^|\n)[ \t]{0,3}(?:`{3,}|~{3,})/;
/** A block's opening tag, its attributes in group 2: at a line's start, or right after another block. */
const OPEN = /<(remember|forget)\b([^>\n]*)>/iy;
/** The longest a note's block may be: past it, the block is not one an agent wrote for a note. */
const MAX_BLOCK = 2 * MEMORY_LIMITS.noteChars;

/** Whether an active note has reached its optional `expiresAt` timestamp (system archives it, never hard-deletes, P2 M6). */
export function memoryNoteExpired(n: Pick<MemoryNote, 'state' | 'expiresAt'>, now: number): boolean {
  return n.state === 'active' && n.expiresAt !== undefined && n.expiresAt <= now;
}

/** Parse optional `expires="..."` attribute (ISO date/timestamp or relative `24h`, `7d`, `2w`, `1m`), bounded to [1m, 365d]. */
export function parseMemoryExpiry(raw: string | undefined, now = Date.now()): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const s = raw.trim();
  const rel = /^(\d+)\s*([hdwm])$/i.exec(s);
  let ts: number | undefined;
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const mult = unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : unit === 'w' ? 7 * 86_400_000 : 30 * 86_400_000;
    if (n > 0) ts = now + n * mult;
  } else {
    const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59.000Z` : s);
    if (Number.isFinite(parsed)) ts = parsed;
  }
  if (ts === undefined || !Number.isFinite(ts)) return undefined;
  const maxMs = now + 365 * 86_400_000;
  return Math.min(maxMs, Math.max(now + 60_000, Math.floor(ts)));
}

/** A value of the attributes of an opening tag, quoted or not. */
function attr(attrs: string, name: 'id' | 'scope' | 'basis' | 'kind' | 'expires'): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`/]+))`, 'i').exec(attrs);
  const value = m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
  return value || undefined;
}

function noteKindOf(value: string | undefined): MemoryKind | undefined {
  const v = value?.toLowerCase();
  return (MEMORY_KINDS as readonly string[]).includes(v ?? '') ? (v as MemoryKind) : undefined;
}

function scopeOf(value: string | undefined): 'everywhere' | 'project' | 'group' | undefined {
  const v = value?.toLowerCase();
  if (v === 'project' || v === 'here' || v === 'local' || v === 'folder') return 'project';
  if (v === 'group' || v === 'task-group' || v === 'project-group') return 'group';
  if (v === 'everywhere' || v === 'global' || v === 'all') return 'everywhere';
  return undefined;
}

function basisOf(value: string | undefined): MemoryBasis | undefined {
  const v = value?.toLowerCase();
  if (v === 'verified' || v === 'confirmed') return 'checked';
  if (v === 'guess' || v === 'assumed' || v === 'unconfirmed') return 'inferred';
  return (MEMORY_BASES as readonly string[]).includes(v ?? '') ? (v as MemoryBasis) : undefined;
}

/** Where the current line ends (its `\n`, or the end of `text`). */
const lineEnd = (text: string, pos: number) => {
  const nl = text.indexOf('\n', pos);
  return nl < 0 ? text.length : nl;
};

/** The block whose opening tag is at `pos`, and where it ends; undefined when there is none. */
function blockAt(text: string, pos: number): { op: MemoryOp; end: number } | undefined {
  OPEN.lastIndex = pos;
  const open = OPEN.exec(text);
  if (!open) return undefined;
  const tag = open[1]!.toLowerCase();
  let attrs = open[2] ?? '';
  const afterOpen = OPEN.lastIndex;
  const selfClosed = /\/\s*$/.test(attrs);
  if (selfClosed) attrs = attrs.replace(/\/\s*$/, '');
  if (tag === 'remember') {
    if (selfClosed) return undefined;
    const close = /<\/remember\s*>/gi;
    close.lastIndex = afterOpen;
    const m = close.exec(text);
    if (!m || m.index - afterOpen > MAX_BLOCK) return undefined;
    const body = text.slice(afterOpen, m.index);
    // An unfinished block before another one, or one that runs across code: not a note.
    if (/<remember\b/i.test(body) || FENCE_LINE.test(body)) return undefined;
    const id = attr(attrs, 'id');
    const scope = scopeOf(attr(attrs, 'scope'));
    const basis = basisOf(attr(attrs, 'basis'));
    const noteKind = noteKindOf(attr(attrs, 'kind'));
    const expiresAt = parseMemoryExpiry(attr(attrs, 'expires'));
    return {
      op: {
        kind: 'remember',
        text: body.trim(),
        ...(id ? { id } : {}),
        ...(scope ? { scope } : {}),
        ...(basis ? { basis } : {}),
        ...(noteKind ? { noteKind } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
      end: close.lastIndex,
    };
  }
  const id = attr(attrs, 'id') ?? '';
  if (selfClosed) return { op: { kind: 'forget', id }, end: afterOpen };
  // `<forget id="…">why</forget>` on its line, or an opening tag alone (as if it closed itself).
  const close = /<\/forget\s*>/gi;
  close.lastIndex = afterOpen;
  const m = close.exec(text);
  if (m && m.index < lineEnd(text, afterOpen)) {
    const reason = text.slice(afterOpen, m.index).trim();
    return { op: { kind: 'forget', id, ...(reason ? { reason } : {}) }, end: close.lastIndex };
  }
  return { op: { kind: 'forget', id }, end: afterOpen };
}

/**
 * The blocks that start the line at `pos` (after at most three spaces) and end a line, one after
 * another, and where that line's break is; undefined when the line is not blocks alone.
 */
function blocksAt(text: string, pos: number): { ops: MemoryOp[]; end: number } | undefined {
  const indent = /^[ \t]*/.exec(text.slice(pos, pos + 8))![0];
  if (indent.replace(/\t/g, '    ').length > 3) return undefined;
  const ops: MemoryOp[] = [];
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

/**
 * The memory blocks of a reply, in order (at most `MEMORY_LIMITS.perReply`; the rest are dropped), and
 * its text without them. Only lines of blocks alone are taken, outside code (see the top of this file).
 */
export function splitMemory(text: string): { text: string; ops: MemoryOp[] } {
  if (!/<(?:remember|forget)\b/i.test(text)) return { text, ops: [] };
  const src = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const ops: MemoryOp[] = [];
  let out = '';
  let pos = 0;
  /** In indented code: the line before was code or blank after code. */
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
  if (!ops.length) return { text, ops };
  return { text: out.trimEnd(), ops: ops.slice(0, MEMORY_LIMITS.perReply) };
}

/**
 * A reply's text while it streams: without its finished memory blocks, nor one that has begun at the
 * start of a line (or a tag still being typed there), which the server takes out once the reply ends.
 */
export function withoutMemoryBlocks(text: string): string {
  if (!/<(?:r|f|$)/i.test(text)) return text;
  let rest = splitMemory(text).text;
  let last = -1;
  for (const m of rest.matchAll(/(?:^|\n) {0,3}<(?:remember|forget)\b/gi)) last = m.index;
  if (last >= 0 && !/<\/remember\s*>/i.test(rest.slice(last)) && !FENCE_LINE.test(rest.slice(last))) rest = rest.slice(0, last);
  // `<rem`, `<forg`… being typed at the start of the last line.
  rest = rest.replace(/(?:^|\n) {0,3}<(?:r(?:e(?:m(?:e(?:m(?:b(?:e(?:r)?)?)?)?)?)?)?|f(?:o(?:r(?:g(?:e(?:t)?)?)?)?)?)?$/i, '');
  return rest.trimEnd();
}

// --- Choosing notes for a turn ------------------------------------------------------------------

/** Letters of the scripts written without spaces between words: matched by pairs of characters. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Words too common to tell notes apart. */
const STOP = new Set(
  (
    'the and for with that this from have has had are was were will would can could should you your yours our ours they them ' +
    'their its not but all any when what which who whom how why into onto about than then also just only more most some such ' +
    'very each other been being there here where does did done doing make made like want need please lets let use used using ' +
    'one two out over under after before again once both same own too yes not nor off per via etc was is be do'
  ).split(' '),
);
const CJK_STOP = new Set(
  '我們 你們 他們 可以 一個 這個 那個 什麼 如何 因為 所以 但是 如果 就是 還是 沒有 需要 的話 這樣 那樣 時候 一下 一些 已經 現在 自己 知道 告訴 請問 謝謝 幫我 我要 我想'.split(
    ' ',
  ),
);

/** A word without its plural or common endings, so that "projects" matches "project". */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/**
 * The terms a text is matched by: its words (lower case, without common endings and words too common
 * to tell notes apart), and in Chinese, Japanese or Korean, each pair of characters in a row.
 */
export function memoryTerms(text: string): string[] {
  const out: string[] = [];
  const word = (w: string) => {
    if (w.length >= 2 && !STOP.has(w)) out.push(stem(w));
  };
  const run = (r: string) => {
    const chars = [...r];
    for (let i = 0; i + 1 < chars.length; i++) {
      const pair = chars[i]! + chars[i + 1]!;
      if (!CJK_STOP.has(pair)) out.push(pair);
    }
  };
  for (const m of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}_]+/gu)) {
    let latin = '';
    let cjk = '';
    for (const ch of m[0]) {
      if (CJK.test(ch)) {
        if (latin) word(latin);
        latin = '';
        cjk += ch;
      } else {
        if (cjk) run(cjk);
        cjk = '';
        latin += ch;
      }
    }
    if (latin) word(latin);
    if (cjk) run(cjk);
  }
  return out;
}

/** One `memoryTerms()` term encoded as a lowercase UTF-8 hex ASCII token for FTS5 `ascii` tokenizer. */
export function ftsToken(term: string): string {
  let hex = '';
  const bytes = new TextEncoder().encode(term);
  for (let i = 0; i < bytes.length; i++) hex += bytes[i]!.toString(16).padStart(2, '0');
  return hex;
}

/** Build a safe FTS5 MATCH query from unique terms: hex-encoded, double-quoted, OR-joined. */
export function quoteFts(terms: readonly string[]): string {
  const uniq: string[] = [];
  const seen = new Set<string>();
  for (const t of terms) {
    if (!t || seen.has(t)) continue;
    seen.add(t);
    uniq.push(`"${ftsToken(t)}"`);
  }
  return uniq.join(' OR ');
}

/** Strip fenced code blocks from teammate text before building a recall query. */
export function stripFencedCode(text: string): string {
  if (!text.includes('```') && !text.includes('~~~')) return text;
  const src = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  let out = '';
  let pos = 0;
  while (pos < src.length) {
    const end = lineEnd(src, pos);
    const next = end < src.length ? end + 1 : src.length;
    const line = src.slice(pos, end);
    const fence = FENCE.exec(line);
    if (fence) {
      pos = fenceEnd(src, end, fence[1]!);
      continue;
    }
    out += src.slice(pos, next);
    pos = next;
  }
  return out;
}

/** Take the latest texts up to `maxChars` total characters (preserving order of the kept suffix). */
export function latestChars(texts: readonly string[], maxChars: number): string {
  if (maxChars <= 0 || !texts.length) return '';
  const kept: string[] = [];
  let used = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i]!.trim();
    if (!t) continue;
    const sep = kept.length ? 1 : 0;
    if (used + sep + t.length <= maxChars) {
      kept.unshift(t);
      used += sep + t.length;
    } else {
      const room = maxChars - used - sep;
      if (room > 0) kept.unshift(t.slice(t.length - room));
      break;
    }
  }
  return kept.join('\n').trim();
}

/** The lowest score a recalled note needs: a term the notes rarely have, or a few common ones. */
export const RECALL_MIN_SCORE = 1.5;

/**
 * How well each note matches `query` (BM25 over the notes, as if there were at least ten), the best
 * first; notes below `min` are left out. When `stats` is given (from the full in-scope corpus), `n`
 * and `avgdl` come from `stats` so ranking a lexical candidate subset matches ranking the full corpus
 * bit-for-bit.
 */
export function rankNotes<T extends { text: string }>(
  notes: readonly T[],
  query: string,
  min = RECALL_MIN_SCORE,
  stats?: { n: number; avgdl: number },
): { note: T; score: number }[] {
  const q = new Set(memoryTerms(query));
  if (!q.size || !notes.length) return [];
  const docs = notes.map((note) => {
    const terms = memoryTerms(note.text);
    const tf = new Map<string, number>();
    for (const t of terms) if (q.has(t)) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { note, tf, len: Math.max(1, terms.length) };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const n = Math.max(stats ? stats.n : docs.length, 10);
  const avg = stats ? (stats.avgdl > 0 ? stats.avgdl : 1) : docs.reduce((s, d) => s + d.len, 0) / docs.length;
  const k1 = 1.2;
  const b = 0.75;
  return docs
    .map((d) => {
      let score = 0;
      for (const [t, f] of d.tf) {
        const idf = Math.log(1 + (n - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
        score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avg));
      }
      return { note: d.note, score };
    })
    .filter((r) => r.score >= min)
    .sort((x, y) => y.score - x.score);
}

/** Multi-signal ranking inputs for one candidate note. */
export interface NoteSignals {
  bm25User: number;
  bm25Mate: number;
  inCwd: boolean;
  basis: MemoryBasis;
  updatedAt: number;
  usedAt?: number;
}

export interface RankWeights {
  mate: number;
  cwd: number;
  basis: Record<MemoryBasis, number>;
  recencyFloor: number;
  recencyHalfLifeDays: number;
  useBoost: number;
  useHalfLifeDays: number;
}

/** Neutral weights: mathematically identical to legacy `recallFor()` ranking. */
export const NEUTRAL_WEIGHTS: RankWeights = {
  mate: 0,
  cwd: 1.25,
  basis: { user: 1, checked: 1, inferred: 1 },
  recencyFloor: 1,
  recencyHalfLifeDays: 90,
  useBoost: 0,
  useHalfLifeDays: 30,
};

/** Default multi-signal weights favoring verified/user notes, recent updates, and recent usage. */
export const RANK_WEIGHTS: RankWeights = {
  mate: 0.35,
  cwd: 1.25,
  basis: { user: 1.15, checked: 1.05, inferred: 0.9 },
  recencyFloor: 0.85,
  recencyHalfLifeDays: 90,
  useBoost: 0.1,
  useHalfLifeDays: 30,
};

/** Combine BM25 relevance with scope, basis, recency, and usage signals. Threshold checks `relevance` only. */
export function scoreNote(s: NoteSignals, w: RankWeights, now: number): { relevance: number; score: number } {
  const relevance = s.bm25User + w.mate * s.bm25Mate;
  const ageMs = Math.max(0, now - s.updatedAt);
  const recency = w.recencyFloor === 1 ? 1 : w.recencyFloor + (1 - w.recencyFloor) * 2 ** (-ageMs / (w.recencyHalfLifeDays * 86_400_000));
  const useAgeMs = s.usedAt !== undefined ? Math.max(0, now - s.usedAt) : 0;
  const use = w.useBoost === 0 || s.usedAt === undefined ? 1 : 1 + w.useBoost * 2 ** (-useAgeMs / (w.useHalfLifeDays * 86_400_000));
  return { relevance, score: relevance * (s.inCwd ? w.cwd : 1) * w.basis[s.basis] * recency * use };
}

/** One ranked candidate list from a retrieval source (lexical or optional local vector). */
export interface RankedList {
  source: 'lexical' | 'vector';
  items: { id: string; score: number }[];
}

/**
 * Fuse ranked lists deterministically.
 * - With a single non-empty list: identity (preserves exact scores and order).
 * - With multiple non-empty lists (P1 M1b hybrid lexical + vector): weighted Reciprocal Rank Fusion.
 */
export function fuseRanked(
  lists: readonly RankedList[],
  o?: { k?: number; weights?: Partial<Record<RankedList['source'], number>> },
): { id: string; score: number }[] {
  const active = lists.filter((l) => l.items.length > 0);
  if (active.length === 0) return [];
  if (active.length === 1) return active[0]!.items.map((x) => ({ id: x.id, score: x.score }));
  const k = o?.k ?? 60;
  const totals = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;
  for (const list of active) {
    const weight = o?.weights?.[list.source] ?? 1;
    for (let rank = 0; rank < list.items.length; rank++) {
      const id = list.items[rank]!.id;
      if (!firstSeen.has(id)) firstSeen.set(id, order++);
      totals.set(id, (totals.get(id) ?? 0) + weight / (k + rank + 1));
    }
  }
  return [...totals.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || firstSeen.get(a.id)! - firstSeen.get(b.id)!);
}

/** Upper-leaning token weights per character class: deterministic, no runtime tokenizer dependency. */
export const TOKEN_WEIGHTS = {
  cjk: 1.0,
  asciiWord: 0.3,
  space: 0.1,
  punct: 0.5,
  otherLetter: 0.5,
  other: 2.0,
  perLine: 2,
} as const;

const OTHER_LETTER = /\p{L}/u;

/** Deterministic upper-leaning local token count estimator (CJK-aware, zero external dependencies). */
export function estimateTokens(s: string): number {
  if (!s) return 0;
  let sum = 0;
  let newlines = 0;
  for (const ch of s) {
    if (ch === '\n') {
      newlines++;
      continue;
    }
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f) {
      if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
        sum += TOKEN_WEIGHTS.asciiWord;
      } else if (cp === 0x20 || cp === 0x09 || cp === 0x0d) {
        sum += TOKEN_WEIGHTS.space;
      } else {
        sum += TOKEN_WEIGHTS.punct;
      }
    } else if (CJK.test(ch)) {
      sum += TOKEN_WEIGHTS.cjk;
    } else if (OTHER_LETTER.test(ch)) {
      sum += TOKEN_WEIGHTS.otherLetter;
    } else {
      sum += TOKEN_WEIGHTS.other;
    }
  }
  return Math.ceil(sum) + newlines * TOKEN_WEIGHTS.perLine;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

/** Split a string into grapheme clusters so clipping never breaks surrogate pairs or combining marks. */
export function splitGraphemes(s: string): string[] {
  if (!GRAPHEME_SEGMENTER) return [...s];
  const out: string[] = [];
  for (const seg of GRAPHEME_SEGMENTER.segment(s)) out.push(seg.segment);
  return out;
}

export interface FitOptions {
  maxTokens: number;
  maxChars: number;
  maxNotes?: number;
  overheadTokens: number;
  render: (n: MemoryNote, clipText?: string) => string;
  clippable: (n: MemoryNote, rank: number) => boolean;
  minClipTokens?: number;
}

export interface FitResult {
  notes: { note: MemoryNote; clipped: boolean; clipText?: string }[];
  tokens: number;
  chars: number;
}

export const CLIP_SUFFIX = ' …[clipped]';

/**
 * Pack ordered notes into a rendered memory section respecting both the token budget (on the full
 * rendered lines + wrapper overhead) and the legacy character cap (on `n.text.length`).
 * At most one eligible high-priority note that exceeds remaining budget is binary-search clipped on
 * grapheme boundaries if at least `minClipTokens` remain.
 */
export function fitSection(ordered: readonly MemoryNote[], o: FitOptions): FitResult {
  const maxNotes = o.maxNotes ?? Infinity;
  const minClipTokens = o.minClipTokens ?? MEMORY_LIMITS.minClipTokens;
  const out: { note: MemoryNote; clipped: boolean; clipText?: string }[] = [];
  let usedTokens = o.overheadTokens;
  let usedChars = 0;
  let clippedAny = false;

  for (let rank = 0; rank < ordered.length; rank++) {
    if (out.length >= maxNotes) break;
    const n = ordered[rank]!;
    const line = o.render(n);
    const lineTokens = estimateTokens(line) + (out.length > 0 ? TOKEN_WEIGHTS.perLine : 0);
    const fitsTokens = usedTokens + lineTokens <= o.maxTokens;
    const fitsChars = usedChars + n.text.length <= o.maxChars;
    if (fitsTokens && fitsChars) {
      out.push({ note: n, clipped: false });
      usedTokens += lineTokens;
      usedChars += n.text.length;
      continue;
    }
    const remainingTokens = o.maxTokens - usedTokens - (out.length > 0 ? TOKEN_WEIGHTS.perLine : 0);
    const remainingChars = o.maxChars - usedChars;
    if (!clippedAny && o.clippable(n, rank) && remainingTokens >= minClipTokens && remainingChars > CLIP_SUFFIX.length + 1) {
      const graphemes = splitGraphemes(n.text);
      let lo = 1;
      let hi = graphemes.length - 1;
      let best: { text: string; tokens: number; chars: number } | undefined;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const candidateText = graphemes.slice(0, mid).join('').trimEnd() + CLIP_SUFFIX;
        if (candidateText.length > remainingChars) {
          hi = mid - 1;
          continue;
        }
        const candidateTokens = estimateTokens(o.render(n, candidateText));
        if (candidateTokens <= remainingTokens) {
          best = { text: candidateText, tokens: candidateTokens, chars: candidateText.length };
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best && best.tokens >= Math.min(minClipTokens, remainingTokens)) {
        out.push({ note: n, clipped: true, clipText: best.text });
        usedTokens += best.tokens + (out.length > 1 ? TOKEN_WEIGHTS.perLine : 0);
        usedChars += best.chars;
        clippedAny = true;
      }
    }
  }
  return { notes: out, tokens: usedTokens, chars: usedChars };
}

/**
 * Whether a note holds in a conversation with these working directories (including normalized repo roots)
 * and optional task group id (P1 M4). Strictly preserves hard isolation between unrelated repositories.
 */
export function inScope(note: Pick<MemoryNote, 'cwd' | 'normalizedCwd' | 'groupId'>, cwds: readonly string[], groupId?: string): boolean {
  if (note.groupId) return Boolean(groupId && note.groupId === groupId);
  if (!note.cwd && !note.normalizedCwd) return true;
  if (note.cwd && cwds.includes(note.cwd)) return true;
  if (note.normalizedCwd && cwds.includes(note.normalizedCwd)) return true;
  return false;
}

/** Notes in order until their text reaches `chars` (one too long for what is left is passed over), at most `limit`. */
export function within<T extends { text: string }>(notes: readonly T[], chars: number, limit = Infinity): T[] {
  const out: T[] = [];
  let used = 0;
  for (const n of notes) {
    if (out.length >= limit) break;
    if (used + n.text.length > chars) continue;
    out.push(n);
    used += n.text.length;
  }
  return out;
}

/**
 * The layer always loaded: the active pinned notes that hold in these working directories, those
 * the user pinned first, then the newest, within `MEMORY_LIMITS.pinnedChars`.
 */
export function pinnedFor(notes: readonly MemoryNote[], cwds: readonly string[]): MemoryNote[] {
  const pinned = notes
    .filter((n) => n.state === 'active' && n.pinned && inScope(n, cwds))
    .sort((a, b) => Number(b.pinned === 'user') - Number(a.pinned === 'user') || b.updatedAt - a.updatedAt);
  return within(pinned, MEMORY_LIMITS.pinnedChars);
}

/**
 * The notes to recall for `query` (what was said since the agent's last turn): active, not pinned
 * (those are loaded already), in scope, not `skip`ped, the best matches first (a note of these working
 * directories counts a quarter more), at most `MEMORY_LIMITS.recallNotes` and `recallChars`.
 */
export function recallFor(
  notes: readonly MemoryNote[],
  cwds: readonly string[],
  query: string,
  skip: (n: MemoryNote) => boolean,
): MemoryNote[] {
  const candidates = notes.filter((n) => n.state === 'active' && !n.pinned && inScope(n, cwds) && !skip(n));
  const ranked = rankNotes(candidates, query)
    .map((r) => ({ ...r, score: r.note.cwd ? r.score * 1.25 : r.score }))
    .sort((a, b) => b.score - a.score)
    .map((r) => r.note);
  return within(ranked, MEMORY_LIMITS.recallChars, MEMORY_LIMITS.recallNotes);
}

/** Which memory sources are disclosed on a member reply (`turn_recalled_sources` in `bend/features.bend`). */
export type TurnMemorySources = 'none' | 'pinned-only' | 'recalled-only' | 'both';

/**
 * Decide which long-term memory sources a turn's collapsible disclosure includes:
 * - Never leaks notes when long-term memory is disabled.
 * - On a fresh session (`isFresh`), includes budgeted pinned briefing notes plus turn-recalled notes.
 * - On a resumed session, includes only newly recalled notes so pinned briefing notes are not repeated every turn.
 */
export function turnRecalledSources(enabled: boolean, isFresh: boolean, hasPinned: boolean, hasRecalled: boolean): TurnMemorySources {
  if (!enabled) return 'none';
  if (isFresh && hasPinned) return hasRecalled ? 'both' : 'pinned-only';
  return hasRecalled ? 'recalled-only' : 'none';
}

/**
 * Snapshot the deduplicated long-term memory notes actually injected into an agent turn
 * (`MessagePart` `memory-recalled`). Pinned briefing notes come first on fresh sessions,
 * followed by turn-recalled notes, deduplicated by `id`.
 */
export function collectTurnRecalledNotes(
  enabled: boolean,
  isFresh: boolean,
  pinned: readonly MemoryNote[],
  recalled: readonly MemoryNote[],
): RecalledMemoryNote[] {
  const mode = turnRecalledSources(enabled, isFresh, pinned.length > 0, recalled.length > 0);
  if (mode === 'none') return [];
  const out: RecalledMemoryNote[] = [];
  const seen = new Set<string>();
  const push = (note: MemoryNote, source: 'pinned' | 'recalled') => {
    if (seen.has(note.id)) return;
    seen.add(note.id);
    const scope: RecalledMemoryNote['scope'] = note.cwd ? 'project' : note.groupId ? 'group' : 'global';
    out.push({
      id: note.id,
      text: note.text,
      source,
      scope,
      ...(note.cwd ? { cwd: note.cwd } : {}),
      ...(note.groupId ? { groupId: note.groupId } : {}),
      basis: note.basis,
      ...(note.kind ? { kind: note.kind } : {}),
    });
  };
  if (mode === 'pinned-only' || mode === 'both') {
    for (const n of pinned) push(n, 'pinned');
  }
  if (mode === 'recalled-only' || mode === 'both') {
    for (const n of recalled) push(n, 'recalled');
  }
  return out;
}

/** Merge newly injected recalled notes into an existing list without duplicate ids. */
export function mergeRecalledMemoryNotes(
  existing: readonly RecalledMemoryNote[],
  incoming: readonly RecalledMemoryNote[],
): RecalledMemoryNote[] {
  const out = [...existing];
  const seen = new Set(existing.map((n) => n.id));
  for (const n of incoming) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  return out;
}

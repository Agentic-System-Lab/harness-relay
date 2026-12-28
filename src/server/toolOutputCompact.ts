import { createHash } from 'node:crypto';
import type { CostProxyLevel } from '../shared/types';

/**
 * Phase 2 (Tool Output Compaction + Block-Hash Patch Store):
 * Deterministic, zero-LLM, zero-cache-invalidation compaction for tool outputs.
 *
 * Inspired by Agency's Tool Output Compaction & Message Patch Store (arXiv:2611.12122):
 * - Every tool output block is keyed by a content hash (toolCallId + originalText).
 * - Each new tool output is compacted ONCE before the model sees it, and its patch is frozen in the
 *   session's patch table so every subsequent LLM call receives the exact same byte prefix (preserving
 *   prompt cache hits across turns).
 * - Cross-tool pointers replace repeated contiguous line spans (including line-number-shifted file
 *   re-reads after edits) with compact references to earlier outputs already in context.
 */

export type CompactionLevel = CostProxyLevel;

/**
 * Pure compaction safety gate (mirrored in `bend/cost_optimization.bend`):
 * NEVER modifies error results, NEVER re-compacts an already-patched block (preserving prompt-cache
 * prefix stability across turns), NEVER runs when level is `'off'`, and skips short outputs.
 */
export function compactionMayModify(o: { levelOff: boolean; isError: boolean; alreadyPatched: boolean; meetsMinChars: boolean }): boolean {
  return !o.levelOff && !o.isError && !o.alreadyPatched && o.meetsMinChars;
}

export interface CompactionOptions {
  level?: CompactionLevel;
  /** Minimum output size (chars) before compaction runs. */
  minChars?: number;
  /** Minimum contiguous repeated lines to replace with a cross-tool pointer. */
  minPointerLines?: number;
  /** Minimum contiguous repeated chars to replace with a cross-tool pointer. */
  minPointerChars?: number;
}

export interface CompactBlockResult {
  text: string;
  changed: boolean;
  cached: boolean;
  rawChars: number;
  compactedChars: number;
  savedChars: number;
  passes: string[];
  pointerHits: number;
  pointerLinesSaved: number;
}

export interface PatchStoreStats {
  totalBlocksSeen: number;
  compactedBlocks: number;
  rawChars: number;
  compactedChars: number;
  savedChars: number;
  pointerHits: number;
  pointerLinesSaved: number;
  passCounts: Record<string, number>;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
/** Matches arrow/tab line-numbered file views such as Claude Code Read (`   42→code`) and `cat -n` (`42\tcode`). */
const LINE_NUM_PREFIX_RE = /^\s*\d+(?:→|\t)/;
/** Matches pipe-prefixed file views such as Cline (` 42 | code`) and OpenCode (`00042| code`). */
const PIPE_LINE_NUM_PREFIX_RE = /^\s*\d+(?:\s\|\s|\|\s?)/;
const JSON_WRAPPED_TEXT_FIELDS = ['result', 'content', 'output', 'stdout', 'text'] as const;
const POINTER_LINE_RE = /^\[same \d+ lines as output #\d+/;

function hashText(parts: readonly string[]): string {
  const h = createHash('sha256');
  for (const p of parts) {
    h.update(p);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 32);
}

/** Normalize a line solely for cross-tool duplicate matching (strips Read line numbers & outer indentation noise). */
export function canonicalLineForMatch(line: string): string {
  let stripped = line.replace(LINE_NUM_PREFIX_RE, '');
  if (stripped === line && PIPE_LINE_NUM_PREFIX_RE.test(line)) {
    const candidate = line.replace(PIPE_LINE_NUM_PREFIX_RE, '');
    // Do not strip numeric first columns of pipe-delimited tables (e.g. `10 | src/app.ts | 120` or `10 | val |`).
    if (!candidate.includes(' | ') && !/\|\s*$/.test(candidate)) {
      stripped = candidate;
    }
  }
  return stripped.trimEnd();
}

/** Pass 1: Strip ANSI escape sequences, normalize CRLF, trim trailing spaces, collapse excessive blank lines. */
export function passCleanup(text: string): { text: string; changed: boolean } {
  const cleaned = text
    .replace(ANSI_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n');
  return { text: cleaned, changed: cleaned !== text };
}

/** Pass 2: Collapse verbose passing test runner output while keeping all failures, diffs, errors, and summaries. */
export function passTestLog(text: string): { text: string; changed: boolean } {
  const lines = text.split('\n');
  if (lines.length < 25) return { text, changed: false };

  const isPassLine = (l: string): boolean => {
    const t = l.trim();
    if (!t) return false;
    // Vitest / Jest / Mocha / Go / Pytest / Cargo passing lines
    if (/^[✓✔]\s+/.test(t)) return true;
    if (/^PASS\s+\S+/.test(t)) return true;
    if (/^ok\s+\S+\s+[\d.]+s/.test(t)) return true;
    if (/^test\s+\S+\s+\.\.\.\s+ok$/.test(t)) return true;
    if (/^---\s+PASS:\s+/.test(t)) return true;
    if (/^\S+::\S+\s+PASSED\b/.test(t)) return true;
    return false;
  };

  const isSignalLine = (l: string): boolean =>
    /\b(?:FAIL|FAILED|ERROR|Error|AssertionError|Expected|Received|Traceback|panic:|Summary|Test Files|Tests\s+\d|passed|failed)\b/.test(
      l,
    ) || /^[×✗✖❯●]/.test(l.trim());

  let passCount = 0;
  for (const l of lines) if (isPassLine(l)) passCount++;
  if (passCount < 10) return { text, changed: false };

  const out: string[] = [];
  let run = 0;
  const flush = () => {
    if (run >= 4) {
      out.push(`[${run} passing test lines omitted]`);
    } else if (run > 0) {
      // keep short runs as-is
      for (const kept of pending) out.push(kept);
    }
    run = 0;
    pending.length = 0;
  };
  const pending: string[] = [];

  for (const l of lines) {
    if (isPassLine(l) && !isSignalLine(l)) {
      pending.push(l);
      run++;
    } else {
      flush();
      out.push(l);
    }
  }
  flush();

  const next = out.join('\n');
  if (next.length + 120 >= text.length) return { text, changed: false };
  return { text: next, changed: true };
}

/** Pass 3: Group repeated `path:line: content` grep/ripgrep search results by file path. */
export function passSearchGroup(text: string): { text: string; changed: boolean } {
  const lines = text.split('\n');
  if (lines.length < 10) return { text, changed: false };

  const grepRe = /^([^\s:][^:\n]{2,}):(\d+):(.*)$/;
  let matched = 0;
  const parsed: Array<{ path?: string; line?: string; rest?: string; raw: string }> = [];
  for (const raw of lines) {
    const m = grepRe.exec(raw);
    if (m) {
      matched++;
      parsed.push({ path: m[1], line: m[2], rest: m[3], raw });
    } else {
      parsed.push({ raw });
    }
  }
  if (matched < 8 || matched / lines.length < 0.6) return { text, changed: false };

  const out: string[] = [];
  let currentPath: string | undefined;
  for (const item of parsed) {
    if (item.path !== undefined) {
      if (item.path !== currentPath) {
        currentPath = item.path;
        out.push(`${currentPath}:`);
      }
      out.push(`  ${item.line}:${item.rest}`);
    } else {
      currentPath = undefined;
      out.push(item.raw);
    }
  }

  const next = out.join('\n');
  if (next.length + 100 >= text.length) return { text, changed: false };
  return { text: next, changed: true };
}

/** Pass 4: Compact large homogeneous JSON arrays into schema + head/tail samples. */
export function passJsonArray(text: string): { text: string; changed: boolean } {
  const trimmed = text.trim();
  if (trimmed.length < 2500 || (!trimmed.startsWith('[') && !trimmed.startsWith('{'))) {
    return { text, changed: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { text, changed: false };
  }

  const compactArray = (arr: unknown[]): unknown => {
    if (arr.length < 15) return null;
    const objects = arr.every((x) => x !== null && typeof x === 'object' && !Array.isArray(x));
    if (!objects) return null;
    const firstKeys = Object.keys(arr[0] as Record<string, unknown>)
      .sort()
      .join(',');
    const homogeneous = arr.every(
      (x) =>
        Object.keys(x as Record<string, unknown>)
          .sort()
          .join(',') === firstKeys,
    );
    if (!homogeneous) return null;
    return {
      _compacted_array: true,
      total_items: arr.length,
      keys: Object.keys(arr[0] as Record<string, unknown>),
      first_items: arr.slice(0, 3),
      omitted_items: arr.length - 5,
      last_items: arr.slice(-2),
    };
  };

  let compacted: unknown = null;
  if (Array.isArray(parsed)) {
    compacted = compactArray(parsed);
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    let any = false;
    const clone: Record<string, unknown> = { ...obj };
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) {
        const c = compactArray(v);
        if (c) {
          clone[k] = c;
          any = true;
        }
      }
    }
    if (any) compacted = clone;
  }

  if (!compacted) return { text, changed: false };
  const next = JSON.stringify(compacted, null, 2);
  if (next.length + 400 >= text.length) return { text, changed: false };
  return { text: next, changed: true };
}

const ERROR_OUTPUT_RE =
  /(?:^|\n)\s*(?:Exit code:\s*[1-9]\d*|Command exited with code\s+[1-9]\d*|Traceback \(most recent call last\):|(?:Error|TypeError|SyntaxError|ReferenceError|RangeError|AssertionError|AggregateError|UnhandledPromiseRejection|FATAL|CRITICAL|panic):\s|fatal:\s|error\[E\d+\]:|npm (?:ERR!|error)\b)/;

/**
 * Conservative error-output detector for wire dialects without an explicit `is_error` flag
 * (OpenAI Chat Completions and OpenAI Responses). Inspects only the opening lines so normal
 * source code mentioning error classes later in a file is not misclassified.
 */
export function looksLikeErrorOutput(text: string): boolean {
  if (!text) return false;
  const head = text.split('\n', 12).join('\n');
  return ERROR_OUTPUT_RE.test(head);
}

interface StoredOutput {
  outputNum: number;
  callId: string;
  label: string;
  canonLines: string[];
}

interface PatchEntry {
  /** Compacted replacement text; omitted when `changed === false` so uncompacted/error outputs aren't duplicated in RAM. */
  text?: string;
  changed: boolean;
  rawChars: number;
  compactedChars: number;
  passes: string[];
  pointerHits: number;
  pointerLinesSaved: number;
  /** Earlier tool call IDs referenced by cross-tool pointers in `text`. */
  referencedCallIds: string[];
}

const MAX_STORED_PATCHES = 4_000;
const MAX_STORED_OUTPUTS = 2_000;
const MAX_INDEXED_LINE_KEYS = 100_000;

/**
 * Per-session Block-Hash Patch Store + Cross-tool Pointer Index.
 *
 * Each tool output block is processed at most once (when first seen) and its compacted replacement is
 * cached by block hash. All later LLM requests containing that same block receive the identical cached
 * text so the prompt prefix never changes retroactively.
 */
export class BlockPatchStore {
  private readonly level: CompactionLevel;
  private readonly minChars: number;
  private readonly minPointerLines: number;
  private readonly minPointerChars: number;

  private readonly patches = new Map<string, PatchEntry>();
  private readonly outputs: StoredOutput[] = [];
  /** Maps canonical line hash -> occurrences `(outputIdx, lineIdx)` for O(N) longest-run matching. */
  private readonly lineIndex = new Map<string, Array<{ outIdx: number; lineIdx: number }>>();

  private totalBlocksSeen = 0;
  private compactedBlocks = 0;
  private rawChars = 0;
  private compactedChars = 0;
  private pointerHits = 0;
  private pointerLinesSaved = 0;
  private readonly passCounts: Record<string, number> = {};

  constructor(o: CompactionOptions = {}) {
    this.level = o.level ?? 'medium';
    this.minChars = o.minChars ?? 220;
    this.minPointerLines = o.minPointerLines ?? 5;
    this.minPointerChars = o.minPointerChars ?? 180;
  }

  /**
   * Compact a tool output block or return its frozen patch if already seen in an earlier turn.
   * `isError` outputs are never modified (recorded as identity patches).
   *
   * When `o.visibleCallIds` is provided (all tool call IDs actually present earlier in the current
   * request's `messages`/`input`), cross-tool pointers are restricted to those visible outputs so
   * subagents and post-compaction turns never receive dangling pointers to unseen history.
   */
  compactBlock(
    toolCallId: string,
    originalText: string,
    o: { label?: string; isError?: boolean; visibleCallIds?: ReadonlySet<string> } = {},
  ): CompactBlockResult {
    const key = hashText([toolCallId, originalText]);
    const existing = this.patches.get(key);
    const visible = o.visibleCallIds;
    if (existing) {
      const refsVisible = !visible || existing.referencedCallIds.every((id) => visible.has(id));
      if (refsVisible) {
        return {
          text: existing.changed ? existing.text! : originalText,
          changed: existing.changed,
          cached: true,
          rawChars: existing.rawChars,
          compactedChars: existing.compactedChars,
          savedChars: existing.rawChars - existing.compactedChars,
          passes: existing.passes,
          pointerHits: existing.pointerHits,
          pointerLinesSaved: existing.pointerLinesSaved,
        };
      }
      // Subagent or post-compaction fallback: earlier referenced output is absent from this request.
      // Re-compact safely against only `visible` without mutating the primary frozen patch entry.
      const fallback = this.runPasses(originalText, visible, o.label ?? '');
      const changed = fallback.text !== originalText;
      return {
        text: fallback.text,
        changed,
        cached: false,
        rawChars: originalText.length,
        compactedChars: fallback.text.length,
        savedChars: originalText.length - fallback.text.length,
        passes: fallback.passes,
        pointerHits: fallback.pointerHits,
        pointerLinesSaved: fallback.pointerLinesSaved,
      };
    }

    this.totalBlocksSeen++;
    const rawChars = originalText.length;
    this.rawChars += rawChars;

    const canCompact = compactionMayModify({
      levelOff: this.level === 'off',
      isError: Boolean(o.isError),
      alreadyPatched: false,
      meetsMinChars: rawChars >= this.minChars,
    });
    if (!canCompact) {
      const entry: PatchEntry = {
        changed: false,
        rawChars,
        compactedChars: rawChars,
        passes: [],
        pointerHits: 0,
        pointerLinesSaved: 0,
        referencedCallIds: [],
      };
      this.storePatch(key, entry);
      this.compactedChars += rawChars;
      if (!o.isError && rawChars >= 80) this.indexOutput(toolCallId, originalText, o.label ?? '');
      return { ...entry, text: originalText, cached: false, savedChars: 0 };
    }

    const res = this.runPasses(originalText, visible, o.label ?? '');

    // Index the final visible text (plus any JSON-wrapped multiline tool text fields, e.g. Cline `read_files`)
    // so later outputs can point to it (never indexing pointer lines or all-error JSON wrappers).
    if (res.indexedTexts !== undefined) {
      for (const item of res.indexedTexts) this.indexOutput(toolCallId, item.text, item.label);
    } else {
      this.indexOutput(toolCallId, res.text, o.label ?? '');
    }
    const { text, passes, pointerHits, pointerLinesSaved, referencedCallIds } = res;

    const changed = text !== originalText;
    const compactedChars = text.length;
    this.compactedChars += compactedChars;
    if (changed) {
      this.compactedBlocks++;
      this.pointerHits += pointerHits;
      this.pointerLinesSaved += pointerLinesSaved;
      for (const p of passes) this.passCounts[p] = (this.passCounts[p] ?? 0) + 1;
    }

    const entry: PatchEntry = {
      ...(changed ? { text } : {}),
      changed,
      rawChars,
      compactedChars,
      passes,
      pointerHits,
      pointerLinesSaved,
      referencedCallIds,
    };
    this.storePatch(key, entry);

    return {
      ...entry,
      text,
      cached: false,
      savedChars: rawChars - compactedChars,
    };
  }

  private storePatch(key: string, entry: PatchEntry): void {
    if (this.patches.size >= MAX_STORED_PATCHES) {
      const oldest = this.patches.keys().next().value;
      if (oldest !== undefined) this.patches.delete(oldest);
    }
    this.patches.set(key, entry);
  }

  private runPasses(
    originalText: string,
    visibleCallIds?: ReadonlySet<string>,
    label = '',
  ): {
    text: string;
    passes: string[];
    pointerHits: number;
    pointerLinesSaved: number;
    referencedCallIds: string[];
    indexedTexts?: Array<{ text: string; label: string }>;
  } {
    const wrapped = this.tryCompactJsonWrapped(originalText, visibleCallIds, label);
    if (wrapped) return wrapped;
    return this.runTextPasses(originalText, visibleCallIds);
  }

  /**
   * Compact multiline text fields nested inside compact JSON tool-result wrappers (such as Cline's
   * `[{"query":"path","result":" 1 | ...\n 2 | ..."}]`), keeping valid JSON and skipping error items.
   */
  private tryCompactJsonWrapped(
    originalText: string,
    visibleCallIds?: ReadonlySet<string>,
    label = '',
  ):
    | {
        text: string;
        passes: string[];
        pointerHits: number;
        pointerLinesSaved: number;
        referencedCallIds: string[];
        indexedTexts: Array<{ text: string; label: string }>;
      }
    | undefined {
    const trimmed = originalText.trim();
    if ((!trimmed.startsWith('[') && !trimmed.startsWith('{')) || trimmed.split('\n', 6).length >= 5) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return undefined;
    }

    const passes = new Set<string>();
    let pointerHits = 0;
    let pointerLinesSaved = 0;
    const referenced = new Set<string>();
    const rawIndexedTexts: Array<{ text: string; label: string }> = [];
    const compactedIndexedTexts: Array<{ text: string; label: string }> = [];
    let anyChanged = false;
    let sawErrorItem = false;

    const visitObj = (obj: Record<string, unknown>): Record<string, unknown> => {
      const exitCode = obj.exitCode ?? obj.exit_code;
      const itemIsError = Boolean(obj.error || obj.isError || obj.is_error || (typeof exitCode === 'number' && exitCode !== 0));
      if (itemIsError) sawErrorItem = true;
      const itemHint =
        (typeof obj.query === 'string' && obj.query) ||
        (typeof obj.path === 'string' && obj.path) ||
        (typeof obj.command === 'string' && obj.command) ||
        label;
      let objChanged = false;
      const next: Record<string, unknown> = { ...obj };
      for (const field of JSON_WRAPPED_TEXT_FIELDS) {
        const val = obj[field];
        if (typeof val !== 'string' || val.length < this.minChars) continue;
        if (val.split('\n', this.minPointerLines + 1).length < this.minPointerLines) continue;
        if (itemIsError || looksLikeErrorOutput(val)) {
          sawErrorItem = true;
          continue;
        }
        const r = this.runTextPasses(val, visibleCallIds);
        rawIndexedTexts.push({ text: val, label: itemHint });
        compactedIndexedTexts.push({ text: r.text, label: itemHint });
        if (r.text !== val) {
          next[field] = r.text;
          objChanged = true;
          anyChanged = true;
          for (const p of r.passes) passes.add(p);
          pointerHits += r.pointerHits;
          pointerLinesSaved += r.pointerLinesSaved;
          for (const id of r.referencedCallIds) referenced.add(id);
        }
      }
      return objChanged ? next : obj;
    };

    let nextParsed: unknown = parsed;
    if (Array.isArray(parsed)) {
      nextParsed = parsed.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item) ? visitObj(item as Record<string, unknown>) : item,
      );
    } else if (parsed && typeof parsed === 'object') {
      nextParsed = visitObj(parsed as Record<string, unknown>);
    }

    if (!rawIndexedTexts.length) {
      // Never fall through to passCleanup / passJsonArray when a JSON wrapper carries error-flagged items.
      if (sawErrorItem) {
        return { text: originalText, passes: [], pointerHits: 0, pointerLinesSaved: 0, referencedCallIds: [], indexedTexts: [] };
      }
      return undefined;
    }
    if (!anyChanged) {
      // Preserve raw text while still indexing the unwrapped multiline content for subsequent turns.
      return { text: originalText, passes: [], pointerHits: 0, pointerLinesSaved: 0, referencedCallIds: [], indexedTexts: rawIndexedTexts };
    }
    const serialized = JSON.stringify(nextParsed);
    if (serialized.length >= originalText.length) {
      return { text: originalText, passes: [], pointerHits: 0, pointerLinesSaved: 0, referencedCallIds: [], indexedTexts: rawIndexedTexts };
    }
    return {
      text: serialized,
      passes: [...passes],
      pointerHits,
      pointerLinesSaved,
      referencedCallIds: [...referenced],
      indexedTexts: compactedIndexedTexts,
    };
  }

  private runTextPasses(
    originalText: string,
    visibleCallIds?: ReadonlySet<string>,
  ): { text: string; passes: string[]; pointerHits: number; pointerLinesSaved: number; referencedCallIds: string[] } {
    let text = originalText;
    const passes: string[] = [];
    let pointerHits = 0;
    let pointerLinesSaved = 0;
    let referencedCallIds: string[] = [];

    // Pass 1: Cleanup (light, medium, heavy)
    const c1 = passCleanup(text);
    if (c1.changed) {
      text = c1.text;
      passes.push('cleanup');
    }

    // Pass 2: Cross-tool Pointers (light, medium, heavy)
    const ptr = this.applyCrossToolPointers(text, visibleCallIds);
    if (ptr.changed) {
      text = ptr.text;
      passes.push('cross_tool_pointers');
      pointerHits = ptr.hits;
      pointerLinesSaved = ptr.linesSaved;
      referencedCallIds = ptr.referencedCallIds;
    }

    // Pass 3 & 4: Test Log & Search Grouping (medium, heavy)
    if (this.level === 'medium' || this.level === 'heavy') {
      const cTest = passTestLog(text);
      if (cTest.changed) {
        text = cTest.text;
        passes.push('test_log');
      }
      const cSearch = passSearchGroup(text);
      if (cSearch.changed) {
        text = cSearch.text;
        passes.push('search_group');
      }
    }

    // Pass 5: Structured JSON Array compaction (heavy)
    if (this.level === 'heavy') {
      const cJson = passJsonArray(text);
      if (cJson.changed) {
        text = cJson.text;
        passes.push('json_array');
      }
    }

    return { text, passes, pointerHits, pointerLinesSaved, referencedCallIds };
  }

  /** Replace contiguous line spans that already appeared in earlier visible outputs with compact pointers. */
  private applyCrossToolPointers(
    text: string,
    visibleCallIds?: ReadonlySet<string>,
  ): { text: string; changed: boolean; hits: number; linesSaved: number; referencedCallIds: string[] } {
    if (!this.outputs.length) return { text, changed: false, hits: 0, linesSaved: 0, referencedCallIds: [] };

    const rawLines = text.split('\n');
    if (rawLines.length < this.minPointerLines) return { text, changed: false, hits: 0, linesSaved: 0, referencedCallIds: [] };
    const canonLines = rawLines.map(canonicalLineForMatch);

    const out: string[] = [];
    const referenced = new Set<string>();
    let i = 0;
    let hits = 0;
    let linesSaved = 0;

    while (i < rawLines.length) {
      const cl = canonLines[i]!;
      // Avoid matching blank lines or existing pointer markers as run anchors
      if (cl.length < 2 || POINTER_LINE_RE.test(cl)) {
        out.push(rawLines[i]!);
        i++;
        continue;
      }

      const candidates = this.lineIndex.get(cl);
      let bestLen = 0;
      let bestOutIdx = -1;
      let bestStartLine = -1;

      if (candidates) {
        // Check most recent occurrences first (capped to avoid pathological O(N^2) on repetitive boilerplate)
        const startScan = Math.max(0, candidates.length - 24);
        for (let c = candidates.length - 1; c >= startScan; c--) {
          const cand = candidates[c]!;
          const prior = this.outputs[cand.outIdx];
          if (!prior) continue;
          if (visibleCallIds && !visibleCallIds.has(prior.callId)) continue;
          let len = 1;
          while (
            i + len < rawLines.length &&
            cand.lineIdx + len < prior.canonLines.length &&
            !POINTER_LINE_RE.test(prior.canonLines[cand.lineIdx + len]!) &&
            canonLines[i + len] === prior.canonLines[cand.lineIdx + len]
          ) {
            len++;
          }
          if (len > bestLen) {
            bestLen = len;
            bestOutIdx = cand.outIdx;
            bestStartLine = cand.lineIdx;
          }
        }
      }

      if (bestLen >= this.minPointerLines && bestOutIdx >= 0) {
        const replacedChars = rawLines.slice(i, i + bestLen).join('\n').length;
        const prior = this.outputs[bestOutIdx]!;
        const label = prior.label ? ` (${prior.label})` : '';
        const marker = `[same ${bestLen} lines as output #${prior.outputNum}${label}, lines ${bestStartLine + 1}-${bestStartLine + bestLen}]`;
        if (replacedChars >= this.minPointerChars && marker.length + 60 < replacedChars) {
          out.push(marker);
          referenced.add(prior.callId);
          hits++;
          linesSaved += bestLen;
          i += bestLen;
          continue;
        }
      }

      out.push(rawLines[i]!);
      i++;
    }

    if (hits === 0) return { text, changed: false, hits: 0, linesSaved: 0, referencedCallIds: [] };
    return { text: out.join('\n'), changed: true, hits, linesSaved, referencedCallIds: [...referenced] };
  }

  private indexOutput(callId: string, text: string, label: string): void {
    if (this.outputs.length >= MAX_STORED_OUTPUTS) return;
    const outIdx = this.outputs.length;
    const outputNum = outIdx + 1;
    const canonLines = text.split('\n').map(canonicalLineForMatch);
    this.outputs.push({ outputNum, callId, label, canonLines });

    for (let lineIdx = 0; lineIdx < canonLines.length; lineIdx++) {
      const cl = canonLines[lineIdx]!;
      if (cl.length < 2 || POINTER_LINE_RE.test(cl)) continue;
      let list = this.lineIndex.get(cl);
      if (!list) {
        if (this.lineIndex.size >= MAX_INDEXED_LINE_KEYS) continue;
        list = [];
        this.lineIndex.set(cl, list);
      }
      // Cap per-line-text occurrences to bound memory on huge repetitive files
      if (list.length < 64) list.push({ outIdx, lineIdx });
    }
  }

  stats(): PatchStoreStats {
    return {
      totalBlocksSeen: this.totalBlocksSeen,
      compactedBlocks: this.compactedBlocks,
      rawChars: this.rawChars,
      compactedChars: this.compactedChars,
      savedChars: this.rawChars - this.compactedChars,
      pointerHits: this.pointerHits,
      pointerLinesSaved: this.pointerLinesSaved,
      passCounts: { ...this.passCounts },
    };
  }
}

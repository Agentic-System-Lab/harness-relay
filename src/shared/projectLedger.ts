import { estimateTokens } from './memory';
import { LEDGER_CATEGORIES, LEDGER_LIMITS, type LedgerCategory, type ProjectLedgerEntry, type TaskReview } from './types';

/*
 * Project Working State Ledger (P1 B1):
 * - Structured 4-category shared state per project group (`constraint`, `decision`, `open_question`, `correction`).
 * - Governance invariant (mirrored in `bend/features.bend`): direct user writes are always immediately `active`;
 *   agent/lead writes enter `pending` under `manual` task review and become immediately `active` under `auto`
 *   ("Go on automatically when each task is done"), regardless of `memory.review`.
 * - Zero-model deterministic injection under a fixed token budget with GUARANTEED minimum token floors
 *   for BOTH `constraint` AND `open_question` (never dropping either category when another overflows).
 */

/**
 * Governance gate for project working state ledger writes (mirrored in `bend/features.bend`).
 * Direct user writes are always immediately `active`. Agent/lead writes wait for user approval (`pending`)
 * when the project's task review mode is `manual`, and become immediately `active` when the project runs in
 * `auto` task-review mode (`Go on automatically when each task is done`).
 */
export function projectLedgerNeedsReview(actor: 'user' | 'agent' | 'lead', taskReview: TaskReview = 'auto'): boolean {
  if (actor === 'user') return false;
  return taskReview === 'manual';
}

/**
 * Whether a project ledger entry is visible on the project's external shared surface for linked projects
 * (mirrored in `bend/projects.bend`: `ledger_entry_externally_visible`).
 * ONLY `active` entries explicitly marked `shared: true` are ever exposed across project boundaries;
 * `pending` and `archived` entries are never shared externally.
 */
export function ledgerEntryExternallyVisible(state: ProjectLedgerEntry['state'], shared: boolean): boolean {
  return state === 'active' && shared;
}

export interface LedgerOp {
  category: LedgerCategory;
  text: string;
  /** True when the block explicitly set `shared="yes"` / `"true"` / `"1"`. */
  shared?: boolean;
}

const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const LEDGER_OPEN_RE = /^[ \t]{0,3}<ledger\b([^>\n]*)>([\s\S]*?)<\/ledger>[ \t]*$/i;
const LEDGER_OPEN_LINE_RE = /^[ \t]{0,3}<ledger\b([^>\n]*)>(.*)$/i;
const LEDGER_CLOSE_RE = /^(.*?)<\/ledger>[ \t]*$/i;
/** Generous pre-redaction ceiling so secrets straddling `LEDGER_LIMITS.maxEntryChars` stay intact until redacted. */
const RAW_LEDGER_CAP = 10_000;
const REDACTED_TOKEN = '[redacted]';

/**
 * Truncates already-redacted ledger text to `maxChars` without ever slicing a `[redacted]` marker mid-token.
 */
export function truncateRedactedLedgerText(text: string, maxChars: number = LEDGER_LIMITS.maxEntryChars): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  let cut = maxChars;
  const searchFrom = Math.max(0, maxChars - REDACTED_TOKEN.length + 1);
  const markerIdx = trimmed.indexOf(REDACTED_TOKEN, searchFrom);
  if (markerIdx !== -1 && markerIdx < maxChars && markerIdx + REDACTED_TOKEN.length > maxChars) {
    cut = markerIdx;
  }
  return trimmed.slice(0, cut).trim();
}

function parseCategory(attrs: string): LedgerCategory | undefined {
  for (const m of attrs.matchAll(/(?<![\w-])category\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/gi)) {
    const val = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase().replace(/-/g, '_');
    if ((LEDGER_CATEGORIES as readonly string[]).includes(val)) return val as LedgerCategory;
  }
  return undefined;
}

function parseShared(attrs: string): boolean {
  for (const m of attrs.matchAll(/(?<![\w-])shared\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/gi)) {
    const val = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase();
    return val === 'yes' || val === 'true' || val === '1';
  }
  return false;
}

/**
 * Extracts `<ledger category="constraint|decision|open_question|correction">...</ledger>` blocks
 * outside fenced code blocks and returns the cleaned reply text plus parsed ops.
 */
export function splitLedgerBlocks(text: string): { text: string; ops: LedgerOp[] } {
  if (!text.toLowerCase().includes('<ledger')) return { text, ops: [] };
  const lines = text.split('\n');
  const kept: string[] = [];
  const ops: LedgerOp[] = [];
  let fence: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fm = FENCE_RE.exec(line);
    if (fm) {
      if (!fence) fence = fm[1]![0]!.repeat(fm[1]!.length);
      else if (line.trim().startsWith(fence)) fence = undefined;
      kept.push(line);
      continue;
    }
    if (fence) {
      kept.push(line);
      continue;
    }

    const single = LEDGER_OPEN_RE.exec(line);
    if (single) {
      const cat = parseCategory(single[1] ?? '');
      const shared = parseShared(single[1] ?? '');
      const body = (single[2] ?? '').trim().slice(0, RAW_LEDGER_CAP).trim();
      if (cat && body) {
        ops.push({ category: cat, text: body, ...(shared ? { shared: true } : {}) });
        continue;
      }
      kept.push(line);
      continue;
    }

    const open = LEDGER_OPEN_LINE_RE.exec(line);
    if (open) {
      const cat = parseCategory(open[1] ?? '');
      const shared = parseShared(open[1] ?? '');
      if (cat) {
        const buf: string[] = [];
        if (open[2]?.trim()) buf.push(open[2].trim());
        let closed = -1;
        for (let j = i + 1; j < lines.length; j++) {
          if (FENCE_RE.test(lines[j]!)) break;
          const cm = LEDGER_CLOSE_RE.exec(lines[j]!);
          if (cm) {
            if (cm[1]?.trim()) buf.push(cm[1].trim());
            closed = j;
            break;
          }
          buf.push(lines[j]!);
        }
        if (closed >= 0) {
          const body = buf.join('\n').trim().slice(0, RAW_LEDGER_CAP).trim();
          if (body) ops.push({ category: cat, text: body, ...(shared ? { shared: true } : {}) });
          i = closed;
          continue;
        }
      }
    }
    kept.push(line);
  }

  return {
    text: kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    ops,
  };
}

const CATEGORY_LABELS: Record<LedgerCategory, string> = {
  constraint: 'Constraints',
  open_question: 'Open questions',
  correction: 'Corrections',
  decision: 'Decisions',
};

const escapeLedgerTags = (text: string): string => text.replace(/<(\/?project_ledger\b)/gi, '&lt;$1');

const formatLedgerLine = (e: ProjectLedgerEntry): string => `- [${e.id}] ${escapeLedgerTags(e.text.replace(/\s+/g, ' ').trim())}`;

/**
 * Deterministic budgeted selection for active project ledger entries.
 * Guarantees minimum token floors for BOTH `constraint` AND `open_question` before filling
 * remaining budget across `correction`, `decision`, and overflow entries.
 */
export function selectBudgetedLedger(
  entries: readonly ProjectLedgerEntry[],
  maxTokens: number = LEDGER_LIMITS.promptTokens,
): { selected: Record<LedgerCategory, ProjectLedgerEntry[]>; totalTokens: number; dropped: number } {
  const active = entries.filter((e) => e.state === 'active').sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));

  const byCat: Record<LedgerCategory, ProjectLedgerEntry[]> = {
    constraint: [],
    decision: [],
    open_question: [],
    correction: [],
  };
  for (const e of active) byCat[e.category].push(e);

  const selected: Record<LedgerCategory, ProjectLedgerEntry[]> = {
    constraint: [],
    decision: [],
    open_question: [],
    correction: [],
  };
  const usedIds = new Set<string>();
  const wrapperOverhead = 40;
  const budget = Math.max(0, maxTokens - wrapperOverhead);
  let usedTokens = 0;

  const tryAdd = (e: ProjectLedgerEntry, cap: number): boolean => {
    if (usedIds.has(e.id)) return false;
    const cost = estimateTokens(formatLedgerLine(e)) + 2;
    if (usedTokens + cost > budget) return false;
    if (cost > cap) return false;
    usedIds.add(e.id);
    selected[e.category].push(e);
    usedTokens += cost;
    return true;
  };

  // Pass 1: Guaranteed floors for BOTH `constraint` AND `open_question` (never starve either).
  const constraintFloor = Math.min(LEDGER_LIMITS.minConstraintTokens, Math.floor(budget / 2));
  let cUsed = 0;
  for (const e of byCat.constraint) {
    const cost = estimateTokens(formatLedgerLine(e)) + 2;
    if (cUsed > 0 && cUsed + cost > constraintFloor) break;
    if (tryAdd(e, budget - usedTokens)) cUsed += cost;
    if (cUsed >= constraintFloor) break;
  }

  const questionFloor = Math.min(LEDGER_LIMITS.minOpenQuestionTokens, Math.floor(budget / 2));
  let qUsed = 0;
  for (const e of byCat.open_question) {
    const cost = estimateTokens(formatLedgerLine(e)) + 2;
    if (qUsed > 0 && qUsed + cost > questionFloor) break;
    if (tryAdd(e, budget - usedTokens)) qUsed += cost;
    if (qUsed >= questionFloor) break;
  }

  // Pass 2: Fill remaining budget across corrections -> decisions -> extra constraints -> extra open_questions.
  for (const cat of ['correction', 'decision', 'constraint', 'open_question'] as const) {
    for (const e of byCat[cat]) {
      tryAdd(e, budget - usedTokens);
    }
  }

  const keptCount = usedIds.size;
  return { selected, totalTokens: usedTokens + wrapperOverhead, dropped: Math.max(0, active.length - keptCount) };
}

/** Render active project working state ledger entries for zero-model briefing injection. */
export function renderProjectLedgerBlock(entries: readonly ProjectLedgerEntry[], maxTokens: number = LEDGER_LIMITS.promptTokens): string {
  const { selected } = selectBudgetedLedger(entries, maxTokens);
  const sections: string[] = [];
  for (const cat of ['constraint', 'open_question', 'correction', 'decision'] as const) {
    const list = selected[cat];
    if (!list.length) continue;
    sections.push(`${CATEGORY_LABELS[cat]}:\n${list.map(formatLedgerLine).join('\n')}`);
  }
  if (!sections.length) return '';
  return `<project_ledger>\n${sections.join('\n\n')}\n</project_ledger>`;
}

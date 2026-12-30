import {
  UI_LIMITS,
  type ChatMessage,
  type HtmlWidgetPart,
  type UiActionButton,
  type UiAnswer,
  type UiAnswerValue,
  type UiAnswerWords,
  type UiChoiceOption,
  type UiComparisonOption,
  type UiComponent,
  type UiMetricItem,
  type UiPart,
  type UiScalar,
  type UiSpec,
  type UiTableColumn,
  type UiTone,
} from './types';
import { nextOf } from './scan';
import { isUiVisible, isValidUiExpr, resolveUiEnv } from './uiExpr';

/*
 * Parsing, validation, streaming progressive masks, and text serialization for Generative UI:
 * - Declarative native UI (`relay-ui` fenced blocks)
 * - Sandboxed HTML interactive canvases (`relay-html` fenced blocks)
 *
 * Pure module shared by the server and the web client (no DOM, no Node APIs).
 */

const BLOCKED_UI_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
const safeKey = (v: unknown, max: number): string | undefined => {
  const s = str(v, max);
  return s && !BLOCKED_UI_KEYS.has(s) ? s : undefined;
};

const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9_-]*)(.*)$/;
/**
 * A fence's opening line, read by `FENCE_OPEN`. Not on a line with a line break `.` does not pass (`\r`, U+2028,
 * U+2029), where it never matches: there it tried each way of sharing the line between its parts before giving up,
 * so a long line took the square of its length.
 */
const fenceOpen = (line: string) => (/[\r\u2028\u2029]/.test(line) ? null : FENCE_OPEN.exec(line));

const SPACE = /\s/;
const isSpace = (ch: string | undefined) => ch !== undefined && SPACE.test(ch);

/**
 * The text of the first `<title …>text</title>` in `html` (at most 140 characters, no `<`), as
 * `/<title[^>]*>([^<]{1,140})<\/title>/i` finds it, in linear time: that expression looked for the `>` again from
 * each `<title`, so a page of them without one took the square of its length.
 */
function htmlTitle(html: string): string | undefined {
  const nextEnd = nextOf(html, '>');
  const text = /([^<]{1,140})<\/title>/iy;
  for (const m of html.matchAll(/<title/gi)) {
    const end = nextEnd(m.index + m[0].length);
    if (end < 0) return undefined;
    text.lastIndex = end + 1;
    const found = text.exec(html);
    if (found) return found[1];
  }
  return undefined;
}

/**
 * The value of the first `<!-- name: value -->` in `html` (one line of at most `max` characters), as
 * `/<!--\s*name:\s*([^\n]{1,max}?)\s*-->/i` finds it, in linear time. That expression tried each way of sharing the
 * spaces after the colon with the value, with each length of the value: a comment of spaces that never closed took
 * the cube of its length. The value it finds: from the first character after those spaces, as far as the spaces
 * before the first `-->` after it, when that is close enough; or else, when a `-->` follows the spaces right away, the
 * last of them that is no line break.
 */
function commentField(html: string, name: string, max: number): string | undefined {
  const label = `${name}:`;
  const nextClose = nextOf(html, '-->');
  const nextBreak = nextOf(html, '\n');
  // Where the spaces before each `-->` start, each found once.
  const spacesBefore = new Map<number, number>();
  for (let open = html.indexOf('<!--'); open >= 0; open = html.indexOf('<!--', open + 4)) {
    let at = open + 4;
    while (isSpace(html[at])) at++;
    if (html.slice(at, at + label.length).toLowerCase() !== label) continue;
    const after = at + label.length;
    let start = after;
    while (isSpace(html[start])) start++;
    if (start < html.length) {
      const close = nextClose(start + 1);
      if (close >= 0) {
        let spaces = spacesBefore.get(close);
        if (spaces === undefined) {
          spaces = close;
          while (isSpace(html[spaces - 1])) spaces--;
          spacesBefore.set(close, spaces);
        }
        const end = Math.max(start + 1, spaces);
        const lineEnd = nextBreak(start);
        if (end - start <= max && (lineEnd < 0 || end <= lineEnd)) return html.slice(start, end);
      }
    }
    if (html.startsWith('-->', start)) {
      let last = start - 1;
      while (last >= after && html[last] === '\n') last--;
      if (last >= after) return html[last];
    }
  }
  return undefined;
}

function fenceAttr(info: string, name: string, max: number): string | undefined {
  const re = new RegExp(`\\b${name}=(?:"([^"]{1,${max}})"|'([^']{1,${max}})')`, 'i');
  const m = re.exec(info);
  return (m?.[1] ?? m?.[2])?.trim() || undefined;
}
const TONES: ReadonlySet<string> = new Set(['neutral', 'ok', 'info', 'warn', 'danger']);
const CALLOUT_TONES: ReadonlySet<string> = new Set(['ok', 'info', 'warn', 'danger']);
const CHART_KINDS: ReadonlySet<string> = new Set(['bar', 'line', 'area', 'pie', 'donut']);
const INPUT_KINDS: ReadonlySet<string> = new Set(['text', 'textarea', 'number', 'date', 'time']);
const TIMELINE_STATUSES: ReadonlySet<string> = new Set(['done', 'doing', 'blocked', 'todo']);

const clip = (s: string, max: number = UI_LIMITS.maxStringChars): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const str = (v: unknown, max: number = UI_LIMITS.maxStringChars): string | undefined =>
  typeof v === 'string' && v.trim() ? clip(v.trim(), max) : undefined;
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

/** Tolerant JSON parse: trims whitespace and strips trailing commas before `}` or `]`. */
function parseTolerantJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip trailing commas outside strings.
    let cleaned = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed[i]!;
      if (inStr) {
        cleaned += c;
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') {
        inStr = true;
        cleaned += c;
        continue;
      }
      if (c === ',') {
        let j = i + 1;
        while (j < trimmed.length && /\s/.test(trimmed[j]!)) j++;
        if (trimmed[j] === '}' || trimmed[j] === ']') continue;
      }
      cleaned += c;
    }
    try {
      return JSON.parse(cleaned);
    } catch {
      return undefined;
    }
  }
}

interface ParseCtx {
  count: number;
  dropped: number;
}

function parseTone(v: unknown, fallback: UiTone = 'neutral'): UiTone {
  return typeof v === 'string' && TONES.has(v) ? (v as UiTone) : fallback;
}

function parseVisibleWhen(obj: Record<string, unknown>): { visibleWhen?: string } {
  const expr = str(obj.visibleWhen, UI_LIMITS.maxExprChars);
  return expr && isValidUiExpr(expr) ? { visibleWhen: expr } : {};
}

function parseComponents(raw: unknown, depth: number, ctx: ParseCtx): UiComponent[] {
  if (!Array.isArray(raw) || depth > UI_LIMITS.maxDepth) return [];
  const out: UiComponent[] = [];
  for (const item of raw) {
    if (ctx.count >= UI_LIMITS.maxComponents) {
      ctx.dropped++;
      continue;
    }
    const c = parseComponent(item, depth, ctx);
    if (c) out.push(c);
    else ctx.dropped++;
  }
  return out;
}

function parseComponent(raw: unknown, depth: number, ctx: ParseCtx): UiComponent | undefined {
  if (!isObj(raw) || typeof raw.type !== 'string') return undefined;
  const base = parseVisibleWhen(raw);
  ctx.count++;

  switch (raw.type) {
    case 'metrics': {
      const list = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.metrics) ? raw.metrics : undefined;
      if (!list) return undefined;
      const items: UiMetricItem[] = [];
      for (const it of list.slice(0, 12)) {
        if (!isObj(it)) continue;
        const label = str(it.label ?? it.title, 120);
        const value = typeof it.value === 'number' ? String(it.value) : str(it.value, 120);
        if (!label || value === undefined) continue;
        const spark = Array.isArray(it.sparkline)
          ? it.sparkline.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, 40)
          : undefined;
        items.push({
          label,
          value,
          ...(str(it.unit, 32) ? { unit: str(it.unit, 32) } : {}),
          ...(str(it.delta, 60) ? { delta: str(it.delta, 60) } : {}),
          ...(it.tone ? { tone: parseTone(it.tone) } : {}),
          ...(str(it.note, 160) ? { note: str(it.note, 160) } : {}),
          ...(spark?.length ? { sparkline: spark } : {}),
        });
      }
      return items.length ? { ...base, type: 'metrics', items } : undefined;
    }

    case 'bar_chart':
    case 'line_chart':
    case 'area_chart':
    case 'pie_chart':
    case 'donut_chart':
    case 'chart': {
      const rawKind =
        typeof raw.kind === 'string'
          ? raw.kind
          : typeof raw.chartType === 'string'
            ? raw.chartType
            : raw.type.endsWith('_chart')
              ? raw.type.slice(0, -'_chart'.length)
              : undefined;
      const kind =
        typeof rawKind === 'string' && CHART_KINDS.has(rawKind) ? (rawKind as 'bar' | 'line' | 'area' | 'pie' | 'donut') : undefined;
      if (!kind) return undefined;
      const title = str(raw.title, 160);
      const unit = str(raw.unit, 32);
      const stacked = bool(raw.stacked);
      const height = num(raw.height) !== undefined ? Math.min(480, Math.max(140, Math.round(num(raw.height)!))) : undefined;

      if (isObj(raw.seriesExpr) && isObj(raw.seriesExpr.range) && Array.isArray(raw.seriesExpr.series)) {
        const rg = raw.seriesExpr.range;
        const varName = str(rg.var, 32);
        const from = num(rg.from) ?? str(rg.from, UI_LIMITS.maxExprChars);
        const to = num(rg.to) ?? str(rg.to, UI_LIMITS.maxExprChars);
        const label = str(raw.seriesExpr.label, 80);
        const series = raw.seriesExpr.series.slice(0, UI_LIMITS.maxChartSeries).flatMap((s) => {
          if (!isObj(s)) return [];
          const name = str(s.name ?? s.label, 80);
          const expr = str(s.expr, UI_LIMITS.maxExprChars);
          if (!name || !expr || !isValidUiExpr(expr)) return [];
          return [{ name, expr, ...(str(s.color, 32) ? { color: str(s.color, 32) } : {}) }];
        });
        if (varName && from !== undefined && to !== undefined && label && series.length) {
          const step = num(rg.step);
          const maxPoints = num(rg.maxPoints);
          return {
            ...base,
            type: 'chart',
            kind,
            ...(title ? { title } : {}),
            ...(unit ? { unit } : {}),
            ...(stacked ? { stacked } : {}),
            ...(height ? { height } : {}),
            seriesExpr: {
              range: {
                var: varName,
                from,
                to,
                ...(step && step > 0 ? { step } : {}),
                ...(maxPoints && maxPoints > 0 ? { maxPoints: Math.min(UI_LIMITS.maxChartPoints, Math.trunc(maxPoints)) } : {}),
              },
              label,
              series,
            },
          };
        }
      }

      let labels: string[] | undefined;
      let series: { name: string; values: number[]; color?: string }[] | undefined;

      if (Array.isArray(raw.labels) && Array.isArray(raw.series)) {
        labels = raw.labels.slice(0, UI_LIMITS.maxChartPoints).map((l) => clip(String(l ?? ''), 80));
        series = raw.series.slice(0, UI_LIMITS.maxChartSeries).flatMap((s) => {
          const vals = isObj(s) ? (Array.isArray(s.values) ? s.values : Array.isArray(s.data) ? s.data : undefined) : undefined;
          if (!isObj(s) || !vals) return [];
          const name = str(s.name ?? s.label, 80);
          if (!name) return [];
          const values = vals.slice(0, labels!.length).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0));
          return [{ name, values, ...(str(s.color, 32) ? { color: str(s.color, 32) } : {}) }];
        });
      } else if (Array.isArray(raw.data) && raw.data.length) {
        // Common LLM format: data: [{ label/name/x, value/y, ... }]
        const pts = raw.data.slice(0, UI_LIMITS.maxChartPoints).filter(isObj);
        if (pts.length) {
          const LABEL_KEYS = ['label', 'name', 'x', 'category', 'date'];
          const first = pts[0]!;
          const labelKey = LABEL_KEYS.find((k) => Object.hasOwn(first, k) && first[k] !== undefined);
          const numKeys = Object.keys(first)
            .filter((k) => k !== labelKey && !BLOCKED_UI_KEYS.has(k) && typeof first[k] === 'number' && Number.isFinite(first[k]))
            .slice(0, UI_LIMITS.maxChartSeries);
          if (numKeys.length) {
            labels = pts.map((p, i) => clip(String((labelKey ? p[labelKey] : undefined) ?? i + 1), 80));
            series = numKeys.map((k) => ({
              name: clip(numKeys.length === 1 && (k === 'value' || k === 'y') && title ? title : k, 80),
              values: pts.map((p) => {
                const v = Object.hasOwn(p, k) ? p[k] : undefined;
                return typeof v === 'number' && Number.isFinite(v) ? v : 0;
              }),
            }));
          }
        }
      }

      if (!labels?.length || !series?.length) return undefined;
      return {
        ...base,
        type: 'chart',
        kind,
        ...(title ? { title } : {}),
        labels,
        series,
        ...(unit ? { unit } : {}),
        ...(stacked ? { stacked } : {}),
        ...(height ? { height } : {}),
      };
    }

    case 'table': {
      const rawRows = Array.isArray(raw.rows) ? raw.rows : Array.isArray(raw.data) ? raw.data : undefined;
      if (!rawRows) return undefined;
      const rawCols = Array.isArray(raw.columns)
        ? raw.columns
        : Array.isArray(raw.headers)
          ? raw.headers
          : Array.isArray(raw.cols)
            ? raw.cols
            : rawRows.length && isObj(rawRows[0])
              ? Object.keys(rawRows[0]!).filter((k) => !BLOCKED_UI_KEYS.has(k))
              : undefined;
      if (!rawCols) return undefined;
      const columns: UiTableColumn[] = [];
      for (const col of rawCols.slice(0, UI_LIMITS.maxTableCols)) {
        if (typeof col === 'string' && col.trim()) {
          const k = safeKey(col, 80);
          if (k) columns.push({ key: k, label: k, sortable: true });
        } else if (isObj(col)) {
          const key = safeKey(col.key ?? col.id ?? col.label, 80);
          const label = str(col.label ?? col.title, 80) ?? key;
          if (!key || !label) continue;
          const align = col.align === 'right' || col.align === 'center' || col.align === 'left' ? col.align : undefined;
          const kind = col.kind === 'number' || col.kind === 'badge' || col.kind === 'text' ? col.kind : undefined;
          columns.push({
            key,
            label,
            ...(align ? { align } : {}),
            ...(bool(col.sortable) !== undefined ? { sortable: bool(col.sortable) } : { sortable: true }),
            ...(kind ? { kind } : {}),
          });
        }
      }
      if (!columns.length) return undefined;
      const rows: Record<string, string | number | boolean>[] = [];
      for (const r of rawRows.slice(0, UI_LIMITS.maxTableRows)) {
        const row: Record<string, string | number | boolean> = {};
        if (Array.isArray(r)) {
          columns.forEach((c, idx) => {
            const v = r[idx];
            row[c.key] = typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? v : clip(String(v ?? ''), 300);
          });
          rows.push(row);
        } else if (isObj(r)) {
          for (const c of columns) {
            const v = Object.hasOwn(r, c.key) ? r[c.key] : Object.hasOwn(r, c.label) ? r[c.label] : undefined;
            row[c.key] = typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? v : clip(String(v ?? ''), 300);
          }
          rows.push(row);
        }
      }
      return {
        ...base,
        type: 'table',
        columns,
        rows,
        ...(bool(raw.searchable) !== undefined ? { searchable: bool(raw.searchable) } : {}),
        ...(num(raw.pageSize) ? { pageSize: Math.min(100, Math.max(5, Math.trunc(num(raw.pageSize)!))) } : {}),
      };
    }

    case 'comparison': {
      let columns: string[] = [];
      const options: UiComparisonOption[] = [];
      const rawOptions = Array.isArray(raw.options) ? raw.options : Array.isArray(raw.items) ? raw.items : undefined;

      if (rawOptions) {
        columns = Array.isArray(raw.columns)
          ? raw.columns
              .slice(0, 10)
              .map((c) => clip(String(c ?? ''), 80))
              .filter(Boolean)
          : [];
        for (const o of rawOptions.slice(0, 12)) {
          if (!isObj(o)) continue;
          const title = str(o.title ?? o.name ?? o.label, 140);
          const value = str(o.value ?? o.id, 100) ?? title;
          if (!value || !title) continue;
          const rawCells = Array.isArray(o.cells) ? o.cells : Array.isArray(o.values) ? o.values : [];
          const cells = rawCells.slice(0, 10).map((c) => clip(String(c ?? ''), 200));
          const pros = Array.isArray(o.pros)
            ? o.pros
                .slice(0, 8)
                .map((p) => clip(String(p ?? ''), 160))
                .filter(Boolean)
            : undefined;
          const cons = Array.isArray(o.cons)
            ? o.cons
                .slice(0, 8)
                .map((c) => clip(String(c ?? ''), 160))
                .filter(Boolean)
            : undefined;
          options.push({
            value,
            title,
            ...(str(o.subtitle, 160) ? { subtitle: str(o.subtitle, 160) } : {}),
            ...(bool(o.recommended) ? { recommended: true } : {}),
            cells,
            ...(pros?.length ? { pros } : {}),
            ...(cons?.length ? { cons } : {}),
          });
        }
      } else if (Array.isArray(raw.rows) && (Array.isArray(raw.columns) || Array.isArray(raw.headers))) {
        // Row-oriented LLM format: columns/headers = option names, rows = [{ label, values: [...] }]
        const hdrs = (Array.isArray(raw.columns) ? raw.columns : (raw.headers as unknown[])).slice(0, 12);
        const rowObjs = raw.rows.slice(0, 10).filter(isObj);
        columns = rowObjs.map((r) => str(r.label ?? r.criterion ?? r.feature ?? r.name, 80) ?? '').filter(Boolean);
        hdrs.forEach((h, idx) => {
          const title = typeof h === 'string' ? str(h, 140) : isObj(h) ? str(h.title ?? h.label ?? h.name, 140) : undefined;
          const value = typeof h === 'string' ? title : isObj(h) ? (str(h.value ?? h.id, 100) ?? title) : undefined;
          if (!title || !value) return;
          const cells = rowObjs.map((r) => {
            const vals = Array.isArray(r.values) ? r.values : Array.isArray(r.cells) ? r.cells : [];
            return clip(String(vals[idx] ?? ''), 200);
          });
          options.push({
            value,
            title,
            ...(isObj(h) && str(h.subtitle, 160) ? { subtitle: str(h.subtitle, 160) } : {}),
            ...(isObj(h) && bool(h.recommended) ? { recommended: true } : {}),
            cells,
          });
        });
      }

      if (!options.length) return undefined;
      const selectable = bool(raw.selectable);
      const id = safeKey(raw.id, 80);
      return {
        ...base,
        type: 'comparison',
        columns,
        options,
        ...(selectable && id ? { selectable: true, id } : {}),
        ...(str(raw.label, 140) ? { label: str(raw.label, 140) } : {}),
        ...(str(raw.default, 100) ? { default: str(raw.default, 100) } : {}),
        ...(bool(raw.required) ? { required: true } : {}),
      };
    }

    case 'timeline': {
      const list = Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(raw.steps)
          ? raw.steps
          : Array.isArray(raw.events)
            ? raw.events
            : undefined;
      if (!list) return undefined;
      const items = list.slice(0, 30).flatMap((it) => {
        if (!isObj(it)) return [];
        const title = str(it.title ?? it.label, 160);
        const status =
          typeof it.status === 'string' && TIMELINE_STATUSES.has(it.status) ? (it.status as 'done' | 'doing' | 'blocked' | 'todo') : 'todo';
        if (!title) return [];
        const detail = str(it.detail ?? it.description, 400);
        return [
          {
            title,
            status,
            ...(detail ? { detail } : {}),
            ...(str(it.meta, 80) ? { meta: str(it.meta, 80) } : {}),
          },
        ];
      });
      return items.length ? { ...base, type: 'timeline', items } : undefined;
    }

    case 'callout': {
      const text = str(raw.text ?? raw.body ?? raw.message ?? raw.content, UI_LIMITS.maxStringChars);
      if (!text) return undefined;
      const tone = typeof raw.tone === 'string' && CALLOUT_TONES.has(raw.tone) ? (raw.tone as Exclude<UiTone, 'neutral'>) : 'info';
      return { ...base, type: 'callout', tone, ...(str(raw.title, 160) ? { title: str(raw.title, 160) } : {}), text };
    }

    case 'markdown':
    case 'text': {
      const text = str(raw.text ?? raw.content ?? raw.body, UI_LIMITS.maxStringChars);
      return text ? { ...base, type: 'markdown', text } : undefined;
    }

    case 'kv': {
      const list = Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(raw.entries)
          ? raw.entries
          : Array.isArray(raw.pairs)
            ? raw.pairs
            : undefined;
      if (!list) return undefined;
      const items = list.slice(0, 30).flatMap((it) => {
        if (!isObj(it)) return [];
        const key = str(it.key ?? it.label, 120);
        const value = typeof it.value === 'number' ? String(it.value) : str(it.value, 400);
        if (!key || value === undefined) return [];
        return [{ key, value, ...(bool(it.mono) ? { mono: true } : {}), ...(bool(it.copyable) ? { copyable: true } : {}) }];
      });
      return items.length ? { ...base, type: 'kv', items } : undefined;
    }

    case 'tabs': {
      const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : Array.isArray(raw.items) ? raw.items : undefined;
      if (!rawTabs) return undefined;
      const tabs = rawTabs.slice(0, 12).flatMap((tb, idx) => {
        if (!isObj(tb)) return [];
        const label = str(tb.label ?? tb.title, 80);
        if (!label) return [];
        const id = str(tb.id, 60) ?? `tab_${idx}`;
        const childList = Array.isArray(tb.components)
          ? tb.components
          : Array.isArray(tb.children)
            ? tb.children
            : Array.isArray(tb.content)
              ? tb.content
              : undefined;
        let components = childList ? parseComponents(childList, depth + 1, ctx) : [];
        if (!components.length) {
          const fallbackText = str(tb.text ?? tb.content ?? tb.body, UI_LIMITS.maxStringChars);
          if (fallbackText) components = [{ type: 'markdown', text: fallbackText }];
        }
        if (!components.length) return [];
        return [{ id, label, ...(str(tb.badge, 24) ? { badge: str(tb.badge, 24) } : {}), components }];
      });
      return tabs.length
        ? { ...base, type: 'tabs', tabs, ...(str(raw.defaultTab, 60) ? { defaultTab: str(raw.defaultTab, 60) } : {}) }
        : undefined;
    }

    case 'accordion': {
      const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.sections) ? raw.sections : undefined;
      if (!rawItems) return undefined;
      const items = rawItems.slice(0, 20).flatMap((it, idx) => {
        if (!isObj(it)) return [];
        const title = str(it.title ?? it.label, 160);
        if (!title) return [];
        const id = str(it.id, 60) ?? `acc_${idx}`;
        const childList = Array.isArray(it.components)
          ? it.components
          : Array.isArray(it.children)
            ? it.children
            : Array.isArray(it.content)
              ? it.content
              : undefined;
        let components = childList ? parseComponents(childList, depth + 1, ctx) : [];
        if (!components.length) {
          const fallbackText = str(it.text ?? it.content ?? it.body, UI_LIMITS.maxStringChars);
          if (fallbackText) components = [{ type: 'markdown', text: fallbackText }];
        }
        if (!components.length) return [];
        return [
          {
            id,
            title,
            ...(str(it.summary, 200) ? { summary: str(it.summary, 200) } : {}),
            ...(bool(it.open) ? { open: true } : {}),
            components,
          },
        ];
      });
      return items.length ? { ...base, type: 'accordion', items } : undefined;
    }

    case 'grid': {
      const columns = raw.columns === 3 ? 3 : 2;
      const childList = Array.isArray(raw.components)
        ? raw.components
        : Array.isArray(raw.items)
          ? raw.items
          : Array.isArray(raw.children)
            ? raw.children
            : undefined;
      const components = parseComponents(childList, depth + 1, ctx);
      return components.length ? { ...base, type: 'grid', columns, components } : undefined;
    }

    case 'choice': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label ?? raw.title, 200);
      const optList = Array.isArray(raw.options) ? raw.options : Array.isArray(raw.items) ? raw.items : undefined;
      if (!id || !label || !optList) return undefined;
      const options: UiChoiceOption[] = [];
      for (const o of optList.slice(0, UI_LIMITS.maxOptions)) {
        if (typeof o === 'string' && o.trim()) {
          const v = clip(o.trim(), 120);
          options.push({ value: v, label: v });
        } else if (isObj(o)) {
          const value = str(o.value ?? o.id, 120);
          const optLabel = str(o.label, 160) ?? value;
          if (!value || !optLabel) continue;
          options.push({
            value,
            label: optLabel,
            ...(str(o.description, 300) ? { description: str(o.description, 300) } : {}),
            ...(bool(o.recommended) ? { recommended: true } : {}),
            ...(str(o.tag, 40) ? { tag: str(o.tag, 40) } : {}),
          });
        }
      }
      if (!options.length) return undefined;
      const multiple = bool(raw.multiple);
      const def = multiple
        ? Array.isArray(raw.default)
          ? raw.default.filter((v): v is string => typeof v === 'string')
          : undefined
        : str(raw.default, 120);
      return {
        ...base,
        type: 'choice',
        id,
        label,
        options,
        ...(multiple ? { multiple: true } : {}),
        ...(bool(raw.allowOther) ? { allowOther: true } : {}),
        ...(bool(raw.instant) ? { instant: true } : {}),
        ...(def !== undefined ? { default: def } : {}),
        ...(bool(raw.required) ? { required: true } : {}),
      };
    }

    case 'input': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label, 200);
      const kind =
        typeof raw.kind === 'string' && INPUT_KINDS.has(raw.kind) ? (raw.kind as 'text' | 'textarea' | 'number' | 'date' | 'time') : 'text';
      if (!id || !label) return undefined;
      // Never allow password-style inputs in relay-ui: secrets belong in <secret>.
      const def = kind === 'number' ? num(raw.default) : str(raw.default, 1000);
      return {
        ...base,
        type: 'input',
        id,
        label,
        kind,
        ...(str(raw.placeholder, 200) ? { placeholder: str(raw.placeholder, 200) } : {}),
        ...(def !== undefined ? { default: def } : {}),
        ...(bool(raw.required) ? { required: true } : {}),
        ...(num(raw.min) !== undefined ? { min: num(raw.min) } : {}),
        ...(num(raw.max) !== undefined ? { max: num(raw.max) } : {}),
      };
    }

    case 'select': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label, 200);
      if (!id || !label || !Array.isArray(raw.options)) return undefined;
      const options = raw.options.slice(0, UI_LIMITS.maxOptions).flatMap((o) => {
        if (typeof o === 'string' && o.trim()) return [{ value: clip(o.trim(), 120), label: clip(o.trim(), 160) }];
        if (!isObj(o)) return [];
        const value = str(o.value ?? o.id, 120);
        const optLabel = str(o.label, 160) ?? value;
        return value && optLabel ? [{ value, label: optLabel }] : [];
      });
      if (!options.length) return undefined;
      return {
        ...base,
        type: 'select',
        id,
        label,
        options,
        ...(str(raw.default, 120) ? { default: str(raw.default, 120) } : {}),
        ...(bool(raw.required) ? { required: true } : {}),
      };
    }

    case 'toggle': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label, 200);
      if (!id || !label) return undefined;
      return {
        ...base,
        type: 'toggle',
        id,
        label,
        ...(str(raw.description, 300) ? { description: str(raw.description, 300) } : {}),
        ...(bool(raw.default) !== undefined ? { default: bool(raw.default) } : {}),
      };
    }

    case 'slider': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label, 200);
      const min = num(raw.min);
      const max = num(raw.max);
      if (!id || !label || min === undefined || max === undefined || max <= min) return undefined;
      const step = num(raw.step);
      const def = num(raw.default);
      return {
        ...base,
        type: 'slider',
        id,
        label,
        min,
        max,
        ...(step !== undefined && step > 0 ? { step } : {}),
        ...(def !== undefined ? { default: Math.min(max, Math.max(min, def)) } : {}),
        ...(str(raw.unit, 32) ? { unit: str(raw.unit, 32) } : {}),
      };
    }

    case 'rank': {
      const id = safeKey(raw.id, 80);
      const label = str(raw.label, 200);
      if (!id || !label || !Array.isArray(raw.items)) return undefined;
      const items = raw.items.slice(0, 20).flatMap((it) => {
        if (typeof it === 'string' && it.trim()) return [{ value: clip(it.trim(), 120), label: clip(it.trim(), 160) }];
        if (!isObj(it)) return [];
        const value = str(it.value ?? it.id, 120);
        const itemLabel = str(it.label, 160) ?? value;
        if (!value || !itemLabel) return [];
        return [{ value, label: itemLabel, ...(str(it.description, 240) ? { description: str(it.description, 240) } : {}) }];
      });
      return items.length >= 2 ? { ...base, type: 'rank', id, label, items } : undefined;
    }

    case 'actions':
    case 'buttons': {
      const buttons: UiActionButton[] = [];
      const list = Array.isArray(raw.buttons) ? raw.buttons : Array.isArray(raw.items) ? raw.items : undefined;
      if (list) {
        for (const b of list.slice(0, 10)) {
          if (!isObj(b)) continue;
          const label = str(b.label ?? b.text, 100);
          if (!label) continue;
          const behavior: 'submit' | 'prefill' =
            b.behavior === 'prefill' || (b.behavior !== 'submit' && str(b.prompt) !== undefined) ? 'prefill' : 'submit';
          const style = b.style === 'primary' || b.style === 'ghost' ? b.style : undefined;
          buttons.push({
            label,
            behavior,
            ...(str(b.value ?? b.id, 120) ? { value: str(b.value ?? b.id, 120) } : {}),
            ...(str(b.prompt, UI_LIMITS.prefillMaxChars) ? { prompt: str(b.prompt, UI_LIMITS.prefillMaxChars) } : {}),
            ...(style ? { style } : {}),
          });
        }
      } else if (str(raw.submitLabel ?? raw.label, 100)) {
        buttons.push({ label: str(raw.submitLabel ?? raw.label, 100)!, behavior: 'submit', style: 'primary' });
      }
      if (!buttons.length) return undefined;
      const actionId = safeKey(raw.id, 80);
      return { ...base, type: 'actions', ...(actionId ? { id: actionId } : {}), buttons };
    }

    default:
      return undefined;
  }
}

/** Walks all nested components in a `UiSpec` (including inside `tabs`, `accordion`, `grid`). */
export function walkUiComponents(components: readonly UiComponent[], visit: (c: UiComponent) => void): void {
  for (const c of components) {
    visit(c);
    if (c.type === 'tabs') {
      for (const t of c.tabs) walkUiComponents(t.components, visit);
    } else if (c.type === 'accordion') {
      for (const it of c.items) walkUiComponents(it.components, visit);
    } else if (c.type === 'grid') {
      walkUiComponents(c.components, visit);
    }
  }
}

/** Whether a `UiSpec` contains interactive decision inputs that should pause the team and wait for the user. */
export function uiSpecAsks(spec: UiSpec): boolean {
  // Explicitly marked exploratory (e.g. live calculator / filters) never pauses the team.
  if (spec.intent === 'explore') return false;
  let hasInteractive = false;
  walkUiComponents(spec.components, (c) => {
    if (
      c.type === 'choice' ||
      c.type === 'input' ||
      c.type === 'select' ||
      c.type === 'toggle' ||
      c.type === 'slider' ||
      c.type === 'rank' ||
      (c.type === 'comparison' && c.selectable && c.id) ||
      (c.type === 'actions' && c.buttons.some((b) => b.behavior === 'submit'))
    ) {
      hasInteractive = true;
    }
  });
  return hasInteractive;
}

/** Parses and validates a raw `relay-ui` JSON string into a normalized `UiSpec`. */
export function parseUi(raw: string): { spec: UiSpec; asks: boolean; dropped: number } | undefined {
  if (utf8Bytes(raw) > UI_LIMITS.blockBytes) return undefined;
  const parsed = parseTolerantJson(raw);
  if (!isObj(parsed) || !Array.isArray(parsed.components)) return undefined;

  const ctx: ParseCtx = { count: 0, dropped: 0 };
  const components = parseComponents(parsed.components, 0, ctx);
  if (!components.length) return undefined;

  let state: Record<string, UiScalar> | undefined;
  if (isObj(parsed.state)) {
    const s: Record<string, UiScalar> = {};
    for (const [k, v] of Object.entries(parsed.state).slice(0, 40)) {
      if (BLOCKED_UI_KEYS.has(k)) continue;
      if (typeof v === 'string') s[k] = clip(v, 500);
      else if (typeof v === 'number' && Number.isFinite(v)) s[k] = v;
      else if (typeof v === 'boolean') s[k] = v;
    }
    if (Object.keys(s).length) state = s;
  }

  let computed: Record<string, string> | undefined;
  if (isObj(parsed.computed)) {
    const comp: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.computed).slice(0, 30)) {
      if (BLOCKED_UI_KEYS.has(k)) continue;
      const expr = str(v, UI_LIMITS.maxExprChars);
      if (expr && isValidUiExpr(expr)) comp[k] = expr;
    }
    if (Object.keys(comp).length) computed = comp;
  }

  const intent = parsed.intent === 'explore' || parsed.intent === 'decide' ? parsed.intent : undefined;
  const spec: UiSpec = {
    version: 1,
    ...(str(parsed.title, 200) ? { title: str(parsed.title, 200) } : {}),
    ...(str(parsed.subtitle, 300) ? { subtitle: str(parsed.subtitle, 300) } : {}),
    ...(intent ? { intent } : {}),
    ...(state ? { state } : {}),
    ...(computed ? { computed } : {}),
    components,
    ...(str(parsed.submit, 80) ? { submit: str(parsed.submit, 80) } : {}),
  };

  return { spec, asks: uiSpecAsks(spec), dropped: ctx.dropped };
}

/**
 * Splits fenced ```` ```relay-ui ```` blocks out of a reply's text.
 * Up to `UI_LIMITS.maxBlocksPerReply` valid blocks (and at most 1 decision block) are extracted;
 * malformed or excess blocks remain untouched as text.
 */
export function splitUi(
  text: string,
  budget: { maxBlocks?: number; maxDecisions?: number } = {},
): {
  text: string;
  blocks: { spec: UiSpec; asks: boolean; dropped: number }[];
} {
  if (!/relay-ui/i.test(text)) return { text, blocks: [] };
  const maxBlocks = budget.maxBlocks ?? UI_LIMITS.maxBlocksPerReply;
  const maxDecisions = budget.maxDecisions ?? UI_LIMITS.maxDecisionBlocksPerReply;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  const blocks: { spec: UiSpec; asks: boolean; dropped: number }[] = [];
  let decisionCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = fenceOpen(lines[i]!);
    if (m) {
      const mark = m[1]!;
      const lang = (m[2] ?? '').toLowerCase();
      // Find matching closing fence.
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const cm = fenceOpen(lines[j]!);
        if (cm && cm[1]![0] === mark[0] && cm[1]!.length >= mark.length && !cm[2] && !cm[3]?.trim()) {
          close = j;
          break;
        }
      }
      if (lang === 'relay-ui' && close > i && blocks.length < maxBlocks) {
        const body = lines.slice(i + 1, close).join('\n');
        const parsed = parseUi(body);
        if (parsed && (!parsed.asks || decisionCount < maxDecisions)) {
          if (parsed.asks) decisionCount++;
          blocks.push(parsed);
          i = close;
          continue;
        }
      }
      // Keep non-relay-ui or unparseable fences verbatim.
      const end = close >= 0 ? close : lines.length - 1;
      for (let k = i; k <= end; k++) kept.push(lines[k]!);
      i = end;
      continue;
    }
    kept.push(lines[i]!);
  }

  return {
    text: kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    blocks,
  };
}

/** Extracts title/id/summary (from info string, HTML `<title>`, or leading comment) and splits fenced ```` ```relay-html ```` blocks. */
export function splitHtmlWidgets(
  text: string,
  budget: { maxWidgets?: number } = {},
): {
  text: string;
  widgets: { artifactId?: string; title?: string; html: string; summary?: string }[];
} {
  if (!/relay-html/i.test(text)) return { text, widgets: [] };
  const maxWidgets = budget.maxWidgets ?? UI_LIMITS.maxWidgetsPerReply;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  const widgets: { artifactId?: string; title?: string; html: string; summary?: string }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = fenceOpen(lines[i]!);
    if (m) {
      const mark = m[1]!;
      const lang = (m[2] ?? '').toLowerCase();
      const info = m[3] ?? '';
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const cm = fenceOpen(lines[j]!);
        if (cm && cm[1]![0] === mark[0] && cm[1]!.length >= mark.length && !cm[2] && !cm[3]?.trim()) {
          close = j;
          break;
        }
      }
      if (lang === 'relay-html' && close > i && widgets.length < maxWidgets) {
        const html = lines
          .slice(i + 1, close)
          .join('\n')
          .trim();
        if (html && utf8Bytes(html) <= UI_LIMITS.htmlInlineBytes) {
          const artifactId = (fenceAttr(info, 'id', 80) ?? commentField(html, 'id', 80))?.trim();
          const title = (fenceAttr(info, 'title', 140) ?? htmlTitle(html) ?? commentField(html, 'title', 140))?.trim();
          const summary = (fenceAttr(info, 'summary', 300) ?? commentField(html, 'summary', 300))?.trim();
          widgets.push({
            ...(artifactId ? { artifactId } : {}),
            ...(title ? { title } : {}),
            html,
            ...(summary ? { summary } : {}),
          });
          i = close;
          continue;
        }
      }
      const end = close >= 0 ? close : lines.length - 1;
      for (let k = i; k <= end; k++) kept.push(lines[k]!);
      i = end;
      continue;
    }
    kept.push(lines[i]!);
  }

  return {
    text: kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    widgets,
  };
}

/** Progressive preview extracted while a `relay-ui` or `relay-html` block is still streaming. */
export interface StreamingUiPreview {
  kind: 'ui' | 'html';
  title?: string;
  subtitle?: string;
  /** Already-closed top-level components parsed incrementally while the block streams. */
  components?: UiComponent[];
  /** Number of lines streamed so far (for `relay-html` live progress). */
  lineCount?: number;
  /** UTF-8 bytes streamed so far (for `relay-html` live progress). */
  byteCount?: number;
  /** Bounded partial source streamed so far (for `relay-html` live code peek). */
  code?: string;
}

/**
 * Strips any closed or in-progress ```` ```relay-ui ```` / ```` ```relay-html ```` block while a
 * reply streams so users never see raw JSON or HTML code flashing, returning progressive previews
 * for any active/completed blocks in the text.
 */
export function withoutGenerativeUiStreaming(text: string): { text: string; previews: StreamingUiPreview[] } {
  if (!text.includes('```') && !text.includes('~~~')) return { text, previews: [] };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  const previews: StreamingUiPreview[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = fenceOpen(lines[i]!);
    if (!m) {
      kept.push(lines[i]!);
      continue;
    }
    const mark = m[1]!;
    const lang = (m[2] ?? '').toLowerCase();
    const info = m[3] ?? '';
    // Hide partial opening fence still typing `relay-ui` or `relay-html` at the very last line.
    if (i === lines.length - 1 && lang && ('relay-ui'.startsWith(lang) || 'relay-html'.startsWith(lang))) {
      previews.push({ kind: lang.startsWith('relay-h') ? 'html' : 'ui' });
      break;
    }
    if (lang !== 'relay-ui' && lang !== 'relay-html') {
      // Skip to end of regular code fence.
      let close = lines.length - 1;
      for (let j = i + 1; j < lines.length; j++) {
        const cm = fenceOpen(lines[j]!);
        if (cm && cm[1]![0] === mark[0] && cm[1]!.length >= mark.length && !cm[2] && !cm[3]?.trim()) {
          close = j;
          break;
        }
      }
      for (let k = i; k <= close; k++) kept.push(lines[k]!);
      i = close;
      continue;
    }
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const cm = fenceOpen(lines[j]!);
      if (cm && cm[1]![0] === mark[0] && cm[1]!.length >= mark.length && !cm[2] && !cm[3]?.trim()) {
        close = j;
        break;
      }
    }
    const body = (close > i ? lines.slice(i + 1, close) : lines.slice(i + 1)).join('\n');
    if (lang === 'relay-html') {
      const title = (fenceAttr(info, 'title', 140) ?? htmlTitle(body) ?? commentField(body, 'title', 140))?.trim();
      const summary = (fenceAttr(info, 'summary', 300) ?? commentField(body, 'summary', 300))?.trim();
      const trimmed = body.trim();
      const lineCount = trimmed ? trimmed.split('\n').length : 0;
      const byteCount = trimmed ? utf8Bytes(trimmed) : 0;
      const code = trimmed.length > 24_000 ? trimmed.slice(-24_000) : trimmed;
      previews.push({
        kind: 'html',
        ...(title ? { title } : {}),
        ...(summary ? { subtitle: summary } : {}),
        ...(lineCount ? { lineCount, byteCount, code } : {}),
      });
    } else {
      previews.push(parseUiIncremental(body));
    }
    if (close < 0) break;
    i = close;
  }

  return { text: kept.join('\n').trimEnd(), previews };
}

/** Incrementally extracts title, subtitle, and already-completed top-level components from partial JSON. */
export function parseUiIncremental(partial: string): StreamingUiPreview {
  const full = parseUi(partial);
  if (full) {
    return {
      kind: 'ui',
      ...(full.spec.title ? { title: full.spec.title } : {}),
      ...(full.spec.subtitle ? { subtitle: full.spec.subtitle } : {}),
      components: full.spec.components,
    };
  }
  const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(partial)?.[1];
  const subtitle = /"subtitle"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(partial)?.[1];
  const components: UiComponent[] = [];
  const compMatch = /"components"\s*:\s*\[/.exec(partial);
  if (compMatch) {
    const start = compMatch.index + compMatch[0].length;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let objStart = -1;
    const ctx: ParseCtx = { count: 0, dropped: 0 };
    for (let i = start; i < partial.length; i++) {
      const c = partial[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') {
        inStr = true;
        continue;
      }
      if (c === '{') {
        if (depth === 0) objStart = i;
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0 && objStart >= 0) {
          const parsed = parseTolerantJson(partial.slice(objStart, i + 1));
          const comp = parseComponent(parsed, 0, ctx);
          if (comp) components.push(comp);
          objStart = -1;
        }
      } else if (c === ']' && depth === 0) {
        break;
      }
    }
  }
  const unescape = (s: string | undefined) => {
    if (!s) return undefined;
    try {
      return JSON.parse(`"${s}"`) as string;
    } catch {
      return s;
    }
  };
  return {
    kind: 'ui',
    ...(title ? { title: unescape(title) } : {}),
    ...(subtitle ? { subtitle: unescape(subtitle) } : {}),
    ...(components.length ? { components } : {}),
  };
}

export function walkVisibleUiComponents(
  components: readonly UiComponent[],
  env: ReadonlyMap<string, string | number | boolean>,
  visit: (c: UiComponent) => void,
): void {
  for (const c of components) {
    if (!isUiVisible(c.visibleWhen, env)) continue;
    visit(c);
    if (c.type === 'tabs') {
      for (const t of c.tabs) walkVisibleUiComponents(t.components, env, visit);
    } else if (c.type === 'accordion') {
      for (const it of c.items) walkVisibleUiComponents(it.components, env, visit);
    } else if (c.type === 'grid') {
      walkVisibleUiComponents(c.components, env, visit);
    }
  }
}

/** Validates user-submitted answers against a `UiSpec` on the server. Returns sanitized values or an error reason. */
export function validateUiAnswer(
  spec: UiSpec,
  rawValues: unknown,
): { ok: true; values: Record<string, UiAnswerValue> } | { ok: false; error: string } {
  if (!isObj(rawValues)) return { ok: false, error: 'values must be an object' };
  const envState: Record<string, UiScalar | string[] | undefined> = { ...(spec.state ?? {}) };
  for (const [k, v] of Object.entries(rawValues)) {
    if (BLOCKED_UI_KEYS.has(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') envState[k] = v;
  }
  const env = resolveUiEnv(envState, spec.computed);

  const clean: Record<string, UiAnswerValue> = {};
  const fields: UiComponent[] = [];
  walkVisibleUiComponents(spec.components, env, (c) => {
    if (
      c.type === 'choice' ||
      c.type === 'input' ||
      c.type === 'select' ||
      c.type === 'toggle' ||
      c.type === 'slider' ||
      c.type === 'rank' ||
      (c.type === 'comparison' && c.selectable && c.id) ||
      (c.type === 'actions' && c.buttons.some((b) => b.behavior === 'submit'))
    ) {
      fields.push(c);
    }
  });

  for (const field of fields) {
    if (field.type === 'actions') {
      const key = field.id ?? '__action';
      if (BLOCKED_UI_KEYS.has(key)) continue;
      const v = Object.hasOwn(rawValues, key) ? rawValues[key] : undefined;
      if (typeof v === 'string' && v.trim()) {
        const match = field.buttons.find((b) => b.behavior === 'submit' && (b.value ?? b.label) === v);
        if (!match) return { ok: false, error: `unknown action: ${v}` };
        clean[key] = v;
      }
      continue;
    }

    const id = 'id' in field ? field.id : undefined;
    if (!id || BLOCKED_UI_KEYS.has(id)) continue;
    const v = Object.hasOwn(rawValues, id) ? rawValues[id] : undefined;

    if (field.type === 'comparison') {
      if (v === undefined || (typeof v === 'string' && !v.trim())) {
        if (field.required) return { ok: false, error: `missing required field: ${id}` };
        continue;
      }
      if (typeof v !== 'string' || !field.options.some((o) => o.value === v)) return { ok: false, error: `invalid option for ${id}` };
      clean[id] = v;
      continue;
    }

    if (field.type === 'choice') {
      const allowed = new Set(field.options.map((o) => o.value));
      if (field.multiple) {
        if (v === undefined) {
          if (field.required) return { ok: false, error: `missing required field: ${id}` };
          continue;
        }
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { ok: false, error: `invalid selection for ${id}` };
        const picked = v
          .map((x) => x.trim())
          .filter(Boolean)
          .slice(0, UI_LIMITS.maxOptions);
        if (!field.allowOther && picked.some((x) => !allowed.has(x))) return { ok: false, error: `invalid option for ${id}` };
        if (field.required && !picked.length) return { ok: false, error: `missing required field: ${id}` };
        clean[id] = picked.map((x) => clip(x, UI_LIMITS.maxAnswerChars));
      } else {
        if (v === undefined || (typeof v === 'string' && !v.trim())) {
          if (field.required) return { ok: false, error: `missing required field: ${id}` };
          continue;
        }
        if (typeof v !== 'string') return { ok: false, error: `invalid option for ${id}` };
        const trimmed = v.trim();
        if (!field.allowOther && !allowed.has(trimmed)) return { ok: false, error: `invalid option for ${id}` };
        clean[id] = clip(trimmed, UI_LIMITS.maxAnswerChars);
      }
      continue;
    }

    if (field.type === 'select') {
      if (v === undefined || (typeof v === 'string' && !v.trim())) {
        if (field.required) return { ok: false, error: `missing required field: ${id}` };
        continue;
      }
      if (typeof v !== 'string' || !field.options.some((o) => o.value === v)) return { ok: false, error: `invalid option for ${id}` };
      clean[id] = v;
      continue;
    }

    if (field.type === 'input') {
      if (v === undefined || (typeof v === 'string' && !v.trim())) {
        if (field.required) return { ok: false, error: `missing required field: ${id}` };
        continue;
      }
      if (field.kind === 'number') {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n)) return { ok: false, error: `invalid number for ${id}` };
        if (field.min !== undefined && n < field.min) return { ok: false, error: `${id} below min` };
        if (field.max !== undefined && n > field.max) return { ok: false, error: `${id} above max` };
        clean[id] = n;
      } else {
        if (typeof v !== 'string') return { ok: false, error: `invalid text for ${id}` };
        clean[id] = clip(v.trim(), UI_LIMITS.maxAnswerChars);
      }
      continue;
    }

    if (field.type === 'toggle') {
      if (v === undefined) continue;
      if (typeof v !== 'boolean') return { ok: false, error: `invalid boolean for ${id}` };
      clean[id] = v;
      continue;
    }

    if (field.type === 'slider') {
      if (v === undefined) continue;
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n) || n < field.min || n > field.max) return { ok: false, error: `slider ${id} out of range` };
      clean[id] = n;
      continue;
    }

    if (field.type === 'rank') {
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.length !== field.items.length) return { ok: false, error: `invalid rank for ${id}` };
      const allowed = new Set(field.items.map((it) => it.value));
      const seen = new Set<string>();
      for (const x of v) {
        if (typeof x !== 'string' || !allowed.has(x) || seen.has(x)) return { ok: false, error: `invalid rank item for ${id}` };
        seen.add(x);
      }
      clean[id] = [...v];
    }
  }

  if (!Object.keys(clean).length) return { ok: false, error: 'no answer values provided' };
  return { ok: true, values: clean };
}

/** Human-readable summary of a submitted `UiAnswer` in the user's language. */
export function uiAnswerSummary(spec: UiSpec, values: Readonly<Record<string, UiAnswerValue>>, words: UiAnswerWords): string {
  const parts: string[] = [];
  const env = resolveUiEnv({ ...(spec.state ?? {}), ...values }, spec.computed);
  walkVisibleUiComponents(spec.components, env, (c) => {
    if (c.type === 'actions') {
      const key = c.id ?? '__action';
      const v = Object.hasOwn(values, key) ? values[key] : undefined;
      if (typeof v === 'string') {
        const btn = c.buttons.find((b) => (b.value ?? b.label) === v);
        parts.push(btn?.label ?? v);
      }
      return;
    }
    if (!('id' in c) || !c.id) return;
    const v = Object.hasOwn(values, c.id) ? values[c.id] : undefined;
    if (v === undefined) return;
    if (c.type === 'comparison') {
      const opt = c.options.find((o) => o.value === v);
      parts.push(`${c.label ?? spec.title ?? c.id}: ${opt?.title ?? String(v)}`);
    } else if (c.type === 'choice') {
      const labelOf = (val: string) => c.options.find((o) => o.value === val)?.label ?? val;
      const shown = Array.isArray(v) ? v.map(labelOf).join(', ') : labelOf(String(v));
      parts.push(`${c.label}: ${shown}`);
    } else if (c.type === 'select') {
      const opt = c.options.find((o) => o.value === v);
      parts.push(`${c.label}: ${opt?.label ?? String(v)}`);
    } else if (c.type === 'toggle') {
      parts.push(`${c.label}: ${v ? words.yes : words.no}`);
    } else if (c.type === 'slider') {
      parts.push(`${c.label}: ${v}${c.unit ? ` ${c.unit}` : ''}`);
    } else if (c.type === 'rank' && Array.isArray(v)) {
      const labelOf = (val: string) => c.items.find((it) => it.value === val)?.label ?? val;
      parts.push(`${c.label}: ${v.map((x, i) => `${i + 1}. ${labelOf(x)}`).join(' → ')}`);
    } else if (c.type === 'input') {
      parts.push(`${c.label}: ${String(v)}`);
    }
  });
  return parts.join(words.separator);
}

/** Extracts plain readable text from a `UiSpec` (for search indexing, copy, and plain-text toggle). */
export function uiPlainText(spec: UiSpec, answer?: UiAnswer): string {
  const lines: string[] = [];
  if (spec.title) lines.push(spec.title);
  if (spec.subtitle) lines.push(spec.subtitle);
  walkUiComponents(spec.components, (c) => {
    switch (c.type) {
      case 'metrics':
        for (const it of c.items) lines.push(`${it.label}: ${it.value}${it.unit ? ` ${it.unit}` : ''}${it.delta ? ` (${it.delta})` : ''}`);
        break;
      case 'table':
        lines.push(c.columns.map((col) => col.label).join(' | '));
        for (const r of c.rows.slice(0, 30)) lines.push(c.columns.map((col) => String(r[col.key] ?? '')).join(' | '));
        break;
      case 'comparison':
        for (const o of c.options) lines.push(`- ${o.title}${o.cells.length ? `: ${o.cells.join(' · ')}` : ''}`);
        break;
      case 'timeline':
        for (const it of c.items) lines.push(`- [${it.status}] ${it.title}${it.detail ? `: ${it.detail}` : ''}`);
        break;
      case 'callout':
        lines.push(`${c.title ? `${c.title}: ` : ''}${c.text}`);
        break;
      case 'markdown':
        lines.push(c.text);
        break;
      case 'kv':
        for (const it of c.items) lines.push(`${it.key}: ${it.value}`);
        break;
      case 'choice':
        lines.push(`${c.label}: ${c.options.map((o) => o.label).join(', ')}`);
        break;
      case 'select':
        lines.push(`${c.label}: ${c.options.map((o) => o.label).join(', ')}`);
        break;
      case 'input':
      case 'toggle':
      case 'slider':
        lines.push(c.label);
        break;
      case 'rank':
        lines.push(`${c.label}: ${c.items.map((it) => it.label).join(', ')}`);
        break;
      case 'chart':
        if (c.title) lines.push(c.title);
        if (c.series?.length) lines.push(c.series.map((s) => s.name).join(', '));
        break;
      case 'actions':
        lines.push(c.buttons.map((b) => b.label).join(' / '));
        break;
      case 'tabs':
      case 'accordion':
      case 'grid':
        break;
    }
  });
  if (answer?.summary) lines.push(answer.summary);
  return lines.filter(Boolean).join('\n');
}

const escapeXmlAttr = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');

const neutralizePromptTags = (s: string): string => s.replace(/<\/(ui_block|html_widget|message|chat)\b/gi, '&lt;/$1');

/** Compact block forwarded to teammates in `<chat>` history. */
export function uiForwardBlock(part: UiPart): string {
  const summary = neutralizePromptTags(uiPlainText(part.spec, part.answer).slice(0, 2000));
  const status = part.answer ? 'answered' : part.asks ? 'waiting' : 'display';
  return `<ui_block id="${escapeXmlAttr(part.id)}" status="${status}">\n${summary}\n</ui_block>`;
}

/** Compact tag forwarded to teammates for a sandboxed HTML canvas (never dumping raw HTML). */
export function htmlWidgetForwardTag(part: HtmlWidgetPart): string {
  const bytes = part.html ? utf8Bytes(part.html) : 0;
  const artifact = part.artifactId ? ` artifact="${escapeXmlAttr(part.artifactId)}"` : '';
  const title = part.title ? ` title="${escapeXmlAttr(part.title)}"` : '';
  const file = part.file ? ` file="${escapeXmlAttr(part.file)}"` : '';
  const summary = part.summary ? `\n${neutralizePromptTags(part.summary)}\n` : '';
  return summary
    ? `<html_widget id="${escapeXmlAttr(part.id)}"${artifact}${title}${file} bytes="${bytes}">${summary}</html_widget>`
    : `<html_widget id="${escapeXmlAttr(part.id)}"${artifact}${title}${file} bytes="${bytes}"/>`;
}

/** All `ui` parts of a message. */
export function uiPartsOfMessage(m: Pick<ChatMessage, 'parts'>): UiPart[] {
  return m.parts.filter((p): p is UiPart => p.type === 'ui');
}

/** The waiting interactive `ui` part of a message, if any. */
export function waitingUiPart(m: Pick<ChatMessage, 'parts'>): UiPart | undefined {
  return m.parts.find((p): p is UiPart => p.type === 'ui' && p.asks && !p.answer);
}

/**
 * Self-contained, CSP-safe DOM region screenshot capturer injected into both sandboxed HTML
 * interactive canvases (`src/web/widget.ts`) and App Preview iframes (`src/server/appPreviews.ts`).
 *
 * Defines `captureRegion(l, t, w, h, done)`:
 * - Crops around `(l, t, w, h)` with surrounding context and overlays the selection highlight.
 * - Tries high-fidelity SVG `<foreignObject>` rasterization first, then falls back synchronously to
 *   a 2D canvas DOM painter (never taints in WebKit/Safari).
 * - Calls `done(undefined)` synchronously when 2D canvas is unavailable (e.g. Node unit tests).
 * - Never makes network requests and caps the PNG data URL size.
 */
export const IFRAME_REGION_CAPTURE_JS =
  'const captureRegion=(l,t,w,h,done)=>{' +
  'try{' +
  'if(typeof document==="undefined"||typeof document.createElement!=="function"){done(undefined);return}' +
  'const cv=document.createElement("canvas");' +
  'const ctx=cv&&typeof cv.getContext==="function"?cv.getContext("2d"):null;' +
  'if(!ctx){done(undefined);return}' +
  'const vw=Math.max(1,typeof innerWidth==="number"?innerWidth:1),vh=Math.max(1,typeof innerHeight==="number"?innerHeight:1);' +
  'const rx=Math.max(0,Math.min(vw,l)),ry=Math.max(0,Math.min(vh,t));' +
  'const rw=Math.max(2,Math.min(vw-rx,w)),rh=Math.max(2,Math.min(vh-ry,h));' +
  'const pad=Math.max(28,Math.min(64,Math.round(Math.max(rw,rh)*0.28)));' +
  'let cx=Math.max(0,Math.floor(rx-pad)),cy=Math.max(0,Math.floor(ry-pad));' +
  'let cx2=Math.min(vw,Math.ceil(rx+rw+pad)),cy2=Math.min(vh,Math.ceil(ry+rh+pad));' +
  'const minW=Math.min(vw,320),minH=Math.min(vh,160);' +
  'if(cx2-cx<minW){const mid=(cx+cx2)/2;cx=Math.max(0,Math.floor(mid-minW/2));cx2=Math.min(vw,cx+minW);cx=Math.max(0,cx2-minW)}' +
  'if(cy2-cy<minH){const mid=(cy+cy2)/2;cy=Math.max(0,Math.floor(mid-minH/2));cy2=Math.min(vh,cy+minH);cy=Math.max(0,cy2-minH)}' +
  'const cw=Math.max(2,cx2-cx),ch=Math.max(2,cy2-cy);' +
  'const dpr=Math.min(2,typeof devicePixelRatio==="number"&&devicePixelRatio>0?devicePixelRatio:1);' +
  'const scale=Math.min(dpr,960/cw,640/ch);' +
  'const outW=Math.max(2,Math.round(cw*scale)),outH=Math.max(2,Math.round(ch*scale));' +
  'cv.width=outW;cv.height=outH;' +
  'const rr=(g,x,y,rw2,rh2,rad)=>{const r2=Math.min(rad,rw2/2,rh2/2);g.beginPath();g.moveTo(x+r2,y);g.arcTo(x+rw2,y,x+rw2,y+rh2,r2);g.arcTo(x+rw2,y+rh2,x,y+rh2,r2);g.arcTo(x,y+rh2,x,y,r2);g.arcTo(x,y,x+rw2,y,r2);g.closePath()};' +
  'const drawBox=g=>{const bx=(rx-cx)*scale,by=(ry-cy)*scale,bw=Math.max(2,rw*scale),bh=Math.max(2,rh*scale),rad=Math.max(2,4*scale);g.save();rr(g,bx,by,bw,bh,rad);g.fillStyle="rgba(37,99,235,0.14)";g.fill();g.lineWidth=Math.max(2,Math.round(2*scale));g.strokeStyle="#2563eb";g.stroke();g.restore()};' +
  'const exportPng=c=>{try{const u=c.toDataURL("image/png");return typeof u==="string"&&u.indexOf("data:image/png;base64,")===0&&u.length<=2000000?u:undefined}catch{return undefined}};' +
  'const pickBg=()=>{try{const b=document.body?getComputedStyle(document.body).backgroundColor:"";if(b&&b!=="rgba(0, 0, 0, 0)"&&b!=="transparent")return b;const h2=document.documentElement?getComputedStyle(document.documentElement).backgroundColor:"";if(h2&&h2!=="rgba(0, 0, 0, 0)"&&h2!=="transparent")return h2}catch{}return "#ffffff"};' +
  'const bg=pickBg();' +
  'const paintFallback=()=>{try{const f=document.createElement("canvas");f.width=outW;f.height=outH;const g=f.getContext("2d");if(!g)return undefined;g.fillStyle=bg;g.fillRect(0,0,outW,outH);const safeImg=el=>{try{if(!el.complete||!(el.naturalWidth>0))return false;const s=String(el.currentSrc||el.getAttribute("src")||"");if(!s||s.indexOf("data:")===0||s.indexOf("blob:")===0)return true;if(el.crossOrigin)return true;return new URL(s,location.href).origin===location.origin}catch{return false}};if(document.body&&typeof getComputedStyle==="function"){const nodes=document.body.querySelectorAll("*");const lim=Math.min(nodes.length,1200);for(let i=0;i<lim;i++){const el=nodes[i];if(!el||el.id==="__relay_annot_box"||el.id==="__relay_annot_drag")continue;const tn=String(el.tagName||"").toLowerCase();if(tn==="script"||tn==="style"||tn==="noscript")continue;const r=el.getBoundingClientRect();if(r.width<=0||r.height<=0||r.right<cx||r.left>cx2||r.bottom<cy||r.top>cy2)continue;const cs=getComputedStyle(el);if(cs.display==="none"||cs.visibility==="hidden"||parseFloat(cs.opacity)===0)continue;const ex=(r.left-cx)*scale,ey=(r.top-cy)*scale,ew=r.width*scale,eh=r.height*scale;const rad=Math.max(0,(parseFloat(cs.borderTopLeftRadius)||0)*scale);if(cs.backgroundColor&&cs.backgroundColor!=="rgba(0, 0, 0, 0)"&&cs.backgroundColor!=="transparent"){rr(g,ex,ey,ew,eh,rad);g.fillStyle=cs.backgroundColor;g.fill()}const bw=parseFloat(cs.borderTopWidth)||0;if(bw>0&&cs.borderTopColor&&cs.borderTopColor!=="transparent"&&cs.borderTopStyle!=="none"){rr(g,ex,ey,ew,eh,rad);g.lineWidth=Math.max(1,bw*scale);g.strokeStyle=cs.borderTopColor;g.stroke()}if(ew>0&&eh>0&&(tn==="canvas"||(tn==="img"&&safeImg(el)))){try{g.drawImage(el,ex,ey,ew,eh)}catch{}}if(typeof document.createRange==="function"){for(const ch2 of el.childNodes){if(ch2.nodeType!==3)continue;const txt=String(ch2.nodeValue||"").replace(/\\s+/g," ").trim();if(!txt)continue;try{const rg=document.createRange();rg.selectNodeContents(ch2);const tr=rg.getBoundingClientRect();if(tr.width<=0||tr.height<=0||tr.right<cx||tr.left>cx2||tr.bottom<cy||tr.top>cy2)continue;const fs=Math.max(8,(parseFloat(cs.fontSize)||14)*scale);g.fillStyle=cs.color||"#18181b";g.font=(cs.fontWeight||"400")+" "+fs+"px "+(cs.fontFamily||"sans-serif");g.textBaseline="top";g.fillText(txt,(tr.left-cx)*scale,(tr.top-cy)*scale,Math.max(12,(r.right-tr.left)*scale))}catch{}}}}}drawBox(g);return exportPng(f)}catch{return undefined}};' +
  'if(typeof XMLSerializer==="undefined"||typeof Image==="undefined"||!document.documentElement){done(paintFallback());return}' +
  'let settled=false;const finish=u=>{if(settled)return;settled=true;clearTimeout(tmr);done(u)};' +
  'const tmr=setTimeout(()=>finish(paintFallback()),450);' +
  'try{' +
  'const clone=document.documentElement.cloneNode(true);' +
  'for(const sel of ["#__relay_annot_box","#__relay_annot_drag","script","noscript","iframe","frame","object","embed","link[rel=stylesheet]"]){for(const n of clone.querySelectorAll(sel))n.remove()}' +
  'const origInputs=document.querySelectorAll("input,textarea,select"),cloneInputs=clone.querySelectorAll("input,textarea,select");' +
  'for(let i=0;i<origInputs.length&&i<cloneInputs.length;i++){const o=origInputs[i],c2=cloneInputs[i];if(o.tagName==="TEXTAREA")c2.textContent=o.value;else if(o.tagName==="INPUT"){if(o.type==="checkbox"||o.type==="radio"){if(o.checked)c2.setAttribute("checked","");else c2.removeAttribute("checked")}else if(o.type!=="password")c2.setAttribute("value",o.value)}else if(o.tagName==="SELECT"){const opts=c2.querySelectorAll("option");for(let j=0;j<opts.length;j++){if(j===o.selectedIndex)opts[j].setAttribute("selected","");else opts[j].removeAttribute("selected")}}}' +
  'const origCvs=document.querySelectorAll("canvas"),cloneCvs=clone.querySelectorAll("canvas");' +
  'for(let i=0;i<origCvs.length&&i<cloneCvs.length;i++){try{const du=origCvs[i].toDataURL("image/png");if(du&&du.indexOf("data:image/png;base64,")===0){const im=document.createElement("img");im.setAttribute("src",du);const cr=origCvs[i].getBoundingClientRect();im.setAttribute("style","width:"+cr.width+"px;height:"+cr.height+"px;display:block");cloneCvs[i].replaceWith(im)}}catch{}}' +
  'for(const stEl of clone.querySelectorAll("style")){if(stEl.textContent&&stEl.textContent.indexOf(":root")>=0)stEl.textContent=stEl.textContent.replace(/:root/g,"html,:root")}' +
  'let css="";try{for(const sh of document.styleSheets){if(!sh||!sh.href)continue;try{for(const rule of sh.cssRules){if(css.length>200000)break;css+=rule.cssText.replace(/:root/g,"html,:root")+"\\n"}}catch{}}}catch{}' +
  'if(css){const st=document.createElement("style");st.textContent=css;(clone.querySelector("head")||clone).appendChild(st)}' +
  'const sx=typeof scrollX==="number"?scrollX:0,sy=typeof scrollY==="number"?scrollY:0;' +
  'clone.setAttribute("xmlns","http://www.w3.org/1999/xhtml");' +
  'clone.style.width=vw+"px";clone.style.height=vh+"px";clone.style.overflow="hidden";clone.style.background=bg;' +
  'const cb=clone.querySelector("body");if(cb&&(sx||sy)){cb.style.transform="translate("+(-sx)+"px,"+(-sy)+"px)";cb.style.transformOrigin="0 0"}' +
  'const xhtml=new XMLSerializer().serializeToString(clone).replace(/^<\\?xml[^>]*\\?>/,"");' +
  'const svg="<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\""+vw+"\\" height=\\""+vh+"\\"><foreignObject width=\\"100%\\" height=\\"100%\\" x=\\"0\\" y=\\"0\\">"+xhtml+"</foreignObject></svg>";' +
  'const img=new Image();' +
  'img.onload=()=>{try{ctx.fillStyle=bg;ctx.fillRect(0,0,outW,outH);ctx.drawImage(img,cx,cy,cw,ch,0,0,outW,outH);drawBox(ctx);finish(exportPng(cv)||paintFallback())}catch{finish(paintFallback())}};' +
  'img.onerror=()=>finish(paintFallback());' +
  'img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);' +
  '}catch{finish(paintFallback())}' +
  '}catch{done(undefined)}};';

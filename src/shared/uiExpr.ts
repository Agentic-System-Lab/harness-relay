import { UI_LIMITS, type UiChartSeries, type UiChartSeriesExpr, type UiScalar } from './types';

/*
 * Safe, pure, non-eval declarative expression engine for `relay-ui` reactive state (`state`,
 * `computed`, `visibleWhen`, `seriesExpr`, and `{{expr}}` template interpolation).
 *
 * Security guarantees:
 * - Zero `eval`, zero `new Function`, zero property/prototype lookup (`__proto__`, `constructor` etc.).
 * - Pure recursive-descent parser with strict character, AST node, and evaluation step bounds.
 * - Whitelisted pure scalar functions only; no regex, no loops, no side effects.
 * - Topological sort for `computed` rejects cycles deterministically.
 */

export type ExprValue = number | boolean | string;

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: string }
  | { kind: 'punc'; value: string };

type AstNode =
  | { kind: 'lit'; value: ExprValue }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '!' | '-'; arg: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'ternary'; cond: AstNode; then: AstNode; otherwise: AstNode }
  | { kind: 'call'; name: string; args: AstNode[] };

const TWO_CHAR_OPS = new Set(['==', '!=', '<=', '>=', '&&', '||']);
const ONE_CHAR_OPS = new Set(['+', '-', '*', '/', '%', '<', '>', '!']);
const PUNC = new Set(['(', ')', ',', '?', ':']);
const BLOCKED_NAMES = new Set(['__proto__', 'prototype', 'constructor', 'window', 'globalThis', 'process', 'eval', 'Function']);

function tokenize(src: string): Token[] | undefined {
  if (src.length > UI_LIMITS.maxExprChars) return undefined;
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let s = '';
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < src.length) {
          i++;
          const esc = src[i]!;
          s += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
        } else {
          s += src[i]!;
        }
        i++;
      }
      if (i >= src.length) return undefined;
      i++;
      tokens.push({ kind: 'str', value: s });
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && i + 1 < src.length && /\d/.test(src[i + 1]!))) {
      let raw = '';
      let dot = false;
      while (i < src.length && (/\d/.test(src[i]!) || (src[i] === '.' && !dot))) {
        if (src[i] === '.') dot = true;
        raw += src[i]!;
        i++;
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) return undefined;
      tokens.push({ kind: 'num', value: num });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let id = '';
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i]!)) {
        id += src[i]!;
        i++;
      }
      if (BLOCKED_NAMES.has(id)) return undefined;
      tokens.push({ kind: 'id', value: id });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.has(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    if (PUNC.has(ch)) {
      tokens.push({ kind: 'punc', value: ch });
      i++;
      continue;
    }
    // Reject dot property access or any unknown syntax.
    return undefined;
  }
  return tokens;
}

class Parser {
  private pos = 0;
  private nodes = 0;
  constructor(private readonly tokens: Token[]) {}

  private node<T extends AstNode>(n: T): T {
    this.nodes++;
    if (this.nodes > UI_LIMITS.maxExprNodes) throw new Error('expr-limit');
    return n;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private matchOp(ops: readonly string[]): string | undefined {
    const t = this.peek();
    if (t?.kind === 'op' && ops.includes(t.value)) {
      this.pos++;
      return t.value;
    }
    return undefined;
  }

  private matchPunc(p: string): boolean {
    const t = this.peek();
    if (t?.kind === 'punc' && t.value === p) {
      this.pos++;
      return true;
    }
    return false;
  }

  parse(): AstNode {
    const expr = this.parseTernary();
    if (this.pos !== this.tokens.length) throw new Error('trailing-token');
    return expr;
  }

  private parseTernary(): AstNode {
    const cond = this.parseOr();
    if (!this.matchPunc('?')) return cond;
    const then = this.parseTernary();
    if (!this.matchPunc(':')) throw new Error('expected-colon');
    const otherwise = this.parseTernary();
    return this.node({ kind: 'ternary', cond, then, otherwise });
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    let op: string | undefined;
    while ((op = this.matchOp(['||']))) left = this.node({ kind: 'binary', op, left, right: this.parseAnd() });
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseEq();
    let op: string | undefined;
    while ((op = this.matchOp(['&&']))) left = this.node({ kind: 'binary', op, left, right: this.parseEq() });
    return left;
  }

  private parseEq(): AstNode {
    let left = this.parseRel();
    let op: string | undefined;
    while ((op = this.matchOp(['==', '!=']))) left = this.node({ kind: 'binary', op, left, right: this.parseRel() });
    return left;
  }

  private parseRel(): AstNode {
    let left = this.parseAdd();
    let op: string | undefined;
    while ((op = this.matchOp(['<', '<=', '>', '>=']))) left = this.node({ kind: 'binary', op, left, right: this.parseAdd() });
    return left;
  }

  private parseAdd(): AstNode {
    let left = this.parseMul();
    let op: string | undefined;
    while ((op = this.matchOp(['+', '-']))) left = this.node({ kind: 'binary', op, left, right: this.parseMul() });
    return left;
  }

  private parseMul(): AstNode {
    let left = this.parseUnary();
    let op: string | undefined;
    while ((op = this.matchOp(['*', '/', '%']))) left = this.node({ kind: 'binary', op, left, right: this.parseUnary() });
    return left;
  }

  private parseUnary(): AstNode {
    const op = this.matchOp(['!', '-']);
    if (op === '!' || op === '-') return this.node({ kind: 'unary', op, arg: this.parseUnary() });
    return this.parsePrimary();
  }

  private parsePrimary(): AstNode {
    const t = this.next();
    if (!t) throw new Error('unexpected-eof');
    if (t.kind === 'num') return this.node({ kind: 'lit', value: t.value });
    if (t.kind === 'str') return this.node({ kind: 'lit', value: t.value });
    if (t.kind === 'id') {
      if (t.value === 'true') return this.node({ kind: 'lit', value: true });
      if (t.value === 'false') return this.node({ kind: 'lit', value: false });
      if (this.matchPunc('(')) {
        const args: AstNode[] = [];
        if (!this.matchPunc(')')) {
          do {
            args.push(this.parseTernary());
          } while (this.matchPunc(','));
          if (!this.matchPunc(')')) throw new Error('expected-rparen');
        }
        return this.node({ kind: 'call', name: t.value, args });
      }
      return this.node({ kind: 'var', name: t.value });
    }
    if (t.kind === 'punc' && t.value === '(') {
      const inner = this.parseTernary();
      if (!this.matchPunc(')')) throw new Error('expected-rparen');
      return inner;
    }
    throw new Error('unexpected-token');
  }
}

function parseAst(src: string): AstNode | undefined {
  const tokens = tokenize(src.trim());
  if (!tokens || !tokens.length) return undefined;
  try {
    return new Parser(tokens).parse();
  } catch {
    return undefined;
  }
}

const asNum = (v: ExprValue): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const trimmed = v.trim();
  if (!trimmed) return Number.NaN;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : Number.NaN;
};

const safeNum = (n: number): number => (Number.isFinite(n) ? n : Number.NaN);

function callBuiltin(name: string, args: ExprValue[]): ExprValue | undefined {
  const nums = () => args.map(asNum);
  switch (name) {
    case 'round': {
      const [x, d] = nums();
      if (x === undefined || !Number.isFinite(x)) return Number.NaN;
      if (d === undefined) return Math.round(x);
      const factor = Math.pow(10, Math.min(6, Math.max(0, Math.trunc(d))));
      return safeNum(Math.round(x * factor) / factor);
    }
    case 'floor':
      return args.length === 1 ? safeNum(Math.floor(asNum(args[0]!))) : undefined;
    case 'ceil':
      return args.length === 1 ? safeNum(Math.ceil(asNum(args[0]!))) : undefined;
    case 'abs':
      return args.length === 1 ? safeNum(Math.abs(asNum(args[0]!))) : undefined;
    case 'min':
      return args.length >= 1 ? safeNum(Math.min(...nums())) : undefined;
    case 'max':
      return args.length >= 1 ? safeNum(Math.max(...nums())) : undefined;
    case 'pow':
      return args.length === 2 ? safeNum(Math.pow(asNum(args[0]!), asNum(args[1]!))) : undefined;
    case 'sqrt':
      return args.length === 1 ? safeNum(Math.sqrt(asNum(args[0]!))) : undefined;
    case 'clamp': {
      const [x, lo, hi] = nums();
      if (x === undefined || lo === undefined || hi === undefined) return undefined;
      return safeNum(Math.min(hi, Math.max(lo, x)));
    }
    case 'formatNumber': {
      const [x, d] = nums();
      if (x === undefined || !Number.isFinite(x)) return '—';
      const digits = d !== undefined && Number.isFinite(d) ? Math.min(6, Math.max(0, Math.trunc(d))) : undefined;
      return x.toLocaleString('en-US', digits !== undefined ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {});
    }
    case 'formatPercent': {
      const [x, d] = nums();
      if (x === undefined || !Number.isFinite(x)) return '—';
      const digits = d !== undefined && Number.isFinite(d) ? Math.min(4, Math.max(0, Math.trunc(d))) : 0;
      return `${(x * 100).toFixed(digits)}%`;
    }
    case 'len':
      return args.length === 1 ? String(args[0] ?? '').length : undefined;
    default:
      return undefined;
  }
}

function evalAst(node: AstNode, env: ReadonlyMap<string, ExprValue>, budget: { steps: number }): ExprValue | undefined {
  if (++budget.steps > UI_LIMITS.maxExprSteps) return undefined;
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'var':
      return env.get(node.name);
    case 'unary': {
      const v = evalAst(node.arg, env, budget);
      if (v === undefined) return undefined;
      if (node.op === '!') return !v;
      return safeNum(-asNum(v));
    }
    case 'ternary': {
      const c = evalAst(node.cond, env, budget);
      if (c === undefined) return undefined;
      return evalAst(c ? node.then : node.otherwise, env, budget);
    }
    case 'binary': {
      if (node.op === '&&') {
        const l = evalAst(node.left, env, budget);
        if (l === undefined) return undefined;
        return l ? evalAst(node.right, env, budget) : false;
      }
      if (node.op === '||') {
        const l = evalAst(node.left, env, budget);
        if (l === undefined) return undefined;
        return l ? l : evalAst(node.right, env, budget);
      }
      const l = evalAst(node.left, env, budget);
      const r = evalAst(node.right, env, budget);
      if (l === undefined || r === undefined) return undefined;
      switch (node.op) {
        case '+': {
          if (typeof l === 'string' || typeof r === 'string') {
            const joined = `${l}${r}`;
            return joined.length > UI_LIMITS.maxStringChars ? undefined : joined;
          }
          return safeNum(asNum(l) + asNum(r));
        }
        case '-':
          return safeNum(asNum(l) - asNum(r));
        case '*':
          return safeNum(asNum(l) * asNum(r));
        case '/': {
          const d = asNum(r);
          return d === 0 ? Number.NaN : safeNum(asNum(l) / d);
        }
        case '%': {
          const d = asNum(r);
          return d === 0 ? Number.NaN : safeNum(asNum(l) % d);
        }
        case '==':
          return l === r;
        case '!=':
          return l !== r;
        case '<':
          return asNum(l) < asNum(r);
        case '<=':
          return asNum(l) <= asNum(r);
        case '>':
          return asNum(l) > asNum(r);
        case '>=':
          return asNum(l) >= asNum(r);
        default:
          return undefined;
      }
    }
    case 'call': {
      const args: ExprValue[] = [];
      for (const a of node.args) {
        const v = evalAst(a, env, budget);
        if (v === undefined) return undefined;
        args.push(v);
      }
      return callBuiltin(node.name, args);
    }
  }
}

/** Variable identifiers referenced by an expression AST. */
function collectVars(node: AstNode, out: Set<string>): void {
  switch (node.kind) {
    case 'var':
      out.add(node.name);
      return;
    case 'unary':
      collectVars(node.arg, out);
      return;
    case 'binary':
      collectVars(node.left, out);
      collectVars(node.right, out);
      return;
    case 'ternary':
      collectVars(node.cond, out);
      collectVars(node.then, out);
      collectVars(node.otherwise, out);
      return;
    case 'call':
      for (const a of node.args) collectVars(a, out);
      return;
    case 'lit':
      return;
  }
}

/** Evaluates a single pure expression against `env`. Returns undefined if invalid or out of bounds. */
export function evalUiExpr(src: string, env: ReadonlyMap<string, ExprValue>): ExprValue | undefined {
  const ast = parseAst(src);
  if (!ast) return undefined;
  return evalAst(ast, env, { steps: 0 });
}

/** Whether a declarative expression parses cleanly within safety limits. */
export function isValidUiExpr(src: string): boolean {
  return parseAst(src) !== undefined;
}

/**
 * Evaluates base `state` + topologically sorted `computed` formulas. Cyclic or broken computed
 * expressions are omitted rather than throwing.
 */
export function resolveUiEnv(
  state: Readonly<Record<string, UiScalar | string[] | undefined>>,
  computed?: Readonly<Record<string, string>>,
): Map<string, ExprValue> {
  const env = new Map<string, ExprValue>();
  for (const [k, v] of Object.entries(state)) {
    if (BLOCKED_NAMES.has(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') env.set(k, v);
  }
  if (!computed) return env;

  const asts = new Map<string, { ast: AstNode; deps: Set<string> }>();
  for (const [k, expr] of Object.entries(computed)) {
    if (BLOCKED_NAMES.has(k) || env.has(k)) continue;
    const ast = parseAst(expr);
    if (!ast) continue;
    const deps = new Set<string>();
    collectVars(ast, deps);
    asts.set(k, { ast, deps });
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (k: string): boolean => {
    if (visited.has(k)) return true;
    if (visiting.has(k)) return false; // cycle
    visiting.add(k);
    const entry = asts.get(k);
    if (entry) {
      for (const dep of entry.deps) {
        if (asts.has(dep) && !visit(dep)) return false;
      }
    }
    visiting.delete(k);
    visited.add(k);
    order.push(k);
    return true;
  };
  for (const k of asts.keys()) visit(k);

  for (const k of order) {
    const entry = asts.get(k);
    if (!entry) continue;
    const val = evalAst(entry.ast, env, { steps: 0 });
    if (val !== undefined) env.set(k, val);
  }
  return env;
}

/** Interpolates `{{expr}}` placeholders inside a display string using `env`. */
export function interpolateUiText(template: string, env: ReadonlyMap<string, ExprValue>): string {
  if (!template.includes('{{')) return template;
  return template.replace(/\{\{([^{}]{1,256})\}\}/g, (_, raw: string) => {
    const val = evalUiExpr(raw, env);
    if (val === undefined) return '—';
    if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '—';
    return String(val);
  });
}

/** Evaluates a `visibleWhen` guard against `env` (absent = visible, invalid = visible fallback). */
export function isUiVisible(visibleWhen: string | undefined, env: ReadonlyMap<string, ExprValue>): boolean {
  if (!visibleWhen?.trim()) return true;
  const val = evalUiExpr(visibleWhen, env);
  return val === undefined ? true : Boolean(val);
}

/** Evaluates a chart's declarative `seriesExpr` range within strict `maxChartPoints` bounds. */
export function evalSeriesExpr(
  expr: UiChartSeriesExpr,
  env: ReadonlyMap<string, ExprValue>,
): { labels: string[]; series: UiChartSeries[] } | undefined {
  const fromVal = typeof expr.range.from === 'number' ? expr.range.from : asNum(evalUiExpr(expr.range.from, env) ?? Number.NaN);
  const toVal = typeof expr.range.to === 'number' ? expr.range.to : asNum(evalUiExpr(expr.range.to, env) ?? Number.NaN);
  const step = expr.range.step && Number.isFinite(expr.range.step) && expr.range.step > 0 ? expr.range.step : 1;
  if (!Number.isFinite(fromVal) || !Number.isFinite(toVal) || toVal < fromVal) return undefined;
  if (BLOCKED_NAMES.has(expr.range.var)) return undefined;

  const limit = Math.min(expr.range.maxPoints ?? UI_LIMITS.maxChartPoints, UI_LIMITS.maxChartPoints);
  const labels: string[] = [];
  const series: UiChartSeries[] = expr.series
    .slice(0, UI_LIMITS.maxChartSeries)
    .map((s) => ({ name: s.name, values: [], ...(s.color ? { color: s.color } : {}) }));

  const localEnv = new Map(env);
  let count = 0;
  for (let x = fromVal; x <= toVal + 1e-9 && count < limit; x += step, count++) {
    const rounded = Math.round(x * 1e6) / 1e6;
    localEnv.set(expr.range.var, rounded);
    labels.push(interpolateUiText(expr.label, localEnv));
    expr.series.slice(0, UI_LIMITS.maxChartSeries).forEach((s, idx) => {
      const v = evalUiExpr(s.expr, localEnv);
      const num = v !== undefined ? asNum(v) : Number.NaN;
      series[idx]!.values.push(Number.isFinite(num) ? num : 0);
    });
  }
  return labels.length ? { labels, series } : undefined;
}

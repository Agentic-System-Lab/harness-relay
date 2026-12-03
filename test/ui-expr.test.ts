import { describe, expect, it } from 'vitest';
import { UI_LIMITS } from '../src/shared/types';
import { evalSeriesExpr, evalUiExpr, interpolateUiText, isUiVisible, resolveUiEnv, type ExprValue } from '../src/shared/uiExpr';

const envOf = (obj: Record<string, ExprValue> = {}): ReadonlyMap<string, ExprValue> => new Map(Object.entries(obj));

describe('uiExpr — pure AST expression engine', () => {
  it('evaluates arithmetic with standard operator precedence and unary operators', () => {
    expect(evalUiExpr('2 + 3 * 4', envOf())).toBe(14);
    expect(evalUiExpr('(2 + 3) * 4', envOf())).toBe(20);
    expect(evalUiExpr('10 - 3 - 2', envOf())).toBe(5);
    expect(evalUiExpr('20 / 4 * 2', envOf())).toBe(10);
    expect(evalUiExpr('10 % 3', envOf())).toBe(1);
    expect(evalUiExpr('-5 + 8', envOf())).toBe(3);
    expect(evalUiExpr('!false && true', envOf())).toBe(true);
    expect(evalUiExpr('false || true', envOf())).toBe(true);
  });

  it('evaluates comparisons, strict equality, and ternary expressions', () => {
    expect(evalUiExpr('a > b ? "high" : "low"', envOf({ a: 10, b: 5 }))).toBe('high');
    expect(evalUiExpr('a <= b ? 1 : 2', envOf({ a: 10, b: 5 }))).toBe(2);
    expect(evalUiExpr('mode == "fast" ? 100 : 50', envOf({ mode: 'fast' }))).toBe(100);
    expect(evalUiExpr('mode != "fast"', envOf({ mode: 'safe' }))).toBe(true);
    expect(evalUiExpr('enabled ? "on" : "off"', envOf({ enabled: false }))).toBe('off');
  });

  it('supports whitelisted pure math and formatting functions', () => {
    expect(evalUiExpr('round(3.14159, 2)', envOf())).toBe(3.14);
    expect(evalUiExpr('floor(3.9)', envOf())).toBe(3);
    expect(evalUiExpr('ceil(3.1)', envOf())).toBe(4);
    expect(evalUiExpr('abs(-42)', envOf())).toBe(42);
    expect(evalUiExpr('min(5, 2, 9)', envOf())).toBe(2);
    expect(evalUiExpr('max(5, 2, 9)', envOf())).toBe(9);
    expect(evalUiExpr('clamp(150, 0, 100)', envOf())).toBe(100);
    expect(evalUiExpr('pow(2, 10)', envOf())).toBe(1024);
    expect(evalUiExpr('sqrt(81)', envOf())).toBe(9);
    expect(evalUiExpr('x > 0 ? "pos" : "nonpos"', envOf({ x: 3 }))).toBe('pos');
    expect(evalUiExpr('len("hello")', envOf())).toBe(5);
    expect(evalUiExpr('formatNumber(12345.678, 1)', envOf())).toBe('12,345.7');
    expect(evalUiExpr('formatPercent(0.256, 1)', envOf())).toBe('25.6%');
  });

  it('handles division by zero, NaN, and Infinity safely without throwing, rendering as em-dash', () => {
    expect(Number.isNaN(evalUiExpr('1 / 0', envOf()))).toBe(true);
    expect(Number.isNaN(evalUiExpr('sqrt(-1)', envOf()))).toBe(true);
    expect(Number.isNaN(evalUiExpr('pow(10, 400)', envOf()))).toBe(true);
    expect(interpolateUiText('Result: {{1 / 0}}', envOf())).toBe('Result: —');
    expect(interpolateUiText('Result: {{pow(10, 400)}}', envOf())).toBe('Result: —');
  });

  it('rejects prototype access, member access, unknown functions, and arbitrary JS syntax', () => {
    const attacks = [
      'constructor',
      '__proto__',
      'prototype',
      'toString',
      'valueOf',
      'a.constructor',
      'window.alert(1)',
      'eval("1+1")',
      'Function("return 1")()',
      'process.exit(1)',
      'a[0]',
      '() => 1',
      '1; 2',
    ];
    for (const expr of attacks) {
      expect(evalUiExpr(expr, envOf({ a: 1 })), expr).toBeUndefined();
    }
  });

  it('enforces char and node caps', () => {
    const tooLong = '1 + '.repeat(UI_LIMITS.maxExprChars);
    expect(evalUiExpr(tooLong, envOf())).toBeUndefined();
    const tooManyNodes = Array.from({ length: UI_LIMITS.maxExprNodes + 10 }, () => '1').join('+');
    expect(evalUiExpr(tooManyNodes, envOf())).toBeUndefined();
  });

  it('resolves computed variables in topological order and rejects dependency cycles', () => {
    const env = resolveUiEnv(
      { principal: 1000, rate: 0.05, years: 2 },
      {
        total: 'round(principal * pow(1 + rate, years), 2)',
        interest: 'round(total - principal, 2)',
      },
    );
    expect(env.get('total')).toBe(1102.5);
    expect(env.get('interest')).toBe(102.5);

    // Cycle between a and b: neither should crash or hang, and independent c still resolves.
    const cyclic = resolveUiEnv(
      { x: 10 },
      {
        a: 'b + 1',
        b: 'a + 1',
        c: 'x * 2',
      },
    );
    expect(cyclic.get('a')).toBeUndefined();
    expect(cyclic.get('b')).toBeUndefined();
    expect(cyclic.get('c')).toBe(20);
  });

  it('interpolates {{expr}} templates and evaluates visibleWhen conditions', () => {
    const env = envOf({ amount: 1200, discount: 0.15, showDetails: true });
    expect(interpolateUiText('Total: ${{round(amount * (1 - discount), 0)}}', env)).toBe('Total: $1020');
    expect(interpolateUiText('Missing: {{unknownVar}}', env)).toBe('Missing: —');
    expect(isUiVisible('amount > 1000 && showDetails', env)).toBe(true);
    expect(isUiVisible('amount < 500', env)).toBe(false);
    expect(isUiVisible(undefined, env)).toBe(true);
    // Invalid visible expression defaults to visible rather than silently hiding content.
    expect(isUiVisible('invalid +++', env)).toBe(true);
  });

  it('evaluates chart seriesExpr with bounded range points', () => {
    const res = evalSeriesExpr(
      {
        range: { var: 'x', from: 0, to: 3, step: 1 },
        label: 'Y{{x}}',
        series: [{ name: 'Growth', expr: 'round(base * pow(1 + rate, x), 1)' }],
      },
      envOf({ base: 100, rate: 0.1 }),
    );
    expect(res).toEqual({
      labels: ['Y0', 'Y1', 'Y2', 'Y3'],
      series: [{ name: 'Growth', values: [100, 110, 121, 133.1] }],
    });
  });

  it('caps string concatenation to prevent exponential OOM DoS and handles || / empty-string numbers safely', () => {
    // 30-step doubling would produce 2^30 chars (>1 GB) without the cap
    const computed: Record<string, string> = { c0: '"aaaaaaaaaa"' };
    for (let i = 1; i <= 30; i++) computed[`c${i}`] = `c${i - 1} + c${i - 1}`;
    const env = resolveUiEnv({}, computed);
    expect(env.get('c30')).toBeUndefined();

    // Logical || returns truthy left operand rather than coercing to boolean
    expect(evalUiExpr('"fallback" || "other"', envOf())).toBe('fallback');
    expect(evalUiExpr('"" || "default"', envOf())).toBe('default');
    expect(evalUiExpr('0 || 42', envOf())).toBe(42);

    // Empty string as numeric operand produces NaN instead of 0
    expect(Number.isNaN(evalUiExpr('x * 2', envOf({ x: '' })))).toBe(true);
    // round() rejects non-finite results
    expect(Number.isNaN(evalUiExpr('round(1 / 0, 2)', envOf()))).toBe(true);
  });
});
